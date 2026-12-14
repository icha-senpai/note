const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {_electron} = require("playwright");

// Run after build:markdown, with Playwright on NODE_PATH. No notebook inkwell or installed app is required.
async function run() {
    const work = fs.mkdtempSync(path.resolve("../.tools/markdown-qa-"));
    const file = path.join(work, "Draft document.md");
    const other = path.join(work, "Other.md");
    const drafts = path.join(work, "markdown", "drafts");
    const initial = "# Title\r\n\r\n![Local](pic.png)\r\n\r\n[Next](Other.md)\r\n\r\nHello world\r\n";
    fs.writeFileSync(file, initial);
    fs.writeFileSync(other, "# Second\n");
    fs.copyFileSync("electron/icon.png", path.join(work, "pic.png"));
    const errors = [];
    let app;
    const open = async name => {
        app = await _electron.launch({
            executablePath: require("electron"),
            args: [path.resolve("electron/main.js"), "--scribli-markdown", name],
            env: {...process.env, SCRIBLI_CONFIG_DIR: work, SCRIBLI_WORKSPACE_PATH: work, NODE_ENV: "development"},
            timeout: 12000,
        });
        await app.evaluate(({dialog}) => {
            dialog.showMessageBoxSync = (_, options) => options.buttons[0] === "Recover draft" ? 0 : 1;
            dialog.showErrorBox = (_, message) => console.error(message);
        });
        const page = await app.firstWindow();
        page.setDefaultTimeout(6000);
        page.on("pageerror", error => errors.push(error.message));
        page.on("request", request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
        await page.locator("header:not([inert])").waitFor();
        return page;
    };
    const wait = async check => {
        for (let i = 0; i < 60; i++) {
            if (check()) return;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw new Error(`Timed out: ${check}`);
    };
    try {
        const page = await open(file);
        await page.locator(".vditor-wysiwyg h1").waitFor();
        await page.waitForFunction(() => document.querySelector(".vditor-wysiwyg img[alt=Local]")?.naturalWidth > 0);
        for (const mode of ["ir", "sv", "split", "preview", "wysiwyg"]) {
            await page.locator(`nav [data-mode=${mode}]`).click();
            await page.locator(`#editor[data-view=${mode}]`).waitFor();
            const surfaces = {ir: ["ir"], sv: ["sv"], split: ["sv", "preview"], preview: ["preview"], wysiwyg: ["wysiwyg"]};
            for (const surface of ["ir", "sv", "preview", "wysiwyg"]) {
                await page.locator(`.vditor-content > .vditor-${surface}`).waitFor({state: surfaces[mode].includes(surface) ? "visible" : "hidden"});
            }
        }
        assert.equal(fs.readFileSync(file, "utf8"), initial);
        await page.keyboard.press("Control+h");
        await page.locator(".vditor-find input[type=search]").fill("world");
        await page.locator(".vditor-find__row").last().locator("input").fill("Scribli");
        await page.locator(".vditor-find").getByRole("button", {name: /replace all/i}).click();
        await wait(() => fs.readFileSync(file, "utf8").includes("Hello Scribli"));
        assert.match(fs.readFileSync(file, "utf8"), /!\[Local\]\(pic.png\)\r\n/);
        await page.keyboard.press("Escape");
        await page.locator(".vditor-wysiwyg a").filter({hasText: "Next"}).click();
        await page.locator(".vditor-wysiwyg h1").filter({hasText: "Second"}).waitFor();
        fs.writeFileSync(other, "# External edit\n");
        await page.keyboard.press("Control+End");
        await page.keyboard.type(" recovery test");
        await page.locator("footer output").filter({hasText: "changed on disk"}).waitFor();
        assert.equal(fs.readFileSync(other, "utf8"), "# External edit\n");
        const stored = fs.readdirSync(drafts).find(name => name.endsWith(".draft"));
        assert.ok(stored);
        assert.ok(!fs.readFileSync(path.join(drafts, stored)).includes("recovery test"));
        // Lose the test renderer without running the normal save/close flow.
        const closed = app.waitForEvent("close");
        await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
        await closed;
        app = undefined;
        const reopened = await open(file);
        await reopened.locator("[data-action=recover]").click();
        await reopened.locator(".vditor-wysiwyg").filter({hasText: "recovery test"}).waitFor();
        assert.match(await reopened.title(), /Recovered draft/);
        assert.equal(fs.readFileSync(other, "utf8"), "# External edit\n");
        assert.deepEqual(errors, []);
        console.log("PASS: modes, image, replace, autosave, relative link, conflict, crash and encrypted recovery");
    } finally {
        if (app) await app.close();
    }
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
