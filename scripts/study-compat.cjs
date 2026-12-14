// Usage: node scripts/study-compat.cjs <separately built prior Inkwell>
// Only fresh workspaces and a private local-folder provider are used.
const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const {createHash, randomBytes} = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const {setTimeout: delay} = require("node:timers/promises");

const repo = path.resolve(__dirname, "..");
const app = path.join(repo, "app");
const current = path.join(app, "inkwell", "Inkwell.exe");
const prior = path.resolve(process.argv[2] || "");
const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
assert.notEqual(digest(prior), digest(current), "Use a different, prior build");
const parent = path.join(repo, "tmp");
fs.mkdirSync(parent, {recursive: true});
const root = fs.mkdtempSync(path.join(parent, "study-compat-"));
const remote = path.join(root, "local-provider");
fs.mkdirSync(remote);
const key = randomBytes(32).toString("base64");
const children = [];

async function stop({child, api}) {
    if (child.exitCode !== null) return;
    await api("system/exit", {setCurrentWorkspace: false}).catch(() => {});
    for (let i = 0; i < 80 && child.exitCode === null; i++) await delay(100);
    if (child.exitCode === null) child.kill();
}

async function start(exe, name, initialized = false) {
    const base = path.join(root, name);
    const workspace = path.join(base, "workspace");
    const config = path.join(base, "config");
    const appData = path.join(base, "appdata");
    for (const dir of [config, appData, path.join(workspace, "conf")]) fs.mkdirSync(dir, {recursive: true});
    const port = await new Promise((resolve, reject) => {
        const server = net.createServer().on("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const {port} = server.address();
            server.close(() => resolve(port));
        });
    });
    const child = spawn(exe, ["serve", "--safe-mode", `--workspace=${workspace}`, `--wd=${app}`, `--port=${port}`, "--lang=en"], {
        cwd: app, windowsHide: true, stdio: "ignore",
        env: {...process.env, APPDATA: appData, SCRIBLI_CONFIG_DIR: config, SCRIBLI_WORKSPACE_PATH: workspace},
    });
    const api = async (route, args = {}, code = 0) => {
        const response = await fetch(`http://127.0.0.1:${port}/api/${route}`, {
            method: "POST", body: JSON.stringify(args), headers: {"Content-Type": "application/json"},
            signal: AbortSignal.timeout(30000),
        });
        assert.equal(response.status, 200, `${name}: ${route}`);
        const result = await response.json();
        assert.equal(result.code, code, `${name}: ${route}: ${result.msg}`);
        return result.data;
    };
    children.push({child, api});
    const deadline = Date.now() + 45000;
    while (true) {
        assert.equal(child.exitCode, null, `${name} exited during startup`);
        if (Date.now() > deadline) throw new Error(`${name}: Inkwell startup timed out`);
        const boot = await api("system/bootProgress").catch(() => null);
        if (boot?.progress === 100) break;
        await delay(200);
    }
    if (!initialized) {
        await stop({child, api});
        assert.equal(child.exitCode, 0, "initial boot failed to shut down cleanly");
        const conf = path.join(workspace, "conf", "conf.json");
        const settings = JSON.parse(fs.readFileSync(conf, "utf8"));
        settings.repo.key = key;
        fs.writeFileSync(conf, JSON.stringify(settings));
        return start(exe, name, true);
    }
    await api("sync/setSyncMode", {mode: 3});
    await api("sync/setSyncProviderLocal", {local: {endpoint: remote}});
    await api("sync/setSyncProvider", {provider: 4});
    await api("sync/setSyncEnable", {enabled: true});
    const preview = () => api("sync/previewManualSync");
    const sync = async (upload, plan, code = 0) => {
        // d65b174758 does not supply a progress context for manual previews.
        if (exe === prior && !process.argv.includes("--checked-prior")) return api("sync/performSync", {upload});
        const {localID, cloudID} = plan || await preview();
        assert.ok(localID && typeof cloudID === "string");
        await api("sync/performSync", {upload, localID, cloudID}, code);
    };
    const files = () => {
        const dir = path.join(workspace, "data", "storage", "riff");
        return Object.fromEntries(fs.readdirSync(dir, {recursive: true}).filter(file => /\.(cards|deck|msgpack)$/.test(file))
            .map(file => [file, digest(path.join(dir, file))]));
    };
    console.log(`${name} ready`);
    return {api, preview, sync, files, workspace};
}

async function run() {
    const old = await start(prior, "prior");
    const next = await start(current, "current");
    await old.api("notebook/createNotebook", {name: "Study source"});
    await next.api("notebook/createNotebook", {name: "Empty fixture"});
    const notebook = (await old.api("notebook/lsNotebooks")).notebooks[0].id;
    const blockID = await old.api("filetree/createDocWithMd", {notebook, path: "/Compatibility", markdown: "Study fixture"});
    const deckID = (await old.api("riff/createRiffDeck", {name: "Compatibility"})).id;
    await old.api("riff/addRiffCards", {deckID, blockIDs: [blockID]});
    const [card] = (await old.api("riff/getRiffDueCards", {deckID})).cards;
    assert.equal(card.blockID, blockID);
    const {cardID} = card;
    const review = (device, rating) => device.api("riff/reviewRiffCard", {deckID, cardID, rating});
    const study = (action, args = {}) => next.api("riff/study", {action, deckID, cardID, ...args});
    await review(old, 3);
    await old.sync(true);
    await next.sync(false);
    assert.deepEqual(next.files(), old.files());
    const deadline = Date.now() + 15000;
    while (!await next.api("block/checkBlockExist", {id: blockID})) {
        assert.ok(Date.now() < deadline, "received source not indexed");
        await delay(150);
    }
    const first = await study("history");
    assert.equal(first.reviews.length, 1);
    assert.equal(first.reviews[0].rating, 3);
    const upgrade = await study("preview_migration", {revision: first.revision});
    const baseline = await study("migrate", {revision: first.revision, plan: upgrade.plan});
    assert.equal((await study("activity")).index.current, true);
    assert.deepEqual(next.files(), old.files());
    const original = (await study("cards")).cards[0];
    assert.equal(original.reps, 1);
    console.log("Prior -> current: identical deck, cards and logs");
    await study("review", {rating: 4, scheduleRevision: original.scheduleRevision});
    const queued = (await study("cards")).cards[0];
    await next.sync(true);
    if (process.argv.includes("--expect-id-refusal")) {
        const snapshot = dir => Object.fromEntries(fs.readdirSync(dir, {recursive: true})
            .filter(file => fs.statSync(path.join(dir, file)).isFile())
            .map(file => [file, digest(path.join(dir, file))]));
        const previous = old.files();
        const latest = next.files();
        assert.notDeepEqual(previous, latest);
        const published = snapshot(remote);
        assert.ok(Object.keys(published).length);
        await assert.rejects(old.preview(), /prior: sync\/previewManualSync: cloud file ID mismatch/);
        assert.deepEqual(old.files(), previous);
        assert.deepEqual(next.files(), latest);
        assert.deepEqual(snapshot(remote), published);
        assert.equal((await study("history")).reviews.length, 2);
        console.log("Prior refused new repository IDs; both native study generations and published files unchanged");
        return;
    }
    await old.sync(false);
    assert.deepEqual(old.files(), next.files());
    // Transaction-aware inkwells create this directory for their local journal.
    const localBackups = path.join(old.workspace, "study-backups");
    assert.deepEqual(fs.existsSync(localBackups) ? fs.readdirSync(localBackups) : [], [], "backup or index synced to prior device");
    const stale = await next.preview();
    await review(old, 2);
    await old.sync(true);
    const before = next.files();
    await next.sync(true, stale, 2);
    assert.deepEqual(next.files(), before);
    await next.sync(false);
    assert.deepEqual(next.files(), old.files());
    const history = await study("history");
    const synced = next.files();
    await next.api("riff/study", {action: "review", deckID, cardID, rating: 1, scheduleRevision: queued.scheduleRevision}, -1);
    assert.deepEqual(next.files(), synced, "stale offline review changed synced data");
    const live = await study("activity");
    assert.equal(live.index.current, false);
    assert.equal(live.activity.reviews, 3);
    await study("refresh_index", {revision: live.revision});
    assert.equal((await study("activity")).activity.reviews, 3);
    const downgrade = await study("preview_rollback", {revision: history.revision});
    await study("rollback_migration", {revision: history.revision, plan: downgrade.plan});
    assert.deepEqual(next.files(), old.files());
    assert.deepEqual(history.reviews.map(r => r.rating).sort(), [2, 3, 4]);
    assert.ok(history.reviews.some(r => r.id === first.reviews[0].id));
    assert.equal((await study("cards")).cards[0].reps, 3);
    console.log("Current -> prior -> current: three reviews; stale upload rejected");
    const restore = {revision: history.revision, backupID: baseline.backup.id};
    const {plan} = await study("preview_restore", restore);
    const restored = await study("restore", {...restore, plan});
    assert.equal(restored.revision, first.revision);
    assert.deepEqual((await study("cards")).cards[0], original);
    await next.sync(true);
    await old.sync(false);
    assert.deepEqual(old.files(), next.files());
    console.log("Rollback synced to prior inkwell; original schedule and history preserved");
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(async () => {
    for (const device of children) await stop(device);
    console.log(`Isolated fixtures: ${root}`);
});
