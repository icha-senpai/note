const fs = require("fs");
const childProcess = require("child_process");
const {randomBytes} = require("crypto");
const getFreePort = require("../../../electron/availablePort");
const path = require("path");
const {chromium, expect} = require("./playwright");

const appRoot = path.resolve(__dirname, "../../..");
const repoRoot = path.resolve(appRoot, "..");
const actionTimeout = 15000;
const cdpTimeout = 15000;
const mainWindowTimeout = 55000;
const readyTimeout = 20000;

const readTail = (filePath) => {
    try {
        const content = fs.readFileSync(filePath, "utf8");
        return content.slice(-4000);
    } catch (error) {
        return "";
    }
};

const waitForExit = (child, timeout = 3000) => new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.killed) {
        resolve();
        return;
    }
    const timer = setTimeout(resolve, timeout);
    child.once("exit", () => {
        clearTimeout(timer);
        resolve();
    });
});

const removeRunRoot = async (runRoot) => {
    await fs.promises.rm(runRoot, {recursive: true, force: true, maxRetries: 3, retryDelay: 100});
};

const killProcessTree = async (child) => {
    if (!child || child.exitCode !== null || child.killed) {
        return;
    }
    if (process.platform === "win32") {
        await new Promise((resolve) => {
            const killer = childProcess.spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
                stdio: "ignore",
                windowsHide: true,
            });
            killer.once("exit", resolve);
            killer.once("error", resolve);
        });
        return;
    }
    child.kill();
    await waitForExit(child);
};

const waitForCDP = async (port, electronProcess, errLogPath) => {
    const deadline = Date.now() + cdpTimeout;
    while (Date.now() < deadline) {
        if (electronProcess.exitCode !== null) {
            throw new Error(`Electron exited before CDP opened. ${readTail(errLogPath)}`);
        }
        try {
            const response = await fetch(`http://127.0.0.1:${port}/json/version`);
            if (response.ok) {
                return;
            }
        } catch (error) {
            // Keep polling until Electron opens the debugging endpoint.
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`Timed out waiting for Electron CDP port ${port}`);
};

const waitForMainPage = async (browser) => {
    const deadline = Date.now() + mainWindowTimeout;
    while (Date.now() < deadline) {
        for (const context of browser.contexts()) {
            for (const page of context.pages()) {
                if (page.url().includes("/stage/build/app/")) {
                    return page;
                }
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("Timed out waiting for Scribli main window");
};

const waitForRenderer = async (page) => {
    // Hidden Electron windows can suspend the default animation-frame polling.
    const started = Date.now();
    await page.waitForFunction(() => Boolean(window.scribli?.layout?.centerLayout?.children?.length && window.openFileByURL), null, {timeout: mainWindowTimeout, polling: 100});
    const elapsed = Date.now() - started;
    if (elapsed >= readyTimeout) console.warn(`[Scribli] Slow renderer initialization: ${elapsed}ms`);
};

const startSession = async (testInfo, options, shared) => {
    const packaged = process.env.SCRIBLI_TEST_EXECUTABLE;
    const background = !options.accessibility && process.env.SCRIBLI_TEST_FOREGROUND !== "1";
    if (background && packaged) {
        const main = path.join(path.dirname(packaged), "resources", "app", "electron", "main.js");
        if (!fs.existsSync(main) || !fs.readFileSync(main, "utf8").includes("SCRIBLI_TEST_BACKGROUND")) {
            throw new Error("This package lacks background test support. Rebuild or explicitly set SCRIBLI_TEST_FOREGROUND=1.");
        }
    }
    // Playwright clears per-test output on the next run, even after an interrupted worker.
    const artifactDir = fs.mkdtempSync(shared ? path.join(testInfo.project.outputDir, "session-") : testInfo.outputPath("electron-"));
    const runRoot = path.join(artifactDir, "runtime");
    const workspace = path.join(runRoot, "workspace");
    const appData = path.join(runRoot, "appdata");
    const configDir = path.join(runRoot, "config");
    fs.mkdirSync(workspace, {recursive: true});
    fs.mkdirSync(appData, {recursive: true});
    fs.mkdirSync(configDir, {recursive: true});
    if (options.localSnapshots) {
        const conf = path.join(workspace, "conf");
        fs.mkdirSync(conf);
        fs.writeFileSync(path.join(conf, "conf.json"), JSON.stringify({repo: {key: randomBytes(32).toString("base64")}}), {flag: "wx"});
    }
    if (options.workspaceArg === false) {
        fs.writeFileSync(path.join(configDir, "workspace.json"), JSON.stringify([workspace]));
    }

    const port = await getFreePort();
    const cdpPort = await getFreePort(port);
    const electronPath = packaged ? path.resolve(packaged) : require("electron");
    const outLogPath = path.join(artifactDir, "electron.out.log");
    const errLogPath = path.join(artifactDir, "electron.err.log");
    const outLog = fs.openSync(outLogPath, "a");
    const errLog = fs.openSync(errLogPath, "a");
    const env = {
        ...process.env,
        APPDATA: appData,
        NODE_ENV: packaged ? "production" : "development",
        SCRIBLI_SKIP_PROTOCOL_REGISTRATION: "1",
        SCRIBLI_TEST_PROFILE: appData,
        SCRIBLI_TEST_BACKGROUND: background ? "1" : "0",
        SCRIBLI_CONFIG_DIR: configDir,
        SCRIBLI_WORKSPACE_PATH: workspace,
    };
    delete env.ELECTRON_RUN_AS_NODE;

    const args = [
        ...(packaged ? [] : ["./electron/main.js"]),
        ...(background ? ["--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows"] : []),
        ...(options.accessibility ? ["--force-renderer-accessibility"] : []),
        `--remote-debugging-port=${cdpPort}`,
        `--port=${port}`,
    ];
    if (options.workspaceArg !== false) {
        args.push(`--workspace=${workspace}`);
    }

    const electronProcess = childProcess.spawn(electronPath, args, {
        cwd: packaged ? path.dirname(electronPath) : appRoot,
        env,
        stdio: ["ignore", outLog, errLog],
        windowsHide: background,
    });

    const pageErrors = [];
    const consoleErrors = [];
    let browser;
    let page;
    const cleanup = async (cleanupOptions = {}) => {
        const preserveArtifacts = Boolean(cleanupOptions.preserveArtifacts);
        if (browser) {
            await browser.close().catch(() => undefined);
        }
        await killProcessTree(electronProcess);
        for (const fd of [outLog, errLog]) {
            try {
                fs.closeSync(fd);
            } catch (error) {
                // Ignore duplicate close errors during failed launches.
            }
        }
        if (preserveArtifacts && /Inkwell .*expected \[false\]/.test(readTail(outLogPath))) {
            for (const file of [path.join(configDir, "inkwell.log"), path.join(workspace, "temp", "scribli.log")]) {
                const tail = readTail(file);
                if (tail) fs.writeFileSync(path.join(artifactDir, path.basename(file)), tail);
            }
        }
        // Preserve diagnostics, never the workspace, profile or extracted binaries.
        await removeRunRoot(preserveArtifacts ? runRoot : artifactDir);
        if (preserveArtifacts && (pageErrors.length || consoleErrors.length)) {
            fs.writeFileSync(path.join(artifactDir, "browser-errors.json"), JSON.stringify({pageErrors, consoleErrors}, undefined, 2));
        }
    };

    try {
        await waitForCDP(cdpPort, electronProcess, errLogPath);
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
        page = await waitForMainPage(browser);
        if (options.scaleFactor) {
            const session = await page.context().newCDPSession(page);
            await session.send("Emulation.setDeviceMetricsOverride", {
                width: 960, height: 600, deviceScaleFactor: options.scaleFactor, mobile: false,
            });
        }
        page.setDefaultTimeout(actionTimeout);
        page.on("pageerror", (error) => pageErrors.push(error.stack || error.message));
        page.on("console", (message) => {
            if (message.type() === "error") {
                consoleErrors.push(message.text());
            }
        });
        if (background) {
            const session = await page.context().newCDPSession(page);
            await session.send("Emulation.setFocusEmulationEnabled", {enabled: true});
        }
        try {
            await waitForRenderer(page);
        } catch (error) {
            const state = await page.evaluate(() => ({
                ready: document.readyState,
                hasLayout: Boolean(window.scribli?.layout?.centerLayout),
                children: window.scribli?.layout?.centerLayout?.children?.length,
                onboarding: Boolean(document.querySelector(".onboarding__close")),
                openFile: typeof window.openFileByURL,
            })).catch(() => null);
            error.message += `\nRenderer state: ${JSON.stringify(state)}`;
            throw error;
        }
    } catch (error) {
        await cleanup({preserveArtifacts: true});
        error.message = `${error.message}\nElectron logs: ${outLogPath}\n${errLogPath}`;
        throw error;
    }

    const api = async (url, body = {}) => {
        const response = await page.evaluate(async ({url, body}) => {
            const result = await fetch(url, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify(body),
            });
            return result.json();
        }, {url, body});
        expect(response.code, `${url} failed: ${response.msg || JSON.stringify(response)}`).toBe(0);
        return response.data;
    };

    console.log(`[Scribli] pid=${electronProcess.pid} ${shared ? "shared" : "isolated"} ${background ? "background" : "foreground"}`);
    return {api, appData, artifactDir, close: cleanup, page, port, process: electronProcess, workspace, background, pageErrors, consoleErrors};
};

// One worker owns the shared process. Playwright discards a failing worker;
// afterAll also closes the process when the last test succeeds.
const sessions = new Map();
const closeSharedSession = async () => {
    const active = Array.from(sessions.values());
    sessions.clear();
    await Promise.all(active.map(session => session.close({preserveArtifacts: true})));
};

const launchScribli = async (testInfo, options = {}) => {
    const shared = options.share && !options.accessibility && !options.localSnapshots &&
        options.workspaceArg === false && process.env.SCRIBLI_TEST_ISOLATED !== "1";
    const group = options.encrypted ? "encrypted" : "ordinary";
    let session = shared && sessions.get(group);
    if (!session) {
        session = await startSession(testInfo, options, shared);
        if (shared) sessions.set(group, session);
    }
    const {page, api, background} = session;
    const verifyWindow = async () => {
        if (!background) return;
        const state = await page.evaluate(() => {
            const win = window.require("@electron/remote").getCurrentWindow();
            return {visible: win.isVisible(), focused: win.isFocused(), focusable: win.isFocusable()};
        });
        expect(state, "background test window must not accept desktop input").toEqual({visible: false, focused: false, focusable: false});
    };
    const artifactDir = shared ? fs.mkdtempSync(testInfo.outputPath("electron-")) : session.artifactDir;
    let notebook;
    try {
        if (shared || options.encrypted) {
            if (session.used) {
                await page.unrouteAll({behavior: "wait"});
                const {notebooks} = await api("/api/notebook/lsNotebooks");
                for (const box of notebooks) {
                    if (!box.closed && !session.initial.has(box.id)) await api("/api/notebook/closeNotebook", {notebook: box.id});
                }
                await page.reload({waitUntil: "domcontentloaded"});
                await waitForRenderer(page);
                // A packaged renderer can restore an empty layout when the
                // previous active tab belonged to the now-closed notebook.
                await openDoc(session, session.landing, "Session ready");
            } else {
                // Fresh workspaces create the starter notebook asynchronously.
                await page.locator(".layout__wnd--active .protyle-wysiwyg:visible").last().waitFor({timeout: readyTimeout});
                const {notebooks} = await api("/api/notebook/lsNotebooks");
                session.initial = new Set(notebooks.map(box => box.id));
                session.used = true;
                if (shared) {
                    session.landing = await api("/api/filetree/createDocWithMd", {
                        notebook: notebooks.find(box => !box.closed).id, path: "/Session ready", markdown: "Session ready",
                    });
                }
                if (options.encrypted) {
                    session.password = randomBytes(32).toString("hex");
                    await api("/api/notebook/enableEncryptedNotebooks", {password: session.password});
                }
            }
            if (options.encrypted) {
                const created = await api("/api/notebook/createEncryptedNotebook", {name: options.encrypted, password: session.password});
                notebook = created.notebook.id;
            } else {
                const created = await api("/api/notebook/createNotebook", {name: `QA ${randomBytes(6).toString("hex")}`});
                notebook = created.notebook.id;
            }
            fs.writeFileSync(path.join(artifactDir, "session.json"), JSON.stringify({pid: session.process.pid, notebook,
                logs: path.relative(artifactDir, session.artifactDir)}));
        }
        await verifyWindow();
    } catch (error) {
        if (shared) await closeSharedSession();
        else await session.close({preserveArtifacts: true});
        throw error;
    }
    const close = async (opts) => {
        try {
            if (!testInfo.errors.length) await verifyWindow();
            if (shared && (session.pageErrors.length || session.consoleErrors.length)) {
                fs.writeFileSync(path.join(artifactDir, "browser-errors.json"), JSON.stringify({
                    pageErrors: session.pageErrors.splice(0), consoleErrors: session.consoleErrors.splice(0),
                }, null, 2));
            }
        } finally {
            if (!shared) await session.close(opts);
        }
    };
    return {page, api, notebook, artifactDir, close, password: session.password, workspace: session.workspace,
        process: session.process, port: session.port, appData: session.appData};
};

const createDoc = async (scribli, title, markdown) => {
    const notebook = scribli.notebook || (await scribli.api("/api/notebook/lsNotebooks")).notebooks?.[0]?.id;
    expect(notebook, "expected at least one notebook in isolated workspace").toBeTruthy();
    return scribli.api("/api/filetree/createDocWithMd", {
        notebook,
        path: `/Playwright Electron QA/${title}`,
        markdown,
    });
};

const newNodeID = async (scribli) => scribli.page.evaluate(() => window.Lute.NewNodeID());

const insertBlock = async (scribli, data, options = {}) => {
    return scribli.api("/api/block/insertBlock", {
        data,
        dataType: options.dataType || "dom",
        nextID: options.nextID || "",
        parentID: options.parentID || "",
        previousID: options.previousID || "",
    });
};

const updateBlock = async (scribli, id, markdown) => {
    return scribli.api("/api/block/updateBlock", {
        data: markdown,
        dataType: "markdown",
        id,
    });
};

const openDoc = async (scribli, id, marker) => {
    await scribli.page.evaluate((id) => window.openFileByURL(`scribli://blocks/${id}?focus=1`), id);
    await scribli.page.waitForFunction((marker) => {
        const active = document.querySelector(".layout__wnd--active .protyle-wysiwyg");
        return Boolean(active && ((active.textContent || "").includes(marker) || document.title.includes(marker)));
    }, marker, {timeout: actionTimeout});
};

const getCanvas = async (scribli, id) => {
    const data = await scribli.api("/api/canvas/call", {action: "get", id});
    return data.structuredContent.canvas;
};

const getBlockKramdown = async (scribli, id) => {
    return scribli.api("/api/block/getBlockKramdown", {id, mode: "md"});
};

const createAttributeView = async (scribli, id, blockID) => {
    const data = await scribli.api("/api/av/renderAttributeView", {id, blockID, createIfNotExist: true, page: 1, pageSize: 10});
    expect(data.id || data.av?.id, `expected database ${id} to render`).toBeTruthy();
    return data;
};

const checkBlockExists = async (scribli, id) => {
    return scribli.api("/api/block/checkBlockExist", {id});
};

const removeDocByID = async (scribli, id) => {
    return scribli.api("/api/filetree/removeDocByID", {id});
};

module.exports = {appRoot, checkBlockExists, closeSharedSession, createAttributeView, createDoc, getBlockKramdown, getCanvas, insertBlock, launchScribli, newNodeID, openDoc, removeDocByID, repoRoot, updateBlock};
