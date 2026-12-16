const fs = require("node:fs");
const {execFileSync} = require("node:child_process");
const path = require("node:path");
const {test, expect} = require("./helpers/playwright");
const {launchScribli, createDoc, openDoc, getBlockKramdown, updateBlock} = require("./helpers/scribli");

const workspace = async (page, id) => {
    await page.locator("#barWorkspace").click();
    await page.locator(`.b3-menu__item[data-id="${id}"]:visible`).click();
};

const menuAction = (page, id) => page.locator(`#commonMenu .b3-menu__item[data-id="${id}"]:visible`);

const dragParagraph = async (page, source, target, mode = "move", edge = "bottom") => {
    await source.hover({position: {x: 50, y: 14}});
    await source.hover({position: {x: 62, y: 15}});
    const id = await source.getAttribute("data-node-id");
    const handle = page.locator(`.protyle-gutters [data-node-id="${id}"] [draggable="true"]:visible`).first();
    await handle.hover({timeout: 4000});
    const rect = await target.boundingBox();
    const x = rect.x + (edge === "right" ? rect.width - 8 : edge === "bottom--sibling" ? 16 : rect.width / 2);
    const y = rect.y + (edge === "right" ? rect.height / 2 : rect.height - 3);
    if (mode === "copy") await page.keyboard.down("Control");
    await page.mouse.down();
    try {
        await page.mouse.move(x - 5, y - 4, {steps: 15});
        await page.mouse.move(x - 2, y);
        await page.mouse.move(x, y);
        await expect(target).toHaveClass(new RegExp(`dragover__${edge}`), {timeout: 3000});
        if (mode === "cancel") await page.keyboard.press("Escape");
    } finally {
        await page.mouse.up();
        if (mode === "copy") await page.keyboard.up("Control");
    }
    await expect(page.locator('.drag-tip, .protyle-wysiwyg [class*="dragover__"]')).toHaveCount(0);
};

const detachDocument = async (page, action) => {
    const [child] = await Promise.all([
        page.context().waitForEvent("page", {timeout: 10000}),
        menuAction(page, action).click(),
    ]);
    await child.waitForURL(/window\.html/);
    await expect(child.locator(".protyle-wysiwyg:visible")).toBeVisible();
    return child;
};

test("Rejected structural edits pause history and close, retry moves and inserts, and reload canceled deletions", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Structure retry", "Rowan\n\nAsh\n\nElm");
        await openDoc(app, id, "Structure retry");
        const pane = page.locator(".layout__wnd--active .protyle:visible").filter({hasText: "Rowan"});
        const blocks = pane.locator('.protyle-wysiwyg > [data-type="NodeParagraph"]');
        const stored = async () => (await api("/api/block/getChildBlocks", {id})).map(item => item.id);
        const visible = () => blocks.evaluateAll(items => items.map(item => item.dataset.nodeId));
        const original = await stored();
        const [a, b, c] = original;
        const panel = pane.locator(".protyle-save-error");
        const retry = panel.getByRole("button", {name: "Retry"});
        const reload = panel.getByRole("button", {name: "Reload saved note"});
        const attempts = [];
        let failures = 2;
        await page.route("**/api/transactions", route => {
            attempts.push(route.request().postDataJSON().transactions[0].doOperations);
            if (failures > 0) {
                failures--;
                return route.fulfill({json: {code: -1, msg: "Structure refused"}});
            }
            return route.continue();
        });
        await blocks.nth(1).click();
        await page.keyboard.press("Control+Shift+ArrowUp");
        await expect(retry).toBeVisible();
        expect(await visible()).toEqual([b, a, c]);
        expect(await stored()).toEqual(original);
        await page.keyboard.press("Control+z");
        await page.keyboard.press("Control+w");
        await expect(retry).toBeFocused();
        expect(attempts).toHaveLength(1);
        await retry.press("Enter");
        await expect.poll(() => attempts.length).toBe(2);
        await expect(retry).toBeEnabled();
        expect(await stored()).toEqual(original);
        await retry.press("Space");
        await expect(panel).toHaveCount(0);
        await expect.poll(stored).toEqual([b, a, c]);
        expect(attempts[2]).toEqual(attempts[0]);
        await blocks.first().click();
        await page.keyboard.press("Control+z");
        await expect.poll(visible).toEqual(original);
        await expect.poll(stored).toEqual(original);
        failures = 1;
        await blocks.last().click();
        await page.keyboard.press("End");
        await page.keyboard.press("Enter");
        await expect(retry).toBeVisible();
        const inserted = await visible();
        expect(inserted).toHaveLength(4);
        expect(await stored()).toEqual(original);
        await retry.click();
        await expect.poll(stored).toEqual(inserted);
        await expect(panel).toHaveCount(0);
        failures = 1;
        await blocks.nth(1).hover();
        await pane.locator(`.protyle-gutters [data-node-id="${b}"]:visible`).first().click({timeout: 4000});
        await menuAction(page, "delete").click({timeout: 4000});
        await expect(reload).toBeVisible();
        expect(await visible()).not.toContain(b);
        expect(await stored()).toEqual(inserted);
        const count = attempts.length;
        await reload.click();
        const cancel = page.getByRole("button", {name: "Cancel", exact: true});
        await expect(cancel).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(reload).toBeFocused();
        await reload.click();
        await expect(cancel).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(page.getByRole("button", {name: "Confirm", exact: true})).toBeFocused();
        await page.keyboard.press("Enter");
        await expect.poll(visible).toEqual(inserted);
        await expect(panel).toHaveCount(0);
        expect(await stored()).toEqual(inserted);
        expect(attempts).toHaveLength(count);
        await expect(blocks.nth(1)).toContainText("Ash");
        // Lose the acknowledgement after Inkwell actually commits the move.
        let sent = 0;
        await page.route("**/api/transactions", async route => {
            sent++;
            await api("/api/transactions", route.request().postDataJSON());
            await route.fulfill({contentType: "text/plain", body: "Missing acknowledgement"});
        }, {times: 1});
        await blocks.nth(1).click();
        await page.keyboard.press("Control+Shift+ArrowUp");
        await expect(panel).toContainText("Could not confirm");
        await expect(retry).toHaveCount(0);
        const moved = [b, a, c, inserted[3]];
        await expect.poll(stored).toEqual(moved);
        await reload.click();
        await page.locator(".b3-dialog--open #confirmDialogConfirmBtn").click();
        await expect(panel).toHaveCount(0);
        await expect.poll(visible).toEqual(moved);
        expect(sent).toBe(1);
        expect(attempts).toHaveLength(count + 1); // The helper's real write goes through the same page route.
        let reject;
        const delayed = new Promise(resolve => { reject = resolve; });
        await page.route("**/api/transactions", async route => {
            await delayed;
            await route.fulfill({json: {code: -1, msg: "Delayed rejection"}});
        }, {times: 1});
        await blocks.nth(1).click();
        const writing = page.waitForRequest("**/api/transactions");
        await page.keyboard.press("Control+Shift+ArrowUp");
        await writing;
        await page.keyboard.press("Control+w");
        try {
            await expect(pane).toHaveAttribute("inert", "");
        } finally {
            reject();
        }
        await expect(retry).toBeVisible();
        await expect(pane).not.toHaveAttribute("inert", "");
        expect(await stored()).toEqual(moved);
        await retry.click();
        await expect.poll(stored).toEqual(inserted);
        await expect.poll(visible).toEqual(inserted);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Main Close waits for paragraph writes, coalesces requests and recovers from title and layout rejection", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Closing notes", "Bird sightings\n\nOriginal record");
        await openDoc(app, id, "Closing notes");
        await page.evaluate(() => {
            window.scribli.config.appearance.closeButtonBehavior = 1;
            window.trayRequests = 0;
            const ipc = window.require("electron").ipcRenderer;
            const send = ipc.send.bind(ipc);
            ipc.send = (channel, ...args) => {
                if (channel === "scribli-config-tray") {
                    window.trayRequests++;
                    return;
                }
                return send(channel, ...args);
            };
        });
        const tray = () => page.evaluate(() => window.trayRequests);
        const title = page.locator(".layout__wnd--active .protyle-title__input:visible");
        const close = page.locator("#closeWindow");
        const stored = async () => (await getBlockKramdown(app, id)).kramdown;
        await page.route("**/api/filetree/renameDoc", route => route.fulfill({json: {code: -1, msg: "Title refused"}}), {times: 1});
        await title.fill("Revised notes");
        await close.press("Enter");
        await expect(page.locator("#message")).toContainText("window is still open");
        await expect(title).toHaveText("Revised notes");
        expect((await api("/api/block/getDocInfo", {id})).ial.title).toBe("Closing notes");
        expect(await tray()).toBe(0);
        let writes = 0;
        await page.route("**/api/transactions", async route => {
            writes++;
            await gate;
            await route.continue();
        });
        let layouts = 0;
        await page.route("**/api/system/setUILayout", route => {
            if (!route.request().postDataJSON().errorExit || ++layouts > 1) return route.continue();
            return route.fulfill({json: {code: -1, msg: "Layout refused"}});
        });
        await page.getByText("Bird sightings", {exact: true}).click();
        await page.keyboard.press("End");
        await page.keyboard.type(" verified");
        await close.click();
        await expect.poll(() => writes).toBeGreaterThan(0);
        await page.evaluate(() => window.require("electron").ipcRenderer.emit("scribli-save-close", {}, false));
        await expect(page.locator("body")).toHaveAttribute("inert", "");
        expect(layouts).toBe(0);
        expect(await tray()).toBe(0);
        release();
        await expect(page.locator("#message")).toContainText("Layout refused");
        await expect(page.locator("body")).not.toHaveAttribute("inert", "");
        expect(await tray()).toBe(0);
        expect(await stored()).toContain("Bird sightings verified");
        expect((await api("/api/block/getDocInfo", {id})).ial.title).toBe("Revised notes");
        await close.press("Space");
        await expect.poll(tray).toBe(1);
        expect(layouts).toBe(2);
        await expect(page.locator("body")).not.toHaveAttribute("inert", "");
    } finally {
        release();
        await app.close({preserveArtifacts: true});
    }
});

test("Detached fullscreen leaves window controls and More reachable at minimum size", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Detached view", "Open water\n\nSecond line");
        await openDoc(app, id, "Detached view");
        await page.locator('[data-type="tab-header"]:visible').filter({hasText: "Detached view"}).click({button: "right"});
        const child = await detachDocument(page, "tabToWindow");
        const line = child.getByText("Open water", {exact: true});
        const pane = child.locator(".protyle:visible").filter({hasText: "Open water"});
        const more = pane.locator('.protyle-breadcrumb [data-type="more"]');
        const bounds = () => pane.evaluate(el => [el.clientWidth, el.clientHeight, el.classList.contains("fullscreen")]);
        await expect(line).toBeVisible();
        await child.setViewportSize({width: 493, height: 376});
        const before = await bounds();
        await line.click();
        await child.keyboard.press("Alt+y");
        await expect.poll(bounds).toEqual([493, 376, true]);
        const controls = child.locator(".toolbar__window");
        const pin = controls.getByRole("button", {name: "Keep window on top"});
        await expect(pin).toHaveAttribute("aria-pressed", "false");
        const check = async () => {
            await expect.poll(async () => {
                const rect = await more.boundingBox();
                return rect.x + rect.width <= (await controls.boundingBox()).x;
            }).toBe(true);
            await expect(controls.getByRole("button")).toHaveCount(4);
            for (const button of await controls.getByRole("button").all()) await button.click({trial: true, timeout: 3000});
            await more.click({timeout: 3000});
            await expect(menuAction(child, "fullscreen")).toContainText("Exit Full Screen");
            await child.keyboard.press("Escape");
            await expect(child.locator("#commonMenu")).toBeHidden();
            await expect(pane).toHaveClass(/fullscreen/);
        };
        await check();
        await child.screenshot({path: path.join(app.artifactDir, "detached-minimum.png"), animations: "disabled"});
        await pin.press("Space");
        await expect(pin).toHaveAttribute("aria-pressed", "true");
        const pinned = p => p.evaluate(() => window.require("@electron/remote").getCurrentWindow().isAlwaysOnTop());
        expect(await pinned(child)).toBe(true);
        expect(await pinned(page)).toBe(false);
        await pin.press("Enter");
        await expect(pin).toHaveAttribute("aria-pressed", "false");
        expect(await pinned(child)).toBe(false);
        await child.setViewportSize({width: 960, height: 640});
        await expect.poll(bounds).toEqual([960, 640, true]);
        await check();
        await child.setViewportSize({width: 493, height: 376});
        await line.click();
        await child.keyboard.press("Escape");
        await expect.poll(bounds).toEqual(before);
        await expect(child.locator('[data-type="tab-header"]:visible')).toContainText("Detached view");
        await child.screenshot({path: path.join(app.artifactDir, "detached-restored.png"), animations: "disabled"});
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Window buttons send isolated commands and transfer keyboard focus between Maximize and Restore", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await page.evaluate(() => {
            // Keep the background test window hidden: emulate only native size events.
            const ipc = window.require("electron").ipcRenderer;
            const send = ipc.send.bind(ipc);
            window.windowActions = [];
            ipc.send = (channel, ...args) => {
                if (channel !== "scribli-cmd" || !["minimize", "maximize", "restore"].includes(args[0])) return send(channel, ...args);
                window.windowActions.push(args[0]);
                if (args[0] !== "minimize") ipc.emit("scribli-event", {}, args[0] === "maximize" ? "maximize" : "unmaximize");
            };
            ipc.emit("scribli-event", {}, "unmaximize");
        });
        const controls = page.locator("#windowControls");
        const min = controls.getByRole("button", {name: "Minimize window"});
        const max = controls.getByRole("button", {name: "Maximize window"});
        const restore = controls.getByRole("button", {name: "Restore"});
        await min.press("Enter");
        await page.keyboard.press("Tab");
        await expect(max).toBeFocused();
        await page.keyboard.press("Space");
        await expect(restore).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(max).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(controls.getByRole("button", {name: "Close"})).toBeFocused();
        expect(await page.evaluate(() => window.windowActions)).toEqual(["minimize", "maximize", "restore"]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Detached startup retries failed content and metadata without opening an editable blank note", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Window recovery", "Marsh paths\n\nOriginal end");
        await openDoc(app, id, "Window recovery");
        const tab = page.locator('[data-type="tab-header"]:visible').filter({hasText: "Window recovery"});
        const ids = async () => (await api("/api/block/getChildBlocks", {id})).map(row => row.id);
        const before = await ids();
        const failures = [];
        await page.context().route(/\/api\/(filetree\/getDoc|block\/getDocInfo)$/, route => {
            const req = route.request();
            const name = req.url().split("/").pop();
            if (req.frame().page() === page || req.postDataJSON().id !== id || failures.includes(name)) return route.continue();
            failures.push(name);
            if (name === "getDoc") return route.abort();
            return route.fulfill({json: {code: -1, msg: "Details unavailable"}});
        });
        await tab.click({button: "right"});
        const child = await detachDocument(page, "tabToWindow");
        const alert = child.locator('.wysiwygLoading[role="alert"]');
        for (const name of ["getDoc", "getDocInfo"]) {
            await expect(alert).toContainText("Could not load the document");
            await expect.poll(() => failures.at(-1)).toBe(name);
            await expect(child.locator(".protyle-wysiwyg:visible")).toHaveAttribute("inert", "");
            await expect(child.locator(".protyle-title:visible")).toHaveAttribute("inert", "");
            await alert.getByRole("button", {name: "Retry"}).press("Enter");
        }
        await expect(child.locator(".protyle-title__input:visible")).toHaveText("Window recovery");
        await expect(child.locator(".protyle-wysiwyg:visible")).toContainText("Original end");
        await expect(alert).toHaveCount(0);
        expect(await ids()).toEqual(before);
        await child.getByText("Marsh paths", {exact: true}).click();
        await child.keyboard.press("End");
        await child.keyboard.type(" recovered");
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toContain("Marsh paths recovered");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Detached Close All keeps failed paragraphs after a sibling saves and closes after correction", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Field window", "Reed beds\n\nLake edge");
        await openDoc(app, id, "Field window");
        const selector = '[data-type="tab-header"]:visible';
        await page.locator(selector).filter({hasText: "Field window"}).click({button: "right"});
        const child = await detachDocument(page, "tabToWindow");
        const tabs = child.locator(selector);
        const action = async name => {
            await tabs.last().click({button: "right"});
            if (["splitLR", "unsplitAll"].includes(name)) await menuAction(child, "split").hover();
            await menuAction(child, name).click();
        };
        await expect(child.locator(".protyle-wysiwyg:visible")).toContainText("Reed beds");
        await action("splitLR");
        await expect(tabs).toHaveCount(2);
        await action("unsplitAll");
        await expect(child.locator(".protyle-wysiwyg:visible")).toHaveCount(1);
        const body = child.locator(".protyle-wysiwyg:visible");
        const save = async (label, addition) => {
            await body.getByText(label, {exact: true}).click();
            await child.keyboard.press("End");
            await child.keyboard.type(addition);
        };
        const stored = async () => (await getBlockKramdown(app, id)).kramdown;
        await child.route("**/api/transactions", route => route.fulfill({json: {code: -1, msg: "Paragraph refused"}}), {times: 1});
        await save("Reed beds", " surveyed");
        await expect(child.locator("#message")).toContainText("Paragraph refused");
        await save("Lake edge", " mapped");
        await expect.poll(stored).toContain("Lake edge mapped");
        expect(await stored()).not.toContain("Reed beds surveyed");
        const draftTab = child.locator('[data-type="tab-header"].item--focus');
        const draftID = await draftTab.getAttribute("data-id");
        await child.locator('[data-type="tab-header"]:not(.item--focus)').click();
        await expect(draftTab).not.toHaveAttribute("data-id", draftID);
        await action("closeAll");
        await expect(child.locator("#message")).toContainText("A block was not saved");
        await expect(tabs).toHaveCount(2);
        await expect(draftTab).toHaveAttribute("data-id", draftID);
        await expect(body.locator(".protyle-wysiwyg--hl")).toContainText("Reed beds surveyed");
        await save("Reed beds surveyed", " today");
        await expect.poll(stored).toContain("Reed beds surveyed today");
        await action("closeAll").catch(error => { if (!child.isClosed()) throw error; });
        await expect.poll(() => child.isClosed()).toBe(true);
        expect(await stored()).toContain("Lake edge mapped");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Global read-only keeps temporary unlock local across detached document windows", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Twin windows", "Wetland counts\n\nOther station");
        await openDoc(app, id, "Twin windows");
        const body = p => p.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const lock = p => p.locator('.layout__wnd--active .protyle-breadcrumb:visible [data-type="readonly"]');
        const attrs = () => api("/api/attr/getBlockAttrs", {id});
        await lock(page).click();
        await expect(body(page)).toHaveAttribute("data-readonly", "true");
        await page.locator('.layout__wnd--active .protyle-breadcrumb:visible [data-type="doc"]').click();
        const child = await detachDocument(page, "openByNewWindow");
        await expect(body(child)).toContainText("Wetland counts");
        await expect(body(child)).toHaveAttribute("contenteditable", "false");
        await page.keyboard.press("Control+Shift+g");
        for (const p of [child, page]) await expect(lock(p)).toHaveAttribute("aria-label", "Temporarily unlock");
        await api("/api/attr/setBlockAttrs", {id, attrs: {"custom-sy-readonly": "false"}});
        for (const p of [child, page]) {
            await expect(body(p)).toHaveAttribute("custom-sy-readonly", "false");
            await expect(body(p)).toHaveAttribute("contenteditable", "false");
        }
        await lock(child).press("Enter");
        await expect(lock(child)).toHaveAttribute("aria-label", "Cancel temporary unlock");
        await expect(body(page)).toHaveAttribute("contenteditable", "false");
        await body(child).getByText("Wetland counts", {exact: true}).click();
        await child.keyboard.press("End");
        await child.keyboard.type(" reviewed");
        await expect(body(page)).toContainText("Wetland counts reviewed");
        await expect(body(page)).toHaveAttribute("contenteditable", "false");
        await lock(child).click();
        await expect(body(child)).toHaveAttribute("contenteditable", "false");
        expect((await attrs())["custom-sy-readonly"]).toBe("false");
        await page.keyboard.press("Control+Shift+g");
        for (const p of [child, page]) await expect(body(p)).toHaveAttribute("contenteditable", "true");
        await child.locator("#closeWindow").click().catch(error => {
            if (!child.isClosed()) throw error;
        });
        await expect.poll(() => child.isClosed()).toBe(true);
        await expect(body(page)).toContainText("Other station");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Detached tab close waits for body writes and keeps a failed rename available for retry", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Window survey", "Heron records\n\nLast sample");
        await openDoc(app, id, "Window survey");
        const tab = page.locator('[data-type="tab-header"]:visible').filter({hasText: "Window survey"});
        await tab.click({button: "right"});
        const child = await detachDocument(page, "tabToWindow");
        await expect(tab).toHaveCount(0);
        const title = child.locator(".protyle-title__input:visible");
        const close = child.locator("#closeWindow");
        await expect(title).toHaveText("Window survey");
        await child.route("**/api/filetree/renameDoc", route => route.fulfill({json: {code: -1, msg: "Rename refused"}}), {times: 1});
        await title.fill("Window revised");
        await close.click();
        await expect(child.locator("#message")).toContainText("window is still open");
        await expect(title).toHaveText("Window revised");
        expect((await api("/api/block/getDocInfo", {id})).ial.title).toBe("Window survey");
        let pending = false;
        await child.route("**/api/transactions", async route => {
            pending = true;
            await gate;
            await route.continue();
        }, {times: 1});
        await child.getByText("Heron records", {exact: true}).click();
        await child.keyboard.press("End");
        await child.keyboard.type(" revised");
        await expect(title).toHaveText("Window revised");
        await child.keyboard.press("Control+w");
        await expect.poll(() => pending).toBe(true);
        expect(child.isClosed()).toBe(false);
        await expect(child.locator("body")).toHaveAttribute("inert", "");
        release();
        await expect.poll(() => child.isClosed()).toBe(true);
        await openDoc(app, id, "Window revised");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        await expect(editor).toContainText("Heron records revised");
        await expect(editor).toContainText("Last sample");
        expect((await getBlockKramdown(app, id)).kramdown).toContain("Heron records revised");
    } finally {
        release();
        await app.close({preserveArtifacts: true});
    }
});

const documentOption = async (page, group, option) => {
    await page.locator('.layout__wnd--active .protyle-breadcrumb:visible [data-type="more"]').click();
    const item = menuAction(page, group);
    await item.hover();
    await item.locator(`.b3-menu__item[data-id="${option}"]:visible`).click();
};

test("Document width and read-only overrides survive rejected saves and reopening", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        await page.setViewportSize({width: 1600, height: 900});
        const id = await createDoc(app, "River width", "Measurements\n\nSecond station");
        await openDoc(app, id, "River width");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const title = page.locator(".layout__wnd--active .protyle-title__input:visible");
        const width = async () => (await editor.locator(":scope > [data-node-id]").first().boundingBox()).width;
        const attrs = () => api("/api/attr/getBlockAttrs", {id});
        const option = (group, value) => documentOption(page, group, value);
        const reject = () => page.route("**/api/attr/setBlockAttrs", route => route.fulfill({
            json: {code: -1, msg: "Preference refused", data: null},
        }), {times: 1});
        await option("fullWidth", "disable");
        await expect(editor).toHaveAttribute("custom-sy-fullwidth", "false");
        await expect.poll(width).toBeLessThanOrEqual(760);
        const narrow = await width();
        await reject();
        await option("fullWidth", "enable");
        await expect(page.locator("#message")).toContainText("Changes not saved");
        expect((await attrs())["custom-sy-fullwidth"]).toBe("false");
        await expect.poll(width).toBe(narrow);
        await option("fullWidth", "enable");
        await expect.poll(width).toBeGreaterThan(narrow + 100);
        await expect.poll(async () => (await attrs())["custom-sy-fullwidth"]).toBe("true");
        await page.route("**/api/filetree/renameDoc", route => route.fulfill({
            json: {code: -1, msg: "Title refused", data: null},
        }), {times: 1});
        await title.fill("River revised");
        await option("editReadonly", "enable");
        await expect(page.locator("#message")).toContainText("Editing remains unlocked");
        await expect(title).toHaveText("River revised");
        await expect(editor).toHaveAttribute("contenteditable", "true");
        expect((await attrs())["custom-sy-readonly"]).not.toBe("true");
        await option("editReadonly", "enable");
        await expect(editor).toHaveAttribute("data-readonly", "true");
        await expect(title).toHaveAttribute("contenteditable", "false");
        const tab = page.locator('[data-type="tab-header"]:visible').filter({hasText: "River revised"});
        await tab.click({button: "right"});
        await menuAction(page, "close").click();
        await expect(tab).toHaveCount(0);
        await openDoc(app, id, "River revised");
        await expect(editor).toHaveAttribute("data-readonly", "true");
        await expect.poll(width).toBeGreaterThan(narrow + 100);
        await reject();
        await option("editReadonly", "disable");
        await expect(page.locator("#message")).toContainText("Preference refused");
        expect((await attrs())["custom-sy-readonly"]).toBe("true");
        await expect(editor).toHaveAttribute("contenteditable", "false");
        await option("editReadonly", "disable");
        await expect(editor).toHaveAttribute("contenteditable", "true");
        await option("fullWidth", "default");
        await expect.poll(async () => (await attrs())["custom-sy-fullwidth"] || "").toBe("");
        await expect(editor).toContainText("Second station");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Document fullscreen respects menu Escape and restores editor dimensions after shortcut and menu exits", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Open sky", "Under the clouds\n\nAbove the lake");
        await openDoc(app, id, "Open sky");
        const pane = page.locator(".layout__wnd--active .protyle:visible").filter({hasText: "Above the lake"});
        const body = pane.locator(".protyle-wysiwyg");
        const line = body.getByText("Under the clouds", {exact: true});
        const more = pane.locator('.protyle-breadcrumb [data-type="more"]');
        const state = () => pane.evaluate(el => [el.classList.contains("fullscreen"), el.clientWidth, el.clientHeight,
            document.querySelector("#drag").classList.contains("fn__hidden"), window.scribli.editorIsFullscreen || false]);
        const before = await state();
        const full = await page.evaluate(() => [true, innerWidth, innerHeight, true, true]);
        await more.click();
        await menuAction(page, "fullscreen").click();
        await expect.poll(state).toEqual(full);
        await more.click();
        await expect(menuAction(page, "fullscreen")).toContainText("Exit Full Screen");
        await page.keyboard.press("Escape");
        await expect(page.locator("#commonMenu")).toBeHidden();
        expect(await state()).toEqual(full);
        await line.click();
        await page.keyboard.press("Escape");
        await expect.poll(state).toEqual(before);
        await line.click();
        await page.keyboard.press("Alt+y");
        await expect.poll(state).toEqual(full);
        await more.click();
        await menuAction(page, "fullscreen").click();
        await expect.poll(state).toEqual(before);
        await line.click();
        await page.keyboard.press("End");
        await page.keyboard.type(" again");
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toContain("Under the clouds again");
        await page.keyboard.press("Alt+y");
        await expect.poll(state).toEqual(full);
        await page.keyboard.press("Control+w");
        await expect(pane).toHaveCount(0);
        const tabs = page.locator('[data-type="tab-header"]:visible');
        await expect(tabs).toHaveCount(1);
        await expect(page.locator(".protyle.fullscreen:visible")).toHaveCount(1);
        await page.keyboard.press("Control+w");
        await expect(page.locator(".protyle.fullscreen")).toHaveCount(0);
        await expect(page.locator("#drag")).not.toHaveClass(/fn__hidden/);
        expect(await page.evaluate(() => !!window.scribli.editorIsFullscreen)).toBe(false);
        await openDoc(app, id, "Open sky");
        await expect.poll(state).toEqual(before);
        await expect(body).toContainText("Under the clouds again");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Notebook icons retain date, color and custom text through retry and reopening", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const root = page.locator(`.sy__file ul[data-url="${notebook}"] [data-type="navigation-root"]`);
        const icon = root.locator(".b3-list-item__icon");
        const dialog = page.locator('[data-key="dialog-emojis"]:not([inert])');
        const saved = async () => (await api("/api/notebook/getNotebookConf", {notebook})).conf.icon;
        const initial = await saved();
        const color = dialog.getByRole("textbox", {name: "Color", exact: true});
        const custom = dialog.getByRole("textbox", {name: "Custom", exact: true});
        const date = dialog.locator('input[type="date"]');
        const calendar = dialog.getByRole("button", {name: "Dynamic icon 6", exact: true});
        const textIcon = dialog.getByRole("button", {name: "Dynamic icon Custom"});
        const writes = [];
        page.on("request", req => {
            if (req.url().endsWith("/api/notebook/setNotebookIcon")) writes.push(req.postDataJSON().icon);
        });
        await icon.click();
        await dialog.locator('.emojis__tabheader [data-type="tab-dynamic"]').press("Enter", {timeout: 4000});
        await color.fill("#zzzzzz");
        await calendar.press("Space");
        await expect(color).toBeFocused();
        await expect(dialog.getByRole("alert")).toContainText("hex color");
        const blue = dialog.getByRole("button", {name: "Color #3575f0"});
        await blue.press("Space");
        await expect(blue).toHaveAttribute("aria-pressed", "true");
        await expect(color).toHaveValue("#3575f0");
        await date.fill("2032-02-29");
        await dialog.getByRole("combobox", {name: "Weekday"}).selectOption("3");
        await expect.poll(() => calendar.evaluate(el => el.complete && el.naturalWidth > 0)).toBe(true);
        expect(writes).toHaveLength(0);
        await page.route("**/api/notebook/setNotebookIcon", route => route.fulfill({json: {code: -1}}), {times: 1});
        await calendar.press("Enter");
        await expect(dialog.getByRole("alert")).toContainText("Could not save");
        expect(await saved()).toBe(initial);
        await calendar.click();
        await expect(dialog).toHaveCount(0);
        const fixed = await saved();
        expect(fixed).toContain("type=6");
        expect(fixed).toContain("date=2032-02-29");
        expect(fixed).toContain("weekdayType=3");
        expect(fixed).toContain("color=%233575f0");
        await expect(icon.locator("img")).toHaveAttribute("src", fixed);
        await page.setViewportSize({width: 480, height: 560});
        await icon.click();
        await expect(color).toHaveValue("#3575f0");
        await expect(date).toHaveValue("2032-02-29");
        await expect(dialog.getByRole("combobox", {name: "Weekday"})).toHaveValue("3");
        await dialog.locator('[data-action="clearDate"]').press("Enter");
        await expect(date).toHaveValue("");
        await expect(calendar).toHaveAttribute("src", /date=&/);
        await calendar.press("Escape");
        expect(await saved()).toBe(fixed);
        await icon.click();
        await custom.fill("");
        await textIcon.press("Enter");
        await expect(custom).toBeFocused();
        await custom.fill("A & B+");
        await expect.poll(() => textIcon.evaluate(el => el.complete && el.naturalWidth > 0)).toBe(true);
        await page.screenshot({path: path.join(app.artifactDir, "compact-dynamic.png"), animations: "disabled"});
        await textIcon.press("Space");
        await expect(dialog).toHaveCount(0);
        expect(new URLSearchParams((await saved()).split("?")[1]).get("content")).toBe("A & B+");
        await icon.click();
        await expect(custom).toHaveValue("A & B+");
        await dialog.locator('[data-action="remove"]').press("Space");
        await expect(dialog).toHaveCount(0);
        expect(await saved()).toBe("");
        expect(writes).toHaveLength(4);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Document icon picker defers creation, retries rejected changes and suppresses duplicate saves", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Icon checks", "No placeholder");
        await openDoc(app, id, "Icon checks");
        const header = page.locator(".layout__wnd--active .protyle-background:visible").first();
        const add = header.locator('[data-type="icon"]');
        const icon = header.locator('[data-type="open-emoji"]');
        const dialog = page.locator('[data-key="dialog-emojis"]:not([inert])');
        const search = dialog.locator(".b3-form__icon-input");
        const remove = dialog.locator('[data-action="remove"]');
        const saved = async () => (await api("/api/attr/getBlockAttrs", {id})).icon || "";
        const attrs = "**/api/attr/setBlockAttrs";
        const reject = () => page.route(attrs, route => route.fulfill({json: {code: -1}}), {times: 1});
        let writes = 0;
        page.on("request", req => {
            if (req.url().endsWith("/api/attr/setBlockAttrs") && "icon" in req.postDataJSON().attrs) writes++;
        });
        await add.press("Enter");
        await search.press("Escape");
        await expect(dialog).toHaveCount(0);
        expect(writes).toBe(0);
        await expect(add).toBeVisible();
        await add.click();
        await search.fill("whale");
        const current = dialog.locator(".emojis__item--current");
        const unicode = await current.getAttribute("data-unicode", {timeout: 4000});
        await reject();
        await search.press("Enter");
        await expect(dialog.getByRole("alert")).toContainText("Could not save");
        await expect(search).toHaveValue("whale");
        expect(await saved()).toBe("");
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route(attrs, async route => {
            await gate;
            await route.continue();
        }, {times: 1});
        const pending = page.waitForRequest(attrs);
        await search.press("Enter");
        await pending;
        await search.press("Enter");
        await search.press("Escape");
        await expect(search).toBeVisible();
        await expect(dialog.locator(".emojis")).toHaveAttribute("aria-busy", "true");
        release();
        await expect(dialog).toHaveCount(0);
        await expect(icon).toBeVisible();
        expect(await saved()).toBe(unicode);
        expect(writes).toBe(2);
        await page.setViewportSize({width: 480, height: 560});
        await icon.press("Space");
        await reject();
        await remove.press("Enter");
        await expect(dialog.getByRole("alert")).toContainText("Could not save");
        expect(await saved()).toBe(unicode);
        await remove.click();
        await expect(dialog).toHaveCount(0);
        await expect(add).toBeVisible();
        expect(await saved()).toBe("");
        expect(writes).toBe(4);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Document tags ignore delayed searches, retry rejected saves and preserve chip order on cancellation", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Header tags", "Keep these notes");
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await openDoc(app, id, "Header tags");
        const header = page.locator(".layout__wnd--active .protyle-background:visible").first();
        const add = header.locator('[data-type="tag"]:visible');
        const chips = header.locator(".b3-chip");
        const menu = page.locator('#commonMenu[data-name="doc-tags"]');
        const input = menu.getByRole("combobox", {name: "Add Tag"});
        const saved = async () => (await api("/api/attr/getBlockAttrs", {id})).tags || "";
        const reject = () => page.route("**/api/attr/setBlockAttrs", route => route.fulfill({json: {code: -1}}), {times: 1});
        let writes = 0;
        page.on("request", req => {
            if (req.url().endsWith("/api/attr/setBlockAttrs") && "tags" in req.postDataJSON().attrs) writes++;
        });
        await add.press("Enter");
        await expect(input).toBeFocused();
        const search = "**/api/search/searchTag";
        await expect(menu.getByRole("status")).not.toContainText("Loading");
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route(search, async route => {
            await gate;
            await route.continue();
        }, {times: 1});
        const waiting = page.waitForRequest(search);
        await input.fill("Cliff");
        await waiting;
        await input.press("Enter");
        await input.fill("Harbor");
        const option = name => menu.locator(`[data-tag="${name}"]`);
        await expect(option("Harbor")).toBeVisible();
        const late = page.waitForResponse(search);
        release();
        await late;
        await expect(option("Harbor")).toBeVisible();
        expect(writes).toBe(0);
        await reject();
        await input.press("Enter");
        await expect(menu.getByRole("status")).toContainText("Could not save");
        await expect(input).toHaveValue("Harbor");
        await expect(chips).toHaveCount(0);
        expect(await saved()).toBe("");
        await input.press("Enter");
        await expect(chips).toHaveText(["Harbor"]);
        await expect(input).toHaveValue("");
        await page.route(search, route => route.fulfill({json: {code: -1}}), {times: 1});
        await input.fill("Reef");
        await expect(menu.getByRole("status")).toContainText("Could not load");
        await input.press("ArrowDown");
        await option("Reef").click();
        await expect(chips).toHaveText(["Harbor", "Reef"]);
        await input.press("Escape");
        await expect(add).toBeFocused();
        await chips.first().press("Alt+ArrowRight");
        await expect(chips).toHaveText(["Reef", "Harbor"]);
        await expect(chips.last()).toBeFocused();
        await expect.poll(saved).toBe("Reef,Harbor");
        const count = writes;
        const drag = async cancel => {
            const start = await chips.first().boundingBox();
            const end = await chips.last().boundingBox();
            await page.mouse.move(start.x + 8, start.y + start.height / 2);
            await page.mouse.down();
            await page.mouse.move(end.x + end.width * 0.75, end.y + end.height / 2, {steps: 6});
            await expect(page.locator(".b3-chip--dragclone")).toHaveCount(1);
            if (cancel) await page.keyboard.press("Escape");
            await page.mouse.up();
            await expect(page.locator(".b3-chip--dragclone")).toHaveCount(0);
        };
        await drag(true);
        await expect(chips).toHaveText(["Reef", "Harbor"]);
        expect(writes).toBe(count);
        await drag(false);
        await expect.poll(saved).toBe("Harbor,Reef");
        await expect(chips).toHaveText(["Harbor", "Reef"]);
        await reject();
        await chips.first().locator('[data-type="remove-tag"]').click();
        await expect(page.getByText(/Could not save document tags/).first()).toBeVisible();
        await expect(chips).toHaveCount(2);
        expect(await saved()).toBe("Harbor,Reef");
        await chips.first().press("Delete");
        await expect(chips).toHaveText(["Reef"]);
        await expect(chips.first()).toBeFocused();
        await page.setViewportSize({width: 480, height: 560});
        await add.press("Space");
        await input.fill("Reef");
        await expect(option("Reef")).toHaveAttribute("aria-selected", "true");
        await option("Reef").click();
        await expect.poll(saved).toBe("");
        await expect(chips).toHaveCount(0);
        await input.press("Escape");
        await expect(add).toBeFocused();
        expect(writes).toBe(count + 4);
        expect(errors).toEqual([]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Cover assets filter images, preserve the latest choice and recover from invalid uploads", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Local covers", "Field notes");
        await openDoc(app, id, "Local covers");
        const header = page.locator(".layout__wnd--active .protyle-background:visible").first();
        const image = header.locator(".protyle-background__img img");
        const input = header.locator('input[type="file"]');
        const saved = async () => (await api("/api/attr/getBlockAttrs", {id}))["title-img"] || "";
        const files = await page.evaluate(async () => {
            const data = new FormData();
            const canvas = document.createElement("canvas");
            canvas.height = 800;
            canvas.width = 400;
            data.append("file[]", await new Promise(resolve => canvas.toBlob(resolve)), "vertical.png");
            data.append("file[]", new Blob(["Not a cover"]), "vertical.txt");
            const res = await fetch("/upload", {method: "POST", body: data});
            return (await res.json()).data.succMap;
        });
        await header.locator('[data-type="random"]').press("Enter");
        await expect(image).toBeVisible();
        const initial = await saved();
        const file = path.join(__dirname, "../../src/assets/icon256.png");
        await page.route("**/upload", route => route.fulfill({json: {code: -1, data: null}}), {times: 1});
        await input.setInputFiles(file);
        await expect(page.getByText(/Could not save the cover/).first()).toBeVisible();
        expect(await saved()).toBe(initial);
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route("**/upload", async route => {
            await gate;
            await route.continue();
        }, {times: 1});
        const pending = page.waitForRequest("**/upload");
        await input.setInputFiles(file);
        await pending;
        await page.setViewportSize({width: 480, height: 560});
        await header.locator('[data-type="asset"]').press("Enter");
        const picker = page.locator('#commonMenu[data-name="background-asset"]');
        await picker.getByRole("combobox").fill("vertical");
        await expect(picker.getByRole("option")).toHaveCount(1);
        await expect(picker.getByRole("option")).toHaveAttribute("data-value", files["vertical.png"]);
        await picker.getByRole("option").click();
        await expect(picker).toHaveCount(0);
        await expect.poll(saved).toContain(files["vertical.png"]);
        const late = page.waitForResponse("**/upload");
        release();
        await late;
        await page.setViewportSize({width: 1050, height: 760});
        await expect.poll(() => image.evaluate(el => el.naturalHeight)).toBe(800);
        await header.locator('[data-type="position"]').press("Space");
        const box = await image.boundingBox();
        await page.mouse.move(box.x + box.width / 3, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 3, box.y + 15, {steps: 4});
        await page.mouse.up();
        await expect(image).not.toHaveCSS("object-position", "50% 50%");
        await header.locator('[data-type="cancel"]').click();
        await expect(image).toHaveCSS("object-position", "50% 50%");
        expect(await saved()).toContain(files["vertical.png"]);
        await input.setInputFiles(file);
        await expect.poll(saved).toContain("icon256");
        await expect.poll(() => image.evaluate(el => el.naturalHeight)).toBe(256);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Document covers retry rejected edits, reposition by keyboard, reopen and respect locks", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Cover checks", "Keep this text");
        await openDoc(app, id, "Cover checks");
        const header = page.locator(".layout__wnd--active .protyle-background:visible").first();
        const image = header.locator(".protyle-background__img img");
        const action = name => header.locator(`[data-type="${name}"]`).first();
        const saved = async () => (await api("/api/attr/getBlockAttrs", {id}))["title-img"] || "";
        const reject = () => page.route("**/api/attr/setBlockAttrs", route => route.fulfill({
            json: {code: -1, msg: "Cover save rejected"},
        }), {times: 1});
        let writes = 0;
        page.on("request", req => {
            if (req.url().endsWith("/api/attr/setBlockAttrs") && "title-img" in req.postDataJSON().attrs) writes++;
        });
        await reject();
        await action("random").press("Enter");
        await expect(page.getByText(/Cover save rejected/).first()).toBeVisible();
        await expect(image).toBeHidden();
        expect(await saved()).toBe("");
        await action("random").press("Space");
        await expect(image).toBeVisible();
        const initial = await saved();
        expect(initial).toBeTruthy();
        await action("show-random").press("Enter");
        const gallery = page.locator('[data-key="dialog-backgroundrandom"]:not([inert])');
        await gallery.locator(".b3-card").nth(initial.includes("#026873") ? 5 : 7).press("Enter");
        await expect(gallery).toHaveCount(0);
        await expect.poll(saved).not.toBe(initial);
        const builtIn = await saved();
        await action("link").press("Space");
        const dialog = page.locator('[data-key="dialog-backgroundlink"]:not([inert])');
        const field = dialog.getByRole("textbox", {name: "image URL"});
        await field.fill(" ");
        await field.press("Enter");
        await expect(dialog.getByRole("alert")).toContainText("Enter an image");
        await reject();
        const asset = "assets/cover.png";
        fs.copyFileSync(path.join(__dirname, "../../src/assets/icon256.png"), path.join(app.workspace, "data", asset));
        await field.fill(asset);
        await field.press("Enter");
        await expect(dialog.getByRole("alert")).toHaveText("Cover save rejected");
        await expect(field).toHaveValue(asset);
        expect(await saved()).toBe(builtIn);
        await dialog.getByRole("button", {name: "Retry"}).click();
        await expect(image).toHaveAttribute("src", asset);
        await expect.poll(() => image.evaluate(el => el.naturalWidth)).toBe(256);
        const before = writes;
        await action("position").press("Enter");
        await expect(action("confirm")).toBeFocused();
        await page.keyboard.press("Home");
        await page.keyboard.press("ArrowDown");
        await expect(image).toHaveCSS("object-position", "50% 1%");
        await page.keyboard.press("Escape");
        await expect(image).toHaveCSS("object-position", "50% 50%");
        expect(writes).toBe(before);
        await action("position").press("Enter");
        await page.keyboard.press("Shift+ArrowDown");
        await page.keyboard.press("Enter");
        await expect.poll(saved).toContain("60%");
        const tab = page.locator('[data-type="tab-header"]:visible').filter({hasText: "Cover checks"});
        await tab.click({button: "right"});
        await menuAction(page, "close").click();
        await expect(tab).toHaveCount(0);
        await openDoc(app, id, "Cover checks");
        await expect(image).toHaveCSS("object-position", "50% 60%");
        const lock = page.locator('.layout__wnd--active [data-type="readonly"]:visible');
        await expect(page.getByText(/Cover save rejected/)).toHaveCount(0);
        await action("position").press("Space");
        await page.keyboard.press("End");
        await lock.click();
        await expect(action("position")).toBeHidden();
        await expect(image).toHaveCSS("object-position", "50% 60%");
        let uploads = 0;
        page.on("request", req => { if (req.url().endsWith("/upload")) uploads++; });
        await header.evaluate(el => {
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(new File(["locked"], "locked.png", {type: "image/png"}));
            el.dispatchEvent(new DragEvent("drop", {dataTransfer, bubbles: true, cancelable: true}));
        });
        await lock.click();
        await expect(action("position")).toBeVisible();
        expect(uploads).toBe(0);
        await page.setViewportSize({width: 480, height: 560});
        await image.hover();
        for (const key of ["asset", "link", "position", "show-random", "remove"]) {
            await action(key).click({trial: true, timeout: 3000});
        }
        await page.screenshot({path: path.join(app.artifactDir, "compact-cover.png"), animations: "disabled"});
        await reject();
        await action("remove").click();
        await expect(header).not.toHaveAttribute("aria-busy", "true");
        await expect(image).toBeVisible();
        await action("remove").click();
        await expect(image).toBeHidden();
        expect(await saved()).toBe("");
        expect((await getBlockKramdown(app, id)).kramdown).toContain("Keep this text");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Breadcrumbs retry failed lookups and ignore late paths and superseded keyboard navigation", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Path audit", "# Harbor\n\nNorth pier\n\n# Marsh\n\nSouth bank\n\nFinal paragraph");
        const data = path.join(app.workspace, "data");
        const file = path.join(data, fs.readdirSync(data, {recursive: true}).find(name => path.basename(name) === `${id}.sy`));
        const before = fs.readFileSync(file);
        const blocks = (await api("/api/block/getChildBlocks", {id})).map(row => row.id);
        await openDoc(app, id, "Path audit");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const bar = page.locator(".layout__wnd--active .protyle-breadcrumb__bar:visible").first();
        const crumb = block => bar.locator(`[data-node-id="${block}"]`);
        const north = editor.getByText("North pier", {exact: true});
        const south = editor.getByText("South bank", {exact: true});
        const lookup = "**/api/block/getBlockBreadcrumb";
        const match = (url, block) => req => req.url().endsWith(url) && req.postDataJSON().id === block;
        await expect(crumb(id)).toHaveCount(1);
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        let delayed = false;
        await page.route(lookup, async route => {
            if (!delayed && route.request().postDataJSON().id === blocks[1]) {
                delayed = true;
                await gate;
            }
            await route.continue();
        });
        const pending = page.waitForRequest(match("/getBlockBreadcrumb", blocks[1]));
        await north.click();
        await pending;
        await expect(bar).toHaveAttribute("aria-busy", "true");
        await south.click();
        await expect(crumb(blocks[3])).toBeVisible();
        const late = page.waitForResponse(res => match("/getBlockBreadcrumb", blocks[1])(res.request()));
        release();
        await late;
        await expect(crumb(blocks[3])).toHaveAttribute("tabindex", "0");
        await expect(crumb(blocks[1])).toHaveCount(0);
        await page.route(lookup, route => route.fulfill({json: {code: -1, msg: "Path unavailable"}}), {times: 1});
        await north.click();
        await bar.getByRole("button", {name: /Retry/}).press("Enter", {timeout: 4000});
        await expect(crumb(blocks[1])).toBeVisible();
        await page.setViewportSize({width: 640, height: 560});
        await crumb(blocks[1]).press("Home");
        await expect(crumb(id)).toBeFocused();
        await page.keyboard.press("End");
        await expect(crumb(blocks[1])).toBeFocused();
        await page.keyboard.press("ArrowLeft");
        await expect(crumb(blocks[0])).toBeFocused();
        await page.keyboard.press("ArrowRight");
        await expect(crumb(blocks[1])).toBeFocused();
        let finish;
        const hold = new Promise(resolve => { finish = resolve; });
        const first = match("/getDoc", blocks[1]);
        await page.route("**/api/filetree/getDoc", async route => {
            if (first(route.request())) await hold;
            await route.continue();
        });
        const navigation = page.waitForRequest(first, {timeout: 5000});
        await page.keyboard.press("Enter");
        await navigation;
        await crumb(blocks[0]).press("Space");
        await expect(editor).not.toContainText("South bank");
        await expect(editor).toContainText("Harbor");
        const done = page.waitForResponse(res => first(res.request()));
        finish();
        const previous = await (await done).json();
        await expect(crumb(blocks[0])).toHaveAttribute("aria-current", "location");
        await expect(editor).toContainText("Harbor");
        await expect(north).toBeVisible();
        await page.getByRole("button", {name: /Exit focus/}).first().press("Enter");
        await expect(south).toBeVisible();
        expect(fs.readFileSync(file).equals(before)).toBe(true);
        await north.click();
        await expect(crumb(blocks[1])).toBeVisible();
        let resume;
        const editGate = new Promise(resolve => { resume = resolve; });
        let captured;
        const snapshot = new Promise(resolve => { captured = resolve; });
        await page.route("**/api/filetree/getDoc", async route => {
            if (!first(route.request())) return route.fallback();
            captured();
            await editGate;
            await route.fulfill({json: previous});
        });
        await crumb(blocks[1]).press("Enter");
        await snapshot;
        await south.click();
        await page.keyboard.press("End");
        await page.keyboard.type(" at dusk");
        const stale = page.waitForResponse(res => first(res.request()));
        resume();
        await (await stale).finished();
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toContain("South bank at dusk");
        await expect(editor).toContainText("South bank at dusk");
        await expect(editor).toContainText("Final paragraph");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Compact document header keeps actions reachable and exits only a focused block", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Compact controls", "Beginning\n\nSurvey sample\n\nEnding");
        const blocks = (await api("/api/block/getChildBlocks", {id})).map(row => row.id);
        await openDoc(app, id, "Compact controls");
        const header = page.locator(".layout__wnd--active .protyle-breadcrumb:visible");
        const title = page.locator(".layout__wnd--active .protyle-title__input:visible");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const exit = header.getByRole("button", {name: /Exit focus/});
        const reachable = () => header.evaluate(el => Array.from(el.querySelectorAll("button"))
            .filter(button => button.offsetWidth).filter(button => {
                const rect = button.getBoundingClientRect();
                return rect.right > el.getBoundingClientRect().right || rect.left < el.getBoundingClientRect().left ||
                    !button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
            }).map(button => button.dataset.type));
        await expect(exit).toHaveCount(0);
        const normal = await title.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
        await page.setViewportSize({width: 480, height: 650});
        await expect.poll(async () => (await title.boundingBox()).width).toBeGreaterThan(90);
        await expect.poll(async () => (await title.boundingBox()).height).toBeLessThan(65);
        await expect.poll(reachable).toEqual([]);
        await page.screenshot({path: path.join(app.artifactDir, "compact-document.png"), animations: "disabled"});
        const lock = header.locator('[data-type="readonly"]');
        await lock.press("Enter");
        await expect(editor).toHaveAttribute("data-readonly", "true");
        await lock.click();
        await expect(editor).toHaveAttribute("contenteditable", "true");
        await header.getByRole("button", {name: "Document menu"}).click();
        await expect(menuAction(page, "outline")).toBeVisible();
        await menuAction(page, "copy").hover();
        await expect(menuAction(page, "copy")).toHaveClass(/b3-menu__item--show/);
        await page.mouse.move(10, 10);
        await page.keyboard.press("Escape");
        await expect(menuAction(page, "copy")).not.toHaveClass(/b3-menu__item--show/);
        await page.keyboard.press("Escape");
        await expect(page.locator("#commonMenu")).toBeHidden();
        await openDoc(app, blocks[1], "Compact controls");
        await expect(exit).toBeVisible();
        await expect(editor).not.toContainText("Beginning");
        await page.screenshot({path: path.join(app.artifactDir, "compact-focus.png"), animations: "disabled"});
        await expect.poll(reachable).toEqual([]);
        await exit.press("Enter");
        await expect(editor).toContainText("Beginning");
        await expect(editor).toContainText("Ending");
        await expect(exit).toHaveCount(0);
        await page.setViewportSize({width: 1280, height: 800});
        await expect.poll(() => title.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBe(normal);
        expect((await api("/api/block/getChildBlocks", {id})).map(row => row.id)).toEqual(blocks);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Document menu retries failed details and cannot replace a newer menu", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Shore report", "Low water");
        await openDoc(app, id, "Shore report");
        const header = page.locator(".layout__wnd--active .protyle-breadcrumb:visible");
        const doc = header.getByRole("button", {name: "Document menu"});
        const status = menuAction(page, "documentDetails");
        await page.route("**/api/block/getDocInfo", route => route.fulfill({json: {code: -1, msg: "Details unavailable"}}), {times: 1});
        await doc.press("Enter");
        await expect(status).toContainText("Retry");
        await status.press("Enter");
        await expect(menuAction(page, "outline")).toBeVisible();
        await doc.click();
        await expect(page.locator("#commonMenu")).toBeHidden();
        let sent = false;
        const details = await app.api("/api/block/getDocInfo", {id});
        await page.route("**/api/block/getDocInfo", async route => {
            await gate;
            await route.fulfill({json: {code: 0, msg: "", data: details}});
            sent = true;
        }, {times: 1});
        await doc.click();
        await expect(status).toBeVisible();
        await header.locator('[data-type="more"]').click();
        await expect(menuAction(page, "docInfo")).toContainText("Words");
        release();
        await expect.poll(() => sent).toBe(true);
        await expect(menuAction(page, "refresh")).toBeVisible();
        await expect(menuAction(page, "outline")).toHaveCount(0);
    } finally {
        release();
        await app.close({preserveArtifacts: true});
    }
});

test("Document More stays usable through failed and delayed statistics and preview switching", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Survey log", "Count the reeds\n\nAt sunrise");
        await openDoc(app, id, "Survey log");
        await page.setViewportSize({width: 640, height: 600});
        const header = page.locator(".layout__wnd--active .protyle-breadcrumb:visible");
        const more = header.locator('[data-type="more"]');
        let state = "fail";
        let finished = false;
        await page.route("**/api/block/getTreeStat", async route => {
            if (state === "fail") {
                state = "real";
                return route.fulfill({json: {code: -1, msg: "Counts refused"}});
            }
            if (state === "delay") {
                state = "waiting";
                await gate;
                await route.fulfill({json: {code: 0, data: {stat: {wordCount: 999999}}}});
                finished = true;
                return;
            }
            return route.continue();
        });
        await more.press("Enter");
        const info = menuAction(page, "docInfo");
        await expect(info).toContainText("Statistics unavailable");
        await expect(menuAction(page, "refresh")).toBeVisible();
        await info.press("Enter");
        await expect(info).toContainText("Words");
        await page.keyboard.press("Escape");
        state = "delay";
        await more.click();
        await expect.poll(() => state).toBe("waiting");
        await expect(menuAction(page, "editMode")).toBeVisible();
        await more.click();
        await expect(info).toHaveCount(0);
        await header.getByRole("button", {name: "Document menu"}).click();
        await expect(menuAction(page, "outline")).toBeVisible();
        release();
        await expect.poll(() => finished).toBe(true);
        await expect(menuAction(page, "outline")).toBeVisible();
        await expect(info).toHaveCount(0);
        await page.keyboard.press("Escape");
        for (const mode of ["preview", "wysiwyg"]) {
            await more.click();
            await menuAction(page, "editMode").hover();
            await menuAction(page, mode).click();
            await expect(page.locator(`.layout__wnd--active .protyle-${mode}:visible`)).toContainText("Count the reeds");
            await expect(header.locator('[data-type="exit-focus"]')).toBeHidden();
        }
    } finally {
        release();
        await app.close({preserveArtifacts: true});
    }
});

test("Query embed More menu preserves heading display on failure and saves breadcrumb choices", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const source = await createDoc(app, "Estuary records", "# Tidal survey\n\nSample notes\n\n# Next survey");
        const heading = (await api("/api/block/getChildBlocks", {id: source}))[0].id;
        const stmt = `select * from blocks where id='${heading}'`;
        await expect.poll(async () => (await api("/api/query/sql", {stmt})).length).toBe(1);
        const id = await createDoc(app, "Display options", `Report\n\n{{${stmt}}}\n\nEnd`);
        await openDoc(app, id, "Display options");
        const embed = page.locator('.layout__wnd--active .protyle-wysiwyg:visible > [data-type="NodeBlockQueryEmbed"]');
        const block = await embed.getAttribute("data-node-id");
        const attrs = () => api("/api/attr/getBlockAttrs", {id: block});
        const menu = async () => {
            await embed.locator(":scope > .protyle-icons .protyle-action__menu").press("Enter");
            await menuAction(page, "blockEmbed").hover({timeout: 4000});
        };
        const mode = async option => {
            await menu();
            await menuAction(page, "headingEmbedMode").hover();
            await menuAction(page, option).click();
        };
        const title = embed.locator('[data-type="NodeHeading"]');
        const body = embed.locator('[data-type="NodeParagraph"]');
        await expect(embed).toContainText("Tidal survey");
        await mode("showHeadingWithBlocks");
        await expect(title).toContainText("Tidal survey");
        await expect(body).toContainText("Sample notes");
        await expect.poll(async () => (await attrs())["custom-heading-mode"]).toBe("0");
        await page.route("**/api/attr/setBlockAttrs", route => route.fulfill({json: {code: -1, msg: "Display refused"}}), {times: 1});
        await mode("showHeadingOnlyTitle");
        await expect(page.locator("#message")).toContainText("Changes not saved");
        await expect(embed).toHaveAttribute("custom-heading-mode", "0");
        await expect(body).toContainText("Sample notes");
        expect((await attrs())["custom-heading-mode"]).toBe("0");
        await mode("showHeadingOnlyTitle");
        await expect(body).toHaveCount(0);
        await expect(title).toContainText("Tidal survey");
        await mode("showHeadingOnlyBlocks");
        await expect(body).toContainText("Sample notes");
        await expect(title).toHaveCount(0);
        await mode("default");
        await expect.poll(async () => (await attrs())["custom-heading-mode"] || "").toBe("");
        await menu();
        const toggle = menuAction(page, "embedBlockBreadcrumb").getByRole("checkbox");
        const checked = await toggle.isChecked();
        await toggle.click();
        await expect.poll(async () => (await attrs()).breadcrumb).toBe(String(!checked));
        await expect(embed.locator(".protyle-breadcrumb__bar")).toHaveCount(checked ? 0 : 1);
        await menu();
        await toggle.click();
        await expect.poll(async () => (await attrs()).breadcrumb).toBe(String(checked));
        await expect(embed.locator(".protyle-breadcrumb__bar")).toHaveCount(checked ? 1 : 0);
        await menu();
        await menuAction(page, "refresh").click();
        await expect(embed).toContainText("Tidal survey");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Query embed compact editor pins, closes and inserts editable blocks on both sides", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const stmt = "select * from blocks where 1=0";
        const id = await createDoc(app, "Compact controls", `Beginning\n\n{{${stmt}}}\n\nEnding`);
        await openDoc(app, id, "Compact controls");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const embed = editor.locator(':scope > [data-type="NodeBlockQueryEmbed"]');
        const edit = embed.locator(":scope > .protyle-icons .protyle-action__edit");
        const panel = page.locator(".protyle-util:visible").filter({has: page.locator("textarea")});
        const pin = panel.locator('[data-type="pin"]');
        const blocks = editor.locator(":scope > [data-node-id]");
        const stored = async () => (await api("/api/block/getChildBlocks", {id})).map(item => item.id);
        const original = await stored();
        await expect(embed).toContainText("No results");
        await edit.press("Enter");
        await expect(panel).toBeVisible();
        await pin.press("Space");
        await expect(pin).toHaveAttribute("aria-pressed", "true");
        await page.setViewportSize({width: 480, height: 650});
        await expect.poll(async () => (await blocks.first().boundingBox()).width).toBeGreaterThan(90);
        await expect.poll(async () => {
            const bounds = await panel.boundingBox();
            return bounds.x >= 0 && bounds.x + bounds.width <= 480 && bounds.y + bounds.height <= 650;
        }).toBe(true);
        expect((await blocks.first().boundingBox()).height).toBeLessThan(60);
        await page.screenshot({path: path.join(app.artifactDir, "compact-query.png"), animations: "disabled"});
        await pin.press("Enter");
        await expect(pin).toHaveAttribute("aria-pressed", "false");
        await panel.locator('[data-type="close"]').click();
        await expect(panel).toHaveCount(0);
        await page.setViewportSize({width: 1024, height: 700});
        for (const side of ["before", "after"]) {
            await edit.press("Enter");
            await pin.click();
            await expect(pin).toHaveAttribute("aria-pressed", "true");
            await blocks.first().click();
            await expect(panel).toBeVisible();
            await panel.locator(`[data-type="${side}"]`).click();
            await expect(panel).toHaveCount(0);
            await page.keyboard.type(`Added ${side}`);
            await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toContain(`Added ${side}`);
        }
        await expect(blocks).toHaveText(["Beginning", "Added before", "No results", "Added after", "Ending"]);
        expect(await stored()).toEqual([original[0], expect.any(String), original[1], expect.any(String), original[2]]);
        expect((await getBlockKramdown(app, id)).kramdown).toContain(stmt);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Query embed editor separates Escape from apply and preserves the query through history", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const source = await createDoc(app, "Cliff survey", "Puffin census\n\nGull census");
        const ids = (await api("/api/block/getChildBlocks", {id: source})).map(item => item.id);
        const queries = ids.map(id => `select * from blocks where id='${id}'`);
        await expect.poll(async () => (await api("/api/query/sql", {stmt: queries[1]})).length).toBe(1);
        const id = await createDoc(app, "Coastal reports", `Report\n\n{{${queries[0]}}}\n\nNotes`);
        await openDoc(app, id, "Coastal reports");
        const embed = page.locator('.layout__wnd--active .protyle-wysiwyg:visible > [data-type="NodeBlockQueryEmbed"]');
        const edit = embed.locator(":scope > .protyle-icons .protyle-action__edit");
        const input = page.getByRole("textbox", {name: "Embed Block"});
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        const original = (await saved()).split("\n").filter(line => !line.startsWith("{:"));
        await expect(embed).toContainText("Puffin census");
        await edit.press("Enter");
        await expect(input).toBeFocused();
        await input.fill(queries[1]);
        await input.press("Shift+Tab");
        await expect(page.locator('.protyle-util:visible [data-type="close"]')).toBeFocused();
        await input.press("Escape");
        await expect(input).toHaveCount(0);
        expect((await saved()).split("\n").filter(line => !line.startsWith("{:"))).toEqual(original);
        await expect(embed).toContainText("Puffin census");
        await edit.press("Space");
        await expect(input).toHaveValue(queries[0]);
        await input.fill(queries[1]);
        await input.press("Control+Enter");
        await expect(embed).toContainText("Gull census");
        await expect.poll(saved).toContain(ids[1]);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toContain(ids[0]);
        await expect(embed).toContainText("Puffin census");
        await page.keyboard.press("Control+y");
        await expect.poll(saved).toContain(ids[1]);
        await expect(embed).toContainText("Gull census");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Query embed refresh rejects stale results and recovers from failure with keyboard preview", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    try {
        await page.locator(".onboarding__close").click();
        const source = await createDoc(app, "Query fieldwork", "Reed count\n\nHeron count");
        const ids = (await api("/api/block/getChildBlocks", {id: source})).map(item => item.id);
        const stmt = `select * from blocks where id in ('${ids.join("','")}') order by content`;
        await expect.poll(async () => (await api("/api/query/sql", {stmt})).length).toBe(2);
        const id = await createDoc(app, "Query results", `Overview\n\n{{${stmt}}}\n\nEnd note`);
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        const original = (await saved()).split("\n").filter(line => !line.startsWith("{:"));
        let phase = "fail";
        let pending = false;
        let finished = false;
        await page.route("**/api/search/searchEmbedBlock", async route => {
            if (phase === "fail") {
                phase = "normal";
                return route.fulfill({json: {code: -1, msg: "Query unavailable", data: null}});
            }
            if (phase === "delay") {
                phase = "normal";
                pending = true;
                await gate;
                await route.fulfill({json: {code: 0, msg: "", data: {blocks: []}}});
                finished = true;
                return;
            }
            if (phase === "empty") return route.fulfill({json: {code: 0, msg: "", data: {blocks: []}}});
            return route.continue();
        });
        await openDoc(app, id, "Query results");
        const embed = page.locator('.layout__wnd--active .protyle-wysiwyg:visible > [data-type="NodeBlockQueryEmbed"]');
        const bar = embed.locator(":scope > .protyle-icons");
        const refresh = bar.getByRole("button", {name: "Refresh"});
        const results = embed.locator(":scope > .protyle-wysiwyg__embed[data-id]");
        const popovers = embed.locator('[data-action="openFloat"]:visible');
        await expect(embed.getByRole("alert")).toContainText("Query unavailable");
        await expect(bar.locator(".fn__rotate")).toHaveCount(0);
        await expect(popovers).toHaveCount(0);
        await embed.getByRole("button", {name: "Retry"}).press("Enter");
        await expect(results).toHaveCount(2);
        await expect(results.first()).toContainText("Heron count");
        await expect(results.last()).toContainText("Reed count");
        await expect(refresh).toBeFocused();
        await expect(popovers).toHaveCount(2);
        phase = "delay";
        await refresh.press("Space");
        await expect.poll(() => pending).toBe(true);
        await refresh.press("Enter");
        await expect(results).toHaveCount(2);
        release();
        await expect.poll(() => finished).toBe(true);
        await expect(bar.locator(".fn__rotate")).toHaveCount(0);
        await expect(embed.locator(":scope > .protyle-wysiwyg__embed")).toHaveCount(2);
        await popovers.last().press("Enter");
        const preview = page.locator(".block__popover--open");
        await expect(preview).toContainText("Reed count");
        await page.keyboard.press("Escape");
        await expect(preview).toHaveCount(0);
        phase = "empty";
        await refresh.press("Enter");
        await expect(embed.getByRole("status")).toHaveText("No results");
        await expect(popovers).toHaveCount(0);
        const lock = page.locator('.layout__wnd--active [data-type="readonly"]:visible');
        await lock.click();
        const edit = bar.locator(".protyle-action__edit");
        await expect(edit).toBeHidden();
        phase = "normal";
        await refresh.press("Space");
        await expect(results).toHaveCount(2);
        await expect(edit).toBeHidden();
        await expect(popovers.first()).toHaveAttribute("data-id", ids[1]);
        await lock.click();
        await expect(edit).toBeVisible();
        expect((await saved()).split("\n").filter(line => !line.startsWith("{:"))).toEqual(original);
    } finally {
        release();
        await app.close({preserveArtifacts: true});
    }
});

test("Passage pagination preserves literal searches, retries and navigates from compact dialogs", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const lines = Array.from({length: 55}, (_, i) => `Bogsample ${i} ${i === 3 ? "Trail? East" : "Trail West"}`);
        const origin = await createDoc(app, "Field inventory", lines.join("\n\n"));
        const title = "Reference " + "wetlands".repeat(12);
        const id = await createDoc(app, title, "Survey summary\n\nEnd of survey");
        await page.setViewportSize({width: 800, height: 560});
        await openDoc(app, id, title);
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const anchor = (await api("/api/block/getChildBlocks", {id}))[0].id;
        const sources = (await api("/api/block/getChildBlocks", {id: origin})).map(item => item.id);
        let rejectPage = true;
        let rejectUses = true;
        let placementID;
        await page.route("**/api/knowledge/desktop", async route => {
            const req = route.request().postDataJSON();
            if (req.action !== "embed_sources") return route.continue();
            if (req.target && placementID) {
                // Simulate a shifting page boundary; the final link is a real placement.
                const entry = {id: placementID, title, role: "live"};
                const prior = {...entry, id: anchor, title: "Earlier placement"};
                if (req.page === 1) return route.fulfill({json: {code: 0, data: {objects: [prior], nextPage: 2}}});
                if (!rejectUses) return route.fulfill({json: {code: 0, data: {objects: [prior, entry]}}});
                rejectUses = false;
            } else if (req.page === 2 && rejectPage) {
                rejectPage = false;
            } else return route.continue();
            return route.fulfill({json: {code: -1, msg: "Page unavailable"}});
        });
        await editor.locator(`[data-node-id="${anchor}"]`).hover({position: {x: 40, y: 14}});
        await page.locator(`.layout__wnd--active .protyle-gutters [data-node-id="${anchor}"]:visible`).first().click();
        await page.getByText("Insert reusable passage below", {exact: true}).last().click();
        const picker = page.locator(".reusable-editor");
        await expect(picker).toBeVisible();
        const search = picker.getByRole("textbox");
        const source = picker.getByLabel("Passage source");
        const options = source.locator("option");
        await search.fill("Trail? East");
        await expect(options).toHaveCount(1);
        await expect(source).toHaveValue(sources[3]);
        await search.fill("#bogsamplemissing");
        await expect(picker).toContainText("No matching passages");
        await search.fill("Bogsample");
        await expect(options).toHaveCount(50);
        const selected = await source.inputValue();
        await picker.getByRole("button", {name: "Load more"}).press("Enter");
        await expect(picker).toContainText("Page unavailable");
        await expect(options).toHaveCount(50);
        await picker.getByRole("button", {name: "Retry"}).press("Enter");
        await expect(options).toHaveCount(55);
        await expect(source).toHaveValue(selected);
        await expect(source).toBeFocused();
        const target = await options.last().getAttribute("value");
        const text = lines[sources.indexOf(target)];
        await source.selectOption(target);
        await expect(picker.locator("[data-latest]")).toHaveText(text);
        await page.getByRole("button", {name: "Insert reusable passage below"}).click();
        const placement = editor.locator(".reusable-placement");
        await expect(placement).toContainText(text);
        placementID = await placement.locator("..").getAttribute("data-node-id");
        await placement.getByRole("button", {name: "Where this passage is used"}).click();
        const uses = page.locator(".reusable-uses");
        const links = uses.locator("[data-list] button");
        await uses.getByRole("button", {name: "Load more"}).press("Enter");
        await expect(links).toHaveCount(1);
        await expect(uses.getByRole("button", {name: "Retry"})).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(links).toHaveCount(2);
        await expect(links.last()).toBeFocused();
        expect(await uses.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        await page.screenshot({path: path.join(app.artifactDir, "compact-uses.png"), animations: "disabled"});
        await page.keyboard.press("Enter");
        await expect(uses).toHaveCount(0);
        await expect(editor.locator(`:scope > [data-node-id="${placementID}"]`)).toBeVisible();
        await placement.getByRole("button", {name: "Open source"}).press("Enter");
        await expect(editor.locator(`[data-node-id="${target}"]`)).toHaveText(text);
        await expect(editor.locator(`[data-node-id="${target}"]`)).toBeInViewport();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Passage retry requires a fresh review and keeps the saved placement visible during failures", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Review habitat", "Before quote\n\nMarsh evidence\n\nEnd note");
        await openDoc(app, id, "Review habitat");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const stored = async () => (await api("/api/block/getChildBlocks", {id})).map(item => item.id);
        const original = await stored();
        let fail = "embed_sources";
        let writes = 0;
        let previews = 0;
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route("**/api/knowledge/desktop", async route => {
            const {action} = route.request().postDataJSON();
            if (action === "preview_embed") previews++;
            if (action === "apply_embed") writes++;
            if (action === fail) {
                fail = "";
                if (action === "apply_embed") await gate;
                return route.fulfill({json: {code: -1, msg: `Unavailable: ${action}`}});
            }
            await route.continue();
        });
        await editor.locator(`[data-node-id="${original[0]}"]`).hover();
        await page.locator(`.layout__wnd--active .protyle-gutters [data-node-id="${original[0]}"]:visible`).first().click();
        await page.getByText("Insert reusable passage below", {exact: true}).last().click();
        const dialog = page.locator(".b3-dialog").filter({has: page.locator(".reusable-editor")});
        const search = dialog.getByLabel("Find a block or paste its ID");
        const retry = dialog.getByRole("button", {name: "Retry"});
        const apply = dialog.getByRole("button", {name: "Insert reusable passage below"});
        await expect(search).toBeFocused();
        await expect(dialog).toContainText("Unavailable: embed_sources");
        await retry.click();
        await expect(dialog.getByLabel("Passage source").locator("option").first()).toBeAttached();
        await search.fill("unmatched-000-xyz-999");
        await expect(dialog).toContainText("No matching passages");
        await expect(apply).toBeDisabled();
        await search.fill(`scribli://blocks/${original[1]}?focus=1`);
        await dialog.getByLabel("Passage mode").selectOption("pinned");
        await expect(dialog.locator("[data-latest]")).toHaveText("Marsh evidence");
        fail = "apply_embed";
        await apply.click();
        try {
            await expect.poll(() => writes).toBe(1);
            await expect(dialog.getByRole("button", {name: "Cancel"})).toBeDisabled();
            await page.keyboard.press("Escape");
            await expect(dialog).toBeVisible();
        } finally {
            release();
        }
        await expect(retry).toBeFocused();
        await expect(apply).toBeDisabled();
        expect(await stored()).toEqual(original);
        const before = previews;
        await page.keyboard.press("Enter");
        await expect(apply).toBeEnabled();
        expect(previews).toBeGreaterThan(before);
        expect(writes).toBe(1);
        await apply.click();
        const placement = editor.locator(".reusable-placement");
        await expect(placement).toContainText("Marsh evidence");
        await expect(placement).toContainText("Pinned passage");
        const ids = await stored();
        expect(ids).toEqual([original[0], expect.any(String), ...original.slice(1)]);
        const refresh = placement.getByRole("button", {name: "Refresh"});
        fail = "embed";
        await refresh.press("Enter");
        await expect(placement.getByRole("alert")).toContainText("Unavailable: embed");
        await expect(placement).toContainText("Marsh evidence");
        await placement.getByRole("button", {name: "Retry"}).press("Enter");
        await expect(placement.getByRole("alert")).toHaveCount(0);
        await expect(refresh).toBeFocused();
        const lock = page.locator('.layout__wnd--active [data-type="readonly"]:visible');
        await lock.click();
        await expect(editor).toHaveAttribute("contenteditable", "false");
        const edits = placement.getByRole("button", {name: /Review passage|Change passage source|Recover a previous pin/});
        await expect(edits).toHaveCount(0);
        fail = "embed_sources";
        await placement.getByRole("button", {name: "Where this passage is used"}).press("Enter");
        const uses = page.locator(".reusable-uses");
        await expect(uses).toContainText("Unavailable: embed_sources");
        await uses.getByRole("button", {name: "Retry"}).press("Enter");
        await expect(uses.locator("[data-list] button")).toHaveCount(1);
        await expect(uses).toContainText("Review habitat");
        await page.locator(".b3-dialog:visible").getByRole("button", {name: "Close"}).click();
        await expect(uses).toHaveCount(0);
        await lock.click();
        await expect(edits).toHaveCount(3);
        await placement.getByRole("button", {name: "Change passage source"}).press("Enter");
        await expect(search).toBeFocused();
        await search.fill(original[1]);
        await expect(dialog).toContainText("No matching passages");
        await expect(dialog.getByRole("button", {name: "Use reviewed version"})).toBeDisabled();
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        expect(await stored()).toEqual(ids);
        expect(writes).toBe(2);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Folded drag copy rejects incomplete sections and restores nested children in order", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Section copies", "# Marsh\n\nReeds\n\n## Wildlife\n\nHerons\n\n# Coast\n\nShells");
        await openDoc(app, id, "Section copies");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const headings = editor.locator('[data-type="NodeHeading"]').filter({hasText: "Marsh"});
        const target = editor.locator('[data-type="NodeParagraph"]').filter({hasText: "Shells"});
        const stored = async () => (await api("/api/block/getChildBlocks", {id})).map(item => item.id);
        const original = await stored();
        const toggle = async heading => {
            await heading.hover();
            await page.locator('.layout__wnd--active .protyle-gutters [data-type="fold"]:visible').first().click();
        };
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await toggle(headings.first());
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toContain('fold="1"');
        await page.route("**/api/block/getHeadingInsertTransaction", route => route.fulfill({
            json: {code: -1, msg: "Section unavailable", data: null},
        }), {times: 1});
        await dragParagraph(page, headings.first(), target, "copy", "right");
        await expect(page.locator("#message")).toContainText("Nothing was inserted");
        await expect(editor.locator(".sb")).toHaveCount(0);
        await expect(headings).toHaveCount(1);
        expect(await stored()).toEqual(original);
        await dragParagraph(page, headings.first(), target, "copy");
        await expect(headings).toHaveCount(2);
        await expect.poll(async () => (await stored()).length).toBe(10);
        const copied = await stored();
        expect(copied.slice(0, 6)).toEqual(original);
        expect(new Set(copied).size).toBe(10);
        await page.keyboard.press("Control+z");
        await expect.poll(stored).toEqual(original);
        await expect(headings).toHaveCount(1);
        await page.keyboard.press("Control+y");
        await expect.poll(stored).toEqual(copied);
        await expect(headings).toHaveCount(2);
        await toggle(headings.last());
        await expect(editor.locator(":scope > [data-node-id]")).toHaveText(["Marsh", "Coast", "Shells", "Marsh", "Reeds", "Wildlife", "Herons"]);
        await expect(headings.first()).toHaveAttribute("fold", "1");
        expect(errors).toEqual([]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Folded drag copy gives nested list items independent identities", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Habitat list", "# Marsh\n\n- Reed\n- Grass\n\n# Coast\n\nShells");
        await openDoc(app, id, "Habitat list");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const headings = editor.locator('[data-type="NodeHeading"]').filter({hasText: "Marsh"});
        const children = async id => (await api("/api/block/getChildBlocks", {id})).map(item => item.id);
        const originals = await children(id);
        const sourceIDs = await editor.locator(".list [data-node-id]").evaluateAll(items => items.map(item => item.dataset.nodeId));
        const toggle = async heading => {
            await heading.hover();
            await page.locator('.layout__wnd--active .protyle-gutters [data-type="fold"]:visible').first().click();
        };
        await toggle(headings.first());
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toContain('fold="1"');
        await dragParagraph(page, headings.first(), editor.locator(".p").filter({hasText: "Shells"}), "copy");
        await expect.poll(async () => (await children(id)).length).toBe(6);
        const copyList = (await children(id)).at(-1);
        const copied = await children(copyList);
        expect(copied).toHaveLength(2);
        expect(copied.some(item => sourceIDs.includes(item))).toBe(false);
        await toggle(headings.last());
        const copy = editor.locator(`[data-node-id="${copyList}"]`);
        const descendants = await copy.locator("[data-node-id]").evaluateAll(items => items.map(item => item.dataset.nodeId));
        expect(descendants).toHaveLength(sourceIDs.length);
        expect(descendants.some(item => sourceIDs.includes(item))).toBe(false);
        await copy.getByText("Reed").click();
        await page.keyboard.press("End");
        await page.keyboard.type(" edited");
        await expect.poll(async () => (await getBlockKramdown(app, copyList)).kramdown).toContain("Reed edited");
        expect((await getBlockKramdown(app, originals[1])).kramdown).not.toContain("edited");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Multi-block drag keeps selection order and restores nonadjacent paragraphs", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Multiple observations", "Marsh\n\nReeds\n\nHeron\n\nOtter\n\nPath");
        await openDoc(app, id, "Multiple observations");
        const blocks = page.locator('.layout__center .protyle-wysiwyg:visible > [data-type="NodeParagraph"]');
        const stored = async () => (await api("/api/block/getChildBlocks", {id})).map(item => item.id);
        const original = await stored();
        const [a, b, c, d, e] = original;
        const check = async expected => {
            await expect.poll(stored).toEqual(expected);
            await expect.poll(() => blocks.evaluateAll(items => items.map(item => item.dataset.nodeId))).toEqual(expected);
        };
        await blocks.nth(2).click({modifiers: ["Control"]});
        await blocks.first().click({modifiers: ["Control"]});
        await expect(page.locator(".protyle-wysiwyg--select:visible")).toHaveCount(2);
        await dragParagraph(page, blocks.first(), blocks.last());
        await check([b, d, e, a, c]);
        await page.keyboard.press("Control+z");
        await check(original);
        await page.keyboard.press("Control+y");
        await check([b, d, e, a, c]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("List drag nests an item and undo restores the original list", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Nested observations", "- Marsh\n- Coast\n- Heron");
        await openDoc(app, id, "Nested observations");
        const list = page.locator(".layout__center .protyle-wysiwyg:visible > .list");
        const items = list.locator(":scope > .li");
        const children = async id => (await api("/api/block/getChildBlocks", {id})).map(item => item.id);
        const listID = await list.getAttribute("data-node-id");
        const original = await children(listID);
        expect(original).toHaveLength(3);
        const nested = items.first().locator(":scope > .list");
        const checkNested = async () => {
            await expect(items).toHaveCount(2);
            await expect(nested).toHaveText("Heron");
            await expect.poll(() => children(listID)).toEqual(original.slice(0, 2));
            const nestedID = await nested.getAttribute("data-node-id");
            expect(await children(nestedID)).toEqual([original[2]]);
        };
        await dragParagraph(page, items.last(), items.first(), "move", "bottom--child");
        await checkNested();
        await page.keyboard.press("Control+z");
        await expect.poll(() => children(listID)).toEqual(original);
        await expect(items).toHaveText(["Marsh", "Coast", "Heron"]);
        await expect(nested).toHaveCount(0);
        await page.keyboard.press("Control+y");
        await checkNested();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Three columns preserve shares at compact widths and expose both divider values", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Three habitats", "Marsh\n\nWoodland\n\nRiver\n\nTrail");
        await openDoc(app, id, "Three habitats");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const blocks = editor.locator(":scope > [data-node-id]");
        const row = editor.locator('[data-sb-layout="col"]');
        const cells = row.locator(":scope > [data-node-id]");
        await dragParagraph(page, blocks.nth(1), blocks.first(), "move", "right");
        await expect(cells).toHaveCount(2);
        await dragParagraph(page, blocks.nth(1), cells.last(), "move", "right");
        await expect(cells).toHaveText(["Marsh", "Woodland", "River"]);
        const first = row.getByRole("separator", {name: /^Column 1\./});
        const second = row.getByRole("separator", {name: /^Column 2\./});
        const shares = () => cells.evaluateAll(items => {
            const widths = items.map(item => item.getBoundingClientRect().width);
            const total = widths.reduce((a, b) => a + b, 0);
            return widths.map(width => Math.round(width / total * 1000) / 10);
        });
        const check = async expected => {
            await expect.poll(shares).toEqual(expected);
            await expect(first).toHaveAttribute("aria-valuenow", String(Math.round(expected[0])));
            await expect(second).toHaveAttribute("aria-valuenow", String(Math.round(expected[1])));
            const bounds = await row.evaluate(el => [el.getBoundingClientRect().right,
                Array.from(el.querySelectorAll(":scope > [data-node-id]")).at(-1).getBoundingClientRect().right]);
            expect(Math.abs(bounds[0] - bounds[1])).toBeLessThan(1);
        };
        await check([33.3, 33.3, 33.3]);
        await first.press("ArrowRight");
        const one = await shares();
        expect(one[0]).toBeGreaterThan(34);
        expect(one[2]).toBe(33.3);
        await second.press("ArrowLeft");
        const two = await shares();
        expect(two[0]).toBe(one[0]);
        expect(two[2]).toBeGreaterThan(34);
        await check(two);
        await expect.poll(async () => ((await getBlockKramdown(app, id)).kramdown.match(/calc\(/g) || []).length).toBe(3);
        for (const width of [800, 1280]) {
            await page.setViewportSize({width, height: 650});
            await check(two);
        }
        await second.press("Enter");
        await check([33.3, 33.3, 33.3]);
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).not.toContain("calc(");
        await blocks.last().click();
        await page.keyboard.press("Control+z");
        await check(two);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Mixed list drag converts a checked task to a numbered item and undo restores completion", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Trail schedule", "- [x] Pack\n- [ ] Depart\n\nPlan\n\n7. Start\n8. Finish");
        await openDoc(app, id, "Trail schedule");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const tasks = editor.locator(':scope > .list[data-subtype="t"]');
        const ordered = editor.locator(':scope > .list[data-subtype="o"]');
        const children = async list => (await api("/api/block/getChildBlocks", {id: await list.getAttribute("data-node-id")})).map(item => item.id);
        const original = await children(tasks);
        const numbers = await children(ordered);
        const checked = tasks.locator(":scope > .li").first();
        const items = ordered.locator(":scope > .li");
        const markers = items.locator(":scope > .protyle-action");
        await expect(markers).toHaveText(["7.", "8."]);
        await expect(checked).toHaveClass(/protyle-task--done/);
        await dragParagraph(page, checked, items.first(), "move", "bottom--sibling");
        const moved = async () => {
            await expect.poll(() => children(tasks)).toEqual(original.slice(1));
            await expect.poll(() => children(ordered)).toEqual([numbers[0], original[0], numbers[1]]);
            await expect(markers).toHaveText(["7.", "8.", "9."]);
            await expect(items.nth(1)).not.toHaveClass(/protyle-task--done/);
            await expect(items.nth(1)).toHaveAttribute("data-subtype", "o");
            await expect(items.nth(1)).toContainText("Pack");
        };
        await moved();
        await page.keyboard.press("Control+z");
        await expect.poll(() => children(tasks)).toEqual(original);
        await expect.poll(() => children(ordered)).toEqual(numbers);
        await expect(checked).toHaveClass(/protyle-task--done/);
        await expect(checked).toContainText("Pack");
        await expect(markers).toHaveText(["7.", "8."]);
        await page.keyboard.press("Control+y");
        await moved();
        const tab = page.locator('[data-type="tab-header"]:visible').filter({hasText: "Trail schedule"});
        await tab.click({button: "right"});
        await menuAction(page, "close").click();
        await expect(tab).toHaveCount(0);
        await openDoc(app, id, "Trail schedule");
        await moved();
        await dragParagraph(page, items.first(), checked, "move", "bottom--sibling");
        await expect.poll(() => children(ordered)).toEqual([original[0], numbers[1]]);
        await expect.poll(() => children(tasks)).toEqual([original[1], numbers[0]]);
        await expect(markers).toHaveText(["7.", "8."]);
        const converted = tasks.locator(":scope > .li").last();
        await expect(converted).toHaveAttribute("data-subtype", "t");
        await expect(converted).not.toHaveClass(/protyle-task--done/);
        await converted.locator(".protyle-action--task").click();
        await expect(converted).toHaveClass(/protyle-task--done/);
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toMatch(/\[x\] Start/i);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Column resize cancels cleanly, persists and respects the document lock", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const title = "Column widths";
        const id = await createDoc(app, title, "North bank\n\nSouth bank\n\nFootpath");
        await openDoc(app, id, title);
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const blocks = editor.locator(":scope > [data-node-id]");
        await dragParagraph(page, blocks.nth(1), blocks.first(), "move", "right");
        const column = editor.locator('[data-sb-layout="col"]');
        const handle = column.locator(".sb__resize");
        const items = column.locator(":scope > [data-node-id]");
        const widths = () => items.evaluateAll(items => items.map(item => item.getBoundingClientRect().width));
        const styles = () => items.evaluateAll(items => items.map(item => item.style.cssText));
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        await expect(handle).toHaveCount(1);
        const initial = await styles();
        const [left] = await widths();
        const resize = async mode => {
            const rect = await handle.boundingBox();
            const x = Math.round(rect.x + 1);
            const y = Math.round(rect.y + rect.height / 2);
            await page.mouse.move(x, y);
            await page.mouse.down();
            try {
                await page.mouse.move(x + 90, y, {steps: 6});
                await expect(column.locator(".sb__resize-tip")).toHaveCount(2);
                expect((await widths())[0]).toBeGreaterThan(left + 70);
                if (mode === "escape") await page.keyboard.press("Escape");
                if (mode === "return") await page.mouse.move(x, y);
            } finally {
                await page.mouse.up();
            }
            await expect(column.locator(".sb__resize-tip")).toHaveCount(0);
        };
        for (const mode of ["escape", "return"]) {
            await resize(mode);
            expect(await styles()).toEqual(initial);
            expect((await widths())[0]).toBeCloseTo(left, 0);
        }
        await resize("commit");
        await expect.poll(saved).toContain("calc(");
        const resized = (await widths())[0];
        expect(resized).toBeGreaterThan(left + 70);
        const share = await handle.getAttribute("aria-valuenow");
        expect(Number(share)).toBeGreaterThan(50);
        await page.keyboard.press("Control+z");
        await expect.poll(() => widths().then(w => w[0])).toBeCloseTo(left, 0);
        await expect(handle).toHaveAttribute("aria-valuenow", "50");
        await page.keyboard.press("Control+y");
        await expect.poll(() => widths().then(w => w[0])).toBeCloseTo(resized, 0);
        await expect(handle).toHaveAttribute("aria-valuenow", share);
        const tab = page.locator('[data-type="tab-header"]:visible').filter({hasText: title});
        await tab.click({button: "right"});
        await menuAction(page, "close").click();
        await expect(tab).toHaveCount(0);
        await openDoc(app, id, title);
        await expect.poll(() => widths().then(w => w[0])).toBeCloseTo(resized, 0);
        const lock = page.locator('.layout__wnd--active [data-type="readonly"]:visible');
        await lock.click();
        await expect(editor).toHaveAttribute("contenteditable", "false");
        await expect(handle).toHaveAttribute("tabindex", "-1");
        await handle.dblclick();
        expect((await widths())[0]).toBeCloseTo(resized, 0);
        await lock.click();
        await expect(editor).toHaveAttribute("contenteditable", "true");
        await handle.dblclick();
        await expect.poll(saved).not.toContain("calc(");
        expect((await widths())[0]).toBeCloseTo(left, 0);
        const divider = editor.getByRole("separator", {name: /Resize columns/});
        await expect(divider).toHaveAttribute("tabindex", "0");
        await divider.press("ArrowRight");
        await expect(divider).toBeFocused();
        expect((await widths())[0]).toBeGreaterThan(left + 8);
        const coarse = (await widths())[0];
        await page.keyboard.press("Shift+ArrowRight");
        expect((await widths())[0]).toBeGreaterThan(coarse);
        expect((await widths())[0]).toBeLessThan(coarse + 2);
        await page.keyboard.press("Shift+ArrowLeft");
        await expect.poll(saved).toContain("calc(");
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("ArrowLeft");
        expect((await widths())[0]).toBeLessThan(left - 8);
        await page.keyboard.press("Enter");
        await expect.poll(saved).not.toContain("calc(");
        await expect(divider).toHaveAttribute("aria-valuenow", "50");
        await expect(divider).toBeFocused();
        expect((await widths())[0]).toBeCloseTo(left, 0);
        await expect(items).toHaveText(["North bank", "South bank"]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Column drop creates side-by-side paragraphs and undo restores the flat document", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Column journal", "Left bank\n\nMiddle path\n\nRight bank\n\nLast entry");
        await openDoc(app, id, "Column journal");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const blocks = editor.locator(":scope > [data-node-id]");
        const stored = async id => (await api("/api/block/getChildBlocks", {id})).map(item => item.id);
        const original = await stored(id);
        await dragParagraph(page, blocks.nth(2), blocks.first(), "move", "right");
        const column = editor.locator('[data-sb-layout="col"]');
        await expect(column).toHaveCount(1);
        const columnID = await column.getAttribute("data-node-id");
        const check = async () => {
            await expect.poll(() => stored(id)).toEqual([columnID, original[1], original[3]]);
            await expect.poll(() => stored(columnID)).toEqual([original[0], original[2]]);
            const items = column.locator(":scope > [data-node-id]");
            await expect(items).toHaveText(["Left bank", "Right bank"]);
            const [left, right] = await items.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
            expect(right.x).toBeGreaterThanOrEqual(left.right - 1);
            expect(Math.abs(left.y - right.y)).toBeLessThan(4);
        };
        await check();
        await page.keyboard.press("Control+z");
        await expect.poll(() => stored(id)).toEqual(original);
        await expect.poll(() => blocks.evaluateAll(nodes => nodes.map(node => node.dataset.nodeId))).toEqual(original);
        await page.keyboard.press("Control+y");
        await check();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Paragraph drag, copy and keyboard moves preserve visible and stored order through undo", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Field order", "Heron\n\nOtter\n\nBadger\n\nRobin");
        await openDoc(app, id, "Field order");
        const blocks = page.locator('.layout__center .protyle-wysiwyg:visible > [data-type="NodeParagraph"]');
        const stored = async () => (await api("/api/block/getChildBlocks", {id})).map(item => item.id);
        const visible = () => blocks.evaluateAll(items => items.map(item => item.dataset.nodeId));
        const check = async expected => {
            await expect.poll(visible).toEqual(expected);
            await expect.poll(stored).toEqual(expected);
        };
        const original = await stored();
        const [a, b, c, d] = original;
        await check(original);
        await blocks.nth(1).click();
        await page.keyboard.press("Control+Shift+ArrowUp");
        await check([b, a, c, d]);
        await page.keyboard.press("Control+z");
        await check(original);
        await blocks.first().click();
        await page.keyboard.press("Control+Shift+ArrowDown");
        await check([b, a, c, d]);
        await page.keyboard.press("Control+z");
        await check(original);
        await page.keyboard.press("Control+y");
        await check([b, a, c, d]);
        await page.keyboard.press("Control+z");
        await check(original);
        await dragParagraph(page, blocks.first(), blocks.nth(2), "cancel");
        await check(original);
        await dragParagraph(page, blocks.first(), blocks.nth(2));
        await check([b, c, a, d]);
        await page.keyboard.press("Control+z");
        await check(original);
        await dragParagraph(page, blocks.first(), blocks.nth(2), "copy");
        await expect(blocks).toHaveCount(5);
        const copy = (await visible())[3];
        expect(original).not.toContain(copy);
        await check([a, b, c, copy, d]);
        await expect(blocks.nth(3)).toHaveText("Heron");
        await page.keyboard.press("Control+z");
        await check(original);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Concurrent changes before and after a rejected move prevent stale retries", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Shared fieldwork", "North\n\nSouth\n\nLedger");
        const other = await createDoc(app, "Separate fieldwork", "Unrelated");
        const [otherBlock] = await api("/api/block/getChildBlocks", {id: other});
        await openDoc(app, id, "Shared fieldwork");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const panel = page.locator(".protyle-save-error:visible");
        const ids = async () => (await api("/api/block/getChildBlocks", {id})).map(block => block.id);
        const initial = await ids();
        let writes = 0;
        for (const timing of ["before", "after"]) {
            let release;
            const gate = new Promise(resolve => { release = resolve; });
            await page.route("**/api/transactions", async route => {
                writes++;
                await gate;
                await route.fulfill({json: {code: -1, msg: "Order refused"}});
            }, {times: 1});
            await editor.getByText("South", {exact: true}).click();
            await page.keyboard.press("Control+Shift+ArrowUp");
            try {
                await expect.poll(() => writes).toBe(timing === "before" ? 1 : 2);
                if (timing === "after") {
                    release();
                    await expect(panel.getByRole("button", {name: "Retry"})).toBeVisible();
                    await updateBlock(app, otherBlock.id, "Unrelated update");
                    await expect.poll(async () => (await getBlockKramdown(app, other)).kramdown).toContain("Unrelated update");
                    await expect(panel.getByRole("button", {name: "Retry"})).toBeVisible();
                }
                await updateBlock(app, initial[2], `Ledger ${timing}`);
                await expect(editor).toContainText(`Ledger ${timing}`);
            } finally {
                release();
            }
            await expect(panel).toContainText("Could not confirm");
            await expect(panel.getByRole("button", {name: "Retry"})).toHaveCount(0);
            await panel.getByRole("button", {name: "Reload saved note"}).click();
            await page.locator(".b3-dialog--open #confirmDialogConfirmBtn").click();
            await expect(panel).toHaveCount(0);
            await expect(editor).toContainText(`Ledger ${timing}`);
            expect(await ids()).toEqual(initial);
            expect(await editor.locator(":scope > [data-node-id]").evaluateAll(items => items.map(el => el.dataset.nodeId))).toEqual(initial);
        }
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Split move recovery restores both documents after rejection and connection loss without replay", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const left = await createDoc(app, "Stream", "Willow\n\nReeds\n\nSedge");
        const right = await createDoc(app, "Shore", "Sand\n\nPebbles");
        await openDoc(app, left, "Stream");
        await openDoc(app, right, "Shore");
        const tabs = page.locator('[data-type="tab-header"]:visible');
        await tabs.filter({hasText: "Shore"}).click({button: "right"});
        await menuAction(page, "split").hover();
        await menuAction(page, "splitLR").click();
        await expect(tabs.filter({hasText: "Shore"})).toHaveCount(2);
        await tabs.filter({hasText: "Stream"}).click();
        const panes = page.locator(".layout__center .protyle-wysiwyg:visible");
        const source = panes.filter({hasText: "Willow"}).locator(':scope > [data-type="NodeParagraph"]');
        const target = panes.filter({hasText: "Sand"}).locator(':scope > [data-type="NodeParagraph"]');
        const stored = async id => (await api("/api/block/getChildBlocks", {id})).map(item => item.id);
        const visible = locator => locator.evaluateAll(items => items.map(item => item.dataset.nodeId));
        const a = await stored(left);
        const b = await stored(right);
        const check = async (first, second) => {
            await expect.poll(() => visible(source)).toEqual(first);
            await expect.poll(() => visible(target)).toEqual(second);
            expect(await stored(left)).toEqual(first);
            expect(await stored(right)).toEqual(second);
        };
        await check(a, b);
        const panel = page.locator(".protyle-save-error:visible");
        const reload = panel.getByRole("button", {name: "Reload both notes"});
        await page.route("**/api/transactions", route => route.fulfill({json: {code: -1, msg: "Draft refused"}}), {times: 1});
        await source.last().click();
        await page.keyboard.press("End");
        await page.keyboard.insertText(" draft");
        await expect(page.locator("#message")).toContainText("Draft refused");
        await dragParagraph(page, source.last(), target.last());
        await expect(page.locator("#message")).toContainText("The move was canceled");
        await check(a, b);
        await expect(source.last()).toContainText("Sedge draft");
        expect((await getBlockKramdown(app, a[2])).kramdown).not.toContain("draft");
        await source.last().click();
        await page.keyboard.press("End");
        await page.keyboard.insertText(" corrected");
        await expect.poll(async () => (await getBlockKramdown(app, a[2])).kramdown).toContain("Sedge draft corrected");
        let moves = 0;
        await page.route("**/api/transactions", async route => {
            const body = route.request().postDataJSON();
            if (!body.transactions[0].doOperations.some(op => op.action === "move")) return route.continue();
            moves++;
            if (moves === 1) return route.fulfill({json: {code: -1, msg: "Move refused"}});
            return route.abort("connectionreset");
        });
        for (const attempt of [1, 2]) {
            await dragParagraph(page, source.last(), target.last());
            await expect(reload).toBeVisible();
            await expect(panel.getByRole("button", {name: "Retry"})).toHaveCount(0);
            await expect(page.locator(".protyle-content[inert]:visible")).toHaveCount(2);
            await expect(page.locator("#errorLog")).toHaveCount(0);
            expect(await stored(left)).toEqual(a);
            expect(await stored(right)).toEqual(b);
            await reload.click();
            await page.keyboard.press("Escape");
            await expect(reload).toBeFocused();
            if (attempt === 2) {
                await page.route("**/api/filetree/getDoc", route => route.abort(), {times: 1});
            }
            await reload.click();
            await page.locator(".b3-dialog--open #confirmDialogConfirmBtn").click();
            if (attempt === 2) {
                await page.locator('.wysiwygLoading[role="alert"]').getByRole("button", {name: "Retry"}).press("Enter");
            }
            await expect(panel).toHaveCount(0);
            await expect(page.locator(".protyle-content[inert]:visible")).toHaveCount(0);
            await check(a, b);
            expect(moves).toBe(attempt);
        }
        await page.unroute("**/api/transactions");
        await dragParagraph(page, source.last(), target.last());
        await expect.poll(() => stored(right)).toEqual([...b, a[2]]);
        await check(a.slice(0, 2), [...b, a[2]]);
        await expect(target.last()).toContainText("Sedge draft corrected");
        expect((await getBlockKramdown(app, right)).kramdown).toContain("Sedge draft corrected");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Cross-document drag cancellation, move and reviewed undo preserve both panes", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const left = await createDoc(app, "River notes", "Reeds\n\nField sample\n\nRushes");
        const right = await createDoc(app, "Coast notes", "Shells\n\nSand");
        await openDoc(app, left, "River notes");
        await openDoc(app, right, "Coast notes");
        const tabs = page.locator('[data-type="tab-header"]:visible');
        await tabs.filter({hasText: "Coast notes"}).click({button: "right"});
        await menuAction(page, "split").hover();
        await menuAction(page, "splitLR").click();
        await expect(tabs.filter({hasText: "Coast notes"})).toHaveCount(2);
        await tabs.filter({hasText: "River notes"}).click();
        const panes = page.locator(".layout__center .protyle-wysiwyg:visible");
        const source = panes.filter({hasText: "Reeds"}).locator(':scope > [data-type="NodeParagraph"]');
        const target = panes.filter({hasText: "Shells"}).locator(':scope > [data-type="NodeParagraph"]');
        const stored = async id => (await api("/api/block/getChildBlocks", {id})).map(item => item.id);
        const check = async (a, b) => {
            await expect.poll(() => stored(left)).toEqual(a);
            await expect.poll(() => stored(right)).toEqual(b);
            await expect.poll(() => source.evaluateAll(items => items.map(item => item.dataset.nodeId))).toEqual(a);
            await expect.poll(() => target.evaluateAll(items => items.map(item => item.dataset.nodeId))).toEqual(b);
        };
        const a = await stored(left);
        const b = await stored(right);
        await check(a, b);
        for (let i = 0; i < 2; i++) {
            await dragParagraph(page, source.nth(1), target.first(), "cancel");
            await check(a, b);
        }
        await dragParagraph(page, source.nth(1), target.first());
        const moved = () => check([a[0], a[2]], [b[0], a[1], b[1]]);
        await moved();
        await target.nth(1).click();
        const dialog = page.locator(".b3-dialog:visible").filter({hasText: "This undo will affect"});
        await page.keyboard.press("Control+z");
        await expect(dialog).toContainText("River notes");
        await expect(dialog).toContainText("Coast notes");
        await expect(dialog.getByRole("button", {name: "Cancel"})).toBeFocused();
        await dialog.locator(".b3-dialog__scrim").click({position: {x: 10, y: 10}});
        await expect(dialog).toHaveCount(0);
        await moved();
        await target.nth(1).click();
        await page.keyboard.press("End");
        await page.keyboard.insertText(" checked");
        const saved = async () => (await getBlockKramdown(app, a[1])).kramdown;
        await expect.poll(saved).toContain("Field sample checked");
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toMatch(/^Field sample(?:\n|$)/);
        await expect(target.nth(1)).toHaveText("Field sample");
        await page.keyboard.press("Control+z");
        await expect(dialog.getByRole("button", {name: "Cancel"})).toBeFocused();
        await page.keyboard.press("Shift+Tab");
        await expect(dialog.getByRole("button", {name: "Confirm"})).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await moved();
        await page.keyboard.press("Control+z");
        await dialog.getByRole("button", {name: "Cancel"}).click();
        await expect(dialog).toHaveCount(0);
        await moved();
        await target.nth(1).click();
        await page.keyboard.press("Control+z");
        await expect(dialog.getByRole("button", {name: "Cancel"})).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(dialog.getByRole("button", {name: "Confirm"})).toBeFocused();
        await page.keyboard.press("Enter");
        await check(a, b);
        await target.first().click();
        await page.keyboard.press("Control+y");
        await moved();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

const isolatedClipboard = async page => {
    await page.route("**/api/clipboard/readFilePaths", route => route.fulfill({json: {code: 0, data: []}}));
    await page.evaluate(() => {
        const data = new DataTransfer();
        window.setClipboardHTML = (text, html) => {
            data.clearData();
            data.setData("text/plain", text);
            data.setData("text/html", html);
        };
        Object.defineProperty(navigator, "clipboard", {value: {
            readText: async () => data.getData("text/plain"),
            writeText: async text => data.setData("text/plain", text),
            write: async ([item]) => {
                if (window.rejectWrite) throw new Error("Clipboard unavailable");
                const plain = await (await item.getType("text/plain")).text();
                const html = await (await item.getType("text/html")).text();
                window.setClipboardHTML(plain, html);
                window.written = plain;
            },
        }});
        window.clipboardEvent = type => {
            const event = new ClipboardEvent(type, {bubbles: true, cancelable: true, clipboardData: data});
            document.activeElement.dispatchEvent(event);
            return {handled: event.defaultPrevented, plain: data.getData("text/plain"), html: data.getData("text/html"),
                native: data.getData("text/scribli")};
        };
    });
};

test("Editor history recovers from rejection and queues Redo behind delayed Undo", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "History shortcuts", "Reed");
        await openDoc(app, id, "History shortcuts");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        await editor.getByText("Reed").dblclick({position: {x: 12, y: 10}});
        await expect.poll(() => page.evaluate(() => getSelection().toString())).toBe("Reed");
        await page.keyboard.press("Control+b");
        await expect.poll(saved).toContain("**Reed**");
        const requests = [];
        page.on("request", request => {
            if (/\/transactions\/(undo|redo)$/.test(request.url())) requests.push(request.url().split("/").pop());
        });
        await page.route("**/api/transactions/undoState", route => route.fulfill({
            json: {code: -1, msg: "History unavailable", data: null},
        }), {times: 1});
        await page.keyboard.press("Control+z");
        await expect(page.locator("#message")).toContainText("Could not confirm Undo or Redo");
        expect(requests).toEqual([]);
        await page.evaluate(() => {
            const fetch = window.fetch;
            const gate = new Promise(resolve => {window.releaseUndo = resolve;});
            window.fetch = async (...args) => {
                const response = await fetch(...args);
                if (response.url.endsWith("/api/transactions/undo")) {
                    window.fetch = fetch;
                    await gate;
                }
                return response;
            };
        });
        try {
            await page.keyboard.press("Control+z");
            await expect.poll(saved).not.toContain("**Reed**");
            await page.keyboard.press("Control+y");
            expect(requests).toEqual(["undo"]);
        } finally {
            await page.evaluate(() => window.releaseUndo());
        }
        await expect.poll(saved).toContain("**Reed**");
        await expect(editor.locator('[data-type="strong"]')).toHaveText("Reed");
        expect(requests).toEqual(["undo", "redo"]);
        await page.keyboard.press("Control+z");
        await expect(editor.locator('[data-type="strong"]')).toHaveCount(0);
        await page.route("**/api/transactions/redo", route => route.fulfill({
            json: {code: -1, msg: "Redo interrupted", data: null},
        }), {times: 1});
        await page.keyboard.press("Control+y");
        await expect(page.locator("#message")).toContainText("Redo interrupted");
        await page.keyboard.press("Control+y");
        await expect(editor.locator('[data-type="strong"]')).toHaveText("Reed");
        await expect.poll(saved).toContain("**Reed**");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Folded section cut waits for the clipboard and preserves hidden descendants on failure", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        await isolatedClipboard(page);
        const id = await createDoc(app, "Fold journal", "# Marsh\n\nHidden sample\n\n## Birds\n\nNested finding\n\n# Coast\n\nVisible entry");
        await openDoc(app, id, "Fold journal");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const heading = editor.locator('[data-type="NodeHeading"]').filter({hasText: "Marsh"});
        const ids = async () => (await api("/api/block/getChildBlocks", {id})).map(item => item.id);
        const original = await ids();
        expect(original).toHaveLength(6);
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await heading.hover();
        await page.locator('.layout__wnd--active .protyle-gutters [data-type="fold"]:visible').first().click();
        await expect(heading).toHaveAttribute("fold", "1");
        await expect(editor).not.toContainText("Nested finding");
        await expect.poll(saved).toContain('fold="1"');
        const cut = async () => {
            await heading.locator('[contenteditable="true"]').click();
            await page.evaluate(() => window.clipboardEvent("cut"));
        };
        const unchanged = async () => {
            await expect(heading).toBeVisible();
            expect(await ids()).toEqual(original);
            expect(await saved()).toContain("Nested finding");
            await expect(editor).toContainText("Visible entry");
        };
        await page.route("**/api/block/getHeadingChildrenDOM", route => route.fulfill({
            json: {code: -1, msg: "Read interrupted", data: null},
        }), {times: 1});
        await cut();
        await expect(page.locator("#message")).toContainText("Could not load the folded section");
        await unchanged();
        await page.evaluate(() => { window.rejectWrite = true; });
        await cut();
        await expect(page.locator("#message")).toContainText("Could not write to the clipboard");
        await unchanged();
        await page.evaluate(() => { window.rejectWrite = false; });
        let release;
        const gate = new Promise(resolve => {release = resolve;});
        await page.route("**/api/block/getHeadingChildrenDOM", async route => {
            await gate;
            await route.continue();
        }, {times: 1});
        const reading = page.waitForRequest("**/api/block/getHeadingChildrenDOM");
        try {
            await cut();
            await reading;
            await editor.getByText("Visible entry").click();
        } finally {
            release();
        }
        await expect(page.locator("#message")).toContainText("Cut canceled");
        await unchanged();
        await page.route("**/api/block/getHeadingDeleteTransaction", route => route.fulfill({
            json: {code: -1, msg: "Preparation interrupted", data: null},
        }), {times: 1});
        await cut();
        await expect(page.locator("#message")).toContainText("Preparation interrupted");
        await unchanged();
        await cut();
        await expect.poll(ids).toEqual(original.slice(4));
        const copied = await page.evaluate(() => window.written);
        expect(copied).toContain("Hidden sample");
        expect(copied).toContain("Nested finding");
        expect(copied).not.toContain("Coast");
        await page.keyboard.press("Control+z");
        await expect.poll(ids).toEqual(original);
        await unchanged();
        await expect(editor).not.toContainText("Nested finding");
        await page.keyboard.press("Control+y");
        await expect.poll(ids).toEqual(original.slice(4));
        await expect(heading).toHaveCount(0);
        await page.keyboard.press("Control+z");
        await expect.poll(ids).toEqual(original);
        await heading.hover();
        await page.locator('.layout__wnd--active .protyle-gutters [data-type="fold"]:visible').first().click();
        await expect(editor).toContainText("Nested finding");
        await expect(editor.locator("[data-node-id]")).toHaveCount(6);
        expect(await editor.locator("[data-node-id]").evaluateAll(items => items.map(item => item.dataset.nodeId))).toEqual(original);
        await heading.hover();
        await page.locator('.layout__wnd--active .protyle-gutters [data-type="fold"]:visible').first().click();
        await expect.poll(saved).toContain('fold="1"');
        await cut();
        await expect.poll(ids).toEqual(original.slice(4));
        await editor.getByText("Visible entry").click();
        await page.keyboard.press("End");
        await page.evaluate(() => window.clipboardEvent("paste"));
        const moved = original.slice(4).concat(original.slice(0, 4));
        await expect.poll(ids).toEqual(moved);
        await expect(heading).toHaveAttribute("fold", "1");
        await expect(editor).not.toContainText("Nested finding");
        await heading.hover();
        await page.locator('.layout__wnd--active .protyle-gutters [data-type="fold"]:visible').first().click();
        await expect(editor).toContainText("Nested finding");
        expect(await editor.locator("[data-node-id]").evaluateAll(items => items.map(item => item.dataset.nodeId))).toEqual(moved);
        expect(errors).toEqual([]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Inline memo creation is provisional and preserves bold text through cancel, edit and Undo", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Memo audit", "**Estuary** habitat");
        await openDoc(app, id, "Memo audit");
        const paragraph = page.locator('.protyle-wysiwyg:visible [data-type="NodeParagraph"]').filter({hasText: "Estuary"}).first();
        const block = await paragraph.getAttribute("data-node-id");
        const stored = async () => (await api("/api/block/getBlockDOM", {id: block})).dom;
        const bold = paragraph.locator('[data-type~="strong"]').first();
        const memo = paragraph.locator('[data-type~="inline-memo"]');
        const input = page.getByRole("textbox", {name: "Memo", exact: true});
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        const annotate = async () => {
            await bold.dblclick();
            await page.locator('.protyle-toolbar:visible [data-type="inline-memo"]').click();
            await expect(input).toBeFocused();
        };
        await annotate();
        await input.fill("Cancelled note");
        await input.press("Shift+Tab");
        const close = page.locator('.protyle-util:visible [data-type="close"]');
        await expect(close).toBeFocused();
        await close.press("Escape");
        await expect(memo).toHaveCount(0);
        await expect(bold).toHaveText("Estuary");
        expect(await stored()).not.toContain("inline-memo");
        expect(writes).toBe(0);
        await annotate();
        await input.fill("Survey at dawn");
        await input.press("Control+Enter");
        await expect.poll(stored).toContain("Survey at dawn");
        expect(writes).toBe(1);
        await memo.click();
        await page.keyboard.press("Control+/");
        await expect(input).toHaveValue("Survey at dawn");
        await input.fill("Not saved");
        await input.press("Escape");
        await expect(memo).toHaveAttribute("data-inline-memo-content", "Survey at dawn");
        expect(writes).toBe(1);
        await page.keyboard.press("Control+z");
        await expect.poll(stored).not.toContain("inline-memo");
        await expect(bold).toHaveText("Estuary");
        await page.keyboard.press("Control+y");
        await expect.poll(stored).toContain("Survey at dawn");
        await expect(memo).toHaveText("Estuary");
        await memo.click();
        await page.keyboard.press("Control+/");
        await input.fill("");
        await input.press("Control+Enter");
        await expect.poll(stored).not.toContain("inline-memo");
        await expect(bold).toHaveText("Estuary");
        await expect(paragraph).toContainText("Estuary habitat");
        expect(writes).toBe(2);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("New inline math leaves no placeholder on cancellation and creates one undo step", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Insert formula", "Water depth");
        await openDoc(app, id, "Insert formula");
        const paragraph = page.locator('.protyle-wysiwyg:visible [data-type="NodeParagraph"]').filter({hasText: "Water depth"}).first();
        const input = page.getByRole("textbox", {name: "Inline Formula", exact: true});
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        const open = async () => {
            await paragraph.click();
            await page.keyboard.press("End");
            await page.keyboard.press("Control+m");
            await expect(input).toBeFocused();
        };
        await open();
        await input.fill("n^3");
        const pin = page.locator('.protyle-util:visible [data-type="pin"]');
        await pin.press("Enter");
        await expect(pin).toHaveAttribute("aria-pressed", "true");
        await pin.press("Escape");
        await expect(input).toHaveCount(0);
        await expect(paragraph.locator('[data-type~="inline-math"]')).toHaveCount(0);
        expect((await saved()).split("\n")[0]).toBe("Water depth");
        expect(writes).toBe(0);
        await open();
        await input.fill("x^2");
        await input.press("Control+Enter");
        await expect.poll(saved).toContain("$x^2$");
        expect(writes).toBe(1);
        await page.keyboard.press("Control+z");
        await expect.poll(async () => (await saved()).split("\n")[0]).toBe("Water depth");
        await expect(paragraph.locator('[data-type~="inline-math"]')).toHaveCount(0);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Inline math cancellation restores the source and applying edits preserves adjacent text", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Inline formula audit", "Depth $x^2$ metres");
        await openDoc(app, id, "Inline formula audit");
        const math = page.locator('.protyle-wysiwyg:visible [data-type~="inline-math"]').first();
        const input = page.getByRole("textbox", {name: "Inline Formula", exact: true});
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        await math.locator(".katex").click();
        await expect(input).toHaveValue("x^2");
        await input.fill("y^3");
        await expect(math.locator(".katex")).toContainText("y");
        await input.press("Escape");
        await expect(math.locator(".katex")).toContainText("x");
        expect(await saved()).toContain("Depth $x^2$ metres");
        expect(writes).toBe(0);
        await math.click();
        await input.fill("z^4");
        await input.press("Control+Enter");
        await expect.poll(saved).toContain("Depth $z^4$ metres");
        expect(writes).toBe(1);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toContain("Depth $x^2$ metres");
        await expect(math.locator(".katex")).toContainText("x");
        await math.click();
        await input.fill("");
        await input.press("Control+Enter");
        await expect.poll(saved).toMatch(/Depth\s+metres/);
        await expect(math).toHaveCount(0);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toContain("Depth $x^2$ metres");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Formula preview cancels live changes, applies by keyboard and honors document locks", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Field equation", "Water level\n\n$$\nx^2\n$$\n\nMeasurement");
        await openDoc(app, id, "Field equation");
        const math = page.locator('.protyle-wysiwyg:visible [data-type="NodeMathBlock"]').first();
        const input = page.getByRole("textbox", {name: "Formula Block"});
        const panel = page.locator(".protyle-util:visible").filter({has: input});
        const live = panel.getByRole("button", {name: "Live preview"});
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        let writes = 0;
        page.on("request", request => { if (request.url().endsWith("/api/transactions")) writes++; });
        await expect(math.locator(".katex")).toBeVisible();
        await math.press("Enter");
        await expect(input).toBeFocused();
        await input.fill("y^3");
        await expect(math.locator(".katex")).toContainText("y");
        await input.press("Shift+Tab");
        await expect(panel.locator('[data-type="close"]')).toBeFocused();
        await live.press("Enter");
        await expect(live).toHaveAttribute("aria-pressed", "false");
        await input.fill("z^4");
        await expect(math.locator(".katex")).toContainText("y");
        await live.press("Enter");
        await expect(math.locator(".katex")).toContainText("z");
        await input.press("Escape");
        await expect(math).toBeFocused();
        await expect(math.locator(".katex")).toContainText("x");
        expect(await saved()).toContain("$$\nx^2\n$$");
        expect(writes).toBe(0);
        await math.press("Enter");
        const exportButton = panel.locator('[data-type="export"]');
        const initialDisplay = await math.evaluate(el => el.style.display);
        let attempts = 0;
        await page.route("**/js/html-to-image.min.js*", route => route.abort(), {times: 1});
        await exportButton.press("Enter");
        await expect(page.getByText(/Export failed/).first()).toBeVisible();
        await expect(exportButton).toBeEnabled();
        await expect(page.getByText(/Exporting, please wait/)).toHaveCount(0);
        await page.route("**/api/export/exportAsFile", route => {
            attempts++;
            return route.fulfill({json: {code: -1, msg: "Image export refused"}});
        });
        await exportButton.click();
        await expect(page.getByText(/Image export refused/).first()).toBeVisible();
        await expect(exportButton).toBeEnabled();
        await expect(page.getByText(/Exporting, please wait/)).toHaveCount(0);
        expect(await math.evaluate(el => el.style.display)).toBe(initialDisplay);
        await page.evaluate(() => {
            const original = window.htmlToImage.toBlob;
            window.htmlToImage.toBlob = async () => {
                window.htmlToImage.toBlob = original;
                throw new Error("Could not capture formula");
            };
        });
        await exportButton.press("Enter");
        await expect(page.getByText(/Could not capture formula/).first()).toBeVisible();
        expect(await math.evaluate(el => el.style.display)).toBe(initialDisplay);
        await exportButton.press("Enter");
        await expect.poll(() => attempts).toBe(2);
        await expect(exportButton).toBeEnabled();
        await input.fill("n^5");
        await input.press("Control+Enter");
        await expect.poll(saved).toContain("n^5");
        expect(writes).toBe(1);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toContain("x^2");
        await expect(math.locator(".katex")).toContainText("x");
        await page.locator('.protyle-breadcrumb:visible [data-type="readonly"]').last().click();
        await math.press("Enter");
        await expect(input).toHaveCount(0);
        expect(writes).toBe(1);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Mermaid keeps the latest diagram through out-of-order rendering and cancellation", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Water cycle", "Diagram\n\n```mermaid\ngraph LR\nLake --> Cloud\n```");
        await openDoc(app, id, "Water cycle");
        const diagram = page.locator('.protyle-wysiwyg:visible [data-subtype="mermaid"]').first();
        const edit = diagram.locator(".protyle-action__edit");
        const input = page.getByRole("textbox", {name: "Mermaid"});
        await expect(diagram).toContainText("Lake");
        await page.evaluate(() => {
            const render = window.mermaid.render.bind(window.mermaid);
            window.mermaid.render = async (id, source) => {
                if (source.includes("Slow")) await new Promise(resolve => { window.finishSlow = resolve; });
                if (source.includes("Broken")) throw new Error("Broken diagram");
                const result = await render(id, source);
                if (source.includes("Slow")) window.doneSlow = true;
                return result;
            };
        });
        await edit.press("Enter");
        await input.fill("graph LR\nSlow --> Sea");
        await page.waitForFunction(() => !!window.finishSlow);
        await input.fill("graph LR\nBrook --> Pond");
        await expect(diagram).toContainText("Brook");
        await page.evaluate(() => window.finishSlow());
        await page.waitForFunction(() => window.doneSlow);
        await expect(diagram).toContainText("Brook");
        await input.fill("graph LR\nBroken");
        await expect(diagram.getByRole("alert")).toContainText("Broken diagram");
        await input.press("Escape");
        await expect(diagram).toContainText("Lake");
        await expect(edit).toBeFocused();
        expect((await getBlockKramdown(app, id)).kramdown).toContain("Lake --> Cloud");
        await edit.press("Space");
        await input.fill("graph LR\nRain --> Pond");
        await input.press("Control+Enter");
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toContain("Rain --> Pond");
        await expect(diagram).toContainText("Rain");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Code block actions respect keyboard selection, clipboard acknowledgement and locks", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await isolatedClipboard(page);
        const text = "const depth = 3;\n  console.log(depth);";
        const id = await createDoc(app, "Water depth", "```javascript\n" + text + "\n```\n\nField notes");
        await openDoc(app, id, "Water depth");
        const block = page.locator(".protyle-wysiwyg:visible .code-block").filter({hasText: "depth"}).first();
        const language = block.locator(".protyle-action__language");
        const copy = block.locator(".protyle-action__copy");
        const more = block.locator(".protyle-action__menu");
        const picker = page.locator('[data-id="codeLanguage"]:visible');
        const input = picker.getByRole("combobox");
        const selected = picker.getByRole("option", {selected: true});
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        const writes = [];
        page.on("request", req => {
            if (req.url().endsWith("/api/transactions")) writes.push(req.postDataJSON());
        });
        await expect(language).toHaveAccessibleName("Language: javascript");
        await language.press("Enter");
        await expect(selected).toHaveText("javascript");
        await input.press("Enter");
        await expect(language).toBeFocused();
        await language.press("Space");
        await input.fill("python");
        await expect(selected).toHaveText("python");
        await input.press("ArrowUp");
        await expect(selected).toHaveText("Clear");
        await input.press("Escape");
        await expect(language).toBeFocused();
        expect(writes).toHaveLength(0);
        await language.press("Tab");
        await expect(copy).toBeFocused();
        await page.evaluate(() => {
            const write = navigator.clipboard.writeText;
            window.copyCalls = 0;
            navigator.clipboard.writeText = () => {
                window.copyCalls++;
                return new Promise((resolve, reject) => {
                    window.rejectCopy = () => {
                        navigator.clipboard.writeText = write;
                        reject(new Error("Denied"));
                    };
                });
            };
        });
        await copy.press("Enter");
        await expect(copy).toHaveAttribute("aria-busy", "true");
        await copy.press("Space");
        expect(await page.evaluate(() => window.copyCalls)).toBe(1);
        await expect(page.getByText("Copied", {exact: true})).toHaveCount(0);
        await page.evaluate(() => window.rejectCopy());
        await expect(page.getByText(/Could not write to the clipboard/).first()).toBeVisible();
        await copy.press("Space");
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
        await copy.press("Tab");
        await expect(more).toBeFocused();
        await more.press("Enter");
        await expect(page.locator("#commonMenu .b3-menu__item").first()).toBeVisible();
        await page.keyboard.press("Escape");
        await language.click();
        await input.fill("python");
        await input.press("Enter");
        await expect.poll(saved).toContain("```python\n" + text);
        expect(writes).toHaveLength(1);
        await block.locator(".hljs [contenteditable]").last().click();
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toContain("```javascript\n" + text);
        await expect(language).toHaveText("javascript");
        await language.press("Enter");
        await input.fill("survey script");
        await expect(selected).toHaveText("survey_script");
        await input.press("Enter");
        await expect.poll(saved).toContain("```survey_script\n" + text);
        await language.press("Enter");
        await expect(selected).toHaveText("survey_script");
        await picker.locator('[data-id="clearLanguage"]').click();
        await expect.poll(saved).toContain("```\n" + text);
        await expect(language).toHaveAccessibleName("Language");
        expect(writes).toHaveLength(3);
        await block.locator(".hljs [contenteditable]").last().click();
        await page.keyboard.press("Control+z");
        await expect(language).toHaveText("survey_script");
        await page.locator('.protyle-breadcrumb:visible [data-type="readonly"]').last().click();
        await expect(language).toHaveAttribute("aria-disabled", "true");
        await expect(language).toHaveAttribute("tabindex", "-1");
        await language.dispatchEvent("click");
        await expect(picker).toHaveCount(0);
        await page.evaluate(() => navigator.clipboard.writeText(""));
        await page.mouse.move(2, 2);
        await copy.focus();
        await expect(copy).toHaveCSS("opacity", "1");
        await copy.press("Enter");
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
        expect(writes).toHaveLength(3);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Document title paste via menu and shortcut stays separate from body edits", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await isolatedClipboard(page);
        const id = await createDoc(app, "Notebook", "Keep this paragraph");
        await openDoc(app, id, "Notebook");
        const title = page.locator(".layout__wnd--active .protyle-title__input:visible");
        const body = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        await title.dblclick({position: {x: 12, y: 15}});
        await page.evaluate(() => {
            navigator.clipboard.readText = () => new Promise(resolve => { window.resolvePaste = resolve; });
        });
        await page.keyboard.press("Control+Shift+v");
        await page.waitForFunction(() => typeof window.resolvePaste === "function");
        await body.locator('[contenteditable="true"]').dblclick({position: {x: 12, y: 10}});
        await page.evaluate(() => window.resolvePaste("Wrong target"));
        await expect(page.locator("#message")).toContainText("Paste canceled");
        await expect(body).toHaveText("Keep this paragraph");
        await expect(title).toHaveText("Notebook");
        await page.evaluate(() => { navigator.clipboard.readText = async () => "Fieldwork"; });
        await title.dblclick({position: {x: 12, y: 15}});
        await page.keyboard.press("Control+Shift+v");
        await expect.poll(saved).toContain('title="Fieldwork"');
        await title.dblclick({position: {x: 12, y: 15}});
        await title.click({button: "right", position: {x: 12, y: 15}});
        await page.evaluate(() => { navigator.clipboard.readText = async () => "Observations"; });
        await menuAction(page, "pasteAsPlainText").click();
        await expect.poll(saved).toContain('title="Observations"');
        await expect(body).toHaveText("Keep this paragraph");
        await title.dblclick({position: {x: 12, y: 15}});
        await page.evaluate(() => {
            window.setClipboardHTML("Journal", "");
            window.clipboardEvent("paste");
        });
        await expect.poll(saved).toContain('title="Journal"');
        await expect(body).toHaveText("Keep this paragraph");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Clipboard block retry creates a distinct editable copy and delayed HTML cannot replace another selection", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        await isolatedClipboard(page);
        const id = await createDoc(app, "Block clipboard", "Sample record\n\nDestination\n\nUnrelated entry");
        await openDoc(app, id, "Block clipboard");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const blocks = editor.locator('[data-type="NodeParagraph"]');
        const paragraphs = blocks.locator('[contenteditable="true"]');
        const children = async () => (await api("/api/block/getChildBlocks", {id})).map(item => item.id);
        const original = await children();
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await paragraphs.first().click();
        const copied = await page.evaluate(() => window.clipboardEvent("copy"));
        expect(copied.native).toContain(original[0]);
        await paragraphs.nth(1).click();
        await page.keyboard.press("End");
        await page.route("**/api/block/checkBlocksExist", route => route.fulfill({
            json: {code: -1, msg: "Block lookup interrupted", data: null},
        }), {times: 1});
        await page.evaluate(() => window.clipboardEvent("paste"));
        await expect(page.locator("#message")).toContainText("Block lookup interrupted");
        expect(await children()).toEqual(original);
        await page.evaluate(() => window.clipboardEvent("paste"));
        const copies = blocks.filter({hasText: "Sample record"});
        await expect(copies).toHaveCount(2);
        const copyID = await copies.last().getAttribute("data-node-id");
        expect(original).not.toContain(copyID);
        await expect.poll(children).toEqual([original[0], original[1], copyID, original[2]]);
        await copies.last().locator('[contenteditable="true"]').click();
        await page.keyboard.press("End");
        await page.keyboard.type(" edited");
        await expect.poll(async () => (await getBlockKramdown(app, copyID)).kramdown).toContain("Sample record edited");
        await expect(paragraphs.first()).toHaveText("Sample record");
        await page.evaluate(() => window.setClipboardHTML("River", "<p><strong>River</strong></p>"));
        let release;
        const hold = new Promise(resolve => {release = resolve;});
        await page.route("**/api/lute/html2BlockDOM", async route => {
            await hold;
            await route.continue();
        }, {times: 1});
        const converting = page.waitForRequest("**/api/lute/html2BlockDOM");
        try {
            await paragraphs.nth(1).dblclick({position: {x: 15, y: 10}});
            await page.evaluate(() => window.clipboardEvent("paste"));
            await converting;
            await paragraphs.last().dblclick({position: {x: 15, y: 10}});
        } finally {
            release();
        }
        await expect(page.locator("#message")).toContainText("Paste canceled");
        await expect(paragraphs).toHaveText(["Sample record", "Destination", "Sample record edited", "Unrelated entry"]);
        await paragraphs.nth(1).dblclick({position: {x: 15, y: 10}});
        await page.evaluate(() => window.clipboardEvent("paste"));
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toContain("**River**");
        await expect(paragraphs.last()).toHaveText("Unrelated entry");
        expect(errors).toEqual([]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Editor clipboard preserves rich text, cut undo and independent pasted content", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await isolatedClipboard(page);
        const id = await createDoc(app, "Clipboard journal", "**Heron** watches\n\nDestination: \n\nOtter waits");
        await openDoc(app, id, "Clipboard journal");
        const paragraphs = page.locator('.layout__wnd--active .protyle-wysiwyg:visible [data-type="NodeParagraph"] [contenteditable="true"]');
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        await paragraphs.first().dblclick({position: {x: 15, y: 10}});
        const copy = await page.evaluate(() => window.clipboardEvent("copy"));
        expect(copy.handled).toBe(true);
        expect(copy.plain).toContain("Heron");
        expect(copy.html).toContain("data-scribli");
        expect(copy.native).toContain("strong");
        await paragraphs.nth(1).click();
        await page.keyboard.press("End");
        expect((await page.evaluate(() => window.clipboardEvent("paste"))).handled).toBe(true);
        await expect(paragraphs.nth(1).locator('[data-type~="strong"]')).toHaveText("Heron");
        await expect.poll(async () => (await saved()).split("**Heron**").length).toBe(3);
        await paragraphs.last().dblclick({position: {x: 15, y: 10}});
        const cut = await page.evaluate(() => window.clipboardEvent("cut"));
        expect(cut.handled).toBe(true);
        expect(cut.plain.trim()).toBe("Otter");
        await expect.poll(saved).not.toContain("Otter");
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toContain("Otter waits");
        await page.keyboard.press("Control+y");
        await expect.poll(saved).not.toContain("Otter");
        await expect(paragraphs.first()).toHaveText("Heron watches");
        await expect(paragraphs).toHaveCount(3);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Plain text paste cancels on selection changes and recovers from a failed clipboard read", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await isolatedClipboard(page);
        const id = await createDoc(app, "Paste journal", "First entry\n\nSecond entry\n\n`Example`");
        await openDoc(app, id, "Paste journal");
        const paragraphs = page.locator('.layout__wnd--active .protyle-wysiwyg:visible [data-type="NodeParagraph"] [contenteditable="true"]');
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        const snapshot = async () => (await saved()).replace(/\{:[^}]*\}/g, attrs => attrs.slice(2, -1).trim().split(" ").sort().join(" "));
        const before = await snapshot();
        await page.evaluate(() => navigator.clipboard.writeText("New sample"));
        await paragraphs.first().dblclick({position: {x: 16, y: 10}});
        let release;
        const hold = new Promise(resolve => {release = resolve;});
        await page.route("**/api/clipboard/readFilePaths", async route => {
            await hold;
            await route.fulfill({json: {code: 0, data: []}});
        }, {times: 1});
        const request = page.waitForRequest("**/api/clipboard/readFilePaths");
        try {
            await page.keyboard.press("Control+Shift+v");
            await request;
            await paragraphs.nth(1).dblclick({position: {x: 16, y: 10}});
            if (await page.evaluate(() => getSelection().toString().endsWith(" "))) await page.keyboard.press("Shift+ArrowLeft");
        } finally {
            release();
        }
        await expect(page.locator("#message")).toContainText("Paste canceled");
        expect(await snapshot()).toBe(before);
        await page.route("**/api/clipboard/readFilePaths", route => route.fulfill({
            json: {code: -1, msg: "Clipboard busy", data: null},
        }), {times: 1});
        await page.keyboard.press("Control+Shift+v");
        await expect(page.locator("#message")).toContainText("Could not read the clipboard");
        expect(await snapshot()).toBe(before);
        await page.keyboard.press("Control+Shift+v");
        await expect.poll(saved).toContain("New sample entry");
        await expect(paragraphs.first()).toHaveText("First entry");
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toContain("Second entry");
        await paragraphs.last().locator('[data-type="code"]').dblclick();
        await page.evaluate(() => navigator.clipboard.writeText("<b>**literal**</b>"));
        await page.keyboard.press("Control+Shift+v");
        await expect(paragraphs.last().locator('[data-type="code"]')).toContainText("<b>**literal**</b>");
        await expect.poll(saved).toContain("`<b>**literal**</b>`");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

const graphBounds = async (page, type) => page.evaluate(type => {
    const layout = window.scribli.layout;
    const model = [layout.leftDock, layout.rightDock, layout.bottomDock].find(dock => dock.data[type])?.data[type];
    const net = model?.network;
    if (!net) return [];
    const canvas = model.element.querySelector("canvas");
    return model.graphData.nodes.map(({id}) => {
        const box = net.getBoundingBox(id);
        const start = net.canvasToDOM({x: box.left, y: box.top});
        const end = net.canvasToDOM({x: box.right, y: box.bottom});
        const margin = Math.min(start.x, start.y, canvas.clientWidth - end.x, canvas.clientHeight - end.y);
        return {id, margin, scale: net.getScale(), position: net.canvasToDOM(net.getPosition(id))};
    });
}, type);

test("Graph batches preserve manual zoom and fullscreen tag navigation reveals search", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const tags = Array.from({length: 280}, (_, i) => `Survey${i}`);
        const id = await createDoc(app, "Survey index", tags.map(tag => `#${tag}#`).join(" "));
        await openDoc(app, id, "Survey index");
        await expect.poll(async () => (await api("/api/tag/getTag", {sort: 0, ignoreMaxListHint: true})).length).toBeGreaterThanOrEqual(tags.length);
        const panel = await openTreeDock(page, "globalGraph");
        const canvas = panel.locator(".graph__svg canvas");
        const menu = panel.locator('[data-type="menu"]');
        await menu.press("Enter");
        const toggle = panel.locator('input[data-type="tag"]');
        await toggle.check();
        await toggle.press("Escape");
        const state = () => page.evaluate(() => {
            const layout = window.scribli.layout;
            const graph = [layout.leftDock, layout.rightDock, layout.bottomDock].find(dock => dock.data.globalGraph).data.globalGraph;
            const net = graph.network;
            return net && {
                nodes: net.body.data.nodes.length, edges: net.body.data.edges.length,
                expected: graph.graphData.links.length, scale: net.getScale(),
            };
        });
        await expect.poll(async () => (await state())?.nodes).toBeGreaterThan(280);
        await canvas.hover();
        const initial = await state();
        await page.mouse.wheel(0, -380);
        await expect.poll(async () => (await state()).scale).toBeGreaterThan(initial.scale);
        const zoomed = await state();
        expect(zoomed.expected).toBeGreaterThanOrEqual(280);
        await expect.poll(async () => (await state()).edges).toBe(zoomed.expected);
        await page.waitForTimeout(450);
        expect((await state()).scale).toBeCloseTo(zoomed.scale, 3);
        await panel.getByRole("button", {name: "Fit graph to view"}).click();
        await expect.poll(async () => (await state()).scale).toBeLessThan(zoomed.scale);
        await page.screenshot({path: path.join(app.artifactDir, "large-graph.png"), animations: "disabled"});
        await panel.locator('[data-type="fullscreen"]').press("Enter");
        await expect.poll(async () => (await canvas.boundingBox()).width).toBeGreaterThan(900);
        // Canvas CSS resizes before vis has redrawn the fullscreen node positions.
        let tag;
        await expect.poll(async () => {
            const points = await graphBounds(page, "globalGraph");
            const next = points.find(point => tags.includes(point.id) && point.margin > 25 &&
                points.every(other => other === point || Math.hypot(other.position.x - point.position.x, other.position.y - point.position.y) > 12));
            const settled = next && tag?.id === next.id && Math.hypot(next.position.x - tag.position.x, next.position.y - tag.position.y) < 0.2;
            tag = next;
            return settled;
        }).toBe(true);
        await canvas.click({position: tag.position, modifiers: ["Control"]});
        await expect(panel).not.toHaveClass(/fullscreen/);
        await expect(page.locator("#searchInput")).toHaveValue(`#${tag.id}#`);
        await expect(page.locator("#searchInput")).toBeInViewport();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Graph modifier clicks open the linked document below or beside the original", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Field journal", "Original entry");
        const linked = await createDoc(app, "Observation log", `Marsh visit ((${id} 'Field journal'))`);
        await openDoc(app, id, "Field journal");
        await expect.poll(async () => (await api("/api/ref/getBacklink2", {id, k: "", mk: ""})).linkRefsCount).toBe(1);
        const panel = await openTreeDock(page, "globalGraph");
        const canvas = panel.locator("canvas");
        const editors = page.locator(".layout__center .protyle-wysiwyg:visible");
        await expect(canvas).toBeVisible();
        await page.waitForTimeout(800);
        for (const modifier of ["Shift", "Alt"]) {
            const node = (await graphBounds(page, "globalGraph")).find(node => node.id === linked);
            await canvas.click({position: node.position, modifiers: [modifier]});
            await expect(editors).toHaveCount(2);
            const original = editors.filter({hasText: "Original entry"});
            const opened = editors.filter({hasText: "Marsh visit"});
            await expect(opened).toBeVisible();
            const axis = modifier === "Shift" ? "y" : "x";
            expect((await opened.boundingBox())[axis] - (await original.boundingBox())[axis]).toBeGreaterThan(100);
            await page.locator('.layout-tab-bar [data-type="tab-header"]:visible').filter({hasText: "Observation log"}).click({button: "right"});
            await menuAction(page, "close").click();
            await expect(editors).toHaveCount(1);
            await expect(original).toBeVisible();
        }
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Graph framing keeps labels visible after fullscreen and opens the clicked document", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "River habitat", "Green wetlands");
        const other = await createDoc(app, "River crossing survey results", `Detailed observations ((${id} 'River habitat'))`);
        await openDoc(app, id, "River habitat");
        await expect.poll(async () => (await app.api("/api/ref/getBacklink2", {id, k: "", mk: ""})).linkRefsCount).toBe(1);
        for (const type of ["graph", "globalGraph"]) {
            const panel = await openTreeDock(page, type);
            const canvas = panel.locator(".graph__svg canvas");
            await expect(canvas).toBeVisible();
            const fullscreen = panel.locator('[data-type="fullscreen"]');
            const checkBounds = async stage => {
                await expect(panel.locator(".graph__panel")).toBeHidden();
                await expect(panel).toHaveJSProperty("scrollLeft", 0);
                await expect.poll(async () => {
                    const nodes = await graphBounds(page, type);
                    return nodes.some(node => node.id === other) ? Math.min(...nodes.map(node => node.margin)) : -999;
                }, {timeout: 3500}).toBeGreaterThan(3);
                await page.screenshot({path: path.join(app.artifactDir, `${type}-${stage}.png`), animations: "disabled"});
            };
            await page.waitForTimeout(1600);
            await checkBounds("settled");
            const width = (await canvas.boundingBox()).width;
            const before = (await graphBounds(page, type))[0].scale;
            await canvas.hover();
            await page.mouse.wheel(0, -600);
            await expect.poll(async () => (await graphBounds(page, type))[0].scale).toBeGreaterThan(before);
            await panel.getByRole("button", {name: "Fit graph to view"}).press("Enter");
            await checkBounds("fit");
            await fullscreen.press("Enter");
            await expect(fullscreen).toHaveAttribute("aria-pressed", "true");
            await expect.poll(async () => (await canvas.boundingBox()).width).toBeGreaterThan(width * 2);
            await checkBounds("fullscreen");
            await panel.locator('[data-type="menu"]').press("Enter");
            await expect(panel.locator(".graph__panel input").first()).toBeFocused();
            await expect(panel.locator(".graph__panel")).toBeVisible();
            await expect(panel).toHaveJSProperty("scrollLeft", 0);
            await page.keyboard.press("Escape");
            await expect(fullscreen).toHaveAttribute("aria-pressed", "true");
            await page.keyboard.press("Escape");
            await expect(fullscreen).toHaveAttribute("aria-pressed", "false");
            await expect(fullscreen).toBeFocused();
            await expect.poll(async () => (await canvas.boundingBox()).width).toBeCloseTo(width, 0);
            await checkBounds("restored");
            if (type === "globalGraph") {
                await fullscreen.click();
                await expect.poll(async () => (await canvas.boundingBox()).width).toBeGreaterThan(width * 2);
                await checkBounds("reopened");
                const node = (await graphBounds(page, type)).find(node => node.id === other);
                await canvas.click({position: node.position, modifiers: ["Control"]});
                const preview = page.locator(".block__popover--open").filter({hasText: "Detailed observations"});
                await page.waitForTimeout(400);
                await expect(preview).toBeVisible();
                await expect(fullscreen).toHaveAttribute("aria-pressed", "true");
                await page.keyboard.press("Escape");
                await expect(preview).toHaveCount(0);
                await expect(fullscreen).toHaveAttribute("aria-pressed", "true");
                await canvas.click({position: node.position});
                await expect(fullscreen).toHaveAttribute("aria-pressed", "false");
                await expect(page.locator(".layout__wnd--active .protyle-wysiwyg:visible")).toContainText("Detailed observations");
            }
        }
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Manuscripts sidebar opens the selected book across notebooks and starts a blank draft", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const writer = page.locator(".writer:visible");
        const prose = writer.locator(".protyle-wysiwyg");
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        const shelf = page.locator(".sy__file .manuscript-shelf:visible");
        let reject = true;
        await page.route("**/api/knowledge/desktop", route => {
            const request = route.request().postDataJSON();
            if (reject && request.action === "manuscripts" && request.notebook === notebook) {
                reject = false;
                return route.fulfill({json: {code: -1, msg: "Unavailable"}});
            }
            return route.continue();
        });
        await shelf.locator("summary").press("Enter");
        const group = id => shelf.locator(`section[data-notebook="${id}"]`);
        const original = group(notebook);
        await original.getByRole("button", {name: "Retry"}).click();
        await expect(original).toContainText("No manuscripts yet");
        const desk = page.locator(".writing-desk");
        const title = writer.getByLabel("Manuscript title", {exact: true});
        const close = async () => {
            await page.keyboard.press("Control+w");
            await expect(writer).toHaveCount(0);
        };
        const create = async (target, name, text) => {
            await target.getByRole("button", {name: /New manuscript/}).click();
            await expect(title).toBeFocused();
            await expect(title).toHaveValue("");
            await title.fill(name);
            await title.press("Enter");
            await expect(prose.locator("[data-node-id]").first()).toBeVisible();
            await expect.poll(() => prose.evaluate(el => el.contains(getSelection().anchorNode))).toBe(true);
            await page.keyboard.type(text);
            await expect(prose).toContainText(text);
            await expect(writer.locator(".writer__status small")).toContainText("2 words");
            await close();
            await expect(target.getByText(name, {exact: true})).toBeVisible();
        };
        await create(original, "Zebra", "Tidal pools");
        await create(original, "Almanac", "Another manuscript");
        const second = (await api("/api/notebook/createNotebook", {name: "Other shelf"})).notebook.id;
        await create(group(second), "Zebra", "Other notebook");
        await page.setViewportSize({width: 480, height: 560});
        await original.getByText("Zebra", {exact: true}).click();
        await expect(prose).toContainText("Tidal pools");
        await page.screenshot({path: path.join(app.artifactDir, "writer-compact.png")});
        await close();
        await group(second).getByRole("button", {name: /^Zebra/}).press("Enter");
        await expect(prose).toContainText("Other notebook");
        await group(second).locator(".manuscript-more").press("Enter");
        await menuAction(page, "writer-settings").click();
        await desk.getByLabel("Manuscript title", {exact: true}).fill("New title");
        await desk.locator('[data-w="save"]').click();
        await expect(group(second).getByText("New title", {exact: true})).toHaveCount(1);
        await expect(group(second).locator("small")).toHaveText("2 words");
        await page.keyboard.press("Escape");
        await expect(desk).toHaveCount(0);
        await expect(writer.locator(".writer__bar strong")).toHaveText("New title");
        await group(second).locator(".manuscript-more").click();
        await menuAction(page, "writer-archive").click();
        await page.locator(".b3-dialog--open #confirmDialogConfirmBtn").click();
        await expect(group(second).getByText(/Archived: New title/)).toBeVisible();
        await expect(writer.locator('[data-act="chapter"]')).toBeHidden();
        await group(second).locator(".manuscript-more").click();
        await menuAction(page, "writer-archive").click();
        await expect(group(second).getByText("New title", {exact: true})).toBeVisible();
        await expect(prose).toContainText("Other notebook");
        await close();
        await expect(original.getByText("Zebra", {exact: true})).toBeVisible();
        expect(await shelf.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.screenshot({path: path.join(app.artifactDir, "manuscripts-sidebar.png")});
        expect(errors).toEqual([]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Writing tab keeps scenes, formatting, cursor and publication text after closing", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const shelf = page.locator(".manuscript-shelf:visible");
        await shelf.locator("summary").click();
        await shelf.locator(".manuscript-shelf__new").first().click();
        const writer = page.locator(".writer:visible");
        const control = key => writer.locator(`[data-act="${key}"]`);
        const prose = writer.locator(".protyle-wysiwyg");
        const start = writer.getByText("Start writing", {exact: true});
        await writer.getByLabel("Manuscript title").fill("Night crossing");
        await start.click();
        const ready = async () => {
            await expect.poll(() => prose.evaluate(el => el.contains(getSelection().anchorNode))).toBe(true);
        };
        await ready();
        await page.keyboard.type("First chapter");
        await page.keyboard.press("Control+z");
        await expect(prose).not.toContainText("First chapter");
        await page.keyboard.press("Control+y");
        await expect(prose).toContainText("First chapter");
        await control("scene").click();
        await writer.getByLabel("Chapter or scene title").fill("At sea");
        await writer.getByLabel("Folder", {exact: true}).fill("Part one");
        await start.click();
        await expect(control("heading")).toHaveText("At sea");
        await ready();
        await page.keyboard.type("Distant lights");
        await prose.getByText("Distant lights").dblclick({position: {x: 76, y: 10}});
        await expect.poll(() => page.evaluate(() => getSelection().toString())).toBe("lights");
        await page.keyboard.press("Control+b");
        await expect(prose.locator('[data-type~="strong"]')).toHaveText("lights");
        await page.keyboard.press("Home");
        await page.keyboard.press("ArrowRight");
        await expect(writer.locator(".writer__status small")).toContainText("4 words");
        await page.screenshot({path: path.join(app.artifactDir, "writer.png")});
        await page.locator(".layout-tab-bar .item--focus").filter({hasText: "Night crossing"}).first().click({button: "middle"});
        await expect(writer).toHaveCount(0);
        await shelf.getByText("Night crossing", {exact: true}).click();
        await expect(control("heading")).toHaveText("At sea");
        await ready();
        await page.keyboard.type("X");
        await expect(prose).toContainText("DXistant lights");
        await writer.locator(".writer__parts").getByText("Chapter 1").click();
        await expect(prose).toContainText("First chapter");
        await control("publish").click();
        const proof = page.frameLocator(".writing-desk iframe");
        await expect(proof.locator("body")).toContainText("DXistant lights");
        await expect(proof.locator("body")).toContainText("First chapter");
        const publish = page.locator(".desk-guide--publish");
        await expect(publish.locator("main")).toBeHidden();
        await publish.getByText("Back to writing").click({trial: true});
        await page.screenshot({path: path.join(app.artifactDir, "publish.png")});
        await publish.locator("aside .writing-layout summary").click();
        await publish.locator("aside .writing-layout input").first().fill("River Smith");
        await expect(publish.locator("iframe")).toBeHidden();
        await expect(publish.locator('[data-w="html"]')).toBeDisabled();
        await publish.getByRole("button", {name: "Save changes"}).click();
        await expect(proof.locator("body")).toContainText("River Smith");
        await page.setViewportSize({width: 480, height: 560});
        await expect(publish.locator("aside")).toBeVisible();
        await expect(publish.locator("iframe")).toBeVisible();
        await page.screenshot({path: path.join(app.artifactDir, "publish-compact.png")});
        await publish.getByText("Back to writing").click();
        await expect(publish).toHaveCount(0);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Writing tab retries a lost acknowledgement and respects pinned and excluded sections", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const shelf = page.locator(".manuscript-shelf:visible");
        const writer = page.locator(".writer:visible");
        const prose = writer.locator(".protyle-wysiwyg");
        const action = key => writer.locator(`[data-act="${key}"]`);
        let writes = 0;
        let creates = 0;
        page.on("request", request => {
            if (request.url().endsWith("/api/filetree/createDoc")) creates++;
        });
        page.on("request", request => {
            if (request.url().endsWith("/api/knowledge/desktop") && request.postDataJSON().action === "save_manuscript") writes++;
        });
        await page.evaluate(() => {
            const original = window.fetch;
            window.fetch = async (...args) => {
                const response = await original(...args);
                if (response.url.endsWith("/api/knowledge/desktop") && JSON.parse(args[1].body).action === "save_manuscript" &&
                    (await response.clone().json()).code === 0) {
                    window.fetch = original;
                    throw new Error("Lost acknowledgement");
                }
                return response;
            };
        });
        await shelf.locator("summary").click();
        await shelf.locator(".manuscript-shelf__new").first().click();
        await writer.getByLabel("Manuscript title").fill("Glass house");
        await page.screenshot({path: path.join(app.artifactDir, "writer-create.png")});
        await writer.getByText("Start writing", {exact: true}).click();
        await action("retry").click();
        await expect.poll(() => prose.evaluate(el => el.contains(getSelection().anchorNode))).toBe(true);
        expect([creates, writes]).toEqual([1, 1]);
        await page.keyboard.type("Garden walls");
        await expect(writer.getByRole("status")).toHaveText("Saved");
        const list = await api("/api/knowledge/call", {action: "manuscripts", notebook});
        expect(list.manuscripts).toHaveLength(1);
        const read = () => api("/api/knowledge/call", {action: "manuscripts", notebook, manuscriptID: list.manuscripts[0].id});
        const first = (await read()).draft;
        expect(first.sections).toHaveLength(1);
        expect(first.markdown).toContain("Garden walls");
        await page.reload({waitUntil: "domcontentloaded"});
        await expect(prose).toContainText("Garden walls", {timeout: 20000});
        await expect(writer.locator(".writer__bar strong")).toHaveText("Glass house");
        await action("research").click();
        await expect(page.locator(".writing-desk [data-library]")).toHaveAttribute("open", "");
        await page.keyboard.press("Escape");
        await expect(page.locator(".writing-desk")).toHaveCount(0);
        await action("chapter").click();
        await writer.getByLabel("Chapter or scene title").fill("Second chapter");
        await writer.getByText("Start writing", {exact: true}).click();
        await expect(action("heading")).toHaveText("Second chapter");
        await expect.poll(() => prose.evaluate(el => el.contains(getSelection().anchorNode))).toBe(true);
        await page.keyboard.type("Secret chapter");
        await action("review").click();
        const desk = page.locator(".writing-desk");
        await expect(desk.getByRole("heading", {name: "Second chapter"})).toBeVisible();
        await desk.getByText("Back to writing").click({trial: true});
        await page.screenshot({path: path.join(app.artifactDir, "review.png")});
        await desk.locator("section:visible").getByText("Chapter settings").click();
        await desk.getByLabel("Exclude from export").last().check();
        await desk.locator("nav").getByText("Chapter 1").click();
        await desk.locator("section:visible").getByText("Chapter settings").click();
        await desk.getByLabel("Pin version").first().check();
        await desk.locator('[data-w="save"]').click();
        await expect(desk.locator('[data-w="save"]')).toBeDisabled();
        await page.keyboard.press("Escape");
        await expect(desk).toHaveCount(0);
        await writer.locator(".writer__parts").getByText("Chapter 1").click();
        await expect(writer.locator(".writer__sheet > pre")).toContainText("Garden walls");
        await expect(prose).toHaveCount(0);
        const final = (await read()).draft;
        expect(final.sections).toHaveLength(2);
        expect(final.sections[1].markdown).toContain("Secret chapter");
        expect(final.markdown).not.toContain("Secret chapter");
        expect(final.words).toBe(2);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Manuscript outline drags into, out of and between folders and safely removes sections", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const shelf = page.locator(".manuscript-shelf:visible");
        const writer = page.locator(".writer:visible");
        const outline = writer.locator(".writer__parts");
        const row = name => outline.locator(".writer__line").filter({hasText: new RegExp(`^${name}$`)});
        const choose = async (name, id) => {
            await row(name).locator(".manuscript-more").click();
            await expect(menuAction(page, `writer-${id}`)).toBeVisible();
            if (id === "into-0" || (id === "remove" && name === "Part A")) {
                await page.screenshot({path: path.join(app.artifactDir, `menu-${id}.png`), animations: "disabled"});
            }
            await menuAction(page, `writer-${id}`).click();
        };
        const add = async (key, title) => {
            if (key) await writer.locator(`[data-act="${key}"]`).click();
            const input = writer.locator("form input").first();
            await input.fill(title);
            await input.press("Enter");
            await expect(row(key ? title : "Chapter 1")).toBeVisible();
        };
        await shelf.locator("summary").click();
        await shelf.locator(".manuscript-shelf__new").first().click();
        await add("", "River");
        await add("chapter", "Bridge");
        await add("scene", "Bank");
        await add("folder", "Part A");
        await add("folder", "Part B");
        const id = (await api("/api/knowledge/call", {action: "manuscripts", notebook})).manuscripts[0].id;
        const read = async () => (await api("/api/knowledge/call", {action: "manuscripts", notebook, manuscriptID: id})).draft;
        const order = async () => (await read()).sections?.map(p => `${p.folder || ""}/${p.heading}`) || [];
        const original = await read();
        expect(original.sections).toHaveLength(3);
        expect(original.emptyFolders.map(f => f.name)).toEqual(["Part A", "Part B"]);
        const drag = async (from, to, y = 14) => {
            await row(from).dragTo(to, {sourcePosition: {x: 22, y: 12}, targetPosition: {x: 24, y}});
            await expect(writer).not.toHaveAttribute("inert", "");
        };
        let reject = true;
        await page.route("**/api/knowledge/desktop", route => {
            if (reject && route.request().postDataJSON().action === "save_manuscript") {
                reject = false;
                return route.fulfill({json: {code: -1, msg: "Order rejected"}});
            }
            return route.continue();
        });
        await drag("Bridge", row("Part A"));
        await expect(writer.getByRole("status")).toHaveText("Order rejected");
        expect(await order()).toEqual(["/Chapter 1", "/Bridge", "/Bank"]);
        await writer.getByText("Retry", {exact: true}).click();
        await expect.poll(order).toEqual(["/Chapter 1", "/Bank", "Part A/Bridge"]);
        await drag("Bank", row("Part A"));
        await expect.poll(order).toEqual(["/Chapter 1", "Part A/Bridge", "Part A/Bank"]);
        await drag("Bank", row("Bridge"), 2);
        await expect.poll(order).toEqual(["/Chapter 1", "Part A/Bank", "Part A/Bridge"]);
        await drag("Part A", row("Chapter 1"), 2);
        await expect.poll(order).toEqual(["Part A/Bank", "Part A/Bridge", "/Chapter 1"]);
        await drag("Bank", outline.locator(".writer__folder-empty"));
        await expect.poll(order).toEqual(["Part A/Bridge", "/Chapter 1", "Part B/Bank"]);
        await drag("Bank", outline.locator(".writer__drop"));
        await expect.poll(order).toEqual(["Part A/Bridge", "/Chapter 1", "/Bank"]);
        const confirm = page.locator(".b3-dialog--open #confirmDialogConfirmBtn");
        const remove = name => choose(name, "remove");
        await remove("Part A");
        await confirm.click();
        await expect.poll(order).toEqual(["/Bridge", "/Chapter 1", "/Bank"]);
        await remove("Bridge");
        await page.locator(".b3-dialog--open #cancelDialogConfirmBtn").click();
        await expect(confirm).toHaveCount(0);
        expect(await order()).toHaveLength(3);
        await remove("Bridge");
        await confirm.click();
        await expect.poll(order).toEqual(["/Chapter 1", "/Bank"]);
        expect((await api("/api/block/getBlockInfo", {id: original.sections[1].object})).box).toBe(notebook);
        await page.reload({waitUntil: "domcontentloaded"});
        await expect(row("Part B")).toBeVisible();
        await expect(row("Bridge")).toHaveCount(0);
        await page.screenshot({path: path.join(app.artifactDir, "outline.png")});
        await choose("Bank", "into-0");
        await expect.poll(order).toEqual(["/Chapter 1", "Part B/Bank"]);
        await choose("Bank", "out");
        await expect.poll(order).toEqual(["/Chapter 1", "/Bank"]);
        await choose("Bank", "up");
        await expect.poll(order).toEqual(["/Chapter 1", "/Bank"]);
        await expect.poll(async () => (await read()).emptyFolders[0].index).toBe(2);
        await choose("Bank", "up");
        await expect.poll(order).toEqual(["/Bank", "/Chapter 1"]);
        for (const name of ["Part B", "Bank", "Chapter 1"]) {
            await remove(name);
            await confirm.click();
            await expect(row(name)).toHaveCount(0);
        }
        await expect(writer.getByText("Start your first chapter")).toBeVisible();
        await expect.poll(order).toEqual([]);
        for (const section of original.sections) {
            expect((await api("/api/block/getBlockInfo", {id: section.object})).box).toBe(notebook);
        }
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Manuscript planner keeps chapter notes, passages, settings and private book tasks across reload", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const object = await createDoc(app, "East pier", "🌊 The last ferry");
        const call = (action, args = {}) => api("/api/knowledge/call", {action, notebook, ...args});
        const first = await call("save_manuscript", {revision: (await call("manuscripts")).revision, manuscript: {title: "Harbor",
            sections: [{object, heading: "East pier", notes: "Original private reminder"}]}});
        const read = async () => (await call("manuscripts", {manuscriptID: first.draft.id})).draft;
        const shelf = page.locator(".manuscript-shelf:visible");
        await shelf.locator("summary").click();
        await shelf.getByText("Harbor", {exact: true}).click();
        const writer = page.locator(".writer:visible");
        const panel = page.locator(".planner:visible");
        const action = name => panel.getByRole("button", {name, exact: true});
        const value = name => panel.getByLabel(name, {exact: true});
        const add = async (title, scope) => {
            await action("Add note").click();
            await value("Note title").fill(title);
            await value("Category").fill("Timeline");
            await value("Priority").selectOption("high");
            if (scope !== undefined) await value("Applies to").selectOption(scope);
        };
        await writer.locator('[data-act="notes"]').click();
        await expect(panel).toContainText("Original private reminder");
        await add("Private timeline");
        await panel.getByText("Link a passage", {exact: true}).click();
        await value("Select a passage").evaluate(el => el.setSelectionRange(el.value.indexOf("last"), el.value.length));
        await action("Attach selected text").click();
        await page.route("**/api/knowledge/desktop", route => route.fulfill({json: {code: -1, msg: "Write refused"}}), {times: 1});
        await action("Save").click();
        await expect(panel.getByRole("alert")).toHaveText("Write refused");
        await expect(value("Note title")).toHaveValue("Private timeline");
        await action("Save").click();
        await add("Private rewrite");
        await action("Save").click();
        await add("Private ending", "");
        await action("Save").click();
        await value("Applies to").selectOption("*");
        await expect(panel.locator("article")).toHaveCount(4);
        await panel.getByPlaceholder("Search titles, notes or passages").fill("last ferry");
        await expect(panel.locator("article")).toHaveCount(1);
        await value("Mark complete").click();
        await expect(value("Mark incomplete")).toBeChecked();
        await panel.getByPlaceholder("Search titles, notes or passages").clear();
        await action("Private rewrite").click();
        await value("Details").fill("Check the train timetable");
        await action("Save").click();
        await expect(panel).toContainText("Check the train timetable");
        await page.screenshot({path: path.join(app.artifactDir, "notes.png"), animations: "disabled"});
        await action("Back to writing").click();
        await expect(panel).toHaveCount(0);
        await writer.locator(".writer__line .manuscript-more").click();
        await menuAction(page, "writer-settings").click();
        await value("Section goal").fill("2400");
        await value("Editorial stage").selectOption("review");
        await value("Citation for publication").fill("Pier log");
        await action("Save").click();
        await expect(panel.locator("tbody")).toContainText("2400");
        await expect(panel.locator("tbody")).toContainText("In review");
        await page.screenshot({path: path.join(app.artifactDir, "overview.png"), animations: "disabled"});
        await action("Back to writing").click();
        await expect(panel).toHaveCount(0);
        await page.reload({waitUntil: "domcontentloaded"});
        await writer.locator('[data-act="overview"]').click();
        await panel.locator("tbody td").nth(3).getByRole("button").click();
        await expect(panel.locator("article")).toHaveCount(2);
        await panel.locator("article").filter({hasText: "Private rewrite"}).getByText("Delete").click();
        await page.locator(".b3-dialog--open #confirmDialogConfirmBtn").click();
        await expect(panel.locator("article")).toHaveCount(1);
        const draft = await read();
        expect(draft.editorialNotes).toHaveLength(1);
        expect(draft.sections[0].editorialNotes).toMatchObject([{title: "Private timeline", priority: "high", quote: "last ferry", start: 6, done: true}]);
        expect(draft.sections[0].notes).toBe("Original private reminder");
        expect(draft.markdown).toContain("Pier log");
        expect(draft.markdown.toLowerCase()).not.toContain("private");
        expect(draft.html.toLowerCase()).not.toContain("private");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Close warnings and shared confirmations keep readable contrast in both themes", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const contrast = locator => locator.evaluate(el => {
            const light = color => color.match(/\d+/g).slice(0, 3).map(s => Number(s) / 255)
                .map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
                .reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
            const composite = node => {
                const [r, g, b, alpha = 1] = getComputedStyle(node).backgroundColor.match(/[\d.]+/g).map(Number);
                if (alpha === 1) return [r, g, b];
                const under = composite(node.parentElement);
                return [r, g, b].map((v, i) => Math.round(v * alpha + under[i] * (1 - alpha)));
            };
            const a = light(getComputedStyle(el).color);
            const b = light(composite(el).join(","));
            return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        });
        let forced = 0;
        await page.route("**/api/system/exit", route => {
            if (route.request().postDataJSON().force) forced++;
            return route.fulfill({json: {code: 1, msg: 'Close warning <button class="b3-button b3-button--white">Exit</button>', data: {closeTimeout: 0}}});
        });
        await page.evaluate(() => window.scribli.config.appearance.closeButtonBehavior = 0);
        const shelf = page.locator(".manuscript-shelf:visible");
        await shelf.locator("summary").click();
        await shelf.locator(".manuscript-shelf__new").first().click();
        await page.getByLabel("Manuscript title").fill("Contrast");
        await page.keyboard.press("Enter");
        const writer = page.locator(".writer:visible");
        await expect(writer.locator(".writer__line")).toBeVisible();
        for (const theme of ["light", "dark"]) {
            if (await page.locator("html").getAttribute("data-theme-mode") !== theme) {
                await page.locator("#barMode").click();
                await menuAction(page, theme === "dark" ? "themeDark" : "themeLight").click();
            }
            await expect(page.locator("html")).toHaveAttribute("data-theme-mode", theme);
            await page.locator("#closeWindow").click();
            const warning = page.locator(".b3-snackbar--error:not([data-closing])").filter({hasText: "Close warning"});
            await expect(warning).toBeVisible();
            expect(await contrast(warning.getByRole("alert"))).toBeGreaterThan(4.5);
            expect(await contrast(warning.locator(".b3-button"))).toBeGreaterThan(4.5);
            await page.screenshot({path: path.join(app.artifactDir, `close-${theme}.png`), animations: "disabled"});
            await warning.locator(".b3-snackbar__close").click();
            await writer.locator(".writer__line .manuscript-more").click();
            await menuAction(page, "writer-remove").click();
            const prompt = page.locator('[data-key="dialog-confirm"].b3-dialog--open .b3-dialog__container');
            await expect(prompt).toBeVisible();
            for (const key of [".b3-dialog__header", ".ft__breakword", "#cancelDialogConfirmBtn", "#confirmDialogConfirmBtn"]) {
                expect(await contrast(prompt.locator(key)), `${theme} ${key}`).toBeGreaterThan(4.5);
            }
            await page.screenshot({path: path.join(app.artifactDir, `confirm-${theme}.png`), animations: "disabled"});
            await prompt.locator("#cancelDialogConfirmBtn").click();
            await expect(prompt).toHaveCount(0);
        }
        expect(forced).toBe(0);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Long chapter review links highlighted passages to searchable conversations without losing drafts", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {api, page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const paragraphs = Array.from({length: 50}, (_, i) =>
            `Mile ${i + 1}. The ferry crossed the estuary in silence. Beyond the breakwater, a solitary light traced a path through the fog.`);
        const object = await createDoc(app, "The passage", "🌊 At dawn.\n\n" + paragraphs.join("\n\n"));
        const call = (action, args = {}) => api("/api/knowledge/call", {action, notebook, ...args});
        const initial = await call("manuscripts");
        let result = await call("save_manuscript", {revision: initial.revision, manuscript: {title: "Night ferry",
            sections: [{heading: "The passage", object}]}});
        const part = result.draft.sections[0];
        expect(part.words).toBeGreaterThan(1000);
        const manuscriptID = result.draft.id;
        const post = async editorial => {
            result = await call("editorial", {manuscriptID, revision: result.revision, editorial: {section: part.id, ...editorial}});
        };
        for (let i = 0; i < 8; i++) {
            const quote = `Mile ${1 + i * 7}. The ferry`;
            const start = Array.from(part.markdown.slice(0, part.markdown.indexOf(quote))).length;
            await post({operation: "comment", start, quote, hash: part.hash, text: `Check the timing at stop ${i + 1}`});
            const id = result.draft.sections[0].threads.at(-1).id;
            for (let j = 0; j < 6; j++) {
                await post({operation: "reply", id, text: `Stop ${i + 1}, reply ${j + 1}: compare with the previous crossing.`});
            }
        }
        const shelf = page.locator(".manuscript-shelf:visible");
        await shelf.locator("summary").click();
        await shelf.getByText("Night ferry", {exact: true}).click();
        await page.locator('.writer:visible [data-act="review"]').click();
        const desk = page.locator(".desk-guide--review");
        const reader = desk.locator(".review-reader");
        const rail = desk.locator(".review-rail");
        const items = rail.locator(".review-item");
        const reply = rail.getByPlaceholder("Reply", {exact: true});
        await expect(items).toHaveCount(8);
        await expect(reader.locator("mark")).toHaveCount(8);
        await expect(reader.locator("mark").last()).toHaveText("Mile 50. The ferry");
        await expect(rail.locator("article")).toHaveCount(0);
        await desk.getByText("Back to writing").click({trial: true});
        await expect.poll(() => reader.evaluate(el => {
            const side = el.nextElementSibling.getBoundingClientRect();
            const area = el.getBoundingClientRect();
            return area.width >= 440 && area.height >= 400 && area.right <= side.left && Math.abs(area.top - side.top) < 2;
        })).toBe(true);
        await page.screenshot({path: path.join(app.artifactDir, "long-chapter.png")});
        await rail.getByPlaceholder("Search passages and replies").fill("Stop 8, reply 3");
        await expect(items).toHaveCount(1);
        await items.first().click();
        await expect(reader.locator("mark.current")).toBeInViewport();
        await expect(rail.locator(".review-history p")).toHaveCount(7);
        await reply.fill("A draft for the final crossing");
        await rail.getByText("Back to discussions").click();
        await rail.getByPlaceholder("Search passages and replies").clear();
        await items.first().click();
        await rail.getByRole("button", {name: "Next discussion"}).click();
        await expect(reader.locator("mark.current")).toHaveText("Mile 8. The ferry");
        await reader.locator("mark").last().click();
        await expect(reply).toHaveValue("A draft for the final crossing");
        const scroll = await reader.evaluate(el => el.scrollTop);
        expect(scroll).toBeGreaterThan(0);
        await rail.getByRole("button", {name: "Reply", exact: true}).click();
        await expect(rail.locator(".review-history p")).toHaveCount(8);
        await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBe(scroll);
        await page.screenshot({path: path.join(app.artifactDir, "long-thread.png")});
        await rail.getByText("Resolve comment").click();
        await expect(items).toHaveCount(7);
        await rail.getByLabel("Discussions", {exact: true}).selectOption("closed");
        await items.first().click();
        await rail.getByText("Reopen thread").click();
        await expect(reply).toBeVisible();
        await reader.locator("mark").first().click();
        const word = await reader.evaluate(el => {
            const range = document.createRange();
            const node = el.querySelector("mark").nextSibling;
            range.setStart(node, 1);
            range.setEnd(node, 8);
            const rect = range.getBoundingClientRect();
            return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
        });
        await page.mouse.dblclick(word.x, word.y);
        await expect(rail.locator("q")).toContainText("crossed");
        await rail.locator("[data-proposal]").fill("New passage comment");
        await rail.getByText("Add comment", {exact: true}).click();
        await expect(rail.locator(".review-history")).toContainText("New passage comment");
        const saved = (await call("manuscripts", {manuscriptID})).draft.sections[0];
        expect(saved.threads).toHaveLength(9);
        expect(saved.threads.at(-1).quote.trim()).toBe("crossed");
        expect(saved.markdown).toBe(part.markdown);
        await page.setViewportSize({width: 480, height: 560});
        await reply.click();
        expect(await desk.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.screenshot({path: path.join(app.artifactDir, "review-small.png")});
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Manuscript review retains parallel editorial drafts and exports only the reviewed proof", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const doc = await createDoc(app, "Shore report", "Tidal pools");
        await openDoc(app, doc, "Shore report");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click();
        await menuAction(page, "addToManuscript").click();
        await page.locator(".manuscript-picker").getByRole("button", {name: "New manuscript", exact: true}).click();
        const desk = page.locator(".writing-desk");
        const action = key => desk.locator(`[data-w="${key}"]`);
        const section = desk.locator("main section").first();
        const review = section.locator(".writing-review");
        const proposal = review.locator("[data-proposal]");
        const edit = review.getByLabel("Edit proposed text");
        const reply = review.getByPlaceholder("Reply", {exact: true});
        const confirm = page.locator('[data-key="dialog-confirm"]:not([inert]) #confirmDialogConfirmBtn');
        await expect(desk.getByLabel("Section source", {exact: true})).toHaveValue(doc);
        await desk.getByLabel("Manuscript title", {exact: true}).fill("Shore: report");
        await action("add").click();
        await action("save").click();
        await expect(section.locator("pre")).toContainText("Tidal pools");
        await desk.getByText("Back to writing").click();
        await expect(desk).toHaveCount(0);
        const writer = page.locator(".writer:visible");
        await writer.locator('[data-act="focus"]').click();
        await expect(writer.locator("nav")).toBeHidden();
        await writer.locator('[data-act="focus"]').click();
        await writer.locator('[data-act="review"]').click();
        await review.locator(".review-reader").evaluate(el => {
            window.getSelection().setBaseAndExtent(el.firstChild, 0, el.firstChild, 5);
            el.dispatchEvent(new MouseEvent("mouseup"));
        });
        await proposal.fill("Check opening");
        await review.getByText("Track changes in Markdown").click();
        await edit.fill("First attempt");
        await review.getByRole("button", {name: "Reset proposed text"}).press("Enter");
        await expect(edit).toBeFocused();
        await expect(edit).toHaveValue("Tidal pools");
        await expect(proposal).toHaveValue("Check opening");
        await expect(review.getByText("Submit as one suggestion")).toBeDisabled();
        await edit.fill("Fresh pools");
        await expect(section.locator("[data-planner]")).toBeDisabled();
        await edit.press("Escape");
        await expect(confirm).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(edit).toHaveValue("Fresh pools");
        await review.getByText("Add comment", {exact: true}).click();
        await expect(reply).toBeVisible();
        await reply.fill("Internal reply");
        await review.getByText("Back to discussions").click();
        await review.getByText("Unsent", {exact: true}).click();
        await expect(edit).toHaveValue("Fresh pools");
        await expect(proposal).toHaveValue("");
        await review.getByText("Back to discussions").click();
        await review.locator(".review-item").click();
        await section.getByText("Chapter settings").click();
        await section.getByLabel("Section goal").fill("500");
        await action("save").click();
        await expect(action("save")).toBeDisabled();
        await expect(reply).toHaveValue("Internal reply");
        await page.route("**/api/knowledge/desktop", route => route.fulfill({json: {code: -1, msg: "Reply rejected"}}), {times: 1});
        await review.getByRole("button", {name: "Reply", exact: true}).click();
        await expect(desk.locator('[role="status"]').first()).toHaveText("Reply rejected");
        await expect(reply).toHaveValue("Internal reply");
        await review.getByRole("button", {name: "Reply", exact: true}).click();
        await expect(review).toContainText("Internal reply");
        await expect(reply).toHaveValue("");
        await review.getByText("Back to discussions").click();
        await review.getByText("Unsent", {exact: true}).click();
        await expect(edit).toHaveValue("Fresh pools");
        await review.getByText("Submit as one suggestion").click();
        await expect(review.locator(".review-body article ins")).toHaveText("Fresh");
        await desk.getByText("Back to writing").click();
        await expect(desk).toHaveCount(0);
        await writer.locator('[data-act="publish"]').click();
        await page.evaluate(() => {
            window.proofDownloads = [];
            const click = HTMLAnchorElement.prototype.click;
            HTMLAnchorElement.prototype.click = function() {
                if (!this.href.startsWith("blob:")) return click.call(this);
                const file = this.download;
                fetch(this.href).then(res => res.text()).then(body => window.proofDownloads.push({file, body}));
            };
        });
        await expect(action("download")).toBeEnabled();
        await action("download").press("Enter");
        await expect(confirm).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(action("download")).toBeFocused();
        expect(await page.evaluate(() => window.proofDownloads.length)).toBe(0);
        for (const key of ["download", "html"]) {
            await action(key).click();
            await confirm.click();
        }
        await expect.poll(() => page.evaluate(() => window.proofDownloads.length)).toBe(2);
        const downloads = await page.evaluate(() => window.proofDownloads);
        expect(downloads.map(d => d.file).sort()).toEqual(["Shore_ report.html", "Shore_ report.md"]);
        for (const {body} of downloads) {
            expect(body).toContain("Tidal pools");
            expect(body).not.toMatch(/Private only|Internal reply|Fresh pools|Check opening/);
        }
        const frame = desk.locator("iframe");
        expect(downloads.find(d => d.file.endsWith(".html")).body).toBe(await frame.evaluate(el => el.srcdoc));
        await expect(action("print")).toBeEnabled();
        await frame.evaluate(el => {
            el.contentWindow.print = () => { el.dataset.printed = el.contentDocument.body.textContent; };
        });
        await action("print").press("Enter");
        await expect(frame).toHaveAttribute("data-printed", /Tidal pools/);
        await expect(frame).toBeVisible();
        await desk.locator("[data-warnings] button").first().click();
        await expect(page.locator(".desk-guide--review .review-reader")).toBeVisible();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Add existing retries source searches and protects draft sections during close and save", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const doc = await createDoc(app, "Estuary writing", "Shorebirds at low tide");
        await openDoc(app, doc, "Estuary writing");
        const desk = page.locator(".writing-desk");
        const action = key => desk.locator(`[data-w="${key}"]`);
        const source = desk.getByLabel("Section source", {exact: true});
        const search = desk.locator("input[type=search]");
        const title = desk.getByLabel("Manuscript title", {exact: true});
        const status = desk.locator('[role="status"]').first();
        const section = desk.locator("main section");
        let reject = "manuscripts";
        let writes = 0;
        let release;
        await page.route("**/api/knowledge/desktop", async route => {
            const {action} = route.request().postDataJSON();
            if (action === "save_manuscript") writes++;
            if (action === reject) {
                reject = "";
                return route.fulfill({json: {code: -1, msg: `Rejected ${action}`}});
            }
            if (action === "save_manuscript" && writes === 2) await new Promise(resolve => { release = resolve; });
            await route.continue();
        });
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click();
        await menuAction(page, "addToManuscript").click();
        await page.locator(".manuscript-picker").getByText("Retry").click();
        await page.locator(".manuscript-picker").getByRole("button", {name: "New manuscript", exact: true}).click();
        await expect(source).toHaveValue(doc);
        await title.fill("Estuary field guide");
        await search.fill("Estuary writing");
        await expect(action("add")).toBeDisabled();
        reject = "query";
        await search.press("Enter");
        await expect(status).toContainText("Rejected query");
        await expect(action("add")).toBeDisabled();
        await expect(source.locator("option")).toHaveCount(0);
        await desk.getByRole("button", {name: "Retry"}).press("Enter");
        await expect(source).toHaveValue(doc);
        await expect(status).toContainText("Unsaved");
        await action("add").press("Enter");
        const heading = section.getByPlaceholder("Optional heading");
        await heading.fill("Observations");
        await heading.press("Escape");
        const cancel = page.locator('[data-key="dialog-confirm"]:not([inert]) #cancelDialogConfirmBtn');
        await expect(cancel).toBeFocused();
        await cancel.press("Escape");
        await expect(heading).toBeFocused();
        await expect(heading).toHaveValue("Observations");
        await expect(action("download")).toHaveCount(0);
        reject = "save_manuscript";
        await action("save").press("Enter");
        await expect(status).toContainText("Rejected save_manuscript");
        await expect(title).toHaveValue("Estuary field guide");
        await expect(heading).toHaveValue("Observations");
        await action("save").press("Enter");
        await expect.poll(() => writes).toBe(2);
        await page.keyboard.press("Escape");
        await expect(desk).toHaveAttribute("aria-busy", "true");
        release();
        await expect(section.locator("pre").first()).toContainText("Shorebirds");
        await expect(action("save")).toBeDisabled();
        await page.setViewportSize({width: 480, height: 560});
        await action("split").click();
        await expect(desk.locator("iframe")).toBeVisible();
        await expect(action("split")).toHaveAttribute("aria-pressed", "true");
        await action("split").click();
        await expect(title).toBeVisible();
        await expect(page.locator(".b3-snackbar").filter({hasText: "Rejected"})).toHaveCount(0);
        await source.click({trial: true, timeout: 4000});
        await action("add").click({trial: true, timeout: 4000});
        expect(await desk.locator("aside").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        await page.screenshot({path: path.join(app.artifactDir, "writing-compact.png"), animations: "disabled"});
        await title.fill("Unsaved title");
        await action("reload").click();
        await cancel.click();
        await expect(title).toHaveValue("Unsaved title");
        await page.mouse.click(2, 300);
        await expect(cancel).toBeFocused();
        await page.locator('[data-key="dialog-confirm"]:not([inert]) #confirmDialogConfirmBtn').click();
        await expect(desk).toHaveCount(0);
        expect(writes).toBe(2);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Outline moves preserve branches through cancellation, rejection, keyboard retry and Undo", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Survey outline", "# North\n\n## Heron\n\nReeds\n\n# South\n\n## Otter\n\nRiver");
        await openDoc(app, id, "Survey outline");
        const panel = page.locator(".sy__outline:visible");
        if (!await panel.isVisible()) await page.locator('.dock__item[data-type="outline"]:visible').click();
        const rows = panel.locator("li[data-node-id] > .b3-list-item__text");
        const row = name => panel.locator("li[data-node-id]").filter({hasText: name}).first();
        const editor = page.locator(".protyle-wysiwyg:visible").filter({hasText: "Reeds"}).first();
        const headings = editor.locator('[data-type="NodeHeading"]');
        const start = ["North", "Heron", "South", "Otter"];
        const moved = ["South", "Otter", "North", "Heron"];
        await panel.locator('[data-type="expand"]').click();
        await expect(rows).toHaveText(start);
        const drag = async (from, to, ratio, cancel = false) => {
            const a = await row(from).boundingBox();
            const b = await row(to).boundingBox();
            await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
            await page.mouse.down();
            await page.mouse.move(b.x + b.width / 2, b.y + b.height * ratio);
            if (cancel) await page.keyboard.press("Escape");
            await page.mouse.up();
            await expect(panel.locator("#dragGhost,.dragover,.dragover__top,.dragover__bottom")).toHaveCount(0);
        };
        const saved = async () => (await getBlockKramdown(app, id)).kramdown.replace(/^\{:[^}]*\bid="([^"]+)"[^}]*\}$/gm, "$1");
        const original = await saved();
        const north = await row("North").getAttribute("data-node-id");
        const heron = await row("Heron").getAttribute("data-node-id");
        const invalid = await page.evaluate(async ({north, heron}) => (await fetch("/api/transactions", {
            method: "POST", body: JSON.stringify({session: "outline-test", app: "outline-test", transactions: [{
                doOperations: [{action: "moveOutlineHeading", id: north, parentID: heron}],
            }]}),
        })).json(), {north, heron});
        expect(invalid.code).not.toBe(0);
        let writes = 0;
        await page.route("**/api/transactions", route => {
            if (route.request().postDataJSON().transactions[0].doOperations[0].action === "moveOutlineHeading" && ++writes === 1) {
                return route.fulfill({json: {code: -1, msg: "Outline interrupted"}});
            }
            return route.continue();
        });
        await panel.locator('[data-type="expand"]').click();
        await expect(row("Heron")).toBeVisible();
        await drag("North", "Heron", .5);
        await drag("North", "South", .92, true);
        expect(writes).toBe(0);
        await drag("North", "South", .92);
        await expect(page.getByText(/Outline interrupted/).first()).toBeVisible();
        await expect(rows).toHaveText(start);
        expect(await saved()).toBe(original);
        expect(await headings.first().evaluate(el => el.firstElementChild.isContentEditable)).toBe(true);
        await row("North").press("Alt+ArrowDown");
        await expect(rows).toHaveText(moved);
        await expect(headings).toHaveText(moved);
        expect(await saved()).toMatch(/South[\s\S]*Otter[\s\S]*River[\s\S]*North[\s\S]*Heron[\s\S]*Reeds/);
        await headings.first().click();
        await page.keyboard.press("Control+z");
        await expect(rows).toHaveText(start);
        await expect(headings).toHaveText(start);
        await expect.poll(saved).toBe(original);
        expect((await api("/api/transactions/undoState", {rootID: id})).canRedo).toBe(true);
        await expect.poll(() => editor.evaluate(el => el.contains(document.activeElement))).toBe(true);
        await page.keyboard.press("Control+y");
        await expect.poll(saved).toMatch(/South[\s\S]*Otter[\s\S]*River[\s\S]*North/);
        await expect(rows).toHaveText(moved);
        await expect(headings).toHaveText(moved);
        await drag("North", "South", .05);
        await expect(rows).toHaveText(start);
        await expect.poll(saved).toBe(original);
        expect(writes).toBe(3);
        await drag("South", "North", .5);
        await expect.poll(saved).toMatch(/# North[\s\S]*## South[\s\S]*### Otter[\s\S]*River[\s\S]*## Heron/);
        await expect(headings).toHaveText(["North", "South", "Otter", "Heron"]);
        await headings.first().click();
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toBe(original);
        await expect(headings).toHaveText(start);
        expect(writes).toBe(4);
        await page.locator('.protyle-breadcrumb:visible [data-type="readonly"]').last().click();
        await expect(editor).toHaveAttribute("data-readonly", "true");
        await row("North").press("Alt+ArrowDown");
        await drag("North", "South", .92);
        expect(await saved()).toBe(original);
        expect(writes).toBe(4);
        expect((await api("/api/attr/getBlockAttrs", {id: north})).id).toBe(north);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Outline restores skipped levels and rejects filtered and stale moves", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Uneven levels", "# Atlas\n\n### Marsh\n\n##### Frog\n\nBody\n\n## Fen\n\n# Coast");
        await openDoc(app, id, "Uneven levels");
        const panel = page.locator(".sy__outline:visible");
        if (!await panel.isVisible()) await page.locator('.dock__item[data-type="outline"]:visible').click();
        const row = name => panel.locator("li[data-node-id]").filter({hasText: name}).first();
        const editor = page.locator(".protyle-wysiwyg:visible").filter({hasText: "Body"}).first();
        const headings = editor.locator('[data-type="NodeHeading"]');
        const levels = () => headings.evaluateAll(nodes => nodes.map(node => node.dataset.subtype));
        const original = ["h1", "h3", "h5", "h2", "h1"];
        await expect.poll(levels).toEqual(original);
        await panel.locator('[data-type="expand"]').click();
        const marsh = row("Marsh");
        const fen = row("Fen");
        const fenID = await fen.getAttribute("data-node-id");
        const filter = panel.locator('[data-type="search"]');
        const input = panel.locator(".search__label");
        let release;
        let delay = false;
        let writes = 0;
        await page.route("**/api/transactions", async route => {
            if (route.request().postDataJSON().transactions[0].doOperations[0].action === "moveOutlineHeading") {
                writes++;
                if (delay) await new Promise(resolve => { release = resolve; });
            }
            await route.continue();
        });
        await filter.click();
        await input.fill("Marsh");
        await input.press("Enter");
        await expect(fen).toBeHidden();
        await marsh.press("Alt+ArrowDown");
        await filter.press("Enter");
        await input.fill("");
        await input.press("Enter");
        await input.press("Escape");
        await panel.locator('[data-type="expand"]').click();
        await expect(fen).toBeVisible();
        expect(writes).toBe(0);
        await marsh.press("Alt+ArrowDown");
        await expect(headings).toHaveText(["Atlas", "Fen", "Marsh", "Frog", "Coast"]);
        await expect.poll(levels).toEqual(["h1", "h2", "h2", "h4", "h1"]);
        await headings.first().click();
        await page.keyboard.press("Control+z");
        await expect.poll(levels).toEqual(original);
        await expect(headings).toHaveText(["Atlas", "Marsh", "Frog", "Fen", "Coast"]);
        await page.keyboard.press("Control+y");
        await expect.poll(levels).toEqual(["h1", "h2", "h2", "h4", "h1"]);
        await page.keyboard.press("Control+z");
        await expect.poll(levels).toEqual(original);
        await panel.locator('[data-type="expand"]').click();
        await expect(fen).toBeVisible();
        const dropInside = async (source, destination) => {
            const a = await source.boundingBox();
            const b = await destination.boundingBox();
            await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
            await page.mouse.down();
            await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
            await page.mouse.up();
        };
        await dropInside(row("Coast"), row("Atlas"));
        await expect(headings).toHaveText(["Atlas", "Coast", "Marsh", "Frog", "Fen"]);
        await expect.poll(levels).toEqual(["h1", "h3", "h3", "h5", "h2"]);
        await headings.first().click();
        await page.keyboard.press("Control+z");
        await expect.poll(levels).toEqual(original);
        await panel.locator('[data-type="expand"]').click();
        await dropInside(row("Coast"), row("Frog"));
        await expect.poll(levels).toEqual(["h1", "h3", "h5", "h6", "h2"]);
        await panel.locator('[data-type="expand"]').click();
        await expect(row("Coast")).toBeVisible();
        await dropInside(fen, row("Coast"));
        await expect(page.getByText(/push a heading below level 6/).first()).toBeVisible();
        expect(await levels()).toEqual(["h1", "h3", "h5", "h6", "h2"]);
        await headings.first().click();
        await page.keyboard.press("Control+z");
        await expect.poll(levels).toEqual(original);
        await panel.locator('[data-type="expand"]').click();
        delay = true;
        await marsh.press("Alt+ArrowDown");
        await expect.poll(() => writes).toBe(5);
        await updateBlock(app, fenID, "# Fen");
        await expect.poll(levels).toEqual(["h1", "h3", "h5", "h1", "h1"]);
        const response = page.waitForResponse(res => res.url().endsWith("/api/transactions") &&
            res.request().postDataJSON().transactions[0].doOperations[0].action === "moveOutlineHeading");
        release();
        expect((await (await response).json()).code).not.toBe(0);
        await expect(page.getByText(/The outline changed/).first()).toBeVisible();
        await expect(page.locator('[data-key="dialog-stateexcepted"]')).toHaveCount(0);
        await expect(headings).toHaveText(["Atlas", "Marsh", "Frog", "Fen", "Coast"]);
        expect((await getBlockKramdown(app, id)).kramdown).toMatch(/### Marsh[\s\S]*##### Frog[\s\S]*Body[\s\S]*# Fen/);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Outline filters restore folded branches and discard unsubmitted changes", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Field guide", "# North\n\n## Heron\n\n# South\n\n## Otter");
        await openDoc(app, id, "Field guide");
        const panel = page.locator(".sy__outline:visible");
        if (!await panel.isVisible()) await page.locator('.dock__item[data-type="outline"]:visible').click();
        const rows = panel.locator("li[data-treetype] > .b3-list-item__text:visible");
        await expect(rows).toContainText(["North", "South"]);
        await panel.locator('[data-type="collapse"]').press("Enter");
        await expect(rows).toHaveText(["North", "South"]);
        const filter = panel.locator('[data-type="search"]');
        await expect(filter).toHaveCSS("opacity", "1");
        await filter.press("Enter");
        const input = panel.locator(".search__label");
        await expect(input).toBeFocused();
        await input.fill("heron");
        await input.press("Enter");
        await expect(rows).toHaveText(["North", "Heron"]);
        await input.fill("south");
        await input.press("Escape");
        await expect(filter).toBeFocused();
        await expect(rows).toHaveText(["North", "Heron"]);
        await filter.press("Space");
        await input.fill("no species");
        await input.press("Enter");
        await expect(panel.getByRole("status")).toBeVisible();
        await input.fill("");
        await input.press("Enter");
        await expect(rows).toHaveText(["North", "South"]);
        await input.press("Escape");
        await panel.locator('[data-type="expand"]').press("Enter");
        await expect(rows).toHaveText(["North", "Heron", "South", "Otter"]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Backlinks keep the latest filter across slow searches, refresh failures and document changes", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Wetlands", "Study area");
        const alternate = await createDoc(app, "Other site", "Other site");
        for (const name of ["Heron", "Otter"]) await createDoc(app, name, `${name} ((${id} 'Wetlands'))`);
        await openDoc(app, id, "Wetlands");
        await expect.poll(async () => (await app.api("/api/ref/getBacklink2", {id, k: "", mk: ""})).linkRefsCount).toBe(2);
        const panel = await openTreeDock(page, "backlink");
        await page.screenshot({path: path.join(app.artifactDir, "backlinks.png"), animations: "disabled"});
        const rows = panel.locator(".backlinkList li[data-treetype] > .b3-list-item__text");
        await expect(rows).toHaveCount(2);
        const collapse = panel.locator('[data-type="collapse"]');
        const expand = panel.locator('[data-type="expand"]');
        const previews = panel.locator(".backlinkList .protyle[data-defid]");
        await expand.press("Enter");
        await expect(previews).toHaveCount(2);
        await collapse.press("Space");
        await expect(previews).toHaveCount(0);
        let resume;
        const gate = new Promise(resolve => {resume = resolve;});
        await page.route("**/api/ref/getBacklinkDoc", async route => {
            await gate;
            await route.continue();
        }, {times: 1});
        const delayed = page.waitForResponse(res => res.url().endsWith("/api/ref/getBacklinkDoc"));
        try {
            await rows.first().click();
            await expect(panel.locator(".backlinkList .b3-list-item__arrow[disabled]")).toHaveCount(1);
            await collapse.click();
        } finally {
            resume();
        }
        await (await delayed).finished();
        await expand.press("Enter");
        await expect(previews).toHaveCount(2);
        await collapse.press("Space");
        await expect(previews).toHaveCount(0);
        const filter = panel.locator('[data-type="search"]').first();
        const input = panel.locator(".search__label").first();
        await filter.press("Enter");
        let release;
        const hold = new Promise(resolve => {release = resolve;});
        await page.route("**/api/ref/getBacklink2", async route => {
            await hold;
            await route.continue();
        }, {times: 1});
        try {
            await input.fill("Heron");
            await input.press("Enter");
            await expect(panel.locator('[data-type="refresh"]')).toHaveAttribute("aria-busy", "true");
            await input.fill("Otter");
            await input.press("Enter");
        } finally {
            release();
        }
        await expect(rows).toHaveCount(1);
        await expect(rows).toContainText("Otter");
        await input.fill("draft");
        await input.press("Escape");
        await expect(input).toHaveValue("Otter");
        await page.route("**/api/ref/refreshBacklink", route => route.fulfill({
            json: {code: -1, msg: "Refresh interrupted", data: null},
        }), {times: 1});
        await panel.locator('[data-type="refresh"]').press("Space");
        await expect(panel.getByRole("alert")).toBeVisible();
        await expect(rows).toContainText("Otter");
        await panel.getByRole("button", {name: "Retry"}).click();
        await expect(panel.locator('[data-type="refresh"]')).toHaveAttribute("aria-busy", "false");
        await expect(rows).toContainText("Otter");
        await openDoc(app, alternate, "Other site");
        await expect(rows).toHaveCount(0);
        await openDoc(app, id, "Wetlands");
        await expect(rows).toContainText("Otter");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Local and global graph settings apply the latest input and recover after rejection", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "River habitat", "Observations");
        await createDoc(app, "River crossing", `Sample ((${id} 'River habitat'))`);
        await openDoc(app, id, "River habitat");
        for (const type of ["graph", "globalGraph"]) {
            const panel = await openTreeDock(page, type);
            const scope = type === "graph" ? "local" : "global";
            const endpoint = type === "graph" ? "/api/graph/getLocalGraph" : "/api/graph/getGraph";
            const refresh = panel.locator('[data-type="refresh"]');
            const menu = panel.locator('[data-type="menu"]');
            const settings = panel.locator(".graph__panel");
            await expect(settings).toHaveJSProperty("inert", true);
            await menu.press("Enter");
            await expect(menu).toHaveAttribute("aria-expanded", "true");
            const size = panel.getByRole("slider", {name: "Node size"});
            const initial = Number(await size.inputValue());
            let release;
            const hold = new Promise(resolve => {release = resolve;});
            await page.route(`**${endpoint}`, async route => {
                await hold;
                await route.continue();
            }, {times: 1});
            try {
                await size.press("Home");
                await size.press("ArrowRight");
                await size.press("ArrowRight");
                await expect(refresh).toHaveAttribute("aria-busy", "true");
            } finally {
                release();
            }
            await expect(refresh).toHaveAttribute("aria-busy", "false");
            const saved = async () => (await api("/api/system/getConf")).conf.graph[scope].d3.nodeSize;
            expect(await saved()).toBe(8);
            await size.press("Escape");
            await expect(menu).toBeFocused();
            await expect(settings).toHaveJSProperty("inert", true);
            await page.route(`**${endpoint}`, route => route.fulfill({json: {code: -1, msg: "Graph unavailable"}}), {times: 1});
            await refresh.press("Enter");
            await expect(panel.getByRole("alert")).toBeVisible();
            await panel.getByRole("button", {name: "Retry"}).click();
            await expect(refresh).toHaveAttribute("aria-busy", "false");
            await expect(panel.getByRole("alert")).toHaveCount(0);
            expect(await saved()).toBe(8);
            await menu.press("Space");
            await settings.getByRole("button", {name: "Reset"}).click();
            await expect.poll(saved).toBe(initial);
            await size.press("Escape");
            await panel.locator('[data-type="search"]').press("Enter");
            const input = panel.locator(".search__label");
            await input.fill("River");
            await input.press("Escape");
            await expect(input).toBeHidden();
            await expect(input).toHaveValue("");
            await expect(refresh).toHaveAttribute("aria-busy", "false");
            await expect(panel.locator(".graph__svg canvas")).toHaveCount(1);
            await page.screenshot({path: path.join(app.artifactDir, `${type}.png`), animations: "disabled"});
        }
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

const openTreeDock = async (page, type) => {
    const panel = page.locator(`.sy__${type}:visible`);
    if (!await panel.isVisible()) await page.locator(`.dock__item[data-type="${type}"]:visible`).click();
    await expect(panel.locator('[data-type="refresh"]')).toHaveAttribute("aria-busy", "false");
    await expect(panel.locator('[data-type="refresh"]')).toHaveCSS("opacity", "1");
    return panel;
};

test("Bookmark removal waits for persistence and preserves other blocks in the same group", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Field observations", "Heron sample\n\nOtter sample");
        const [first, second] = await api("/api/block/getChildBlocks", {id});
        for (const block of [first, second]) {
            await api("/api/attr/setBlockAttrs", {id: block.id, attrs: {bookmark: "River records"}});
        }
        const saved = async block => (await api("/api/attr/getBlockAttrs", {id: block.id})).bookmark || "";
        await openDoc(app, id, "Field observations");
        const marker = block => page.locator(`.protyle-wysiwyg:visible [data-node-id="${block.id}"] .protyle-attr--bookmark`);
        await expect(marker(first)).toHaveText("River records");
        const panel = await openTreeDock(page, "bookmark");
        const row = panel.locator(`[data-node-id="${first.id}"] > .b3-list-item__text`);
        await panel.locator('[data-type="expand"]').press("Enter");
        await expect(row).toBeVisible();
        await panel.locator('[data-type="collapse"]').press("Space");
        await expect(row).toBeHidden();
        const reloaded = page.waitForResponse(res => res.url().endsWith("/api/bookmark/getBookmark"));
        await panel.locator('[data-type="refresh"]').press("Enter");
        await reloaded;
        await expect(panel.locator('[data-type="refresh"]')).toHaveAttribute("aria-busy", "false");
        await expect(row).toBeHidden();
        await panel.locator("li[data-bookmark] > .b3-list-item__text").filter({hasText: "River records"}).press("Enter");
        const remove = async () => {
            await expect(page.locator("#confirmDialogConfirmBtn")).toHaveCount(0);
            await row.press("Shift+F10");
            await menuAction(page, "remove").click();
            await expect(page.locator(".b3-dialog").filter({has: page.locator("#confirmDialogConfirmBtn")})).toContainText("Heron sample");
        };
        await remove();
        await page.locator("#cancelDialogConfirmBtn").click();
        await expect(page.locator("#confirmDialogConfirmBtn")).toHaveCount(0);
        expect(await saved(first)).toBe("River records");
        await remove();
        await page.route("**/api/attr/setBlockAttrs", route => route.fulfill({
            json: {code: -1, msg: "Bookmark write rejected", data: null},
        }), {times: 1});
        await page.locator("#confirmDialogConfirmBtn").click();
        await expect(page.locator("#message")).toContainText("Bookmark write rejected");
        await expect(marker(first)).toHaveText("River records");
        expect(await saved(first)).toBe("River records");
        await remove();
        await page.locator("#confirmDialogConfirmBtn").click();
        await expect(row).toHaveCount(0);
        await expect(marker(first)).toHaveCount(0);
        await expect(marker(second)).toHaveText("River records");
        expect(await saved(first)).toBe("");
        expect(await saved(second)).toBe("River records");
        expect((await getBlockKramdown(app, first.id)).kramdown).toContain("Heron sample");
        const group = panel.locator("li[data-bookmark] > .b3-list-item__text").filter({hasText: "River records"});
        await group.press("Shift+F10");
        await menuAction(page, "rename").click();
        const rename = page.locator('[data-key="dialog-renamebookmark"]');
        const input = rename.getByRole("textbox", {name: "Bookmark"});
        await input.fill("  ");
        await input.press("Enter");
        await expect(rename.getByRole("alert")).toContainText("cannot be empty");
        await input.fill("Wetland records");
        await page.route("**/api/bookmark/renameBookmark", route => route.fulfill({
            json: {code: -1, msg: "Bookmark rename rejected", data: null},
        }), {times: 1});
        await rename.getByRole("button", {name: "Confirm"}).click();
        await expect(input).toHaveValue("Wetland records");
        await expect(input).toBeFocused();
        expect(await saved(second)).toBe("River records");
        await rename.getByRole("button", {name: "Retry"}).click();
        await expect.poll(async () => {
            try { return await saved(second); } catch { return ""; }
        }).toBe("Wetland records");
        expect(await saved(first)).toBe("");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Bookmarks and Tags recover failed refreshes and apply sorting queued during loading", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const doc = await createDoc(app, "Tag index", "One #Aspen# and two #Zebra#");
        for (const type of ["bookmark", "tag"]) {
            const panel = await openTreeDock(page, type);
            const refresh = panel.locator('[data-type="refresh"]');
            const endpoint = type === "tag" ? "/api/tag/getTag" : "/api/bookmark/getBookmark";
            const tree = panel.locator(":scope > .fn__flex-1");
            const before = await tree.innerText();
            await page.route(`**${endpoint}`, route => type === "tag" ? route.abort() :
                route.fulfill({json: {code: -1, msg: "Temporary read failure", data: null}}), {times: 1});
            await refresh.press("Enter");
            await expect(panel.getByRole("alert")).toHaveText("Refresh failed.");
            await expect(refresh).toHaveAttribute("aria-busy", "false");
            expect(await tree.innerText()).toBe(before);
            await panel.getByRole("button", {name: "Retry"}).press("Enter");
            await expect(panel.getByRole("alert")).toHaveCount(0);
            await expect(refresh).toHaveAttribute("aria-busy", "false");
            if (type !== "tag") continue;
            const labels = tree.locator("li[data-label] > .b3-list-item__text");
            await expect(labels).toContainText(["Aspen", "Zebra"]);
            let release;
            const wait = new Promise(resolve => {release = resolve;});
            await page.route(`**${endpoint}`, async route => {
                await wait;
                await route.continue();
            }, {times: 1});
            try {
                await refresh.click();
                await expect(refresh).toHaveAttribute("aria-busy", "true");
                await panel.locator('[data-type="sort"]').press("Enter");
                await page.locator("#commonMenu").getByText("Name Alphabet DESC", {exact: true}).click();
            } finally {
                release();
            }
            await expect(labels).toContainText(["Zebra", "Aspen"]);
            await expect(refresh).toHaveAttribute("aria-busy", "false");
            await labels.filter({hasText: "Aspen"}).press("Enter");
            await expect(page.locator("#searchInput")).toHaveValue("#Aspen#");
            await labels.filter({hasText: "Aspen"}).press("Shift+F10");
            await menuAction(page, "rename").click();
            const dialog = page.locator('[data-key="dialog-renametag"]');
            const input = dialog.getByRole("textbox", {name: "Tag"});
            await input.fill(" ");
            await dialog.getByRole("button", {name: "Confirm"}).click();
            await expect(dialog.getByRole("alert")).toHaveText("Tag cannot be empty");
            let resume;
            const pending = new Promise(resolve => {resume = resolve;});
            await page.route("**/api/search/searchTag", async route => {
                await pending;
                await route.continue();
            }, {times: 1});
            const errors = [];
            page.on("pageerror", error => errors.push(error.message));
            try {
                await input.fill("Birch");
                await input.press("Enter");
                await expect(input).toHaveValue("Birch");
                await input.fill("Cedar");
                await expect(dialog.locator(".protyle-hint")).toContainText("Cedar");
            } finally {
                resume();
            }
            await input.press("Escape");
            await page.route("**/api/tag/renameTag", route => route.fulfill({
                json: {code: -1, msg: "Tag save rejected", data: null},
            }), {times: 1});
            await input.press("Enter");
            await expect(dialog.getByRole("alert")).toHaveText("Tag save rejected");
            await expect(input).toHaveValue("Cedar");
            expect((await getBlockKramdown(app, doc)).kramdown).toContain("#Aspen#");
            await dialog.getByRole("button", {name: "Retry"}).click();
            await expect(dialog).toHaveCount(0);
            await expect(labels).toContainText(["Zebra", "Cedar"]);
            expect((await getBlockKramdown(app, doc)).kramdown.replace(/\u200b/g, "")).toContain("One #Cedar# and two #Zebra#");
            expect(errors).toEqual([]);
        }
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Move dialog excludes descendants, drops late searches and keeps the destination after rejection", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const source = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const dest = (await api("/api/notebook/createNotebook", {name: "Archive QA"})).notebook.id;
        const create = (notebook, name) => api("/api/filetree/createDocWithMd", {notebook, path: "/" + name, markdown: name});
        const note = await create(source, "Observations");
        const child = await create(source, "Observations/Fry");
        const lake = await create(dest, "Lake sample");
        const marsh = await create(dest, "Marsh sample");
        await expect.poll(async () => (await api("/api/filetree/searchDocs", {k: "sample", excludeIDs: [note]})).map(item => item.path))
            .toEqual(expect.arrayContaining([`/${lake}.sy`, `/${marsh}.sy`]));
        expect(await api("/api/filetree/searchDocs", {k: child})).toHaveLength(1);
        const root = page.locator(`.sy__file ul[data-url="${source}"] [data-type="navigation-root"]`);
        if (!await root.locator(".b3-list-item__arrow--open").count()) await root.locator(".b3-list-item__toggle").click();
        const row = page.locator(`.sy__file li[data-node-id="${note}"]`);
        const dialog = page.locator('[data-key="dialog-movepathto"]:not([aria-hidden=true])');
        const search = dialog.getByRole("textbox", {name: "Search"});
        const confirm = dialog.getByRole("button", {name: "Confirm"});
        const selected = dialog.locator("li.b3-list-item--focus:visible");
        const open = async () => {
            await row.locator(".b3-list-item__text").click({button: "right"});
            await menuAction(page, "move").click();
            await expect(search).toBeFocused();
        };
        const moves = [];
        const endpoint = "**/api/filetree/moveDocs";
        page.on("request", request => {
            if (request.url().endsWith("/api/filetree/moveDocs")) moves.push(request.postDataJSON());
        });
        await page.route("**/api/notebook/lsNotebooks", route => route.fulfill({json: {code: -1, msg: "Notebooks interrupted"}}), {times: 1});
        await open();
        await expect(dialog.getByRole("alert")).toContainText("Notebooks interrupted");
        await dialog.getByRole("button", {name: "Retry"}).click();
        const book = dialog.locator(`#foldTree li[data-box="${source}"][data-path="/"]`);
        await page.route("**/api/filetree/listDocsByPath", route => route.fulfill({json: {code: -1, msg: "Folder interrupted"}}), {times: 1});
        await book.locator(".b3-list-item__toggle").click();
        await expect(page.locator("#message")).toContainText("Folder interrupted");
        await book.locator(".b3-list-item__toggle").click();
        await dialog.locator(`#foldTree li[data-path="/${note}.sy"] .b3-list-item__text`).click();
        await expect(confirm).toBeDisabled();
        await search.press("ArrowRight");
        await expect(dialog.locator(`#foldTree li[data-path="/${note}/${child}.sy"]`)).toBeVisible();
        await search.press("ArrowDown");
        await expect(selected).toContainText("Fry");
        await expect(confirm).toBeDisabled();
        await search.press("Enter");
        await expect(dialog.getByRole("alert")).toContainText("outside");
        await search.fill(child);
        await expect(dialog.getByRole("alert")).toContainText("No related content");
        await expect(confirm).toBeDisabled();
        await search.press("Escape");
        await expect(dialog).toHaveCount(0);
        await open();
        const lookup = "**/api/filetree/searchDocs";
        await search.fill("Lake sample");
        await expect(selected).toContainText("Lake sample");
        let release;
        const wait = new Promise(resolve => { release = resolve; });
        let interrupt = true;
        await page.route(lookup, async route => {
            if (route.request().postDataJSON().k !== "Lake") {
                if (!interrupt) return route.continue();
                interrupt = false;
                return route.fulfill({json: {code: -1, msg: "Search interrupted"}});
            }
            await wait;
            return route.fulfill({json: {code: 0, msg: "", data: [{box: dest, path: `/${lake}.sy`, hPath: "Late match"}]}});
        });
        const pending = page.waitForRequest(lookup);
        await search.fill("Lake");
        const oldRequest = await pending;
        await search.press("Enter");
        await expect(confirm).toBeDisabled();
        await search.fill("Marsh sample");
        await dialog.getByRole("button", {name: "Retry"}).press("Enter");
        await expect(selected).toContainText("Marsh sample");
        release();
        await (await oldRequest.response()).finished();
        await expect(selected).toContainText("Marsh sample");
        expect(moves).toHaveLength(0);
        await page.setViewportSize({width: 480, height: 560});
        await page.route(endpoint, route => route.fulfill({json: {code: -1, msg: "Move interrupted"}}), {times: 1});
        await search.press("Enter");
        await expect(dialog.getByRole("alert")).toContainText("Move interrupted");
        await expect(search).toBeFocused();
        await expect(selected).toContainText("Marsh sample");
        await expect(confirm).toBeInViewport({ratio: 1});
        await page.screenshot({path: path.join(app.artifactDir, "move-retry.png"), animations: "disabled"});
        let finish;
        const save = new Promise(resolve => { finish = resolve; });
        await page.route(endpoint, async route => { await save; await route.continue(); }, {times: 1});
        await confirm.click();
        await expect(dialog).toHaveAttribute("aria-busy", "true");
        await page.keyboard.press("Enter");
        await page.keyboard.press("Escape");
        await expect(dialog.locator(".b3-dialog__container")).toBeVisible();
        finish();
        await expect(dialog).toHaveCount(0);
        expect(moves).toEqual(Array(2).fill({fromPaths: [`/${note}.sy`], toPath: `/${marsh}.sy`, toNotebook: dest}));
        expect(fs.existsSync(path.join(app.workspace, "data", dest, marsh, note, child + ".sy"))).toBe(true);
        const moved = page.locator(`.sy__file li[data-node-id="${lake}"]`);
        const destRoot = page.locator(`.sy__file ul[data-url="${dest}"] [data-type="navigation-root"]`);
        if (!await destRoot.locator(".b3-list-item__arrow--open").count()) await destRoot.locator(".b3-list-item__toggle").click();
        await moved.locator(".b3-list-item__text").click({button: "right"});
        await menuAction(page, "move").click();
        await search.fill("Archive QA");
        await expect(selected).toHaveAttribute("data-path", "/");
        await selected.click();
        await search.fill("Marsh sample");
        await expect(selected).toHaveAttribute("data-path", `/${marsh}.sy`);
        await page.route(endpoint, async route => {
            await api("/api/filetree/moveDocs", route.request().postDataJSON());
            await route.abort("connectionreset");
        }, {times: 1});
        await search.press("Enter");
        await expect(dialog.getByRole("alert")).toContainText("may already have moved");
        await expect(confirm).toBeDisabled();
        await expect(search).toBeDisabled();
        expect(fs.existsSync(path.join(app.workspace, "data", dest, marsh, lake + ".sy"))).toBe(true);
        await dialog.getByRole("button", {name: "Cancel"}).click();
        await expect(dialog).toHaveCount(0);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Documents drag cancels, rejects cycles and retries cross-notebook placement without phantom sorting", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const source = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const destination = (await api("/api/notebook/createNotebook", {name: "Field archive"})).notebook.id;
        const create = (notebook, name) => api("/api/filetree/createDocWithMd", {notebook, path: "/" + name, markdown: name});
        const parent = await create(source, "Lake notes");
        const child = await create(source, "Lake notes/Reeds");
        const anchor = await create(destination, "Index");
        const tree = page.locator(".sy__file:visible");
        const notebook = id => tree.locator(`ul[data-url="${id}"]`);
        const root = id => notebook(id).locator('[data-type="navigation-root"]');
        const row = id => tree.locator(`li[data-node-id="${id}"]`);
        const expand = async item => {
            if (!await item.locator(".b3-list-item__arrow--open").count()) await item.locator(".b3-list-item__toggle").click();
        };
        await root(destination).hover();
        await root(destination).locator('[data-type="more-root"]').click();
        await menuAction(page, "sort").hover();
        await menuAction(page, "customSort").click();
        await expect(notebook(destination)).toHaveAttribute("data-sortmode", "6");
        await expand(root(destination));
        await expand(root(source));
        await expand(row(parent));
        await expect(row(child)).toBeVisible();
        const writes = [];
        page.on("request", request => {
            if (/\/filetree\/(moveDocs|changeSort)$/.test(request.url())) writes.push(request.postDataJSON());
        });
        const drag = async (from, to, position, cancel = false) => {
            // The next notebook can still be moving as nested folders expand.
            await tree.evaluate(element => Promise.allSettled(element.getAnimations({subtree: true})
                .filter(animation => animation.effect.target.tagName === "UL").map(animation => animation.finished)));
            await from.locator(".b3-list-item__text").hover();
            await expect(to).toBeVisible();
            const rect = await to.boundingBox();
            await page.mouse.down();
            try {
                await page.mouse.move(rect.x + 69, rect.y + (position === "top" ? 2 : position === "bottom" ? rect.height - 2 : rect.height / 2), {steps: 8});
                if (position === "invalid") {
                    await expect(tree.locator(".dragover,.dragover__top,.dragover__bottom")).toHaveCount(0);
                } else {
                    await expect(to).toHaveClass(new RegExp(position === "inside" ? "dragover( |$)" : "dragover__" + position));
                }
                if (cancel) await page.keyboard.press("Escape");
            } finally {
                await page.mouse.up();
            }
            await expect(tree.locator(".dragover,.dragover__top,.dragover__bottom")).toHaveCount(0);
            await expect(tree.locator("[aria-busy=true]")).toHaveCount(0);
        };
        const disk = (box, ...ids) => fs.existsSync(path.join(app.workspace, "data", box, ...ids) + ".sy");
        await drag(row(parent), row(child), "invalid");
        await drag(row(parent), row(anchor), "top", true);
        await drag(row(parent), root(source), "inside");
        expect(writes).toHaveLength(0);
        await row(child).locator(".b3-list-item__text").click({modifiers: ["Control"]});
        await expect(row(child)).toHaveClass(/b3-list-item--focus/);
        await expect(row(parent)).toHaveClass(/b3-list-item--focus/);
        await page.route("**/api/filetree/moveDocs", route => route.fulfill({json: {code: -1, msg: "Move interrupted"}}), {times: 1});
        await drag(row(parent), row(anchor), "top");
        await expect(page.locator("#message")).toContainText("Move interrupted");
        expect(writes).toEqual([{fromPaths: [`/${parent}.sy`], toNotebook: destination, toPath: "/"}]);
        await expect(notebook(source).locator(`li[data-node-id="${parent}"]`)).toBeVisible();
        expect(disk(source, parent, child)).toBe(true);
        const order = () => notebook(destination).locator(":scope > ul > li .b3-list-item__text");
        await drag(row(parent), row(anchor), "top");
        await expect(order()).toHaveText(["Lake notes", "Index"]);
        expect(disk(destination, parent, child)).toBe(true);
        expect(disk(source, parent)).toBe(false);
        await page.route("**/api/filetree/changeSort", route => route.fulfill({json: {code: -1, msg: "Order interrupted"}}), {times: 1});
        await drag(row(parent), row(anchor), "bottom");
        await expect(page.locator("#message")).toContainText("Order interrupted");
        await expect(order()).toHaveText(["Lake notes", "Index"]);
        await drag(row(parent), row(anchor), "bottom");
        await expect(order()).toHaveText(["Index", "Lake notes"]);
        expect(writes.filter(write => write.fromPaths)).toHaveLength(2);
        await drag(row(parent), row(anchor), "inside");
        await expand(row(anchor));
        await expect(row(parent)).toHaveAttribute("data-path", `/${anchor}/${parent}.sy`);
        await expand(row(parent));
        await expect(row(child)).toHaveAttribute("data-path", `/${anchor}/${parent}/${child}.sy`);
        await drag(row(parent), root(source), "inside");
        await expect.poll(() => disk(source, parent, child)).toBe(true);
        await expand(root(source));
        await expect(row(parent)).toHaveAttribute("data-path", `/${parent}.sy`);
        expect(disk(destination, anchor, parent)).toBe(false);
        await expand(row(parent));
        await row(child).locator(".b3-list-item__text").click();
        await expect(page.locator(".protyle-wysiwyg:visible").last()).toContainText("Lake notes/Reeds");
        const priorMoves = writes.filter(write => write.fromPaths).length;
        let releaseScan;
        const heldScan = new Promise(resolve => { releaseScan = resolve; });
        const holdNotebooks = async route => {
            await heldScan;
            await route.continue();
        };
        await page.route("**/api/notebook/lsNotebooks", holdNotebooks);
        await page.route("**/api/filetree/changeSort", route => route.fulfill({json: {code: -1, msg: "Partial order"}}), {times: 1});
        try {
            await drag(row(parent), row(anchor), "top");
        } finally {
            releaseScan();
            await page.unroute("**/api/notebook/lsNotebooks", holdNotebooks);
        }
        await expect(page.locator("#message")).toContainText("Could not confirm the final order");
        await expect.poll(() => disk(destination, parent, child)).toBe(true);
        await expect(notebook(source).locator(`li[data-node-id="${parent}"]`)).toHaveCount(0);
        await expand(root(destination));
        await expect(notebook(destination).locator(`li[data-node-id="${parent}"]`)).toBeVisible();
        expect(writes.filter(write => write.fromPaths)).toHaveLength(priorMoves + 1);
        const actual = (await api("/api/filetree/listDocsByPath", {notebook: destination, path: "/"})).files.map(file => file.id);
        await expect.poll(() => notebook(destination).locator(":scope > ul > li").evaluateAll(items => items.map(item => item.dataset.nodeId))).toEqual(actual);
        await tree.locator('.block__icons [data-type="more"]').click();
        await page.locator("#commonMenu").getByText("Sort", {exact: true}).hover();
        await menuAction(page, "customSort").click();
        await expect(root(destination)).toHaveAttribute("draggable", "true");
        const roots = tree.locator('[data-type="navigation-root"]');
        const before = await roots.allTextContents();
        const dragRoot = () => drag(roots.last(), roots.first(), "top");
        await page.route("**/api/notebook/changeSortNotebook", route => route.fulfill({json: {code: -1, msg: "Notebook order interrupted"}}), {times: 1});
        await dragRoot();
        await expect(page.locator("#message")).toContainText("Notebook order interrupted");
        await expect(roots).toHaveText(before);
        await dragRoot();
        await expect(roots).toHaveText([...before].reverse());
        expect((await api("/api/notebook/lsNotebooks")).notebooks.map(item => item.name)).toEqual(
            await roots.locator(".b3-list-item__text").allTextContents());
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Notebook and file menus keep the selected target across rename failure, retry and child creation", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const root = page.locator('.sy__file [data-type="navigation-root"]:visible').first();
        const action = async (row, type) => {
            await row.hover();
            await row.locator(`[data-type="${type}"]`).click({timeout: 5000});
        };
        const rename = page.locator('[data-key="dialog-rename"]');
        await action(root, "more-root");
        await menuAction(page, "rename").click();
        await rename.locator("input").fill("Audit notebook");
        await rename.locator("input").press("Enter");
        await expect(rename).toHaveCount(0);
        await expect(root).toContainText("Audit notebook");
        await action(root, "more-root");
        await menuAction(page, "config").click();
        const config = page.locator('[data-key="dialog-notebookconf"]');
        await expect(config.locator("#dailyNoteSavePath")).toBeVisible();
        await dismiss(page, config);
        await action(root, "new");
        const current = page.locator('.sy__file li.b3-list-item--focus[data-type="navigation-file"]');
        await expect(current).toBeVisible();
        const id = await current.getAttribute("data-node-id");
        const parent = page.locator(`.sy__file li[data-node-id="${id}"]`);
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        await editor.locator('[contenteditable="true"]').first().click();
        await page.keyboard.type("Distinct parent text");
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toContain("Distinct parent text");
        await action(parent, "new");
        await expect(current).not.toHaveAttribute("data-node-id", id);
        await expect(current).toHaveAttribute("data-path", new RegExp(`/${id}/`));
        const child = await current.getAttribute("data-node-id");
        await action(parent, "more-file");
        await menuAction(page, "rename").click();
        await rename.locator("input").fill("Reviewed parent");
        await page.route("**/api/filetree/renameDoc", route => route.fulfill({
            json: {code: -1, msg: "Simulated rename failure", data: null},
        }), {times: 1});
        await rename.locator("input").press("Enter");
        await expect(rename.getByRole("status")).toHaveText("Changes not saved");
        await expect(rename.locator("input")).toHaveValue("Reviewed parent");
        await rename.getByRole("button", {name: "Retry"}).click();
        await expect(rename).toHaveCount(0);
        await expect(parent).toContainText("Reviewed parent");
        const childRow = page.locator(`.sy__file li[data-node-id="${child}"]`);
        await page.screenshot({path: path.join(app.artifactDir, "after-rename.png"), animations: "disabled"});
        if (!await childRow.isVisible()) await parent.locator(".b3-list-item__toggle").click({timeout: 3000});
        await expect(childRow).not.toContainText("Reviewed parent");
        await parent.click({button: "right"});
        await menuAction(page, "rename").click();
        await rename.locator("input").fill("Do not save");
        await rename.getByRole("button", {name: "Cancel"}).click();
        await expect(rename).toHaveCount(0);
        await expect(parent).toContainText("Reviewed parent");
        await parent.click({button: "right"});
        await menuAction(page, "copy").hover();
        await menuAction(page, "duplicate").click({timeout: 5000});
        await expect(page.locator('.sy__file li[data-type="navigation-file"]').filter({hasText: "Reviewed parent"})).toHaveCount(2);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Bulk tab closure skips uploads, tracks only closed documents and restores the most recent tab", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const tab = title => page.locator('[data-type="tab-header"]:visible').filter({hasText: title});
        const make = async title => {
            const id = await createDoc(app, title, title);
            await openDoc(app, id, title);
            await expect(tab(title)).toHaveClass(/item--focus/);
            return id;
        };
        const held = await make("Uploading draft");
        const toggle = value => page.evaluate(({held, value}) => {
            const findTab = node => node.model?.editor?.protyle?.block.rootID === held ? node :
                node.children?.map(findTab).find(Boolean);
            findTab(window.scribli.layout.centerLayout).model.editor.protyle.upload.isUploading = value;
        }, {held, value});
        await toggle(true);
        await make("Keep draft");
        for (const action of ["closeOthers", "closeAll"]) {
            const extra = await make(`Extra ${action}`);
            await tab("Keep draft").click({button: "right"});
            const closed = page.waitForRequest(request => request.url().endsWith("/api/storage/batchUpdateRecentDocCloseTime"));
            await menuAction(page, action).click();
            const {rootIDs} = (await closed).postDataJSON();
            expect(rootIDs).toContain(extra);
            expect(rootIDs).not.toContain(held);
            await expect(tab("Uploading draft")).toBeVisible();
            await expect(tab(`Extra ${action}`)).toHaveCount(0);
            await expect(tab("Keep draft")).toHaveCount(action === "closeOthers" ? 1 : 0);
        }
        await toggle(false);
        await expect(tab("Uploading draft")).toHaveClass(/item--focus/);
        await page.locator("#barCommand").click();
        await page.locator('#commands [data-command="recentClosed"]').click();
        await expect(tab("Extra closeAll")).toBeVisible();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Layout restore protects uploads and pending text, survives rejection and reloads only saved tabs", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const first = await createDoc(app, "Restored desk", "First note");
        const second = await createDoc(app, "Later draft", "Second note");
        const menu = async () => {
            await page.locator("#barWorkspace").click();
            await menuAction(page, "layout").hover();
        };
        await openDoc(app, first, "Restored desk");
        await menu();
        await menuAction(page, "save").click();
        const name = page.getByRole("textbox", {name: "Layout name"});
        await name.fill("Solo");
        await name.press("Enter");
        await expect(name).toHaveCount(0);
        const [layout] = await api("/api/storage/getLocalStorageVal", {key: "local-layouts"});
        await openDoc(app, second, "Later draft");
        const toggle = value => page.evaluate(({second, value}) => {
            const find = node => node.model?.editor?.protyle?.block.rootID === second ? node : node.children?.map(find).find(Boolean);
            find(window.scribli.layout.centerLayout).model.editor.protyle.upload.isUploading = value;
        }, {second, value});
        const choose = async () => {
            await menu();
            const search = page.getByRole("textbox", {name: "Search saved layouts"});
            await search.fill("solo");
            await search.press("Enter");
        };
        const writes = [];
        await page.route("**/api/system/setUILayout", route => {
            const body = route.request().postDataJSON();
            if (!Object.hasOwn(body, "filesPaths")) return route.continue();
            writes.push(body);
            if (writes.length === 1) return route.fulfill({json: {code: -1, msg: "Restore refused"}});
            return route.continue();
        });
        await toggle(true);
        await choose();
        await expect(page.locator("#commonMenu")).toBeHidden();
        await expect(page.locator("body")).not.toHaveAttribute("inert", "");
        expect(writes).toHaveLength(0);
        await toggle(false);
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        let release;
        const held = new Promise(resolve => { release = resolve; });
        let waiting = false;
        await page.route("**/api/transactions", async route => {
            if (route.request().postData()?.includes("retained")) {
                waiting = true;
                await held;
            }
            await route.continue();
        });
        await editor.getByText("Second note", {exact: true}).click();
        await page.keyboard.press("End");
        await page.keyboard.type(" retained");
        await choose();
        await expect.poll(() => waiting).toBe(true);
        await expect(page.locator("body")).toHaveAttribute("inert", "");
        expect(writes).toHaveLength(0);
        release();
        await expect(page.locator("#message")).toContainText("Restore refused");
        await expect(editor).toContainText("Second note retained");
        expect(writes).toEqual([{layout: layout.layout, filesPaths: layout.filesPaths}]);
        const loaded = page.waitForEvent("domcontentloaded");
        await choose();
        await loaded;
        await expect(editor).toContainText("First note");
        await expect(page.locator('[data-type="tab-header"]').filter({hasText: "Later draft"})).toHaveCount(0);
        expect((await getBlockKramdown(app, second)).kramdown).toContain("Second note retained");
        expect(writes).toHaveLength(2);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Named layouts preserve captured tabs through rename and recover rejected saves, updates and deletion", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const first = await createDoc(app, "Layout first", "Pier notes");
        const second = await createDoc(app, "Layout second", "Marsh notes");
        await openDoc(app, first, "Layout first");
        const key = "local-layouts";
        const read = async () => await api("/api/storage/getLocalStorageVal", {key}) || [];
        const menu = async () => {
            await page.locator("#barWorkspace").click();
            await menuAction(page, "layout").hover();
            await expect(menuAction(page, "save")).toBeVisible();
        };
        const search = page.getByRole("textbox", {name: "Search saved layouts"});
        const dialog = page.locator('[data-key="dialog-saveworkspace"]:not([inert])');
        const name = dialog.locator("input");
        const edit = async value => {
            await menu();
            await search.fill(value);
            await search.press("F2");
            await expect(name).toHaveValue(value);
        };
        const add = async value => {
            await menu();
            await menuAction(page, "save").click();
            await name.fill(value);
            await name.press("Enter");
        };
        let reject = true;
        let writes = 0;
        await page.route("**/api/storage/setLocalStorageVal", route => {
            if (route.request().postDataJSON().key !== key) return route.continue();
            writes++;
            if (!reject) return route.continue();
            reject = false;
            return route.fulfill({json: {code: -1, msg: "Layout rejected"}});
        });
        await add("   ");
        await expect(dialog.getByRole("alert")).not.toBeEmpty();
        expect(writes).toBe(0);
        const label = 'Desk "A" <one> &amp; two';
        await name.fill(label);
        await name.press("Enter");
        await expect(dialog.getByRole("alert")).toHaveText("Layout rejected");
        expect(await read()).toEqual([]);
        await name.press("Enter");
        await expect(dialog).toHaveCount(0);
        const original = (await read())[0];
        expect(original.name).toBe(label);
        expect(JSON.stringify(original.layout)).toContain(first);
        await openDoc(app, second, "Layout second");
        await add("Another");
        await expect(dialog).toHaveCount(0);
        await edit(label);
        await name.fill("Another");
        await name.press("Enter");
        await expect(dialog.getByRole("alert")).toContainText("already uses");
        await name.fill("Renamed");
        await name.press("Enter");
        await expect(dialog).toHaveCount(0);
        expect((await read())[0]).toEqual({...original, name: "Renamed"});
        await edit("Renamed");
        await dialog.getByRole("button", {name: "Update layout"}).click();
        await expect(dialog).toHaveCount(0);
        const updated = await read();
        expect(JSON.stringify(updated[0].layout)).toContain(second);
        await add("Renamed");
        await page.locator("#cancelDialogConfirmBtn:not([inert] *)").click();
        await expect(name).toHaveValue("Renamed");
        await name.press("Escape");
        await expect(dialog).toHaveCount(0);
        await edit("Renamed");
        const remove = dialog.getByRole("button", {name: "Delete"});
        await remove.click();
        await page.locator("#cancelDialogConfirmBtn:not([inert] *)").click();
        expect(await read()).toEqual(updated);
        reject = true;
        await remove.click();
        const confirm = page.locator("#confirmDialogConfirmBtn:not([inert] *)");
        await confirm.click();
        await expect(dialog.getByRole("alert")).toHaveText("Layout rejected");
        expect(await read()).toEqual(updated);
        await remove.click();
        await confirm.click();
        await expect(dialog).toHaveCount(0);
        expect(await read()).toEqual([updated[1]]);
        expect(writes).toBe(7);
        await edit("Another");
        const external = {...updated[1], name: "Changed elsewhere"};
        await api("/api/storage/setLocalStorageVal", {key, val: [external]});
        await name.fill("Obsolete rename");
        await name.press("Enter");
        await expect(dialog.getByRole("alert")).toContainText("Saved layouts changed");
        expect(await read()).toEqual([external]);
        expect(writes).toBe(8);
        await name.press("Escape");
        await edit("Changed elsewhere");
        await name.press("Escape");
        expect((await getBlockKramdown(app, first)).kramdown).toContain("Pier notes");
        expect((await getBlockKramdown(app, second)).kramdown).toContain("Marsh notes");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Tab menus protect pinned tabs, split in both directions and recombine", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const tabs = page.locator('[data-type="tab-header"]:visible');
        const first = tabs.filter({hasText: "Pin audit"});
        const second = tabs.filter({hasText: "Split audit"});
        const menu = async (tab, command, nested = false) => {
            await tab.click({button: "right"});
            if (nested) await menuAction(page, "split").hover();
            await menuAction(page, command).click({timeout: 5000});
        };
        await openDoc(app, await createDoc(app, "Pin audit", "Pin audit"), "Pin audit");
        await menu(first, "pin");
        await expect(first).toHaveClass(/item--pin/);
        await openDoc(app, await createDoc(app, "Split audit", "Split audit"), "Split audit");
        await menu(second, "closeOthers");
        await expect(first).toBeVisible();
        await second.click({button: "right"});
        await expect(menuAction(page, "split")).toBeVisible();
        await expect(menuAction(page, "closeLeft")).toHaveCount(0);
        await expect(menuAction(page, "closeOthers")).toHaveCount(0);
        await page.keyboard.press("Escape");
        for (const split of ["splitLR", "splitTB"]) {
            await menu(second, split, true);
            await expect(second).toHaveCount(2);
            const panes = page.locator(".layout__center .protyle-wysiwyg:visible").filter({hasText: "Split audit"});
            await expect(panes).toHaveCount(2);
            const [a, b] = await panes.evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()));
            expect(split === "splitLR" ? Math.abs(a.x - b.x) : Math.abs(a.y - b.y)).toBeGreaterThan(100);
            await menu(second.last(), "unsplitAll", true);
            await expect(panes).toHaveCount(1);
            await expect(second).toHaveCount(2);
            await menu(second.last(), "close");
            await expect(second).toHaveCount(1);
        }
        await menu(first, "unpin");
        await expect(first).not.toHaveClass(/item--pin/);
        await menu(first, "close");
        await expect(first).toHaveCount(0);
        await expect(second).toBeVisible();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

const dismiss = async (page, locator) => {
    await expect(page.locator(".b3-dialog--open .b3-dialog__container").last()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(locator).toHaveCount(0);
};

test("Study previews protect off-page reviews and isolate document resets from sibling schedules", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {api} = app;
    try {
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const deckID = "20230218211946-2kw8jgx";
        const first = await createDoc(app, "Study scope A", "Moss");
        const second = await createDoc(app, "Study scope B", "Lichen");
        await api("/api/riff/addRiffCards", {deckID, blockIDs: [first, second]});
        const read = (page = 1, pageSize = 1) => api("/api/riff/getNotebookRiffCards", {id: notebook, page, pageSize});
        const tree = id => api("/api/riff/getTreeRiffCards", {id, page: 1});
        const reset = (type, id, previewRevision) => api("/api/riff/resetRiffCards", {type, id, deckID, previewRevision});
        const preview = await read();
        expect(preview.total).toBe(2);
        const last = await read(2);
        expect(last.previewRevision).toBe(preview.previewRevision);
        const offPage = last.blocks[0].id;
        const visible = preview.blocks[0].id;
        const before = await tree(visible);
        const due = (await api("/api/riff/getRiffDueCards", {deckID})).cards;
        const {cardID, scheduleRevision} = due.find(card => card.blockID === offPage);
        const reviewed = await api("/api/riff/reviewRiffCard", {deckID, cardID, scheduleRevision, rating: 3, reviewedCards: due});
        await expect(reset("notebook", notebook, preview.previewRevision)).rejects.toThrow(/study deck changed/);
        await reset("tree", visible, before.previewRevision);
        expect((await tree(offPage)).blocks[0].riffCard.scheduleRevision).toBe(reviewed.scheduleRevision);
        const fresh = await read(1, 20);
        await reset("notebook", notebook, fresh.previewRevision);
        expect((await tree(offPage)).blocks[0].riffCard.reps).toBe(0);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Study deck manager retries initial reads and restores unavailable notes without writing", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        await workspace(page, "config");
        await page.locator('.config__side li[data-name="flashcard"]').click();
        const enable = page.locator('[id="flashcard.deck"]');
        if (!await enable.isChecked()) {
            await enable.check();
            await expect(page.locator('[data-type="save-status"]')).toHaveText("Saved");
        }
        await dismiss(page, page.locator(".config__panel"));
        const doc = await createDoc(app, "Estuary", "Tidal flats");
        await openDoc(app, doc, "Estuary");
        const block = page.locator('.layout__wnd--active .protyle-wysiwyg:visible [data-type="NodeParagraph"]').filter({hasText: "Tidal flats"}).first();
        const id = await block.getAttribute("data-node-id");
        const name = "Field observations & sampling stations along the northern estuary";
        const {id: deckID} = await api("/api/riff/createRiffDeck", {name});
        await api("/api/riff/addRiffCards", {deckID, blockIDs: [id]});
        const read = () => api("/api/riff/getRiffCards", {id: deckID, page: 1});
        await expect.poll(async () => (await read()).blocks[0]?.type).toBeTruthy();
        const original = await read();
        const writes = [];
        page.on("request", req => {
            if (/\/api\/riff\/(?!get)/.test(req.url())) writes.push(req.url());
        });
        const fail = endpoint => page.route(`**/api/riff/${endpoint}`, route => route.fulfill({json: {code: -1, msg: "Offline"}}), {times: 1});
        await fail("getRiffDecks");
        await block.hover();
        await page.locator(`.layout__wnd--active .protyle-gutters [data-node-id="${id}"]:visible`).first().click();
        await menuAction(page, "addToDeck").click();
        const decks = page.locator('[data-key="dialog-makecard"]');
        const field = decks.getByRole("textbox", {name: "Create Deck"});
        const refresh = decks.getByRole("button", {name: "Refresh"});
        await expect(refresh).toBeFocused();
        await expect(field).not.toBeEditable();
        await refresh.press("Enter");
        await expect(field).toBeFocused();
        await page.setViewportSize({width: 480, height: 560});
        const row = decks.locator(`li[data-id="${deckID}"]`);
        await expect(row).toHaveAttribute("data-name", name);
        await expect(row.locator("button")).toHaveCount(5);
        await expect.poll(() => row.evaluate(el => [...el.querySelectorAll("button")].every(button => {
            const r = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        }))).toBe(true);
        await page.screenshot({path: path.join(app.artifactDir, "deck-manager.png"), animations: "disabled"});
        await fail("getRiffCards");
        await row.locator('[data-type="view"]').press("Enter");
        const preview = page.locator('[data-key="dialog-viewcards"]');
        const retry = preview.getByRole("button", {name: "Retry"});
        await expect(retry).toBeFocused();
        await expect(preview.locator('[data-type="resetAll"]')).toBeDisabled();
        const missing = {...original.blocks[0], type: "", content: "Note unavailable"};
        await page.route("**/api/riff/getRiffCards", route => route.fulfill({json: {code: 0, msg: "", data: {...original, blocks: [missing]}}}), {times: 1});
        await retry.press("Enter");
        const reload = preview.locator('[data-type="reload-source"]');
        await expect(reload).toBeVisible();
        await expect(preview.locator('[data-type="remove"]')).toHaveCount(0);
        await expect(preview.locator('[data-type="resetAll"]')).toBeDisabled();
        await reload.press("Enter");
        await expect(preview.locator("#cardPreview .protyle-wysiwyg")).toContainText("Tidal flats");
        await expect(preview.locator('[data-type="card-item"]')).toBeFocused();
        await preview.locator('[data-type="close"]').first().click();
        await expect(preview).toHaveCount(0);
        await expect(row.locator('[data-type="view"]')).toBeFocused();
        let finish;
        const gate = new Promise(resolve => { finish = resolve; });
        await page.route("**/api/riff/getRiffCards", async route => {
            await gate;
            await route.continue();
        }, {times: 1});
        const request = page.waitForRequest("**/api/riff/getRiffCards");
        await row.locator('[data-type="view"]').press("Enter");
        await request;
        await expect(preview.locator("ul")).toHaveAttribute("aria-busy", "true");
        await page.keyboard.press("Escape");
        await expect(preview).toHaveCount(0);
        await field.focus();
        const done = page.waitForResponse("**/api/riff/getRiffCards");
        finish();
        await done;
        await expect(field).toBeFocused();
        await expect(preview).toHaveCount(0);
        expect((await read()).previewRevision).toBe(original.previewRevision);
        expect(writes).toEqual([]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Study decks preserve rejected names, targeted cards and the current preview page on failure", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const title = "Deck controls";
        await workspace(page, "config");
        await page.locator('.config__side li[data-name="flashcard"]').click();
        const enable = page.locator('[id="flashcard.deck"]');
        if (!await enable.isChecked()) {
            await enable.check();
            await expect(page.locator('[data-type="save-status"]')).toHaveText("Saved");
        }
        await dismiss(page, page.locator(".config__panel"));
        const doc = await createDoc(app, title, Array.from({length: 21}, (_, i) => `Question ${i + 1}`).join("\n\n"));
        await openDoc(app, doc, title);
        const blocks = page.locator('.layout__wnd--active .protyle-wysiwyg:visible [data-type="NodeParagraph"]').filter({hasText: "Question"});
        await expect(blocks).toHaveCount(21);
        const ids = await blocks.evaluateAll(rows => rows.map(row => row.dataset.nodeId));
        await blocks.first().hover();
        await page.locator(`.layout__wnd--active .protyle-gutters [data-node-id="${ids[0]}"]:visible`).first().click();
        await menuAction(page, "addToDeck").click();
        const decks = page.locator('[data-key="dialog-makecard"]');
        const create = decks.getByRole("textbox", {name: "Create Deck"});
        await create.fill("   ");
        await create.press("Enter");
        await expect(decks.getByRole("status")).toContainText("empty");
        await create.fill("Biology");
        await decks.getByRole("button", {name: "Create Deck"}).click();
        const row = decks.locator('li[data-name="Biology"]');
        await expect(row).toBeVisible();
        const deckID = await row.getAttribute("data-id");
        const deck = decks.locator(`li[data-id="${deckID}"]`);
        const failOnce = endpoint => page.route(`**/api/riff/${endpoint}`, route => route.fulfill({
            json: {code: -1, msg: "Simulated study failure", data: null},
        }), {times: 1});
        await deck.locator('[data-type="rename"]').press("Enter");
        const rename = page.getByRole("textbox", {name: "Rename", exact: true});
        await rename.fill("Botany");
        await failOnce("renameRiffDeck");
        await rename.press("Enter");
        await expect(rename).toHaveValue("Botany");
        await expect(row).toBeVisible();
        await page.getByRole("button", {name: "Retry", exact: true}).click();
        await expect(deck).toHaveAttribute("data-name", "Botany");
        expect((await api("/api/riff/getRiffDecks")).find(item => item.id === deckID).name).toBe("Botany");
        await deck.locator('[data-type="add"]').click();
        const cards = () => api("/api/riff/getRiffCards", {id: deckID, page: 1});
        await expect.poll(async () => (await cards()).blocks.map(block => block.id)).toEqual([ids[0]]);
        await api("/api/riff/addRiffCards", {deckID, blockIDs: ids.slice(1)});
        await expect.poll(async () => (await cards()).blocks.filter(block => block.type).length).toBe(20);
        await page.route("**/api/block/getDocInfo", route => route.fulfill({json: {code: -1, msg: "Preview unavailable"}}), {times: 1});
        await deck.locator('[data-type="view"]').press("Enter");
        const preview = page.locator('[data-key="dialog-viewcards"]');
        const next = preview.locator('[data-type="next"]');
        const previous = preview.locator('[data-type="previous"]');
        const items = preview.locator('[data-type="card-item"]');
        await expect(items).toHaveCount(20);
        await expect(previous).toBeDisabled();
        const retryPreview = preview.locator(".card__empty").getByRole("button", {name: "Retry"});
        await expect(retryPreview).toBeVisible();
        await page.route("**/api/filetree/getDoc", route => route.abort(), {times: 1});
        const failedContent = page.waitForEvent("requestfailed", request => request.url().endsWith("/api/filetree/getDoc"));
        await retryPreview.press("Enter");
        await failedContent;
        await retryPreview.click();
        await expect(preview.locator("#cardPreview .protyle-wysiwyg")).toContainText("Question");
        const selection = () => items.evaluateAll(rows => rows.findIndex(row => row.classList.contains("b3-list-item--focus")));
        const initial = await selection();
        expect(initial).toBeGreaterThanOrEqual(0);
        await preview.locator('[data-type="resetAll"]').click();
        await page.keyboard.press("End");
        expect(await selection()).toBe(initial);
        await page.locator("#cancelDialogConfirmBtn").click();
        await expect(page.locator("#cancelDialogConfirmBtn")).toHaveCount(0);
        await expect(preview.locator('[data-type="resetAll"]')).toBeFocused();
        await page.keyboard.press("End");
        await expect(items.last()).toHaveClass(/b3-list-item--focus/);
        await page.keyboard.press("Home");
        await expect(items.first()).toHaveClass(/b3-list-item--focus/);
        await page.setViewportSize({width: 480, height: 560});
        const resetButton = index => items.nth(index).locator('[data-type="reset"]');
        await resetButton(0).focus();
        let resumePreview;
        const holdPreview = new Promise(resolve => { resumePreview = resolve; });
        await page.route("**/api/block/getDocInfo", async route => {
            await holdPreview;
            await route.continue();
        }, {times: 1});
        await page.keyboard.press("ArrowDown");
        await expect(preview.locator("#cardPreview")).toBeHidden();
        await expect(preview.locator(".card__empty")).toContainText("Loading");
        resumePreview();
        await expect(preview.locator("#cardPreview .protyle-wysiwyg")).toContainText(await items.nth(1).locator(".b3-list-item__text").innerText());
        await expect(resetButton(1)).toBeFocused();
        await expect(items.nth(1)).toHaveClass(/b3-list-item--focus/);
        await expect(resetButton(1)).toBeInViewport({ratio: 1});
        await expect(preview.locator('[data-type="close"]').first()).toBeInViewport({ratio: 1});
        await page.screenshot({path: path.join(app.artifactDir, "study-compact.png"), animations: "disabled"});
        await page.keyboard.press("End");
        await expect(items.last().locator('[data-type="reset"]')).toBeFocused();
        await page.keyboard.press("Home");
        await expect(resetButton(0)).toBeFocused();
        await page.setViewportSize({width: 1280, height: 800});
        await failOnce("getRiffCards");
        const failed = page.waitForResponse(res => res.url().endsWith("/api/riff/getRiffCards"));
        await next.click();
        await failed;
        await expect(next).toBeEnabled();
        await expect(preview.locator("[data-page]")).toHaveText("1/2");
        await next.press("Enter");
        await expect(items).toHaveCount(1);
        await expect(next).toBeDisabled();
        await expect(preview.locator("[data-page]")).toHaveText("2/2");
        await previous.click();
        await expect(items).toHaveCount(20);
        await next.click();
        await expect(items).toHaveCount(1);
        await items.first().hover();
        await failOnce("removeRiffCards");
        await items.first().locator('[data-type="remove"]').click();
        await expect(preview.getByRole("alert")).toContainText("Simulated study failure");
        expect((await cards()).total).toBe(21);
        await failOnce("getRiffCards");
        await items.first().locator('[data-type="remove"]').click();
        await expect(preview.getByRole("alert")).toContainText("Retry loading");
        await expect(items.first().locator('[data-type="remove"]')).toBeDisabled();
        expect((await cards()).total).toBe(20);
        await preview.getByRole("alert").getByRole("button", {name: "Retry"}).press("Enter");
        await expect(preview.locator("[data-page]")).toHaveText("1/1");
        await expect(items).toHaveCount(20);
        await expect(previous).toBeDisabled();
        await expect(next).toBeDisabled();
        await expect(preview.locator("[data-total]")).toHaveText("20");
        await preview.getByRole("button", {name: "Close", exact: true}).first().click();
        await expect(preview).toHaveCount(0);
        const due = (await api("/api/riff/getRiffDueCards", {deckID})).cards;
        const {blockID: sharedID, cardID, scheduleRevision} = due[0];
        await api("/api/riff/reviewRiffCard", {deckID, cardID, scheduleRevision, rating: 3, reviewedCards: due});
        await create.fill("Shared review");
        await create.press("Enter");
        const shared = decks.locator('li[data-name="Shared review"]');
        const sharedDeck = await shared.getAttribute("data-id");
        await api("/api/riff/addRiffCards", {deckID: sharedDeck, blockIDs: [sharedID]});
        const original = (await cards()).blocks.find(card => card.id === sharedID);
        expect(original.riffCard.reps).toBe(1);
        await decks.locator('[data-type="viewall"]').click();
        const sharedRow = items.filter({hasText: "Shared review"});
        await expect(items).toHaveCount(20);
        await expect(sharedRow).toHaveAttribute("data-id", sharedID);
        await sharedRow.hover();
        await failOnce("resetRiffCards");
        await sharedRow.locator('[data-type="reset"]').click();
        await expect(preview.getByRole("alert")).toContainText("Simulated study failure");
        const reset = page.waitForRequest("**/api/riff/resetRiffCards");
        await sharedRow.locator('[data-type="reset"]').press("Enter");
        expect((await reset).postDataJSON()).toMatchObject({deckID: sharedDeck, blockIDs: [sharedID]});
        await expect(preview.locator('ul[aria-busy="false"]')).toBeVisible();
        if (!await sharedRow.count()) await next.click();
        await sharedRow.hover();
        await sharedRow.locator('[data-type="remove"]').click();
        await expect(preview.locator("[data-total]")).toHaveText("20");
        await expect(sharedRow).toHaveCount(0);
        expect((await cards()).blocks.find(card => card.id === sharedID).riffCard).toEqual(original.riffCard);
        expect((await api("/api/riff/getRiffCards", {id: sharedDeck, page: 1})).total).toBe(0);
        await preview.locator('[data-type="close"]').first().click();
        await expect(preview).toHaveCount(0);
        await expect(shared.locator(".b3-list-item__text .b3-list-item__meta")).toHaveText("0");
        await deck.locator('[data-type="view"]').press("Enter");
        const resetAll = preview.locator('[data-type="resetAll"]');
        await expect(items).toHaveCount(20);
        const competing = (await api("/api/riff/getRiffDueCards", {deckID})).cards;
        const other = competing.find(card => card.blockID !== sharedID);
        const otherRow = preview.locator(`[data-type="card-item"][data-id="${other.blockID}"]`);
        const oldReset = otherRow.locator('[data-type="reset"]');
        await oldReset.focus();
        const reviewed = await api("/api/riff/reviewRiffCard", {deckID, cardID: other.cardID, scheduleRevision: other.scheduleRevision,
            rating: 3, reviewedCards: competing});
        await oldReset.press("Enter");
        await expect(preview.getByRole("alert")).toContainText("study card changed");
        const saved = async () => (await cards()).blocks.find(block => block.id === other.blockID).riffCard;
        expect((await saved()).scheduleRevision).toBe(reviewed.scheduleRevision);
        await otherRow.locator('[data-type="remove"]').click();
        await expect(preview.getByRole("alert")).toContainText("study card changed");
        expect((await saved()).scheduleRevision).toBe(reviewed.scheduleRevision);
        await resetAll.click();
        await page.locator("#confirmDialogConfirmBtn:visible").last().click();
        await expect(preview.getByRole("alert")).toContainText("study deck changed");
        expect((await saved()).scheduleRevision).toBe(reviewed.scheduleRevision);
        await preview.getByRole("button", {name: "Refresh", exact: true}).press("Enter");
        await expect(otherRow).toHaveAttribute("data-revision", reviewed.scheduleRevision);
        await expect(resetAll).toBeFocused();
        await oldReset.focus();
        await expect(oldReset).toBeFocused();
        await oldReset.press("Enter");
        await expect(otherRow.locator(".counter")).toHaveClass(/fn__none/);
        expect((await saved()).reps).toBe(0);
        const currentIDs = new Set((await cards()).blocks.map(card => card.id));
        const missing = ids.find(id => !currentIDs.has(id));
        await resetAll.click();
        await api("/api/riff/addRiffCards", {deckID, blockIDs: [missing]});
        await page.locator("#confirmDialogConfirmBtn:visible").last().click();
        await expect(preview.getByRole("alert")).toContainText("study deck changed");
        const allCards = () => api("/api/riff/getRiffCards", {id: deckID, page: 1, pageSize: 40});
        expect((await allCards()).blocks.find(card => card.id === sharedID).riffCard.reps).toBe(1);
        await preview.getByRole("button", {name: "Refresh", exact: true}).press("Enter");
        await expect(preview.locator("[data-total]")).toHaveText("21");
        await next.click();
        await expect(items).toHaveCount(1);
        const lastID = await items.first().getAttribute("data-id");
        await api("/api/riff/removeRiffCards", {deckID, blockIDs: [lastID]});
        await items.first().locator('[data-type="remove"]').click();
        await expect(preview.getByRole("alert")).toContainText("study card changed");
        await preview.getByRole("button", {name: "Refresh", exact: true}).press("Enter");
        await expect(items).toHaveCount(20);
        await expect(preview.locator("[data-page]")).toHaveText("1/1");
        const remainingDue = (await api("/api/riff/getRiffDueCards", {deckID})).cards;
        const rated = remainingDue[0];
        await api("/api/riff/reviewRiffCard", {deckID, cardID: rated.cardID, scheduleRevision: rated.scheduleRevision, rating: 3, reviewedCards: remainingDue});
        await resetAll.click();
        await page.locator("#confirmDialogConfirmBtn:visible").last().click();
        await expect(preview.getByRole("alert")).toContainText("study deck changed");
        await preview.getByRole("button", {name: "Refresh", exact: true}).click();
        await expect(items.locator(".counter:visible").first()).toBeVisible();
        await resetAll.click();
        await failOnce("resetRiffCards");
        await page.locator("#confirmDialogConfirmBtn:visible").last().click();
        await expect(preview.getByRole("alert")).toContainText("Simulated study failure");
        expect((await cards()).blocks.find(card => card.id === rated.blockID).riffCard.reps).toBe(1);
        await resetAll.click();
        await page.locator("#confirmDialogConfirmBtn:visible").last().click();
        await expect(items.locator(".counter:visible")).toHaveCount(0);
        expect((await cards()).blocks.every(card => card.riffCard.reps === 0)).toBe(true);
        await preview.locator('[data-type="close"]').first().click();
        await expect(preview).toHaveCount(0);
        await deck.locator('[data-type="delete"]').click();
        await page.locator("#cancelDialogConfirmBtn").click();
        await expect(deck).toBeVisible();
        expect((await cards()).total).toBe(20);
        const del = deck.locator('[data-type="delete"]');
        const confirm = page.locator('[data-key="dialog-confirm"]:not([inert]) #confirmDialogConfirmBtn');
        const status = decks.getByRole("status");
        await expect(del).toBeFocused();
        await del.press("Home");
        await expect(shared.locator('[data-type="delete"]')).toBeFocused();
        await page.keyboard.press("ArrowDown");
        await expect(del).toBeFocused();
        await page.keyboard.press("ArrowRight");
        await expect(deck.locator('[data-type="view"]')).toBeFocused();
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("Enter");
        await expect(page.locator('[data-key="dialog-confirm"]:not([inert]) #cancelDialogConfirmBtn')).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(del).toBeFocused();
        const kept = (await cards()).blocks[0].id;
        await api("/api/riff/addRiffCards", {deckID: sharedDeck, blockIDs: [kept]});
        await del.press("Enter");
        await expect(page.locator('[data-key="dialog-confirm"]:not([inert]) .b3-dialog__content').last()).toContainText("20 cards");
        const updated = (await api("/api/riff/getRiffDueCards", {deckID})).cards;
        await api("/api/riff/reviewRiffCard", {deckID, cardID: updated[0].cardID, scheduleRevision: updated[0].scheduleRevision,
            rating: 3, reviewedCards: updated});
        await confirm.click();
        await expect(status).toContainText("study deck changed");
        expect((await cards()).total).toBe(20);
        await status.getByRole("button", {name: "Refresh"}).press("Enter");
        await expect(deck.locator('[data-type="view"]')).toBeFocused();
        await failOnce("removeRiffDeck");
        await del.press("Enter");
        await confirm.press("Enter");
        await expect(status).toContainText("Simulated study failure");
        await expect(deck).toBeVisible();
        const memberships = async () => (await api("/api/attr/getBlockAttrs", {id: kept}))["custom-riff-decks"].split(",").sort();
        expect(await memberships()).toEqual([deckID, sharedDeck].sort());
        await del.press("Enter");
        await confirm.press("Enter");
        await expect(deck).toHaveCount(0);
        await expect(shared.locator('[data-type="view"]')).toBeFocused();
        expect(await memberships()).toEqual([sharedDeck]);
        expect((await api("/api/riff/getRiffDecks")).some(item => item.id === deckID)).toBe(false);
        expect((await api("/api/riff/getRiffCards", {id: sharedDeck, page: 1})).total).toBe(1);
        expect((await getBlockKramdown(app, doc)).kramdown.match(/Question \d+/g)).toHaveLength(21);
        await create.fill("Empty & temporary");
        await create.press("Enter");
        const empty = decks.locator('li[data-name="Empty & temporary"]');
        const emptyDelete = empty.locator('[data-type="delete"]');
        await emptyDelete.press("Enter");
        await expect(page.locator('[data-key="dialog-confirm"]:not([inert]) .b3-dialog__content')).toContainText("0 cards");
        let attempts = 0;
        await page.route("**/api/riff/removeRiffDeck", async route => {
            if (route.request().headers()["content-type"] === "application/json") return route.continue();
            attempts++;
            await api("/api/riff/removeRiffDeck", route.request().postDataJSON());
            await route.abort("connectionreset");
        });
        await failOnce("getRiffDecks");
        await confirm.press("Enter");
        await expect(status).toContainText("Simulated study failure");
        await expect(decks.locator("ul")).toHaveAttribute("inert", "");
        await expect(create).not.toBeEditable();
        await status.getByRole("button", {name: "Refresh"}).press("Enter");
        await expect(empty).toHaveCount(0);
        await expect(shared.locator('[data-type="view"]')).toBeFocused();
        await expect(create).toBeEditable();
        expect(attempts).toBe(1);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Canvas delayed text saves follow the last card, respect focus leaving and pause on global lock", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const {id} = (await api("/api/canvas/call", {action: "create", title: "Field sites", canvas: {nodes:
            ["Pool", "Pond", "Marsh"].map((text, i) => ({id: `site${i}`, type: "text", text, x: i * 235, y: 0, width: 220, height: 125})), edges: []}})).structuredContent;
        const doc = await createDoc(app, "Field sites", `\`\`\`scribli-canvas\n${id}\n\`\`\``);
        await openDoc(app, doc, "Field sites");
        const board = page.locator(".layout__wnd--active .protyle-wysiwyg .scribli-canvas:visible:has(.scribli-canvas__toolbar)").last();
        const [a, b, c] = [0, 1, 2].map(i => board.locator("textarea").nth(i));
        const lock = page.locator('.layout__wnd--active .protyle-breadcrumb:visible [data-type="readonly"]').last();
        const read = async () => (await api("/api/canvas/call", {action: "get", id})).structuredContent.canvas.nodes.map(node => node.text);
        let release;
        let writes = 0;
        let hold = "update";
        await page.route("**/api/canvas/call", async route => {
            const action = route.request().postDataJSON().action;
            if (action === "update") writes++;
            if (action === hold) {
                hold = "";
                await new Promise(resolve => { release = resolve; });
            }
            await route.continue();
        });
        await a.fill("Deep pool");
        await b.click();
        await expect(b).toBeFocused();
        await expect(b).not.toBeEditable();
        await c.click();
        await expect(c).toBeFocused();
        await expect.poll(() => writes).toBe(1);
        release();
        await expect(c).toBeEditable();
        await expect(c).toBeFocused();
        await page.keyboard.insertText("!");
        await expect(c).toHaveValue(/!/);
        await c.fill("Salt marsh");
        hold = "update";
        await b.click();
        await expect.poll(() => writes).toBe(2);
        await lock.focus();
        release();
        await expect(c).toBeEditable();
        await expect(lock).toBeFocused();
        expect(await read()).toEqual(["Deep pool", "Pond", "Salt marsh"]);
        hold = "get";
        await b.fill("Still pond");
        await a.click();
        await expect.poll(() => hold).toBe("");
        await lock.focus();
        await page.keyboard.press("Control+Shift+g");
        await expect(lock).toHaveAttribute("aria-label", "Temporarily unlock");
        release();
        await expect(board.getByRole("alert")).toContainText("Canvas text is not saved");
        await expect(b).toHaveValue("Still pond");
        await expect(b).not.toBeEditable();
        expect(writes).toBe(2);
        await lock.click();
        await expect(lock).toHaveAttribute("aria-label", "Cancel temporary unlock");
        await expect(b).toHaveValue("Still pond");
        await expect(b).toBeEditable();
        await expect(board.getByRole("alert")).toContainText("Retry");
        await board.getByRole("alert").getByRole("button", {name: "Retry", exact: true}).click();
        await expect(board.getByRole("alert")).toHaveCount(0);
        expect(await read()).toEqual(["Deep pool", "Still pond", "Salt marsh"]);
        expect(writes).toBe(3);
        await lock.click();
        await expect(b).not.toBeEditable();
        await page.keyboard.press("Control+Shift+g");
        await expect(b).toBeEditable();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Canvas text retains rejected drafts, blocks close and protects newer card edits", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const call = async args => (await api("/api/canvas/call", args)).structuredContent;
        const {id} = await call({action: "create", title: "Habitat", canvas: {nodes: [
            {id: "a", type: "text", text: "Bank", x: 0, y: 0, width: 240, height: 140},
            {id: "b", type: "text", text: "Grass", x: 315, y: 0, width: 240, height: 140},
        ], edges: []}});
        const read = () => call({action: "get", id});
        const texts = async () => (await read()).canvas.nodes.map(node => node.text);
        const external = async (index, text) => {
            const {canvas, revision} = await read();
            canvas.nodes[index].text = text;
            await call({action: "update", id, revision, canvas});
        };
        const doc = await createDoc(app, "Habitat survey", `\`\`\`scribli-canvas\n${id}\n\`\`\``);
        await openDoc(app, doc, "Habitat survey");
        const board = page.locator(".layout__wnd--active .protyle-wysiwyg .scribli-canvas:visible:has(.scribli-canvas__toolbar)").last();
        const text = board.locator("textarea").first();
        const alert = board.getByRole("alert");
        const retry = alert.getByRole("button", {name: "Retry"});
        let writes = 0;
        let reject = true;
        await page.route("**/api/canvas/call", route => {
            if (route.request().postDataJSON().action === "update") {
                writes++;
                if (reject) return route.fulfill({json: {code: -1, msg: "Draft interrupted"}});
            }
            return route.continue();
        });
        await text.click();
        await text.press("Control+Enter");
        await text.fill("Wetland");
        await text.press("Control+Enter");
        await expect(alert).toContainText("Draft interrupted");
        await expect(text).toHaveValue("Wetland");
        await board.locator('[data-type="canvas-templates"]').click();
        await expect(board.locator('[data-panel="templates"]')).toHaveCount(0);
        await board.locator('[data-type="canvas-zoom-in"]').focus();
        await page.keyboard.press("Control+w");
        await expect(page.getByText(/Canvas text is not saved/).first()).toBeVisible();
        await expect(text).toHaveValue("Wetland");
        expect(writes).toBe(1);
        reject = false;
        await external(1, "Rushes");
        await retry.click();
        await expect(alert).toHaveCount(0);
        expect(await texts()).toEqual(["Wetland", "Rushes"]);
        await text.fill("Local draft");
        await external(0, "Newer review");
        const count = writes;
        await text.press("Control+Enter");
        await expect(alert).toContainText("changed elsewhere");
        await expect(text).toHaveValue("Local draft");
        expect(await texts()).toEqual(["Newer review", "Rushes"]);
        await text.press("Escape");
        await expect(text).toHaveValue("Newer review");
        expect(writes).toBe(count);
        await text.fill("Second edit");
        await text.press("Control+Enter");
        await expect.poll(texts).toEqual(["Second edit", "Rushes"]);
        await expect(text).toBeFocused();
        await text.press("Control+a");
        await page.keyboard.insertText("Third edit");
        await text.press("Control+Enter");
        await expect.poll(texts).toEqual(["Third edit", "Rushes"]);
        expect(writes).toBe(count + 2);
        await expect(text).toBeEditable();
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        let lostWrites = 0;
        await page.route("**/api/canvas/call", async route => {
            if (route.request().postDataJSON().action !== "update" ||
                route.request().headers()["content-type"] === "application/json") return route.fallback();
            lostWrites++;
            if (lostWrites > 1) return route.fallback();
            await call(route.request().postDataJSON());
            await gate;
            await route.abort("connectionreset");
        });
        await text.fill("Saved before disconnect");
        await text.press("Control+Enter");
        await expect.poll(texts).toEqual(["Saved before disconnect", "Rushes"]);
        await expect(text).not.toBeEditable();
        await text.press("Control+Enter");
        release();
        await expect(retry).toBeVisible();
        await retry.click();
        await expect(alert).toHaveCount(0);
        await expect(text).toHaveValue("Saved before disconnect");
        expect(lostWrites).toBe(1);
        const lock = page.locator('.layout__wnd--active .protyle-breadcrumb:visible [data-type="readonly"]').last();
        await text.fill("Keep while locked");
        await page.route("**/api/canvas/call", route => route.fulfill({json: {code: -1, msg: "Read interrupted"}}), {times: 1});
        await text.press("Control+Enter");
        await expect(alert).toContainText("Read interrupted");
        await lock.click();
        await expect(text).not.toBeEditable();
        await expect(text).toHaveValue("Keep while locked");
        await retry.click();
        expect(lostWrites).toBe(1);
        await lock.click();
        await expect(text).toBeEditable();
        await retry.click();
        await expect.poll(texts).toEqual(["Keep while locked", "Rushes"]);
        expect(lostWrites).toBe(2);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Canvas keyboard resizing, pointer connection retry and document locking keep the saved board consistent", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const {id} = (await api("/api/canvas/call", {action: "create", title: "River", canvas: {nodes: [
            {id: "a", type: "text", text: "Reeds", x: 0, y: 0, width: 240, height: 140},
            {id: "b", type: "text", text: "Rushes", x: 315, y: 0, width: 240, height: 140},
        ], edges: []}})).structuredContent;
        const read = async () => (await api("/api/canvas/call", {action: "get", id})).structuredContent.canvas;
        const doc = await createDoc(app, "River survey", `\`\`\`scribli-canvas\n${id}\n\`\`\``);
        await openDoc(app, doc, "River survey");
        const board = page.locator(".layout__wnd--active .protyle-wysiwyg .scribli-canvas:visible:has(.scribli-canvas__toolbar)").last();
        const button = type => board.locator(`[data-type="canvas-${type}"]`);
        const resize = board.getByRole("button", {name: "Resize: Reeds"});
        const card = key => board.locator(`.scribli-canvas__node[data-node-id="${key}"]`);
        const title = key => card(key).locator(".scribli-canvas__node-title > span");
        const lock = page.locator('.layout__wnd--active .protyle-breadcrumb:visible [data-type="readonly"]').last();
        const writes = [];
        page.on("request", request => {
            if (request.url().endsWith("/api/canvas/call") && request.postDataJSON().action === "update") writes.push(request.postDataJSON());
        });
        await resize.press("Shift+ArrowRight");
        await expect(card("a")).toHaveCSS("width", "250px");
        await resize.press("Escape");
        await expect(card("a")).toHaveCSS("width", "240px");
        await resize.press("ArrowRight");
        await resize.press("ArrowLeft");
        await resize.press("Enter");
        expect(writes).toHaveLength(0);
        await resize.press("Shift+ArrowDown");
        await resize.press("ArrowRight");
        await resize.press("Enter");
        await expect.poll(async () => (await read()).nodes[0]).toMatchObject({width: 241, height: 150});
        await expect(resize).toBeFocused();
        await button("connect").click();
        await title("a").click();
        await expect(card("a")).toHaveClass(/--connecting/);
        await page.route("**/api/canvas/call", route => route.fulfill({json: {code: -1, msg: "Link interrupted"}}), {times: 1});
        await title("b").click();
        await expect(board.getByRole("alert")).toContainText("Link interrupted");
        await expect(card("a")).toHaveClass(/--connecting/);
        expect((await read()).edges).toHaveLength(0);
        await title("b").click();
        await expect(board.locator("[data-canvas-edge]")).toHaveCount(1);
        const saved = await read();
        expect(saved.edges).toMatchObject([{fromNode: "a", toNode: "b"}]);
        await button("connect").click();
        await title("a").click();
        await lock.click();
        await expect(button("connect")).toBeDisabled();
        await expect(button("connect")).toHaveAttribute("aria-pressed", "false");
        await expect(button("node-delete").first()).toBeDisabled();
        await expect(button("inline-text-editor").first()).not.toBeEditable();
        await expect(resize).toBeHidden();
        await button("zoom-in").press("Enter");
        await expect(board.locator(".scribli-canvas__zoom")).toHaveText("110%");
        await expect(button("undo")).toBeDisabled();
        expect(await read()).toEqual(saved);
        await lock.click();
        await expect(resize).toBeVisible();
        await expect(button("inline-text-editor").first()).toBeEditable();
        await page.setViewportSize({width: 640, height: 560});
        await button("reset-view").press("Enter");
        await expect(board.locator(".scribli-canvas__zoom")).toHaveText("100%");
        await resize.press("ArrowRight");
        await resize.press("Escape");
        await expect(resize).toBeFocused();
        await expect(resize).toBeInViewport({ratio: 0.95});
        const fits = () => board.evaluate(element => {
            const frame = element.querySelector(".scribli-canvas__viewport").getBoundingClientRect();
            const card = element.querySelector('[data-node-id="a"]').getBoundingClientRect();
            return {card: [card.left - frame.left, frame.right - card.right].filter(space => space < -0.1),
                clipped: [...element.querySelectorAll(".scribli-canvas__toolbar button")].filter(button => {
                    const rect = button.getBoundingClientRect();
                    return rect.left < frame.left || rect.right > frame.right;
                }).map(button => button.dataset.type)};
        });
        await expect.poll(fits).toEqual({card: [], clipped: []});
        await expect.poll(() => resize.evaluate(el => {
            const rect = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
        })).toBe(true);
        await page.screenshot({path: path.join(app.artifactDir, "resize-compact.png"), animations: "disabled"});
        expect(writes).toHaveLength(3);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Canvas toggles, keyboard movement, connections and resizing recover from cancellation and rejection", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const {id} = (await api("/api/canvas/call", {action: "create", title: "Audit board", canvas: {nodes: [
            {id: "north", type: "text", text: "Cranberry", x: 0, y: 0, width: 230, height: 125},
            {id: "south", type: "text", text: "Mulberry", x: 320, y: 0, width: 230, height: 125},
        ], edges: []}})).structuredContent;
        const read = async () => (await api("/api/canvas/call", {action: "get", id})).structuredContent.canvas;
        const before = await read();
        expect(before.nodes).toHaveLength(2);
        const doc = await createDoc(app, "Board controls", `\`\`\`scribli-canvas\n${id}\n\`\`\``);
        await openDoc(app, doc, "Board controls");
        const board = page.locator(".layout__wnd--active .protyle-wysiwyg .scribli-canvas:visible:has(.scribli-canvas__toolbar)").last();
        const button = key => board.locator(`[data-type="canvas-${key}"]`);
        const zoom = board.locator(".scribli-canvas__zoom");
        const connect = button("connect");
        await connect.click();
        await expect(connect).toHaveAttribute("aria-pressed", "true");
        await connect.press("Space");
        await expect(connect).toHaveAttribute("aria-pressed", "false");
        await expect(connect).toBeFocused();
        await button("zoom-in").click();
        await expect(zoom).toHaveText("110%");
        await button("zoom-in").press("Enter");
        await expect(zoom).toHaveText("120%");
        await expect(button("zoom-in")).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(zoom).toHaveText("130%");
        await button("zoom-out").click();
        await expect(zoom).toHaveText("120%");
        await button("reset-view").click();
        await expect(zoom).toHaveText("100%");
        await button("templates").click();
        await expect(button("templates")).toHaveAttribute("aria-pressed", "true");
        await expect(button("apply-template").first()).toBeVisible();
        await button("library").click();
        await expect(button("templates")).toHaveAttribute("aria-pressed", "false");
        const panel = board.locator('[data-panel="library"]');
        const search = panel.getByRole("searchbox");
        await search.fill("Cranberry");
        await search.press("Enter");
        await expect(panel.getByRole("status")).toContainText("No canvases found");
        await panel.locator("select").selectOption("cards");
        await expect(button("open-library")).toContainText("Audit board");
        await button("close-panel").click();
        await expect(panel).toHaveCount(0);
        expect(await read()).toEqual(before);
        const north = board.getByRole("button", {name: "Move: Cranberry"});
        const south = board.getByRole("button", {name: "Move: Mulberry"});
        const card = board.locator('.scribli-canvas__node[data-node-id="north"]');
        const writes = [];
        page.on("request", request => {
            if (request.url().endsWith("/api/canvas/call") && request.postDataJSON().action === "update") writes.push(request.postDataJSON());
        });
        await connect.press("Enter");
        await expect(north).toBeFocused();
        await page.keyboard.press("Space");
        await expect(card).toHaveClass(/--connecting/);
        await page.keyboard.press("ArrowRight");
        await expect(south).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(connect).toHaveAttribute("aria-pressed", "false");
        await south.press("Control+ArrowLeft");
        await expect(north).toBeFocused();
        await north.press("Shift+ArrowRight");
        await expect(card).toHaveCSS("left", "10px");
        await north.press("Escape");
        await expect(card).toHaveCSS("left", "0px");
        await north.hover();
        const start = await north.boundingBox();
        await page.mouse.down();
        await page.mouse.move(start.x + 49, start.y + 29, {steps: 4});
        await expect(card).toHaveCSS("left", "40px");
        await page.keyboard.press("Escape");
        await page.mouse.up();
        await expect(card).toHaveCSS("left", "0px");
        const grip = card.locator(".scribli-canvas__resize");
        const resize = async cancel => {
            await grip.hover();
            const pos = await grip.boundingBox();
            await page.mouse.down();
            await page.mouse.move(pos.x + 44, pos.y + 34, {steps: 4});
            await expect(card).toHaveCSS("width", "260px");
            if (cancel) await page.keyboard.press("Escape");
            await page.mouse.up();
        };
        await resize(true);
        await expect(card).toHaveCSS("width", "230px");
        expect(writes).toHaveLength(0);
        const reject = message => page.route("**/api/canvas/call", route => route.fulfill({json: {code: -1, msg: message}}), {times: 1});
        await reject("Resize interrupted");
        await resize(false);
        await expect(board.getByRole("alert")).toContainText("Resize interrupted");
        await expect(card).toHaveCSS("width", "230px");
        await reject("Move interrupted");
        await north.press("Shift+ArrowRight");
        await north.press("Enter");
        await expect(board.getByRole("alert")).toContainText("Move interrupted");
        expect(await read()).toEqual(before);
        await north.press("Shift+ArrowRight");
        await north.press("ArrowDown");
        await north.press("Enter");
        await expect(board.getByRole("alert")).toHaveCount(0);
        await expect(north).toBeFocused();
        expect((await read()).nodes.find(node => node.id === "north")).toMatchObject({x: 10, y: 1, width: 230});
        await connect.press("Enter");
        await expect(north).toBeFocused();
        await north.press("Enter");
        await north.press("ArrowRight");
        await south.press("Enter");
        await expect(board.locator("[data-canvas-edge]")).toHaveCount(1);
        await expect(south).toBeFocused();
        expect((await read()).edges).toMatchObject([{fromNode: "north", toNode: "south"}]);
        await button("undo").press("Enter");
        await expect(board.locator("[data-canvas-edge]")).toHaveCount(0);
        await button("undo").press("Enter");
        await expect.poll(read).toMatchObject({nodes: before.nodes, edges: before.edges});
        expect(writes).toHaveLength(6);
        await button("zoom-in").press("Enter");
        await expect(zoom).toHaveText("110%");
        await button("zoom-in").press("Enter");
        await expect(zoom).toHaveText("120%");
        await grip.hover();
        const pos = await grip.boundingBox();
        const x = Math.floor(pos.x + pos.width / 2);
        const y = Math.floor(pos.y + pos.height / 2);
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 36, y + 24, {steps: 4});
        await page.mouse.up();
        await expect.poll(async () => (await read()).nodes.find(node => node.id === "north")).toMatchObject({width: 260, height: 145});
        await button("undo").press("Enter");
        await expect.poll(read).toMatchObject({nodes: before.nodes, edges: before.edges});
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Variables keep earlier drafts after a rejected save and validate names without losing text", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const open = async () => {
            await workspace(page, "config");
            await page.locator('li[data-name="secretsVariables"]').click();
        };
        await open();
        const add = page.locator('[data-type="addVariable"]');
        const name = page.getByRole("textbox", {name: "Variable name", exact: true});
        const value = page.getByRole("textbox", {name: "Variable value", exact: true});
        const list = page.locator("#variableList");
        const status = page.locator('[data-type="save-status"]');
        await add.click();
        await expect(name).toBeFocused();
        await value.fill("North & West");
        await value.press("Enter");
        await expect(name).toBeFocused();
        await expect(name).toHaveAccessibleDescription("Variable name is required");
        await name.fill("  REGION  ");
        await name.press("Enter");
        await expect(value).toBeFocused();
        await page.route("**/api/setting/setVariables", route => route.fulfill({
            json: {code: -1, msg: "Simulated variable save failure", data: null},
        }), {times: 1});
        await value.press("Enter");
        await expect(status).toHaveText("Changes not saved");
        await expect(list).toContainText("REGION");
        await dismiss(page, page.locator(".config__panel"));
        await open();
        await add.click();
        await name.fill("REGION");
        await value.fill("Spring");
        await value.press("Enter");
        await expect(name).toHaveAccessibleDescription("A variable with this name already exists");
        await expect(value).toHaveValue("Spring");
        await name.fill("SEASON");
        const response = page.waitForResponse(res => res.url().endsWith("/api/setting/setVariables"));
        await value.press("Enter");
        expect((await (await response).json()).data.items).toEqual([
            {name: "REGION", value: "North & West"}, {name: "SEASON", value: "Spring"},
        ]);
        await expect(status).toHaveText("Saved");
        await list.getByRole("button", {name: "Edit: REGION"}).press("Enter");
        await expect(value).toHaveValue("North & West");
        await name.fill("AREA");
        await value.press("Enter");
        await expect(list).toContainText("AREA");
        await expect(status).toHaveText("Saved");
        await list.getByRole("button", {name: "Delete: AREA"}).press("Space");
        await page.locator("#cancelDialogConfirmBtn").click();
        await expect(page.locator("#cancelDialogConfirmBtn")).toHaveCount(0);
        await dismiss(page, page.locator(".config__panel"));
        await open();
        await expect(list).toContainText("AREA");
        await expect(list).toContainText("SEASON");
        await expect(list).not.toContainText("REGION");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Keymap search, keyboard exit, shortcut assignment, clear and restore work without a reload", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const open = async () => {
            await workspace(page, "config");
            await page.locator('li[data-name="keymap"]').click();
        };
        await open();
        const list = page.locator("#keymapList");
        const search = list.locator("#keymapInput");
        const byKey = list.locator("#searchByKey");
        const row = list.locator('.b3-list-item--hide-action:has(input[data-key$="globalSearch"])');
        const edit = row.locator('[data-type="update"]');
        const save = async action => {
            const [response] = await Promise.all([page.waitForResponse(res => res.url().endsWith("/api/setting/setKeymap"), {timeout: 5000}), action()]);
            expect((await response.json()).code).toBe(0);
        };
        await search.fill("not-a-command-98765");
        await expect(list.getByRole("status")).toHaveText("No matching commands");
        await list.locator("#clearSearchBtn").click();
        await expect(search).toBeFocused();
        await byKey.press("Control+p");
        await expect(row).toBeVisible();
        await byKey.press("Tab");
        await expect(list.locator("#clearSearchBtn")).toBeFocused();
        await byKey.press("Escape");
        await expect(search).toBeFocused();
        await search.fill("Global Search");
        await edit.press("Enter");
        await expect(row.locator("input")).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(edit).toBeFocused();
        await expect(edit).toHaveText("Ctrl+P");
        await edit.click();
        await page.keyboard.press("Control+n");
        await expect(row.locator("input")).toHaveValue("Ctrl+P");
        await page.route("**/api/setting/setKeymap", route => route.fulfill({
            json: {code: -1, msg: "Simulated shortcut save failure", data: null},
        }), {times: 1});
        await page.keyboard.press("Control+Shift+F9");
        await expect(page.locator('[data-type="save-status"]')).toHaveText("Changes not saved");
        expect(await page.evaluate(() => window.scribli.config.keymap.general.globalSearch.custom)).toBe("\u2318P");
        await page.keyboard.press("Tab");
        await expect(edit).toContainText("F9");
        await page.locator("#keymapRefreshBtn").click();
        await expect(page.getByRole("button", {name: "Retry", exact: true})).toBeFocused();
        await dismiss(page, page.locator(".config__panel"));
        await open();
        await search.fill("Global Search");
        await expect(edit).toContainText("F9");
        await save(() => page.getByRole("button", {name: "Retry", exact: true}).click());
        await expect(page.locator('[data-type="save-status"]')).toHaveText("Saved");
        await dismiss(page, page.locator(".config__panel"));
        await page.keyboard.press("Control+Shift+F9");
        await expect(page.locator("#searchInput")).toBeVisible();
        await dismiss(page, page.locator("#searchInput"));
        await open();
        await search.fill("Global Search");
        await expect(edit).toContainText("F9");
        await edit.focus();
        await expect(row.locator('[data-type="clear"]')).toBeVisible();
        await save(() => row.locator('[data-type="clear"]').click());
        await expect(edit).toHaveText("");
        await save(() => row.locator('[data-type="reset"]').click());
        await expect(edit).toHaveText("Ctrl+P");
        await page.locator("#keymapResetBtn").click();
        await page.locator("#cancelDialogConfirmBtn").click();
        await expect(page.locator("#cancelDialogConfirmBtn")).toHaveCount(0);
        await dismiss(page, page.locator(".config__panel"));
        await page.keyboard.press("Control+p");
        await expect(page.locator("#searchInput")).toBeVisible();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Asset exclusions retain a rejected draft, retry and cancel without removing assets", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await workspace(page, "config");
        await page.locator('li[data-name="assets"]').click();
        const open = page.locator("#cleanupRules");
        const rules = page.getByRole("textbox", {name: "Cleanup exclusions"});
        const dialog = page.locator(".b3-dialog__container").filter({has: rules});
        const save = dialog.getByRole("button", {name: "Save", exact: true});
        await open.click();
        const edited = "assets/reference/\n*.pdf";
        await rules.fill(edited);
        await page.route("**/api/asset/cleanupRules", route => route.fulfill({
            json: {code: -1, msg: "Simulated save failure", data: null},
        }), {times: 1});
        await save.click();
        await expect(dialog.getByRole("status")).toHaveText("Changes not saved");
        await expect(rules).toHaveValue(edited);
        await expect(rules).toBeFocused();
        await save.click();
        await expect(rules).toHaveCount(0);
        await open.click();
        await expect(rules).toHaveValue(edited);
        await rules.fill("*.png");
        await dialog.getByRole("button", {name: "Cancel"}).click();
        await expect(rules).toHaveCount(0);
        await open.click();
        await expect(rules).toHaveValue(edited);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Workspace ZIP export recovers from cancellation and rejection and contains the saved note and attachment", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Archive audit", "A local note");
        const box = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        await openDoc(app, id, "Archive audit");
        const assets = path.join(app.workspace, "data", "assets");
        fs.mkdirSync(assets, {recursive: true});
        const fixture = "audit-20240202020202-abcdefg.txt";
        fs.writeFileSync(path.join(assets, fixture), "Archive fixture", {flag: "wx"});
        const folder = path.join(app.artifactDir, "Archive test");
        fs.mkdirSync(folder);
        await page.evaluate(folder => {
            const ipc = window.require("electron").ipcRenderer;
            const invoke = ipc.invoke.bind(ipc);
            window.picks = 0;
            ipc.invoke = async (channel, options, ...args) => {
                if (options?.cmd === "showOpenDialog") return ++window.picks === 1 ?
                    {canceled: true, filePaths: []} : {canceled: false, filePaths: [folder]};
                if (options?.cmd === "showSaveDialog") return {canceled: true};
                return invoke(channel, options, ...args);
            };
        }, folder);
        await workspace(page, "config");
        const settings = page.locator(".config__panel");
        await settings.locator('li[data-name="app"]').click();
        const button = settings.locator("#exportData");
        const calls = [];
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        await page.route("**/api/export/exportDataInFolder", async route => {
            calls.push(route.request().postDataJSON());
            if (calls.length === 1) {
                await pending;
                return route.fulfill({json: {code: -1, msg: "Folder unavailable"}});
            }
            await route.continue();
        });
        await button.press("Space");
        await expect.poll(() => page.evaluate(() => window.picks)).toBe(1);
        await expect(button).not.toHaveAttribute("aria-busy", "true");
        expect(calls).toHaveLength(0);
        await button.click();
        await expect(page.locator("#message")).toContainText("Exporting");
        await button.press("Enter");
        release();
        await expect(settings).toContainText("Folder unavailable");
        await expect(page.locator("#message")).not.toContainText("Exporting");
        await button.press("Enter");
        await expect(page.locator("#message")).toContainText("Export complete");
        expect(calls).toEqual([{folder}, {folder}]);
        await expect(settings).not.toContainText("Folder unavailable");
        const files = fs.readdirSync(folder);
        expect(files).toHaveLength(1);
        const archive = path.join(folder, files[0]);
        const tar = path.join(process.env.SystemRoot, "System32", "tar.exe");
        const entries = execFileSync(tar, ["-tf", archive], {encoding: "utf8"}).split(/\r?\n/);
        const note = entries.find(name => name.includes(`/${box}/`) && name.endsWith(`/${id}.sy`));
        expect(note).toBeTruthy();
        const archived = entry => execFileSync(tar, ["-xOf", archive, entry]);
        const local = path.join(app.workspace, "data", ...note.split("/").slice(1));
        expect(archived(note).equals(fs.readFileSync(local))).toBe(true);
        expect(archived(entries.find(name => name.endsWith(`/assets/${fixture}`))).toString()).toBe("Archive fixture");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Settings and log exports keep cancellation separate from failed copies and retries", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const copies = [];
        await page.evaluate(folder => {
            const ipc = window.require("electron").ipcRenderer;
            const invoke = ipc.invoke.bind(ipc);
            window.chosenFiles = [];
            ipc.invoke = async (channel, options, ...args) => {
                if (options?.cmd !== "showSaveDialog") return invoke(channel, options, ...args);
                window.chosenFiles.push(options.defaultPath);
                return window.chosenFiles.length % 3 === 1 ? {canceled: true} :
                    {canceled: false, filePath: window.require("path").join(folder, options.defaultPath)};
            };
        }, app.artifactDir);
        await page.route("**/api/export/copyExportFile", route => {
            copies.push(route.request().postDataJSON());
            return route.fulfill({json: copies.length % 2 ? {code: -1, msg: "Copy refused"} : {code: 0}});
        });
        await workspace(page, "config");
        const panel = page.locator(".config__panel");
        await panel.locator('li[data-name="app"]').click();
        for (const [id, file] of [["exportConf", "Preferences test.zip"], ["exportLog", "Log test.zip"]]) {
            const button = panel.locator(`#${id}`);
            const status = panel.locator(".config-item").filter({has: page.locator(`#${id}`)}).getByRole("status");
            const zip = `/export/${encodeURIComponent(file)}`;
            await page.route(`**/api/system/${id}`, route => route.fulfill({json: {code: 0, data: {zip}}}));
            const before = copies.length;
            await button.press("Space");
            await expect(button).not.toHaveAttribute("aria-busy", "true");
            await expect(status).toBeEmpty();
            expect(copies).toHaveLength(before);
            await button.press("Enter");
            await expect(status).toHaveText("Copy refused");
            await button.click();
            await expect(button).not.toHaveAttribute("aria-busy", "true");
            await expect(status).toBeEmpty();
            expect(copies.slice(before)).toEqual(Array(2).fill({srcPath: zip, dest: path.join(app.artifactDir, file)}));
            expect(await page.evaluate(() => window.chosenFiles.slice(-3))).toEqual(Array(3).fill(file));
        }
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Workspace imports require confirmation, reject invalid files and allow reselection after errors", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const uploads = [];
        await page.route(/\/api\/(import\/importData|system\/importConf)/, route => {
            uploads.push(route.request().url().split("/").pop());
            return route.fulfill({json: {code: -1, msg: "Import refused"}});
        });
        await workspace(page, "config");
        const panel = page.locator(".config__panel");
        await panel.locator('li[data-name="app"]').click();
        const cancel = page.locator("#cancelDialogConfirmBtn:not([inert] *)");
        const confirm = page.locator("#confirmDialogConfirmBtn:not([inert] *)");
        for (const [id, title, file] of [["importData", "Import data", "Notes & more.ZIP"], ["importConf", "Import settings", "Preferences.json"]]) {
            const button = panel.getByRole("button", {name: title, exact: true});
            const choose = async filename => {
                const selected = page.waitForEvent("filechooser");
                await button.press("Space");
                await (await selected).setFiles({name: filename, mimeType: "application/octet-stream", buffer: Buffer.from("fixture")});
            };
            const status = panel.locator(".config-item").filter({has: page.locator(`#${id}`)}).getByRole("status");
            await choose("Wrong.txt");
            await expect(status).toContainText("Choose a nonempty");
            await choose(file);
            await expect(cancel).toBeFocused();
            await expect(page.locator(".b3-dialog--open .b3-dialog__content strong").filter({hasText: file})).toBeVisible();
            await cancel.press("Enter");
            await expect(button).toBeFocused();
            expect(uploads).not.toContain(id);
            for (let i = 0; i < 2; i++) {
                await choose(file);
                await confirm.press("Enter");
                await expect(status).toHaveText("Import refused");
                await expect(button).toBeFocused();
                expect(uploads.filter(item => item === id)).toHaveLength(i + 1);
            }
        }
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Workspace storage verifies local attachment totals and keeps the last reading on failed refresh", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const endpoint = "/api/system/getWorkspaceStorage";
        const before = await api(endpoint);
        const file = path.join(app.workspace, "data", "assets", "storage-20240202020202-abcdefg.txt");
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, Buffer.alloc(4096, 65), {flag: "wx"});
        await workspace(page, "config");
        const settings = page.locator(".config__panel");
        await settings.locator('li[data-name="app"]').click();
        const panel = settings.locator('[data-type="workspace-storage"]');
        const button = panel.getByRole("button");
        const status = panel.getByRole("status");
        const results = panel.locator("[data-storage-results]");
        const read = page.waitForResponse(res => res.url().endsWith(endpoint));
        await button.press("Space");
        const stats = (await (await read).json()).data;
        await expect(status).toContainText("Measured");
        expect(stats.assetsSize).toBe(before.assetsSize + 4096);
        expect(stats.totalSize).toBe(Object.values(stats.directories).reduce((a, b) => a + b, 0));
        await expect(results.locator("[data-bytes]").first()).toHaveAttribute("data-bytes", String(stats.totalSize));
        await expect(results.locator("[data-bytes]").last()).toHaveAttribute("data-bytes", String(stats.assetsSize));
        const original = await results.innerText();
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        let scans = 0;
        await page.route(`**${endpoint}`, async route => {
            scans++;
            if (scans === 1) {
                await pending;
                return route.fulfill({json: {code: -1, msg: "Scan interrupted"}});
            }
            if (scans === 2) return route.fulfill({json: {code: 0, data: {...stats, directories: {data: 0}}}});
            await route.continue();
        });
        await button.press("Enter");
        await expect(panel).toHaveAttribute("aria-busy", "true");
        await expect(button).toBeFocused();
        await page.keyboard.press("Enter");
        expect(await results.innerText()).toBe(original);
        release();
        await expect(status).toContainText("Scan interrupted");
        await expect(button).toHaveText("Retry");
        await button.press("Enter");
        await expect(status).toContainText("incomplete");
        expect(await results.innerText()).toBe(original);
        fs.appendFileSync(file, "abc");
        await button.press("Enter");
        await expect(status).toContainText("Measured");
        await expect(results.locator("[data-bytes]").last()).toHaveAttribute("data-bytes", String(stats.assetsSize + 3));
        await expect(page.locator("#message")).not.toContainText("Scan interrupted");
        expect(scans).toBe(3);
        await page.setViewportSize({width: 480, height: 560});
        await panel.scrollIntoViewIfNeeded();
        await page.screenshot({path: path.join(app.artifactDir, "compact-storage.png"), animations: "disabled"});
        expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Maintenance buttons confirm cleanup and rebuilding and block duplicate requests", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const calls = [];
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        await page.route(/\/api\/system\/(vacuumDataIndex|rebuildDataIndex|clearTempFiles)/, async route => {
            calls.push(route.request().url().split("/").pop());
            if (calls.length === 1) await pending;
            await route.fulfill({json: calls.length === 1 ? {code: -1, msg: "Maintenance rejected"} : {code: 0}});
        });
        await workspace(page, "config");
        const settings = page.locator(".config__panel");
        await settings.locator('li[data-name="app"]').click();
        const purge = settings.locator("#clearTempFiles");
        const rebuild = settings.locator("#rebuildDataIndex");
        const optimize = settings.locator("#vacuumDataIndex");
        const confirm = page.locator("#confirmDialogConfirmBtn:not([inert] *)");
        await purge.press("Enter");
        await expect(confirm).toHaveText("Delete");
        await page.keyboard.press("Escape");
        await expect(purge).toBeFocused();
        await rebuild.click();
        await page.locator("#cancelDialogConfirmBtn:not([inert] *)").press("Enter");
        await expect(rebuild).toBeFocused();
        expect(calls).toEqual([]);
        await optimize.click();
        await expect(optimize).toHaveAttribute("aria-busy", "true");
        await optimize.press("Enter");
        await purge.click();
        await expect(settings).toContainText("Another maintenance request");
        release();
        await expect(settings).toContainText("Maintenance rejected");
        await expect(settings).not.toContainText("Another maintenance request");
        await optimize.press("Space");
        await expect(settings).not.toContainText("Maintenance rejected");
        await expect(settings).toContainText("Request accepted");
        for (const button of [rebuild, purge]) {
            await button.press("Space");
            await confirm.click();
            await expect(button).toBeFocused();
            await expect(button).not.toHaveAttribute("aria-busy", "true");
        }
        expect(calls).toEqual(["vacuumDataIndex", "vacuumDataIndex", "rebuildDataIndex", "clearTempFiles"]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Appearance color picker protects rejected edits and retries recent colors without applying twice", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        await workspace(page, "config");
        const settings = page.locator(".config__panel");
        await settings.locator('li[data-name="appearance"]').click();
        const accent = settings.locator('[data-interface-color="accent"]');
        const mode = settings.locator('[id="appearance.__themeMode"]');
        const picker = page.locator(".b3-dialog--open .scribli-color-picker");
        const control = key => picker.locator(`[data-color-picker="${key}"]`);
        const hex = control("hex");
        const status = picker.getByRole("status");
        const primary = () => page.evaluate(() => document.documentElement.style.getPropertyValue("--b3-theme-primary"));
        const library = () => api("/api/storage/getLocalStorageVal", {key: "local-scribli-colors"});
        const initial = await page.evaluate(() => window.scribli.config.appearance.mode);
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/setAppearance")) writes++; });
        await accent.press("Enter");
        await expect(hex).toBeFocused();
        await hex.fill("#zz9");
        await expect(control("apply")).toBeDisabled();
        await hex.fill("#3af");
        await expect(control("rgb").nth(1)).toHaveValue("170");
        await control("rgb").last().fill("256");
        await expect(control("apply")).toBeDisabled();
        await control("rgb").last().fill("129");
        await expect(hex).toHaveValue("#33aa81");
        await page.route("**/api/setting/setAppearance", route => route.fulfill({json: {code: -1, msg: "Theme rejected"}}), {times: 1});
        await hex.press("Enter");
        await expect(status).toHaveText("Theme rejected");
        expect(await primary()).not.toBe("#33aa81");
        await expect(hex).toHaveValue("#33aa81");
        await page.route("**/api/storage/setLocalStorageVal", route => route.request().postDataJSON().key === "local-scribli-colors" ?
            route.fulfill({json: {code: -1}}) : route.continue());
        await control("apply").click();
        await expect(status).toContainText("Color applied");
        await expect.poll(primary).toBe("#33aa81");
        await page.unroute("**/api/storage/setLocalStorageVal");
        await control("apply").press("Enter");
        await expect(picker).toHaveCount(0);
        expect(writes).toBe(2);
        expect((await library()).recent).toEqual(["#33aa81"]);
        await mode.selectOption(String(1 - initial));
        await expect.poll(primary).not.toBe("#33aa81");
        await accent.click();
        await hex.fill("#ca7711");
        await control("apply").click();
        await expect.poll(primary).toBe("#ca7711");
        await mode.selectOption(String(initial));
        await expect.poll(primary).toBe("#33aa81");
        await accent.click();
        await control("reset").click();
        await expect.poll(primary).toBe("");
        await mode.selectOption(String(1 - initial));
        await expect.poll(primary).toBe("#ca7711");
        await settings.locator("[data-interface-reset]").click();
        await expect.poll(primary).toBe("");
        expect((await library()).recent).toEqual(["#ca7711", "#33aa81"]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Palette keyboard creation, delayed writes, retry and cancellation leave the theme unchanged", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        await workspace(page, "config");
        const settings = page.locator(".config__panel");
        await settings.locator('li[data-name="appearance"]').click();
        const accent = settings.locator('[data-interface-color="accent"]');
        const picker = page.locator(".b3-dialog--open .scribli-color-picker");
        const control = key => picker.locator(`[data-color-picker="${key}"]`);
        const name = control("name");
        const hex = control("hex");
        let themes = 0;
        let writes = 0;
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        page.on("request", req => { if (req.url().endsWith("/setAppearance")) themes++; });
        await page.route("**/api/storage/setLocalStorageVal", async route => {
            if (route.request().postDataJSON().key !== "local-scribli-colors") return route.continue();
            writes++;
            if (writes === 1) return route.fulfill({json: {code: -1}});
            if (writes === 2) await pending;
            await route.continue();
        });
        await accent.click();
        await hex.fill("#123456");
        await name.press("Enter");
        await expect(picker.getByRole("status")).toContainText("palette name");
        await name.fill("Ocean <A> & B");
        await name.press("Enter");
        await expect(picker.getByRole("status")).toContainText("Could not save");
        await expect(name).toHaveValue("Ocean <A> & B");
        await name.press("Enter");
        await expect(hex).toBeDisabled();
        await page.keyboard.press("Escape");
        await expect(picker).toBeVisible();
        release();
        await expect(picker).toContainText("Ocean <A> & B");
        await picker.locator("[data-color-add]").press("Space");
        expect(writes).toBe(2);
        await hex.fill("#654321");
        await picker.locator("[data-color-add]").press("Enter");
        await expect(picker.locator('[data-color-swatch="#654321"]')).toHaveAttribute("aria-pressed", "true");
        await control("cancel").click();
        await accent.click();
        await picker.locator('[data-color-swatch="#123456"]').click();
        await expect(hex).toHaveValue("#123456");
        await page.setViewportSize({width: 480, height: 560});
        await page.screenshot({path: path.join(app.artifactDir, "compact-palette.png"), animations: "disabled"});
        await picker.locator("[data-color-remove]").press("Enter");
        await expect(picker.locator("[data-color-remove]")).toHaveCount(0);
        await page.keyboard.press("Escape");
        await expect(picker).toHaveCount(0);
        expect(themes).toBe(0);
        expect((await api("/api/storage/getLocalStorageVal", {key: "local-scribli-colors"})).palettes).toEqual([]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Settings input limits, keyboard changes and retry preserve values across reopening", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await workspace(page, "config");
        const panel = page.locator(".config__panel");
        const tab = name => panel.locator(`li[data-name="${name}"]`).click();
        const field = id => panel.locator(`[id="${id}"]:visible`);
        const status = panel.locator('[data-type="save-status"]');
        const change = async (endpoint, edit) => {
            const response = page.waitForResponse(res => res.url().endsWith(`/api/setting/${endpoint}`), {timeout: 6000});
            const [result] = await Promise.all([response, edit()]);
            expect((await result.json()).code).toBe(0);
            await expect(status).toHaveText("Saved");
        };
        const editText = async (id, value) => {
            await field(id).fill(value);
            await field(id).press("Tab");
        };
        const edits = [
            ["editor", "editor.dynamicLoadBlocks", "setEditor", "2", "48"],
            ["file", "fileTree.maxOpenTabCount", "setFiletree", "99", "32"],
            ["flashcard", "flashcard.maximumInterval", "setFlashcard", "1e3", "1000"],
            ["flashcard", "flashcard.requestRetention", "setFlashcard", "0.87", "0.87"],
            ["search", "search.limit", "setSearch", "11", "32"],
            ["export", "export.pandocParams", "setExport", "--metadata=title:A&amp;B\n--toc", /^--metadata=title:A&amp;B\n--toc( --reference-doc .+)?$/],
        ];
        for (const [category, id, endpoint, value, expected] of edits) {
            await tab(category);
            await expect(field(id)).toHaveAccessibleName(/\S/);
            await change(endpoint, () => editText(id, value));
            await expect(field(id)).toHaveValue(expected);
        }
        const select = field("export.blockEmbedMode");
        const mode = await select.inputValue() === "0" ? "1" : "0";
        await change("setExport", () => select.selectOption(mode));
        await tab("appearance");
        const font = field("editor.fontSize");
        await expect(font).toHaveAccessibleName(/\S/);
        const size = Number(await font.inputValue());
        await change("setEditor", () => font.press("ArrowRight"));
        await expect(font).toHaveValue(String(size + 1));
        await tab("search");
        const toggle = field("search.caseSensitive");
        const before = await toggle.isChecked();
        await page.route("**/api/setting/setSearch", route => route.fulfill({
            json: {code: -1, msg: "Simulated settings failure", data: null},
        }), {times: 1});
        await toggle.press("Space");
        await expect(status).toHaveText("Changes not saved");
        await expect(toggle).toBeChecked({checked: !before});
        // The queued rebuild can start after the save response and finish between polls.
        await page.evaluate(() => {
            window.searchIndexRebuilt = false;
            const observer = new MutationObserver(records => {
                if (records.some(record => Array.from(record.removedNodes).some(node => node.id === "progress"))) {
                    window.searchIndexRebuilt = true;
                    observer.disconnect();
                }
            });
            observer.observe(document.body, {childList: true});
        });
        await change("setSearch", () => panel.getByRole("button", {name: "Retry"}).click());
        await expect(panel.getByRole("button", {name: "Retry"})).toBeHidden();
        await expect(panel.locator(".config__tab-head input")).toBeFocused();
        await expect(page.getByText(/Simulated settings failure/)).toHaveCount(0);
        await page.waitForFunction(() => window.searchIndexRebuilt, null, {polling: 100});
        await expect(page.locator("#progress")).toHaveCount(0);
        await dismiss(page, panel);
        await workspace(page, "config");
        for (const [category, id, , , expected] of edits) {
            await tab(category);
            await expect(field(id)).toHaveValue(expected);
        }
        await expect(select).toHaveValue(mode);
        await tab("appearance");
        await expect(font).toHaveValue(String(size + 1));
        await tab("search");
        await expect(toggle).toBeChecked({checked: !before});
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Settings categories, search recovery and nested dialogs at desktop and compact sizes", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, artifactDir} = app;
    const inventory = [];
    try {
        await page.keyboard.press("Escape");
        for (const [width, height] of [[1440, 900], [900, 650]]) {
            await page.setViewportSize({width, height});
            await workspace(page, "config");
            const settings = page.locator(".config__panel");
            const tabs = settings.getByRole("tab");
            await expect(tabs).toHaveCount(14);
            expect(await tabs.locator(".b3-list-item__text").evaluateAll(labels =>
                labels.filter(el => el.scrollHeight > el.clientHeight + 1).map(el => el.textContent))).toEqual([]);
            await page.keyboard.press("Tab");
            await expect(tabs.first()).toBeFocused();
            for (const [key, name] of [["End", "about"], ["ArrowDown", "editor"], ["ArrowUp", "about"], ["Home", "editor"]]) {
                await page.keyboard.press(key);
                const active = settings.getByRole("tab", {selected: true});
                await expect(active).toBeFocused();
                await expect(active).toHaveAttribute("data-name", name);
                await expect(settings.getByRole("tabpanel")).toHaveAttribute("data-name", name);
            }
            const names = await tabs.evaluateAll(items => items.map(item => item.dataset.name));
            expect(names).toEqual(expect.arrayContaining(["editor", "appearance", "flashcard", "about"]));
            for (const name of names) {
                const tab = settings.locator(`li[data-name="${name}"]`);
                await tab.click();
                const panel = settings.locator(`.config__tab-container[data-name="${name}"]`);
                await expect(panel).toBeVisible();
                await expect(panel).not.toBeEmpty();
                await expect(settings.locator(".config__tab-container:visible")).toHaveCount(1);
                const info = await panel.evaluate(root => {
                    const controls = Array.from(root.querySelectorAll("button, select, input, textarea, [role=button]"))
                        .filter(el => el.getClientRects().length && el.type !== "hidden");
                    return {overflow: root.scrollWidth - root.clientWidth, controls: controls.map(el => ({
                        type: el.type || el.tagName, disabled: !!el.disabled,
                        label: (el.getAttribute("aria-label") || el.textContent || el.placeholder || el.id || "").trim().slice(0, 75),
                    }))};
                });
                inventory.push({width, name, ...info});
                expect.soft(info.overflow, `${width} ${name}`).toBeLessThanOrEqual(2);
                if (info.overflow > 2 || ["editor", "sync", "about", "flashcard"].includes(name)) {
                    await page.screenshot({animations: "disabled", path: path.join(artifactDir, `${width}-${name}.png`)});
                }
            }
            const search = settings.locator(".config__tab-head input");
            await search.fill("zzzznosuchsetting");
            const empty = settings.locator('[data-type="settings-no-results"]');
            await empty.getByRole("button").click();
            await expect(search).toBeFocused();
            await expect(tabs).toHaveCount(names.length);
            await settings.locator('li[data-name="flashcard"]').click();
            const mark = settings.locator('[id="flashcard.mark"]');
            const before = await mark.isChecked();
            const saved = page.waitForResponse(response => response.url().endsWith("/api/setting/setFlashcard"));
            await mark.click();
            expect((await (await saved).json()).code).toBe(0);
            await expect(settings.locator('[data-type="save-status"]')).toHaveText("Saved");
            await dismiss(page, settings);
            await workspace(page, "config");
            await settings.locator('li[data-name="flashcard"]').click();
            await expect(mark).toBeChecked({checked: !before});
            await search.fill("Study history");
            await settings.locator("[data-study-history]:visible").click();
            await expect(page.locator(".study-history")).toBeVisible();
            await dismiss(page, page.locator(".study-history"));
            await expect(settings).toBeVisible();
            await dismiss(page, settings);
        }
    } finally {
        fs.writeFileSync(path.join(artifactDir, "inventory.json"), JSON.stringify(inventory, null, 2));
        await app.close({preserveArtifacts: true});
    }
});

test("Notification bursts preserve errors without covering history controls or losing later messages", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false, localSnapshots: true});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        await page.setViewportSize({width: 800, height: 560});
        await page.keyboard.press("Alt+h");
        await page.locator('.item[data-type="repo"]').click();
        const panel = page.locator("#history-panel-repo");
        const search = panel.locator('[data-type="repoSearch"]');
        await search.focus();
        const push = (msg, timeout = 0, error = false) =>
            api(`/api/notification/${error ? "pushErrMsg" : "pushMsg"}`, {msg, timeout});
        const stack = page.locator("#message");
        const notices = stack.locator(".b3-snackbar:not([data-closing])");
        const toggle = stack.locator(".b3-snackbars__toggle");
        const oldest = await push("Persistent error", 0, true);
        for (let i = 1; i <= 9; i++) await push(`Notice ${i}`);
        await expect(notices).toHaveCount(10);
        await expect(notices.filter({visible: true})).toHaveCount(1);
        await expect(search).toBeFocused();
        await expect(toggle).toHaveAccessibleName("Expand Notifications (10) / Errors: 1");
        await panel.getByRole("button", {name: "Refresh"}).click();
        await panel.getByRole("button", {name: "Create snapshot"}).click();
        await page.getByRole("textbox", {name: "Snapshot Memo"}).press("Escape");
        await toggle.press("Space");
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await expect(stack.getByRole("alert")).toContainText("Persistent error");
        const scroll = stack.locator("#messageList");
        expect(await scroll.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
        await page.screenshot({path: path.join(app.artifactDir, "notifications-expanded.png"), animations: "disabled"});
        await notices.last().getByRole("button", {name: "Close"}).press("Escape");
        await expect(toggle).toBeFocused();
        await expect(notices.filter({visible: true})).toHaveCount(0);
        await expect(panel).toBeVisible();
        await push("Incoming while collapsed", 1000);
        await expect(toggle).toHaveText("Notifications (11) / Errors: 1");
        await expect(notices.filter({visible: true})).toHaveCount(0);
        await expect(toggle).toHaveText("Notifications (10) / Errors: 1");
        await toggle.press("Enter");
        await notices.first().getByRole("button", {name: "Close"}).press("Enter");
        await expect(toggle).toBeFocused();
        await expect(notices).toHaveCount(9);
        await stack.locator(`[data-id="${oldest.id}"]`).getByRole("button", {name: "Close"}).click();
        await expect(notices).toHaveCount(8);
        await notices.evaluateAll(items => items.forEach(item => item.querySelector("button").click()));
        await push("After dismissal");
        await expect(stack.locator(".b3-snackbar")).toHaveCount(1);
        await expect(stack.getByRole("status")).toHaveText("After dismissal");
        await push("After dismissal", 750);
        await expect(notices).toHaveCount(2);
        await expect(notices).toHaveCount(1);
        const close = stack.getByRole("button", {name: "Close", exact: true});
        await close.focus();
        await push("Arrived during keyboard navigation");
        await expect(notices).toHaveCount(2);
        await expect(close.last()).toBeFocused();
        await close.last().press("Enter");
        await expect(toggle).toHaveText("Notifications (1)");
        await expect(stack.getByRole("status")).toHaveText("Arrived during keyboard navigation");
        await close.click();
        await expect(toggle).toBeHidden();
        await expect(stack.locator(".b3-snackbar")).toHaveCount(0);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Scaled snapshot dialogs retain failed drafts and compare unique snapshots by keyboard", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false, localSnapshots: true, scaleFactor: 1.5});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        expect(await page.evaluate(() => window.devicePixelRatio)).toBeCloseTo(1.5);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await createDoc(app, "Snapshot baseline", "First draft");
        await api("/api/repo/createSnapshot", {memo: "Baseline"});
        await createDoc(app, "Second document", "New draft");
        await page.keyboard.press("Alt+h");
        await page.locator('.item[data-type="repo"]').click();
        const panel = page.locator("#history-panel-repo");
        const rows = panel.locator('[data-type="repoitem"]');
        const create = panel.getByRole("button", {name: "Create snapshot"});
        const memo = page.getByRole("textbox", {name: "Snapshot Memo"});
        const tags = async () => (await api("/api/repo/getRepoTagSnapshots", {})).snapshots;
        await expect(rows).toHaveCount(1);
        await create.press("Enter");
        await memo.fill("Not saved");
        await memo.press("Escape");
        await expect(create).toBeFocused();
        await create.press("Space");
        await memo.fill("Second version");
        await page.route("**/api/repo/createSnapshot", route => route.fulfill({
            json: {code: -1, msg: "Snapshot storage busy", data: null},
        }), {times: 1});
        await memo.press("Enter");
        await expect(page.locator('[data-key="dialog-snapshotmemo"] [role=alert]')).toHaveText("Snapshot storage busy");
        await expect(memo).toHaveValue("Second version");
        await expect(memo).toBeFocused();
        await page.locator('[data-key="dialog-snapshotmemo"]').getByRole("button", {name: "Retry"}).click();
        await expect(rows).toHaveCount(2);
        const second = rows.filter({hasText: "Second version"});
        const baseline = rows.filter({hasText: "Baseline"});
        const id = await second.getAttribute("data-id");
        const original = await baseline.getAttribute("data-id");
        const tag = page.locator('[data-key="dialog-snapshottag"]');
        const input = tag.getByRole("textbox", {name: "Tag Snapshot"});
        await second.getByRole("checkbox").press("Tab");
        await expect(second.getByRole("button", {name: "Tag Snapshot"})).toBeFocused();
        await page.keyboard.press("Enter");
        await input.fill("  ");
        await input.press("Enter");
        await expect(tag.getByRole("alert")).toContainText("Enter a tag name");
        await input.fill("Invalid/label");
        await tag.getByRole("button", {name: "Tag Snapshot"}).click();
        await expect(tag.getByRole("button", {name: "Retry"})).toBeVisible();
        await expect(input).toHaveValue("Invalid/label");
        expect(await tags()).toEqual([]);
        await input.fill("Proof A");
        await tag.getByRole("button", {name: "Retry"}).click();
        await expect(tag).toHaveCount(0);
        await expect.poll(async () => (await tags()).map(t => t.id)).toEqual([id]);
        await api("/api/repo/tagSnapshot", {id, name: "Proof B"});
        await api("/api/repo/tagSnapshot", {id: original, name: "Original"});
        await panel.getByLabel("Snapshot type").selectOption("getRepoTagSnapshots");
        await expect(rows).toHaveCount(3);
        const proofA = rows.filter({hasText: "Proof A"}).getByRole("checkbox");
        const proofB = rows.filter({hasText: "Proof B"}).getByRole("checkbox");
        const compare = panel.getByRole("button", {name: "Compare", exact: true});
        await proofA.press("Space");
        await expect(proofB).toBeChecked();
        await expect(compare).toBeDisabled();
        await proofB.press("Enter");
        await expect(proofA).not.toBeChecked();
        await proofA.press("Space");
        await baseline.getByRole("checkbox").press("Space");
        await expect(compare).toBeEnabled();
        await page.screenshot({path: path.join(app.artifactDir, "snapshot-150.png"), animations: "disabled"});
        await page.route("**/api/repo/diffRepoSnapshots", route => route.fulfill({
            json: {code: -1, msg: "Temporary comparison failure", data: null},
        }), {times: 1});
        await compare.press("Enter");
        const retry = page.getByRole("button", {name: "Retry", exact: true});
        await expect(retry).toBeFocused();
        await retry.press("Enter");
        const ids = page.locator(".b3-dialog__header code[data-snapshot]");
        await expect(ids).toHaveCount(2);
        const order = () => ids.evaluateAll(items => items.map(el => el.dataset.snapshot));
        const before = await order();
        expect([...before].sort()).toEqual([id, original].sort());
        const reverse = page.getByRole("button", {name: "Switch comparison direction"});
        await reverse.press("Space");
        await expect.poll(order).toEqual([...before].reverse());
        await expect(reverse).toBeFocused();
        await reverse.press("Enter");
        await expect.poll(order).toEqual(before);
        expect(errors).toEqual([]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Data History fits compact light and dark windows and keeps only current search results", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false, localSnapshots: true});
    const {page, artifactDir} = app;
    try {
        await page.locator(".onboarding__close").click();
        const container = page.locator("#historyContainer");
        const toolbar = container.locator(".history__action:visible");
        for (const [mode, width, height] of [["Dark", 800, 560], ["Light", 1024, 700]]) {
            await page.setViewportSize({width: 1280, height: 800});
            await page.locator("#barMode").click();
            await page.locator(`[data-id="theme${mode}"]:visible`).click();
            await expect(page.locator("html")).toHaveAttribute("data-theme-mode", mode.toLowerCase());
            await page.setViewportSize({width, height});
            await page.keyboard.press("Alt+h");
            await expect(container).toBeVisible();
            for (const type of ["doc", "repo"]) {
                await page.locator(`.b3-dialog [role="tab"][data-type="${type}"]`).click();
                await expect(toolbar).toBeVisible();
                if (type === "doc") {
                    await expect(toolbar.getByRole("status")).toContainText("0 histories");
                    await expect(toolbar.locator('[data-type="jumpHistoryPage"]')).toBeDisabled();
                } else {
                    await expect(toolbar.locator('[data-type="repoCount"]')).toBeVisible();
                    const input = toolbar.locator('[data-type="repoSearch"]');
                    expect(await input.evaluate(el => {
                        const style = getComputedStyle(el);
                        const ctx = document.createElement("canvas").getContext("2d");
                        ctx.font = style.font;
                        return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - ctx.measureText(el.placeholder).width;
                    })).toBeGreaterThanOrEqual(0);
                    const start = toolbar.locator('[data-type="repoStartDate"]');
                    const end = toolbar.locator('[data-type="repoEndDate"]');
                    await start.fill("2026-04-02");
                    await end.fill("2026-04-01");
                    await expect.poll(() => end.evaluate(el => el.validity.customError)).toBe(true);
                    await toolbar.locator('[data-type="repoClear"]').click();
                    await expect(start).toHaveValue("");
                    await expect(end).toHaveValue("");
                    await expect.poll(() => end.evaluate(el => el.validity.valid)).toBe(true);
                    await expect(toolbar.locator('[data-type="repoCount"]')).toBeVisible();
                }
                await page.screenshot({path: path.join(artifactDir, `${mode}-${type}.png`), animations: "disabled"});
                expect.soft(await toolbar.evaluate(el => el.scrollWidth - el.clientWidth), `${mode} ${type}`).toBeLessThanOrEqual(1);
            }
            await dismiss(page, container);
        }
        await page.keyboard.press("Alt+h");
        const search = toolbar.getByRole("textbox", {name: "Search", exact: true});
        const endpoint = "**/api/history/searchHistory";
        await expect(toolbar.getByRole("status")).toContainText("0 histories");
        await page.route(endpoint, route => route.abort(), {times: 1});
        await search.fill("no history");
        await expect(container.getByRole("alert")).toHaveText("Unable to load file history.");
        await container.getByRole("button", {name: "Retry"}).click();
        await expect(toolbar.getByRole("status")).toContainText("0 histories");
        let release;
        const waiting = new Promise(resolve => {release = resolve;});
        const old = page.waitForResponse(response => response.url().endsWith("/api/history/searchHistory") &&
            response.request().postDataJSON().query === "earlier");
        await page.route(endpoint, async route => {
            await waiting;
            await route.fulfill({json: {code: 0, msg: "", data: {histories: ["1700000000"], pageCount: 2, totalCount: 88}}});
        }, {times: 1});
        try {
            const sent = page.waitForRequest(req => req.url().endsWith("/api/history/searchHistory") && req.postDataJSON().query === "earlier");
            await search.fill("earlier");
            await sent;
            await search.fill("latest");
            await expect(toolbar.getByRole("status")).toContainText("0 histories");
        } finally {
            release();
        }
        await (await old).finished();
        await search.press("Tab");
        await expect(toolbar.getByRole("combobox", {name: "Search scope"})).toBeFocused();
        await expect(toolbar.getByRole("status")).toContainText("0 histories");
        await expect(container.locator(".history__side [data-type=toggle]")).toHaveCount(0);
        await expect(toolbar.locator('[data-type="docnext"]')).toBeDisabled();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Notebook archive and Data history restore preserve document IDs, bytes and recovery copies", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const vault = path.join(app.artifactDir, "Survey");
        fs.mkdirSync(path.join(vault, ".obsidian"), {recursive: true});
        fs.writeFileSync(path.join(vault, "Notes.md"), "Recover this observation");
        const {taskID} = await api("/api/import/startObsidianVaultAnalysis", {localPath: vault});
        const task = () => api("/api/import/getObsidianVaultTask", {taskID});
        await expect.poll(async () => (await task()).state).toBe("ready");
        await api("/api/import/startObsidianVaultImport", {taskID, notebookName: "Survey notes"});
        await expect.poll(async () => (await task()).state).toBe("completed");
        const {notebookID} = (await task()).result;
        const root = path.join(app.workspace, "data", notebookID);
        const filename = fs.readdirSync(root).find(file => file.endsWith(".sy"));
        const original = fs.readFileSync(path.join(root, filename));
        await workspace(page, "dataMigration");
        await page.locator('[data-type="migration-history"]:visible').click();
        const history = page.locator("[data-import-history]");
        await history.getByRole("button", {name: "Review notebook rollback"}).click();
        const apply = history.getByRole("button", {name: "Apply"});
        await expect(apply).toBeVisible();
        let release;
        const delay = new Promise(resolve => {release = resolve;});
        await page.route("**/api/import/archiveNotebookImport", async route => {
            await delay;
            await route.continue();
        }, {times: 1});
        try {
            await apply.click();
            await expect(history).toContainText("Applying rollback...");
            await page.keyboard.press("Escape");
            await expect(page.locator(".b3-dialog--open [data-import-history]")).toBeVisible();
        } finally {
            release();
        }
        await expect(history).toHaveCount(0);
        expect(fs.existsSync(root)).toBe(false);
        const entries = (await api("/api/history/getNotebookHistory")).histories.flatMap(h => h.items);
        const historyPath = entries.find(i => i.title === "Survey notes").path;
        const preview = () => api("/api/history/previewNotebookRestore", {historyPath});
        expect(await preview()).toMatchObject({notebook: notebookID, verified: true, occupied: false});
        await page.route("**/api/history/getNotebookHistory", route => route.abort(), {times: 1});
        await page.keyboard.press("Alt+h");
        const tabs = page.locator(".b3-dialog [role=tablist] [role=tab]");
        await tabs.first().press("End");
        await expect(tabs.last()).toHaveAttribute("aria-selected", "true");
        await page.getByRole("button", {name: "Open Sync settings"}).click();
        await expect(page.locator('.config__tab-container[data-name="sync"] #repoKeyActionsEmpty')).toBeVisible();
        await dismiss(page, page.locator(".config__panel"));
        await tabs.last().press("Home");
        await expect(tabs.first()).toBeFocused();
        await tabs.first().press("ArrowRight");
        await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
        const removed = page.locator('#historyContainer ul[data-type="notebook"]');
        await removed.getByRole("button", {name: "Retry"}).click();
        const toggle = removed.locator('[data-type="rmtoggle"]').first();
        const recover = removed.getByRole("button", {name: "Review notebook recovery"});
        await toggle.press("Space");
        await expect(recover).toBeHidden();
        await toggle.press("Enter");
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await page.route("**/api/history/previewNotebookRestore", route => route.abort(), {times: 1});
        await recover.click();
        await expect(removed.getByRole("alert")).toContainText("Could not verify");
        await recover.press("Enter");
        const confirm = page.locator("#confirmDialogConfirmBtn");
        await expect(page.locator(".b3-dialog").filter({has: confirm})).toContainText("Files match the digest");
        await page.locator("#cancelDialogConfirmBtn").click();
        await expect(confirm).toHaveCount(0);
        expect(fs.existsSync(root)).toBe(false);
        await page.route("**/api/history/rollbackNotebookHistory", route => route.fulfill({
            json: {code: -1, msg: "Simulated restore rejection", data: null},
        }), {times: 1});
        await recover.click();
        await confirm.click();
        await expect(removed.getByRole("alert")).toContainText("Simulated restore rejection");
        await expect(confirm).toHaveCount(0);
        expect(fs.existsSync(root)).toBe(false);
        await recover.click();
        await confirm.click();
        await expect.poll(() => fs.existsSync(path.join(root, filename))).toBe(true);
        expect(fs.readFileSync(path.join(root, filename))).toEqual(original);
        await expect.poll(async () => {
            try { return (await preview()).occupied; } catch { return false; }
        }).toBe(true);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Notebook import history retries failed loads and protects edits made after rollback review", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const name = "Audit & field notes";
        const vault = path.join(app.artifactDir, "Field notes");
        fs.mkdirSync(path.join(vault, ".obsidian"), {recursive: true});
        fs.writeFileSync(path.join(vault, "Observations.md"), "Original field sample");
        const {taskID} = await api("/api/import/startObsidianVaultAnalysis", {localPath: vault});
        const task = () => api("/api/import/getObsidianVaultTask", {taskID});
        await expect.poll(async () => (await task()).state).toBe("ready");
        await api("/api/import/startObsidianVaultImport", {taskID, notebookName: name});
        await expect.poll(async () => (await task()).state).toBe("completed");
        const {notebookID} = (await task()).result;
        const root = path.join(app.workspace, "data", notebookID);
        const original = path.join(root, fs.readdirSync(root).find(f => f.endsWith(".sy")));
        const bytes = fs.readFileSync(original);
        await workspace(page, "dataMigration");
        const trigger = page.locator('[data-type="migration-history"]:visible');
        const history = page.locator(".b3-dialog__body:has([data-import-history])");
        const review = history.getByRole("button", {name: "Review notebook rollback"});
        const apply = history.getByRole("button", {name: "Apply", exact: true});
        const alert = history.getByRole("alert");
        await page.route("**/api/import/notebookHistory", route => route.abort(), {times: 1});
        await trigger.click();
        await expect(alert).not.toBeEmpty();
        await history.getByRole("button", {name: "Retry"}).press("Enter");
        await expect(history).toContainText(name);
        await expect(alert).toBeEmpty();
        const requests = [];
        page.on("request", req => {
            if (req.url().endsWith("/api/import/archiveNotebookImport")) requests.push(req.postDataJSON());
        });
        await review.press("Enter");
        const cancel = history.getByRole("button", {name: "Cancel"});
        await expect(cancel).toBeFocused();
        await cancel.press("Enter");
        await expect(review).toBeFocused();
        await expect(apply).toHaveCount(0);
        expect(requests).toEqual([{notebook: notebookID}]);
        await review.click();
        await expect(apply).toBeVisible();
        const extra = await createDoc({...app, notebook: notebookID}, "After review", "Preserve me");
        await apply.click();
        await expect(alert).toContainText("changed after import");
        await expect(apply).toHaveCount(0);
        expect(requests).toHaveLength(3);
        expect(requests[2]).toMatchObject({notebook: notebookID, plan: expect.any(String)});
        expect(fs.readFileSync(original)).toEqual(bytes);
        expect((await getBlockKramdown(app, extra)).kramdown).toContain("Preserve me");
        await history.getByRole("button", {name: "Refresh"}).click();
        await review.click();
        await expect(alert).toContainText("changed after import");
        await expect(apply).toHaveCount(0);
        await history.getByRole("button", {name: "Close", exact: true}).click();
        await expect(trigger).toBeFocused();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Saved searches retry failed reads and writes and rename without deleting the original first", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const reject = endpoint => page.route(`**/api/storage/${endpoint}`, route =>
            route.fulfill({json: {code: -1, msg: "Storage unavailable"}}), {times: 1});
        const saved = () => api("/api/storage/getCriteria");
        const writes = [];
        page.on("request", req => {
            if (/\/(setCriterion|removeCriterion)$/.test(req.url())) writes.push(req.url().split("/").pop());
        });
        await reject("getCriteria");
        await page.locator("#barSearch").click();
        const dialog = page.locator('[data-key="dialog-globalsearch"]:not([inert])');
        const criteria = dialog.locator("#criteria");
        const query = dialog.locator("#searchInput");
        const save = criteria.locator('[data-type="saveCriterion"]');
        const modal = page.locator('[data-key="dialog-savecriterion"]:not([inert])');
        const name = modal.locator("input");
        const chips = criteria.locator('[data-type="set-criteria"]');
        await criteria.getByRole("button", {name: "Retry"}).click();
        await query.fill("harbor");
        await dialog.locator("#searchFilter").press("Space");
        const filter = page.locator('[data-key="dialog-searchtype"]:not([inert])');
        const h2 = filter.locator('[data-subtype="h2"]');
        if (!await h2.isVisible()) await filter.locator(".b3-list-item__toggle--hl").first().click();
        await h2.check();
        await filter.locator(".b3-button--text").click();
        await save.click();
        await name.fill("  ");
        await name.press("Enter");
        await expect(modal.getByRole("alert")).not.toBeEmpty();
        expect(writes).toHaveLength(0);
        await name.fill("Coast <A> & B");
        await reject("setCriterion");
        await name.press("Enter");
        await expect(modal.getByRole("alert")).toHaveText("Storage unavailable");
        expect(await saved()).toEqual([]);
        await name.press("Enter");
        await expect(chips).toHaveText("Coast <A> & B");
        expect(await saved()).toMatchObject([{name: "Coast <A> & B", k: "harbor", subTypes: {h2: true}}]);
        await save.click();
        await name.fill("Renamed");
        await name.press("Enter");
        await page.locator("#cancelDialogConfirmBtn").click();
        await expect(name).toHaveValue("Renamed");
        await name.press("Enter");
        await reject("setCriterion");
        const confirm = page.locator("#confirmDialogConfirmBtn:not([inert] *)");
        await confirm.click();
        await expect(modal.getByRole("alert")).toHaveText("Storage unavailable");
        expect((await saved())[0].name).toBe("Coast <A> & B");
        await name.press("Enter");
        await confirm.click();
        await expect(chips).toHaveText("Renamed");
        expect(writes).toEqual(Array(4).fill("setCriterion"));
        await dismiss(page, dialog);
        await page.locator("#barSearch").click();
        await criteria.locator('[data-type="removeCriterion"]').click();
        await expect(query).toHaveValue("");
        await chips.press("Enter");
        await expect(query).toHaveValue("harbor");
        await dialog.locator("#searchFilter").click();
        await expect(h2).toBeChecked();
        await filter.locator(".b3-button--cancel").click();
        await reject("removeCriterion");
        await chips.press("Delete");
        await expect(dialog.locator("[data-replace-error]")).toContainText("Storage unavailable");
        expect((await saved())[0].name).toBe("Renamed");
        const latest = {...(await saved())[0], k: "different query"};
        await api("/api/storage/setCriterion", {criterion: latest});
        await chips.press("Delete");
        await expect(dialog.locator("[data-replace-error]")).toContainText("Saved searches changed");
        await expect(chips).toHaveText("Renamed");
        expect((await saved())[0].k).toBe("different query");
        await dismiss(page, dialog);
        await page.locator("#barSearch").click();
        await chips.press("Enter");
        await expect(query).toHaveValue("different query");
        await chips.press("Delete");
        await expect(chips).toHaveCount(0);
        await expect(query).toHaveValue("different query");
        expect(await saved()).toEqual([]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Regex search rejects incomplete expressions and replaces captured text without touching neighbors", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Regex checks", "harbor42 and harbor57\n\nharborAB untouched");
        await expect.poll(async () => (await api("/api/search/fullTextSearchBlock", {query: "harbor42", method: 0})).matchedBlockCount).toBe(1);
        await page.locator("#barSearch").click();
        const dialog = page.locator('[data-key="dialog-globalsearch"]');
        const query = dialog.locator("#searchInput");
        const list = dialog.locator("#searchList");
        await dialog.locator("#searchSyntaxCheck").press("Enter");
        await page.locator("#commonMenu").getByText("Regex", {exact: true}).click();
        await query.fill("harbor(");
        await expect(list.getByRole("alert")).toContainText(/regexp|parenthesis/i);
        await dialog.locator("#searchReplace").click();
        await expect(dialog.locator("#replaceAllBtn")).toBeDisabled();
        await query.fill("harbor([0-9]+)");
        await expect(list.locator('[data-type="search-item"]')).toHaveCount(1);
        await dialog.locator("#replaceInput").fill("pier-$1");
        await dialog.locator("#replaceBtn").press("Enter");
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toContain("pier-42 and pier-57");
        expect((await getBlockKramdown(app, id)).kramdown).toContain("harborAB untouched");
        await expect(list.locator('[data-type="search-item"]')).toHaveCount(0);
        await expect(dialog.locator("#replaceBtn")).toBeDisabled();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Real attachment index rebuild retries, follows the latest query and previews regex matches after filtering", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const folder = path.join(app.workspace, "data", "assets");
        fs.mkdirSync(folder, {recursive: true});
        const text = path.join(folder, "North & East-20240202020202-abcdefg.TXT");
        const markdown = path.join(folder, "South-20240202020203-abcdefg.md");
        fs.writeFileSync(text, "tideledger shore42 & <shore17>\nsecond line", {flag: "wx"});
        fs.writeFileSync(markdown, "# tideledger shore93", {flag: "wx"});
        fs.utimesSync(text, 1700000000, 1700000000);
        fs.utimesSync(markdown, 1700001000, 1700001000);
        let release;
        const held = new Promise(resolve => { release = resolve; });
        let builds = 0;
        await page.route("**/api/asset/fullReindexAssetContent?wait=true", async route => {
            builds++;
            if (builds === 1) return route.fulfill({json: {code: -1, msg: "Scan refused"}});
            if (builds === 2) await held;
            await route.continue();
        });
        await page.locator("#barSearch").click();
        const dialog = page.locator('[data-key="dialog-globalsearch"]');
        await dialog.locator("#searchAsset").press("Enter");
        const query = dialog.locator("#searchAssetInput");
        const list = dialog.locator("#searchAssetList");
        const items = list.locator('[data-type="search-item"]');
        const preview = dialog.locator("#searchAssetPreview");
        const rebuild = async () => {
            await dialog.locator("#assetMore").press("Space");
            await page.locator("#commonMenu").getByText("Rebuild asset content index", {exact: true}).click();
        };
        await query.fill("oldquery");
        await rebuild();
        await expect(list.getByRole("alert")).toHaveText("Scan refused");
        await list.getByRole("button", {name: "Retry"}).press("Enter");
        await expect.poll(() => builds).toBe(2);
        await query.fill("tideledger");
        await expect(list).toHaveAttribute("aria-busy", "true");
        release();
        await expect(items).toHaveCount(2);
        await expect(list).toContainText("North & East");
        for (const [direction, first] of [["ASC", "North & East"], ["DESC", "South"]]) {
            await dialog.locator("#assetMore").press("Space");
            const menu = page.locator("#commonMenu");
            await menu.getByText("Sort", {exact: true}).hover();
            const response = page.waitForResponse(res => res.url().endsWith("/fullTextSearchAssetContent"));
            await menu.getByText("Modified Time " + direction, {exact: true}).click();
            await response;
            await expect(items.first()).toContainText(first);
        }
        const filter = page.locator('[data-key="dialog-searchassetstype"]:not([inert])');
        const md = filter.locator('[data-type=".md"]');
        await dialog.locator("#assetFilter").press("Enter");
        await md.uncheck();
        await filter.locator(".b3-button--cancel").click();
        await dialog.locator("#assetFilter").press("Enter");
        await expect(md).toBeChecked();
        await md.uncheck();
        const key = "local-searchasset";
        await page.route("**/api/storage/setLocalStorageVal", route => route.request().postDataJSON().key === key ?
            route.fulfill({json: {code: -1, msg: "Filter refused"}}) : route.continue());
        await filter.locator(".b3-button--text").click();
        await expect(filter.getByRole("alert")).toHaveText("Filter refused");
        await expect(items).toHaveCount(2);
        await page.unroute("**/api/storage/setLocalStorageVal");
        await filter.locator(".b3-button--text").click();
        await expect(items).toHaveCount(1);
        expect((await api("/api/storage/getLocalStorageVal", {key})).types[".md"]).toBe(false);
        await dialog.locator("#assetSyntaxCheck").press("Enter");
        await page.locator("#commonMenu").getByText("Regex", {exact: true}).click();
        await query.fill("shore(");
        await expect(list.getByRole("alert")).toContainText(/regexp|parenthesis/i);
        await query.fill("shore[0-9]+");
        await expect(preview.locator("mark")).toHaveText(["shore42", "shore17"]);
        await expect(preview).toContainText("shore42 & <shore17>");
        await expect(preview).toContainText("second line");
        await items.first().click();
        await expect(preview.locator("mark.mark--hl")).toHaveText("shore17");
        fs.writeFileSync(text, "tideledger shore88", {flag: "a"});
        await rebuild();
        await expect(preview.locator("mark")).toHaveText(["shore42", "shore17", "shore88"]);
        await expect(items).toHaveCount(1);
        expect(builds).toBe(3);
        expect(fs.readFileSync(markdown, "utf8")).toBe("# tideledger shore93");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Asset content search keeps arrow previews, delayed searches, retry and paging on the asset query", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await page.locator("#barSearch").click();
        const dialog = page.locator('[data-key="dialog-globalsearch"]');
        const input = dialog.locator("#searchAssetInput");
        const list = dialog.locator("#searchAssetList");
        const preview = dialog.locator("#searchAssetPreview");
        const doc = dialog.locator("#searchInput");
        await doc.fill("documentquery");
        const endpoint = "**/api/search/fullTextSearchAssetContent";
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        const queries = [];
        let reject = true;
        await page.route(endpoint, async route => {
            const {query, page} = route.request().postDataJSON();
            if (query === "older") await gate;
            if (query === "lake" && reject) {
                reject = false;
                return route.fulfill({json: {code: -1, msg: "Index unavailable"}});
            }
            const assetContents = (page === 1 ? ["North", "South"] : ["West"]).map(id => ({
                id, name: `${id}.txt`, ext: "txt", path: `assets/${id}.txt`, hSize: "5 B", content: `${id} ${query}`,
            }));
            await route.fulfill({json: {code: 0, data: {assetContents, pageCount: 2, matchedAssetCount: 3}}});
        });
        let resume;
        const hold = new Promise(resolve => { resume = resolve; });
        let delayed = false;
        let missing = true;
        await page.route("**/api/search/getAssetContent", async route => {
            const {query, id} = route.request().postDataJSON();
            queries.push([id, query]);
            if (id === "North" && query === "lake" && !delayed) {
                delayed = true;
                await hold;
            }
            if (id === "South" && missing) {
                missing = false;
                return route.fulfill({json: {code: 0, data: {assetContent: null}}});
            }
            const content = `${id} <mark>${query}</mark> and <mark>${query}</mark>`;
            await route.fulfill({json: {code: 0, data: {assetContent: {content}}}});
        });
        await dialog.locator("#searchAsset").press("Enter");
        const pending = page.waitForRequest(req => req.url().endsWith("/fullTextSearchAssetContent") && req.postDataJSON().query === "older");
        await input.fill("older");
        await pending;
        await input.fill("lake");
        await expect(list.getByRole("alert")).toContainText("Index unavailable");
        const late = page.waitForResponse(endpoint);
        release();
        await (await late).finished();
        await list.getByRole("button", {name: "Retry"}).click();
        await expect.poll(() => delayed).toBe(true);
        await input.press("ArrowDown");
        await expect(preview.getByRole("alert")).toBeVisible();
        await preview.getByRole("button", {name: "Retry"}).click();
        await expect(preview).toContainText("South lake");
        const oldPreview = page.waitForResponse("**/api/search/getAssetContent");
        resume();
        await (await oldPreview).finished();
        await expect(preview).toContainText("South lake");
        await list.locator('[data-id="South"]').click();
        await expect(preview.locator("mark").nth(1)).toHaveClass(/mark--hl/);
        await input.press("PageDown");
        await expect(preview).toContainText("West lake");
        await dialog.locator('[data-type="assetPrevious"]').press("Space");
        await expect(preview).toContainText("North lake");
        await input.press("ArrowUp");
        await expect(preview).toContainText("South lake");
        expect(queries.some(([, key]) => key === "documentquery")).toBe(false);
        await dialog.locator("#searchAssetClose").press("Enter");
        await expect(doc).toBeFocused();
        await expect(doc).toHaveValue("documentquery");
        await expect(dialog.locator("[data-search-loading]")).toBeHidden();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Invalid references recover missing pages, retry and reopen against current notebook contents", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const endpoint = "/api/search/listInvalidBlockRefs";
        const scan = (page = 1) => api(endpoint, {page});
        expect((await scan(2)).blocks).toEqual([]);
        const id = await createDoc(app, "Missing destination", "[Old pier](scribli://blocks/20250101000000-abcdefg)\n\n[Old dock](scribli://blocks/20250101000001-abcdefg)");
        await expect.poll(async () => (await scan()).blocks.length).toBe(2);
        expect(await scan(3)).toMatchObject({blocks: [], pageCount: 1, matchedBlockCount: 2});
        await page.locator("#barSearch").click();
        const dialog = page.locator('[data-key="dialog-globalsearch"]');
        const panel = dialog.locator("#searchUnRefPanel");
        const list = panel.locator("#searchUnRefList");
        const open = dialog.locator("#searchUnRef");
        const close = panel.locator("#searchUnRefClose");
        const rows = list.locator('[data-type="search-item"]');
        await page.route(`**${endpoint}`, route => route.fulfill({json: {code: -1, msg: "Scan interrupted"}}), {times: 1});
        await open.press("Enter");
        await expect(list.getByRole("alert")).toContainText("Scan interrupted");
        const original = await scan();
        await page.route(`**${endpoint}`, route => route.fulfill({json: {code: 0, data: {...original, pageCount: 2}}}), {times: 1});
        await list.getByRole("button", {name: "Retry"}).click();
        await expect(rows).toHaveCount(2);
        await panel.locator('[data-type="unRefNext"]').press("Enter");
        await expect(panel.locator("#searchUnRefResult")).toContainText("1/1");
        await expect(rows).toHaveCount(2);
        await expect(panel.locator("#searchUnRefPreview .protyle-wysiwyg")).toContainText("Old dock");
        await rows.last().click();
        await expect(rows.last()).toHaveClass(/b3-list-item--focus/);
        await expect(list).toBeFocused();
        await list.press("ArrowUp");
        await expect(rows.first()).toHaveClass(/b3-list-item--focus/);
        await close.press("Space");
        await expect(dialog.locator("#searchInput")).toBeFocused();
        const blocks = await api("/api/block/getChildBlocks", {id});
        await api("/api/block/updateBlock", {id: blocks[0].id, dataType: "markdown", data: "Restored pier"});
        await expect.poll(async () => (await scan()).blocks.length).toBe(1);
        await open.click();
        await expect(rows).toHaveCount(1);
        await expect(rows.first()).toContainText("Old dock");
        await close.click();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Search preview retries failed reads and a lost Replace acknowledgement requires refresh", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Fieldwork", "blueharbor morning");
        await createDoc(app, "Afternoon", "pinkmarsh afternoon");
        await expect.poll(async () => (await app.api("/api/search/fullTextSearchBlock", {query: "blueharbor", method: 0})).matchedBlockCount).toBe(1);
        await page.locator("#barSearch").click();
        const dialog = page.locator('[data-key="dialog-globalsearch"]');
        const query = dialog.locator("#searchInput");
        const preview = dialog.locator("#searchPreview");
        const list = dialog.locator("#searchList");
        const draft = dialog.locator("#replaceInput");
        const read = async () => (await getBlockKramdown(app, id)).kramdown;
        await page.route("**/api/filetree/getDoc", route => {
            if (route.request().postDataJSON().query !== "blueharbor") return route.continue();
            return route.fulfill({json: {code: -1, msg: "Preview interrupted"}});
        });
        await query.fill("blueharbor");
        await expect(list.locator('[data-type="search-item"]')).toContainText("blueharbor");
        await expect(preview.getByRole("status")).toContainText("Could not load");
        await page.unroute("**/api/filetree/getDoc");
        await preview.getByRole("button", {name: "Retry"}).click();
        await expect(preview.locator(".protyle-wysiwyg")).toContainText("blueharbor morning");
        await expect(preview.locator(".wysiwygLoading")).toHaveCount(0);
        await dialog.locator("#searchReplace").press("Space");
        await draft.fill("blueharbor revised");
        await page.evaluate(() => {
            const original = window.fetch.bind(window);
            window.replaceRequests = 0;
            window.fetch = async (...args) => {
                const res = await original(...args);
                if (res.url.endsWith("/findReplace")) {
                    window.replaceRequests++;
                    await res.text();
                    throw new Error("Reply lost");
                }
                return res;
            };
        });
        await draft.press("Enter");
        await expect(dialog.locator("[data-replace-error]")).toContainText("Could not confirm");
        await expect.poll(read).toContain("blueharbor revised morning");
        await expect(dialog.locator("#replaceBtn")).toBeDisabled();
        await draft.press("Enter");
        await expect(dialog.locator("#replaceAllBtn")).toBeDisabled();
        await dialog.locator("#searchRefresh").press("Enter");
        await expect(list).toContainText("revised");
        await expect(dialog.locator("#replaceBtn")).toBeEnabled();
        expect(await page.evaluate(() => window.replaceRequests)).toBe(1);
        expect(await read()).not.toContain("revised revised");
        await page.setViewportSize({width: 480, height: 560});
        await query.fill("pinkmarsh");
        await expect(preview.locator(".protyle-wysiwyg")).toContainText("pinkmarsh afternoon");
        await expect(draft).toHaveValue("blueharbor revised");
        await dialog.locator("#replaceAllBtn").click({trial: true, timeout: 3000});
        const toolbar = dialog.locator(".search__documents > .block__icons");
        await expect.poll(() => toolbar.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        for (const name of ["searchPath", "searchMore", "searchOpen", "searchUnRef", "searchAsset"]) {
            await toolbar.locator(`#${name}`).click({trial: true, timeout: 3000});
        }
        await page.screenshot({path: path.join(app.artifactDir, "compact-replace.png"), animations: "disabled"});
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Global Replace preserves the active query through delayed results, rejection and retry", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const first = await createDoc(app, "River logs", "harborquartz first\n\nshelldawn unchanged");
        const second = await createDoc(app, "Marsh logs", "harborquartz second");
        const read = async id => (await getBlockKramdown(app, id)).kramdown;
        await openDoc(app, first, "River logs");
        await page.locator("#barSearch").click();
        const dialog = page.locator('[data-key="dialog-globalsearch"]');
        const query = dialog.locator("#searchInput");
        const draft = dialog.locator("#replaceInput");
        const one = dialog.locator("#replaceBtn");
        const all = dialog.locator("#replaceAllBtn");
        const list = dialog.locator("#searchList");
        const selected = list.locator(".b3-list-item--focus");
        const search = "**/api/search/fullTextSearchBlock";
        const endpoint = "**/api/search/findReplace";
        const writes = [];
        page.on("request", req => {
            if (req.url().endsWith("/findReplace")) writes.push(req.postDataJSON());
        });
        await query.fill("shelldawn");
        await expect(selected).toContainText("shelldawn");
        await dialog.locator("#searchReplace").press("Enter");
        await expect(draft).toBeFocused();
        await draft.fill("rivertide");
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route(search, async route => {
            await gate;
            await route.continue();
        }, {times: 1});
        const pending = page.waitForRequest(search);
        await query.fill("harborquartz");
        await expect(one).toBeDisabled();
        await expect(all).toBeDisabled();
        await pending;
        await draft.press("Enter");
        expect(writes).toHaveLength(0);
        await query.fill("shelldawn");
        await expect(selected).toContainText("shelldawn");
        const late = page.waitForResponse(search);
        release();
        await (await late).finished();
        await expect(selected).toContainText("shelldawn");
        await page.route(search, route => route.fulfill({json: {code: -1, msg: "Search unavailable"}}), {times: 1});
        await query.fill("harborquartz");
        await expect(list.getByRole("alert")).toContainText("Search unavailable");
        await expect(all).toBeDisabled();
        await list.getByRole("button", {name: "Retry"}).click();
        await expect(list.locator('[data-type="search-item"]')).toHaveCount(2);
        const target = await selected.getAttribute("data-node-id");
        await page.route(endpoint, route => route.fulfill({json: {code: -1, msg: "Save rejected"}}), {times: 1});
        await draft.press("Enter");
        await expect(dialog.locator("[data-replace-error]")).toContainText("Save rejected");
        await expect(draft).toHaveValue("rivertide");
        await expect(one).toBeEnabled();
        await expect(selected).toHaveAttribute("data-node-id", target);
        expect(await read(first)).toContain("harborquartz first");
        expect(await read(second)).toContain("harborquartz second");
        await one.click();
        await expect(list.locator('[data-type="search-item"]')).toHaveCount(1);
        expect(writes.map(write => write.ids)).toEqual([[target], [target]]);
        expect((await read(first)) + (await read(second))).toMatch(/rivertide (first|second)/);
        await all.click();
        await expect(list.locator('[data-type="search-new"]')).toBeVisible();
        await expect(all).toBeDisabled();
        await draft.press("Enter");
        await expect(draft).toBeVisible();
        expect(writes.map(write => write.ids)).toEqual([[target], [target], []]);
        expect(await read(first)).toContain("rivertide first");
        expect(await read(first)).toContain("shelldawn unchanged");
        expect(await read(second)).toContain("rivertide second");
        await query.fill("rivertide");
        await expect(list.locator('[data-type="search-item"]')).toHaveCount(2);
        await draft.fill("harborquartz");
        await all.click();
        await expect.poll(() => read(first)).toContain("harborquartz first");
        await expect.poll(() => read(second)).toContain("harborquartz second");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Toolbar search, command palette, recent documents, history and migration cancel paths", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.keyboard.press("Escape");
        const id = await createDoc(app, "Desk audit", "quartzblueberry");
        await openDoc(app, id, "Desk audit");
        await page.locator("#barCommand").focus();
        await page.keyboard.press("Tab");
        await expect(page.locator("#barSearch")).toBeFocused();
        await page.keyboard.press("Enter");
        const search = page.locator('[data-key="dialog-globalsearch"]');
        await search.locator("#searchInput").fill("quartzblueberry");
        await expect(search.locator("#searchList")).toContainText("quartzblueberry");
        await dismiss(page, search);
        await page.locator("#barCommand").click();
        const commands = page.locator('[data-key="dialog-commandpanel"]');
        await commands.locator("input").fill("Settings");
        await commands.locator('#commands [data-command="config"]').click();
        await expect(page.locator(".config__panel")).toBeVisible();
        await dismiss(page, page.locator(".config__panel"));
        for (const [action, key] of [["recentDocs", "dialog-recentdocs"], ["dataHistory", "dialog-history"], ["recentlyDeleted", "dialog-history"]]) {
            await workspace(page, action);
            const dialog = page.locator(`[data-key="${key}"] .b3-dialog__container`);
            await expect(dialog).toBeVisible();
            await dismiss(page, dialog);
        }
        await workspace(page, "recentExports");
        await expect(page.getByText("No exports yet", {exact: true})).toBeVisible();
        await expect(page.locator('.b3-dialog [data-type="clear"]')).toBeDisabled();
        await dismiss(page, page.getByText("No exports yet", {exact: true}));
        await workspace(page, "dataMigration");
        const migration = page.locator('[data-type="table-import"]:visible');
        await page.locator('[data-type="migration-history"]:visible').click();
        const history = page.getByText("No notebook imports recorded in this workspace.", {exact: true});
        await expect(history).toBeVisible();
        await dismiss(page, history);
        await migration.click();
        await page.locator(".b3-dialog:visible").last().getByText("Cancel", {exact: true}).click();
        await expect(migration).toBeVisible();
        await dismiss(page, migration);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("First-run actions cancel cleanly and both side docks open their own panels", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, artifactDir} = app;
    try {
        const welcome = page.locator(".onboarding");
        await expect(welcome).toBeVisible();
        for (const [action, selector] of [["settings", ".config__panel"], ["import", '[data-type="table-import"]'], ["sync", ".b3-dialog__container"]]) {
            await welcome.locator(`[data-type="${action}"]`).click();
            const dialog = page.locator(selector);
            await expect(dialog).toBeVisible();
            if (action === "settings") await expect(dialog.locator(".config__tab-head input")).toBeFocused();
            await dismiss(page, dialog);
            await expect(welcome).toBeVisible();
        }
        await welcome.locator(".onboarding__close").click();
        await expect(welcome).toHaveCount(0);
        const icons = page.locator(".dock__item[data-type]:visible");
        const types = await icons.evaluateAll(items => items.map(item => item.dataset.type));
        expect(types).toContain("file");
        for (const type of types) {
            const icon = page.locator(`.dock__item[data-type="${type}"]:visible`);
            if (!await icon.evaluate(el => el.classList.contains("dock__item--active"))) {
                await icon.click();
            }
            await expect(icon, type).toHaveClass(/dock__item--active/);
            const panel = page.locator(`.layout-tab-container > [data-id="${await icon.getAttribute("data-id")}"]`);
            await expect(panel, type).toBeVisible();
            await page.screenshot({animations: "disabled", path: path.join(artifactDir, `dock-${type}.png`)});
            if (type === "agentChat") {
                await panel.locator('[data-type="go-ai-setting"]').click();
                await expect(page.getByRole("tabpanel", {name: "Artificial Intelligence"})).toBeVisible();
                await expect(page.locator(".config__tab-head input")).toBeFocused();
                await dismiss(page, page.locator(".config__panel"));
            }
        }
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Detached window zoom keeps both windows and the toolbar in sync without duplicate writes", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Zoom window", "Harbor chart");
        await openDoc(app, id, "Zoom window");
        await page.locator('[data-type="tab-header"]:visible').filter({hasText: "Zoom window"}).click({button: "right"});
        const child = await detachDocument(page, "tabToWindow");
        await expect(child.getByText("Harbor chart", {exact: true})).toBeVisible();
        const writes = [];
        page.context().on("request", req => {
            if (req.url().endsWith("/setLocalStorageVal") && req.postDataJSON().key === "local-zoom") writes.push(req.postDataJSON().val);
        });
        const levels = () => Promise.all([page, child].map(p => p.evaluate(() => [
            window.scribli.storage["local-zoom"], Math.round(window.require("electron").webFrame.getZoomFactor() * 100),
        ])));
        await child.keyboard.press("Control+=");
        await expect.poll(levels).toEqual([[1.1, 110], [1.1, 110]]);
        await expect(page.locator("#barZoom")).toHaveAccessibleName("Zoom 110%");
        await page.keyboard.press("Control+=");
        await expect.poll(levels).toEqual([[1.25, 125], [1.25, 125]]);
        await child.keyboard.press("Control+0");
        await expect.poll(levels).toEqual([[1, 100], [1, 100]]);
        await expect(page.locator("#barZoom")).toBeHidden();
        expect(await api("/api/storage/getLocalStorageVal", {key: "local-zoom"})).toBe(1);
        expect(writes).toEqual([1.1, 1.25, 1]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Window zoom serializes rapid shortcuts, rolls back rejection and restores the saved level after reload", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const key = "local-zoom";
        const saved = () => api("/api/storage/getLocalStorageVal", {key});
        const zoom = () => page.evaluate(() => Math.round(window.require("electron").webFrame.getZoomFactor() * 100));
        const button = page.locator("#barZoom");
        const writes = [];
        let release;
        const held = new Promise(resolve => { release = resolve; });
        let reject = false;
        await page.route("**/api/storage/setLocalStorageVal", async route => {
            const data = route.request().postDataJSON();
            if (data.key !== key) return route.continue();
            writes.push(data.val);
            if (writes.length === 1) await held;
            if (reject) return route.fulfill({json: {code: -1, msg: "Zoom rejected"}});
            await route.continue();
        });
        for (let i = 0; i < 3; i++) await page.keyboard.press("Control+=");
        await expect.poll(zoom).toBe(150);
        expect(writes).toEqual([1.1]);
        release();
        await expect.poll(saved).toBe(1.5);
        expect(writes).toEqual([1.1, 1.5]);
        await expect(button).toHaveAccessibleName("Zoom 150%");
        reject = true;
        await button.press("Enter");
        await menuAction(page, "zoomOut").click();
        await expect(page.locator("#message")).toContainText("Could not save zoom");
        await expect.poll(zoom).toBe(150);
        expect(await saved()).toBe(1.5);
        reject = false;
        await page.keyboard.press("Control+-");
        await expect.poll(saved).toBe(1.25);
        await expect(page.locator("#message")).not.toContainText("Could not save zoom");
        await page.reload();
        await expect(button).toHaveAccessibleName("Zoom 125%");
        await expect.poll(zoom).toBe(125);
        await button.click();
        await menuAction(page, "zoomReset").press("Enter");
        await expect.poll(zoom).toBe(100);
        await expect(button).toBeHidden();
        await expect.poll(saved).toBe(1);
        await api("/api/storage/setLocalStorageVal", {key, val: 1.37});
        await page.reload();
        await expect(page.locator("#barSearch")).toBeVisible();
        await expect.poll(zoom).toBe(100);
        await expect(button).toBeHidden();
        expect(await saved()).toBe(1.37);
        await page.keyboard.press("Control+-");
        await expect.poll(saved).toBe(0.9);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Scaled dark window exposes zoom limits and compact reset without changing the open note", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false, scaleFactor: 1.5});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Scaled desk", "Quiet harbor");
        await openDoc(app, id, "Scaled desk");
        await page.locator("#barMode").click();
        await menuAction(page, "themeDark").click();
        await expect(page.locator("html")).toHaveAttribute("data-theme-mode", "dark");
        const saved = () => api("/api/storage/getLocalStorageVal", {key: "local-zoom"});
        const openZoom = async () => {
            if (await page.locator("#barZoom").isVisible()) await page.locator("#barZoom").click();
            else {
                await page.locator("#barMore").click();
                await page.locator("#commonMenu .b3-menu__item").filter({hasText: /Zoom \d+%/}).click();
            }
        };
        for (let i = 0; i < 6; i++) await page.keyboard.press("Control+-");
        await expect.poll(saved).toBe(0.67);
        await openZoom();
        await expect(menuAction(page, "zoomOut")).toBeDisabled();
        await menuAction(page, "zoomIn").click();
        await expect.poll(saved).toBe(0.75);
        await page.keyboard.press("Control+0");
        await expect.poll(saved).toBe(1);
        for (let i = 0; i < 9; i++) await page.keyboard.press("Control+=");
        await expect.poll(saved).toBe(3);
        await openZoom();
        await expect(menuAction(page, "zoomIn")).toBeDisabled();
        await menuAction(page, "zoomReset").click();
        await expect.poll(saved).toBe(1);
        await page.setViewportSize({width: 480, height: 600});
        await page.keyboard.press("Control+=");
        await expect(page.locator("#barMore")).toHaveAttribute("data-hideids", /barZoom/);
        await openZoom();
        await expect(menuAction(page, "zoomReset")).toBeVisible();
        await page.screenshot({path: path.join(app.artifactDir, "compact-dark-zoom.png"), animations: "disabled"});
        await menuAction(page, "zoomReset").click();
        await expect.poll(saved).toBe(1);
        await expect(page.locator("#barMore")).not.toHaveAttribute("data-hideids", /barZoom/);
        await page.setViewportSize({width: 1050, height: 760});
        await expect(page.locator("#barZoom")).toBeHidden();
        expect((await getBlockKramdown(app, id)).kramdown).toContain("Quiet harbor");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Theme, plugin empty state, compact overflow and document history navigation", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await expect(page.locator("#barForward")).toBeDisabled();
        await page.locator("#barPlugins").click();
        await expect(page.getByText("No plugin actions available")).toBeVisible();
        await page.keyboard.press("Escape");
        for (const mode of ["Dark", "Light"]) {
            await page.locator("#barMode").click();
            await page.locator(`[data-id="theme${mode}"]:visible`).click();
            await expect(page.locator("html")).toHaveAttribute("data-theme-mode", mode.toLowerCase());
        }
        await page.setViewportSize({width: 480, height: 650});
        await expect(page.locator("#barMore")).toHaveAttribute("data-hideids", /barSearch/);
        await page.locator("#barMore").click();
        const menu = page.locator("#commonMenu");
        await expect(menu).not.toContainText("Account");
        await menu.locator(".b3-menu__item").filter({hasText: /search/i}).click({timeout: 5000});
        await expect(page.locator("#searchInput")).toBeVisible();
        await dismiss(page, page.locator("#searchInput"));
        await page.setViewportSize({width: 1280, height: 800});
        const active = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        for (const name of ["First entry", "Second entry"]) {
            await openDoc(app, await createDoc(app, name, name), name);
            await expect(active).toContainText(name);
            await expect.poll(() => page.evaluate(() => window.scribli.backStack.at(-1)?.protyle.wysiwyg.element.textContent)).toContain(name);
        }
        await page.locator("#barBack").click({timeout: 5000});
        await expect(active).toContainText("First entry");
        await page.locator("#barForward").click();
        await expect(active).toContainText("Second entry");
        await expect(page.locator("#barForward")).toBeDisabled();
        const stale = "20261215191150-919e1nu";
        const invalidRequests = [];
        page.on("request", request => {
            if (/\/(getBlockInfo|getDoc)$/.test(request.url()) && request.postDataJSON()?.id === stale) invalidRequests.push(request.url());
        });
        // A closed editor whose original paragraph was replaced, but whose document still exists.
        await page.evaluate(id => {
            const stack = window.scribli.backStack;
            const last = stack.at(-1);
            const protyle = {...last.protyle, element: document.createElement("div")};
            stack.splice(stack.length - 1, 0, {...last, protyle, id}, {...last, protyle, zoomId: id});
        }, stale);
        await page.locator("#barBack").click();
        await expect(active).toContainText("First entry");
        await page.locator("#barForward").click();
        await expect(active).toContainText("Second entry");
        expect(invalidRequests).toEqual([]);
        await expect(page.locator(".b3-snackbar").filter({hasText: stale})).toHaveCount(0);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Block menus transform in place, align, duplicate independently and recover after reopening", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Gutter audit", "Original line\n\nNeighbour");
        await openDoc(app, id, "Gutter audit");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const blockID = await editor.locator('[data-type="NodeParagraph"]').filter({hasText: "Original line"}).getAttribute("data-node-id");
        const original = editor.locator(`[data-node-id="${blockID}"]`);
        const action = async (group, name) => {
            await original.hover();
            await page.locator(`.layout__wnd--active .protyle-gutters [data-node-id="${blockID}"]:visible`).first().click({timeout: 5000});
            await menuAction(page, group).hover({timeout: 5000});
            await menuAction(page, name).click({timeout: 5000});
        };
        await action("turnInto", "heading3");
        await expect(original).toHaveAttribute("data-subtype", "h3");
        await action("turnInto", "paragraph");
        await expect(original).toHaveAttribute("data-type", "NodeParagraph");
        await action("layout", "alignCenter");
        await expect(original).toHaveCSS("text-align", "center");
        await action("copy", "duplicate");
        const copy = editor.locator(`[data-type="NodeParagraph"]:not([data-node-id="${blockID}"])`).filter({hasText: "Original line"});
        await copy.locator('[contenteditable="true"]').click({timeout: 5000});
        await page.keyboard.press("End");
        await page.keyboard.type(" revised");
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toContain("Original line revised");
        const tab = page.locator('[data-type="tab-header"]:visible').filter({hasText: "Gutter audit"});
        await tab.click({button: "right"});
        await menuAction(page, "close").click();
        await expect(tab).toHaveCount(0);
        await openDoc(app, id, "Gutter audit");
        await expect(original).toHaveCSS("text-align", "center");
        await expect(original).not.toContainText("revised");
        await expect(copy).toContainText("Original line revised");
        await expect(editor).toContainText("Neighbour");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

const fieldTable = "| Site | Code | Count |\n| --- | --- | --- |\n| Ash | Bay | One |\n| Elm | Fir | Two |\n| Oak | Yew | Three |";

const tableMore = async (page, cell, action) => {
    await cell.click();
    await cell.click({button: "right"});
    await menuAction(page, "more").hover({timeout: 4000});
    await menuAction(page, action).click({timeout: 4000});
};

test("Table captions preserve literal text, keyboard cancellation, placement, history and lock", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Caption checks", fieldTable);
        await openDoc(app, id, "Caption checks");
        const pane = page.locator(".layout__wnd--active .protyle:visible").filter({hasText: "Ash"});
        const first = pane.locator("td").first();
        const caption = pane.locator("caption");
        const dialog = page.locator(".b3-dialog--open");
        const input = dialog.getByRole("textbox", {name: "Title"});
        const above = dialog.getByRole("radio", {name: "Above table"});
        const below = dialog.getByRole("radio", {name: "Below table"});
        const title = 'Wetlands <north> & "south"';
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        await tableMore(page, first, "tableCaption");
        await expect(input).toBeFocused();
        await input.fill(title);
        await input.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(caption).toHaveCount(0);
        expect(writes).toBe(0);
        await tableMore(page, first, "tableCaption");
        await input.fill(title);
        await input.press("Tab");
        await expect(above).toBeFocused();
        await above.press("ArrowDown");
        await expect(below).toBeChecked();
        await dialog.getByRole("button", {name: "Confirm"}).click();
        await expect(caption).toHaveText(title);
        await expect(caption).toHaveCSS("caption-side", "bottom");
        await expect.poll(() => writes).toBe(1);
        await caption.click();
        await expect(input).toHaveValue(title);
        await input.press("Enter");
        await expect(dialog).toHaveCount(0);
        await first.click();
        await page.keyboard.press("Control+w");
        await openDoc(app, id, "Caption checks");
        await expect(caption).toHaveText(title);
        await expect(caption).toHaveCSS("caption-side", "bottom");
        expect(writes).toBe(1);
        await caption.click();
        await above.click();
        await input.press("Enter");
        await expect(caption).toHaveCSS("caption-side", "top");
        await caption.click();
        await input.fill("");
        await input.press("Enter");
        await expect(caption).toHaveCount(0);
        await first.click();
        await page.keyboard.press("Control+z");
        await expect(caption).toHaveText(title);
        await expect(caption).toHaveCSS("caption-side", "top");
        await pane.locator('[data-type="readonly"]:visible').click();
        await expect(pane.locator("table")).toHaveAttribute("contenteditable", "false");
        await caption.click();
        await expect(dialog).toHaveCount(0);
        await expect(caption).toHaveText(title);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Compact caption dialog retains a draft when another edit replaces the table", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await page.setViewportSize({width: 480, height: 560});
        const id = await createDoc(app, "Survey", fieldTable);
        await openDoc(app, id, "Survey");
        const table = page.locator('.layout__wnd--active .protyle-wysiwyg:visible [data-type="NodeTable"]');
        const blockID = await table.getAttribute("data-node-id");
        await tableMore(page, table.locator("td").first(), "tableCaption");
        const dialog = page.locator(".b3-dialog--open");
        const input = dialog.getByRole("textbox", {name: "Title"});
        const confirm = dialog.getByRole("button", {name: "Confirm"});
        await input.fill("Unsaved wetland observations");
        await updateBlock(app, blockID, fieldTable.replace("Ash", "Maple"));
        await expect(table).toContainText("Maple");
        await confirm.click();
        await expect(dialog.getByRole("alert")).toContainText("not saved");
        await expect(input).toHaveValue("Unsaved wetland observations");
        await expect(input).toBeFocused();
        await expect(confirm).toBeDisabled();
        await page.screenshot({path: path.join(app.artifactDir, "caption-conflict.png"), animations: "disabled"});
        await input.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(table.locator("caption")).toHaveCount(0);
        expect((await getBlockKramdown(app, blockID)).kramdown).toContain("Maple");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Compact pinned table keeps keyboard selection visible below the header and restores scrolling", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await page.setViewportSize({width: 800, height: 560});
        const rows = Array.from({length: 28}, (_, i) => `| Plot ${i + 1} | Reed | ${i + 1} |`);
        const id = await createDoc(app, "Marsh survey", ["| Site | Plant | Count |", "| --- | --- | --- |", ...rows].join("\n"));
        await openDoc(app, id, "Marsh survey");
        const block = page.locator('.layout__wnd--active .protyle-wysiwyg:visible [data-type="NodeTable"]');
        const table = block.locator("table");
        const site = table.locator("th").first();
        await tableMore(page, site, "pinTableHead");
        await expect(block).toHaveAttribute("custom-pinthead", "true");
        await table.locator("td").first().click();
        const check = async text => {
            await expect.poll(() => table.evaluate(el => {
                const node = getSelection().anchorNode;
                const cell = (node?.nodeType === 1 ? node : node?.parentElement)?.closest("td");
                if (!cell) return "No cell";
                const rect = cell.getBoundingClientRect();
                const header = el.tHead.getBoundingClientRect();
                const bounds = el.getBoundingClientRect();
                const hit = document.elementFromPoint(rect.x + 8, rect.y + rect.height / 2);
                return rect.top >= header.bottom - 1 && rect.bottom <= bounds.bottom + 1 && cell.contains(hit) ?
                    cell.textContent : `${cell.textContent}: ${rect.top}-${rect.bottom} outside ${header.bottom}-${bounds.bottom}`;
            }), {timeout: 3000}).toBe(text);
        };
        for (let i = 2; i <= 22; i++) await page.keyboard.press(i % 2 ? "Enter" : "ArrowDown");
        await check("Plot 22");
        expect(await table.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
        for (let i = 21; i >= 10; i--) await page.keyboard.press("ArrowUp");
        await check("Plot 10");
        await page.keyboard.press("Shift+Tab");
        await check("9");
        await page.keyboard.press("Tab");
        await check("Plot 10");
        await page.screenshot({path: path.join(app.artifactDir, "pinned-grid.png"), animations: "disabled"});
        await page.keyboard.press("Control+w");
        await openDoc(app, id, "Marsh survey");
        await expect(block).toHaveAttribute("custom-pinthead", "true");
        await tableMore(page, site, "unpinTableHead");
        await expect(block).not.toHaveAttribute("custom-pinthead", "true");
        await expect.poll(() => table.evaluate(el => el.scrollTop)).toBe(0);
        await site.click();
        await page.keyboard.press("Control+z");
        await expect(block).toHaveAttribute("custom-pinthead", "true");
        await page.keyboard.press("Control+y");
        await expect(block).not.toHaveAttribute("custom-pinthead", "true");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

const dragTableCells = async (page, start, end) => {
    const from = await start.boundingBox();
    const to = await end.boundingBox();
    await page.mouse.move(from.x + 10, from.y + 10);
    await page.mouse.down();
    await page.mouse.move(to.x + 12, to.y + 12, {steps: 12});
    await page.mouse.up();
};

const mergeTableCells = async (page, start, end) => {
    await dragTableCells(page, start, end);
    await menuAction(page, "mergeCell").click({timeout: 4000});
};

test("Table range cut waits for clipboard acceptance and preserves a merged right edge through paste", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await isolatedClipboard(page);
        const id = await createDoc(app, "Range clipboard", fieldTable);
        await openDoc(app, id, "Range clipboard");
        const table = page.locator(".layout__wnd--active .protyle-wysiwyg:visible table");
        const cells = table.locator("td:visible");
        const cell = text => cells.filter({hasText: text});
        await mergeTableCells(page, cell("One"), cell("Two"));
        const original = ["Ash", "Bay", "OneTwo", "Elm", "Fir", "Oak", "Yew", "Three"];
        await expect(cells).toHaveText(original);
        const select = async () => {
            await dragTableCells(page, cell("Bay"), cell("One"));
            await expect(menuAction(page, "cut")).toBeVisible();
            await page.keyboard.press("Escape");
        };
        const clipboard = type => page.evaluate(action => window.clipboardEvent(action), type);
        await select();
        const copy = await clipboard("copy");
        expect(copy.native).toContain('rowspan="2"');
        for (const text of ["Bay", "Fir", "One", "Two"]) expect(copy.native).toContain(text);
        expect(copy.native).not.toContain("Ash");
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        await page.evaluate(() => { window.rejectWrite = true; });
        await clipboard("cut");
        await expect(page.locator("#message")).toContainText("Could not write to the clipboard");
        await expect(cells).toHaveText(original);
        await page.evaluate(() => {
            window.rejectWrite = false;
            const write = navigator.clipboard.write;
            navigator.clipboard.write = items => new Promise(resolve => {
                window.finishCut = () => { navigator.clipboard.write = write; resolve(write(items)); };
            });
        });
        await clipboard("cut");
        await cell("Oak").click();
        await page.evaluate(() => window.finishCut());
        await expect(page.locator("#message")).toContainText("Cut canceled");
        await expect(cells).toHaveText(original);
        expect(writes).toBe(0);
        await select();
        const cut = await clipboard("cut");
        expect(cut.native).toContain('rowspan="2"');
        const afterCut = ["Ash", "", "", "Elm", "", "Oak", "Yew", "Three"];
        await expect(cells).toHaveText(afterCut);
        await expect.poll(() => writes).toBe(1);
        await page.keyboard.press("Control+z");
        await expect(cells).toHaveText(original);
        await page.keyboard.press("Control+y");
        await expect(cells).toHaveText(afterCut);
        await cells.nth(1).click();
        await clipboard("paste");
        await expect(cells).toHaveText(original);
        await expect(cells.nth(2)).toHaveAttribute("rowspan", "2");
        await page.keyboard.press("Control+w");
        await openDoc(app, id, "Range clipboard");
        await expect(cells).toHaveText(original);
        await expect(cells.nth(2)).toHaveAttribute("rowspan", "2");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Native multi-cell cut clears only the rectangle and preserves table geometry", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await isolatedClipboard(page);
        const id = await createDoc(app, "Cell rectangle", fieldTable);
        await openDoc(app, id, "Cell rectangle");
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        const table = page.locator(".layout__wnd--active .protyle-wysiwyg:visible table");
        const cells = table.locator("td");
        await cells.first().click();
        const cut = () => table.evaluate(el => {
            const items = el.querySelectorAll("td");
            getSelection().setBaseAndExtent(items[0], 0, items[4], items[4].childNodes.length);
            return window.clipboardEvent("cut");
        });
        const copy = await cut();
        expect(copy.native).toContain("Fir");
        expect(copy.native).not.toContain("One");
        await expect(cells).toHaveText(["", "", "One", "", "", "Two", "Oak", "Yew", "Three"]);
        await cut();
        await expect(table.locator("tr")).toHaveCount(4);
        await expect(cells).toHaveCount(9);
        await page.keyboard.press("Control+z");
        await expect(cells).toHaveText(["Ash", "Bay", "One", "Elm", "Fir", "Two", "Oak", "Yew", "Three"]);
        expect(writes).toBe(1);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Table moves preserve horizontal merges across the header and hide impossible edge moves", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Header moves", fieldTable.replace("| --- |", "| ---: |"));
        await openDoc(app, id, "Header moves");
        const table = page.locator(".layout__wnd--active .protyle-wysiwyg:visible table");
        const cell = text => table.locator("td,th").filter({hasText: text});
        const edge = async (text, actions) => {
            await cell(text).click();
            await cell(text).click({button: "right"});
            await menuAction(page, "more").hover();
            await expect(menuAction(page, "tableRowHeight")).toBeVisible();
            for (const action of actions) await expect(menuAction(page, action)).toHaveCount(0);
            await page.keyboard.press("Escape");
            await page.keyboard.press("Escape");
        };
        await edge("Site", ["moveToUp", "moveToLeft"]);
        await edge("Three", ["moveToDown", "moveToRight"]);
        await tableMore(page, cell("Code"), "moveToRight");
        await expect(table.locator("th")).toHaveText(["Site", "Count", "Code"]);
        await expect(table.locator("td")).toHaveText(["Ash", "One", "Bay", "Elm", "Two", "Fir", "Oak", "Three", "Yew"]);
        await cell("Code").click();
        await page.keyboard.press("Control+Alt+l");
        await expect(table.locator("th")).toHaveText(["Site", "Code", "Count"]);
        await mergeTableCells(page, cell("Ash"), cell("Bay"));
        const check = async tag => {
            const merged = table.locator(tag).filter({hasText: "Ash"});
            await expect(merged).toHaveAttribute("colspan", "2");
            await expect(merged).toHaveAttribute("align", "right");
            await expect(merged).toHaveText("AshBay");
            await expect(table.locator("td:visible, th:visible")).toHaveCount(11);
        };
        await check("td");
        await tableMore(page, cell("One"), "moveToUp");
        await check("th");
        await expect(table.locator("th:visible")).toHaveText(["AshBay", "One"]);
        await page.keyboard.press("Control+w");
        await openDoc(app, id, "Header moves");
        await check("th");
        await cell("One").click();
        await page.keyboard.press("Control+Alt+b");
        await check("td");
        await page.keyboard.press("Control+z");
        await check("th");
        await page.keyboard.press("Control+y");
        await check("td");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Table header spanning into the body protects merged rows and restores sections on unmerge", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Joined header", fieldTable);
        await openDoc(app, id, "Joined header");
        const table = page.locator(".layout__wnd--active .protyle-wysiwyg:visible table");
        const cell = text => table.locator("td,th").filter({hasText: text});
        await mergeTableCells(page, cell("Site"), cell("Ash"));
        const joined = async () => {
            await expect(cell("Site")).toHaveAttribute("rowspan", "2");
            await expect(cell("Site")).toHaveText("SiteAsh");
            await expect(table.locator("thead tr")).toHaveCount(2);
            await expect(table.locator("tbody tr")).toHaveCount(2);
        };
        await joined();
        await cell("Code").click();
        await cell("Code").click({button: "right"});
        await menuAction(page, "more").hover();
        await expect(menuAction(page, "tableRowHeight")).toBeVisible();
        await expect(menuAction(page, "moveToDown")).toHaveCount(0);
        await expect(menuAction(page, "moveToLeft")).toHaveCount(0);
        await menuAction(page, "moveToRight").click();
        await expect(table.locator("tr").first().locator("th")).toHaveText(["SiteAsh", "Count", "Code"]);
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        await cell("Code").click();
        await page.keyboard.press("Control+Alt+b");
        await cell("Elm").click();
        await page.keyboard.press("Control+Alt+t");
        await joined();
        expect(writes).toBe(0);
        await page.keyboard.press("Control+w");
        await openDoc(app, id, "Joined header");
        await joined();
        await tableMore(page, cell("Site"), "cancelMerged");
        await expect(table.locator("thead tr")).toHaveCount(1);
        await expect(table.locator("tbody tr")).toHaveCount(3);
        await expect(table.locator("tbody td:visible")).toHaveText(["", "One", "Bay", "Elm", "Two", "Fir", "Oak", "Three", "Yew"]);
        await page.keyboard.press("Control+z");
        await joined();
        await page.keyboard.press("Control+y");
        await expect(table.locator("tbody tr")).toHaveCount(3);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Mixed table merges extend by the full insertion count and block destructive row shortcuts", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Mixed spans", fieldTable);
        await openDoc(app, id, "Mixed spans");
        const table = page.locator(".layout__wnd--active .protyle-wysiwyg:visible table");
        const cell = text => table.locator("td").filter({hasText: text});
        await mergeTableCells(page, cell("Ash"), cell("Elm"));
        await expect(cell("Ash")).toHaveAttribute("rowspan", "2");
        await mergeTableCells(page, cell("Fir"), cell("Two"));
        const check = async span => {
            await expect(cell("Ash")).toHaveAttribute("rowspan", String(span));
            await expect(cell("Ash")).toHaveText("AshElm");
            await expect(cell("Fir")).toHaveAttribute("colspan", "2");
            await expect(cell("Fir")).toHaveText("FirTwo");
            await expect(table.locator("tbody tr")).toHaveCount(span + 1);
            await expect(table.locator("tbody tr").last().locator("td")).toHaveText(["Oak", "Yew", "Three"]);
        };
        await check(2);
        await cell("Fir").click();
        await page.keyboard.press("Control+-");
        await page.keyboard.press("Control+Alt+b");
        await check(2);
        await cell("Fir").click({button: "right"});
        const input = menuAction(page, "insertRowAbove").locator("input");
        await expect(input).toBeVisible();
        await expect(menuAction(page, "deleteRow")).toHaveCount(0);
        await input.fill("2");
        await input.press("Enter");
        await check(4);
        await page.keyboard.press("Control+z");
        await check(2);
        await page.keyboard.press("Control+y");
        await check(4);
        await page.keyboard.press("Control+w");
        await openDoc(app, id, "Mixed spans");
        await check(4);
        await tableMore(page, cell("Ash"), "cancelMerged");
        await expect(table.locator("tbody tr").nth(3).locator("td:visible")).toHaveCount(2);
        await expect(cell("Fir")).toHaveAttribute("colspan", "2");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Merged table navigation skips hidden cells and unmerge survives history and reopening", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Field grid", fieldTable);
        await openDoc(app, id, "Field grid");
        const table = page.locator(".layout__wnd--active .protyle-wysiwyg:visible table");
        const cell = text => table.locator("td,th").filter({hasText: text});
        const first = cell("Ash");
        await mergeTableCells(page, first, cell("Fir"));
        const merged = async () => {
            await expect(first).toHaveAttribute("colspan", "2");
            await expect(first).toHaveAttribute("rowspan", "2");
            await expect(first).toHaveText("AshBayElmFir");
            await expect(table.locator("td:visible")).toHaveCount(6);
        };
        await merged();
        const key = async (press, expected) => {
            await page.keyboard.press(press);
            await expect.poll(() => page.evaluate(() => {
                const node = getSelection().anchorNode;
                return (node?.nodeType === 1 ? node : node?.parentElement)?.closest("td,th")?.textContent;
            }), {timeout: 2500}).toBe(expected);
        };
        await first.click();
        await key("Tab", "One");
        await key("Tab", "Two");
        await key("Shift+Tab", "One");
        await key("Shift+Tab", "AshBayElmFir");
        await key("Enter", "Oak");
        await key("ArrowUp", "AshBayElmFir");
        await key("ArrowDown", "Oak");
        await cell("Yew").click();
        await key("ArrowUp", "AshBayElmFir");
        await page.keyboard.press("Control+w");
        await openDoc(app, id, "Field grid");
        await merged();
        await tableMore(page, first, "cancelMerged");
        await expect(table.locator("td:visible")).toHaveCount(9);
        await page.keyboard.press("Control+z");
        await merged();
        await page.keyboard.press("Control+y");
        await expect(table.locator("td:visible")).toHaveCount(9);
        await expect(first).toHaveText("AshBayElmFir");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Table widths cancel cleanly, survive reopening and respect the document lock", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Column grid", fieldTable);
        await openDoc(app, id, "Column grid");
        const pane = page.locator(".layout__wnd--active .protyle:visible").filter({hasText: "Ash"});
        const header = pane.locator("th").nth(1);
        const handle = pane.locator(".table__resize");
        const styles = () => pane.locator("col").evaluateAll(cols => cols.map(col => col.style.cssText));
        const start = await styles();
        expect(start).toHaveLength(3);
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        const edge = async () => {
            const rect = await header.boundingBox();
            await page.mouse.move(rect.x + 8, rect.y + 10);
            await page.mouse.move(rect.x + rect.width - 1, rect.y + 10);
        };
        const drag = async mode => {
            await edge();
            await expect(handle).toBeVisible({timeout: 3000});
            await expect(handle).toHaveAttribute("data-col-index", "1");
            const rect = await handle.boundingBox();
            const x = Math.round(rect.x + 3);
            const y = Math.round(rect.y + 14);
            await page.mouse.move(x, y);
            await page.mouse.down();
            if (mode !== "click") {
                await page.mouse.move(x + 64, y, {steps: 6});
                expect(await styles()).not.toEqual(start);
                if (mode === "escape") await page.keyboard.press("Escape");
                if (mode === "return") await page.mouse.move(x, y);
            }
            await page.mouse.up();
        };
        for (const mode of ["click", "escape", "return"]) {
            await drag(mode);
            expect(await styles()).toEqual(start);
        }
        expect(writes).toBe(0);
        await drag("save");
        const saved = await styles();
        expect(saved[0]).toBe(start[0]);
        expect(saved[2]).toBe(start[2]);
        await expect.poll(() => writes).toBe(1);
        await header.click();
        await page.keyboard.press("Control+z");
        await expect.poll(styles).toEqual(start);
        await page.keyboard.press("Control+y");
        await expect.poll(styles).toEqual(saved);
        await page.keyboard.press("Control+w");
        await openDoc(app, id, "Column grid");
        await expect.poll(styles).toEqual(saved);
        await pane.locator('[data-type="readonly"]:visible').click();
        await expect(pane.locator("table")).toHaveAttribute("contenteditable", "false");
        await edge();
        await expect(handle).toBeHidden();
        expect(await styles()).toEqual(saved);
        await pane.locator('[data-type="readonly"]:visible').click();
        await expect(pane.locator("table")).toHaveAttribute("contenteditable", "true");
        await tableMore(page, header, "useDefaultWidth");
        await expect.poll(styles).toEqual([start[0], "min-width: 60px;", start[2]]);
        await page.keyboard.press("Control+z");
        await expect.poll(styles).toEqual(saved);
        await page.keyboard.press("Control+y");
        await expect.poll(styles).toEqual([start[0], "min-width: 60px;", start[2]]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Table row height validates, cancels, persists and resets without changing adjacent rows", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Row grid", fieldTable);
        await openDoc(app, id, "Row grid");
        const table = page.locator(".layout__wnd--active .protyle-wysiwyg:visible table");
        const fir = table.locator("td").filter({hasText: "Fir"});
        const heights = () => table.locator("tr").evaluateAll(rows => rows.map(row => row.style.height));
        const auto = ["", "", "", ""];
        const manual = ["", "", "92px", ""];
        const input = page.locator(".b3-dialog--open").getByRole("spinbutton");
        await tableMore(page, fir, "tableRowHeight");
        await expect(input).toBeFocused();
        for (const value of ["-1", "10001", "2.5"]) {
            await input.fill(value);
            await input.press("Enter");
            await expect(input).toBeVisible();
            expect(await heights()).toEqual(auto);
        }
        await input.fill("92");
        await input.press("Escape");
        await expect(input).toHaveCount(0);
        expect(await heights()).toEqual(auto);
        await tableMore(page, fir, "tableRowHeight");
        await input.fill("92");
        await input.press("Enter");
        await expect.poll(heights).toEqual(manual);
        await fir.click();
        await page.keyboard.press("Control+w");
        await openDoc(app, id, "Row grid");
        await expect.poll(heights).toEqual(manual);
        await tableMore(page, fir, "useDefaultHeight");
        await expect.poll(heights).toEqual(auto);
        await page.keyboard.press("Control+z");
        await expect.poll(heights).toEqual(manual);
        await page.keyboard.press("Control+y");
        await expect.poll(heights).toEqual(auto);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Slash assets keep preview and insertion together through delayed searches, retry and cancellation", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Asset picker", "Before\n\nAfter");
        await openDoc(app, id, "Asset picker");
        const files = await page.evaluate(async () => {
            const data = new FormData();
            const canvas = document.createElement("canvas");
            for (const name of ["reef", "river"]) {
                canvas.width = name.length * 20;
                const blob = await new Promise(resolve => canvas.toBlob(resolve));
                data.append("file[]", blob, name + ".png");
            }
            const response = await fetch("/upload", {method: "POST", body: data});
            return (await response.json()).data.succMap;
        });
        const reef = files["reef.png"];
        const river = files["river.png"];
        expect(reef).toMatch(/^assets\//);
        expect(river).toMatch(/^assets\//);
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const panel = page.locator('#commonMenu[data-name="background-asset"]');
        const input = panel.getByRole("combobox", {name: "Assets"});
        const selected = panel.getByRole("option", {selected: true});
        const preview = panel.locator("#preview img");
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        const open = async () => {
            await editor.getByText("Before", {exact: true}).click();
            await page.keyboard.press("End");
            await page.keyboard.press("Enter");
            await page.keyboard.type("/assets");
            await page.locator('.protyle-hint:visible [data-id="assets"]').first().click({timeout: 5000});
            await expect(input).toBeFocused();
        };
        const search = "**/api/search/searchAsset";
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route(search, async route => {
            await gate;
            await route.continue();
        }, {times: 1});
        const waiting = page.waitForRequest(search);
        await open();
        await waiting;
        await input.press("Enter");
        await expect(input).toBeFocused();
        await input.press("Escape");
        const late = page.waitForResponse(search);
        release();
        await late;
        await expect(panel).toHaveCount(0);
        expect(await saved()).not.toContain("assets/");
        await page.route(search, route => route.fulfill({json: {code: -1, msg: "Unavailable"}}), {times: 1});
        await open();
        await panel.getByRole("button", {name: "Retry"}).click();
        await expect(panel.getByRole("option")).toHaveCount(2);
        await input.fill("reef");
        await expect(selected).toHaveAttribute("data-value", reef);
        await expect(preview).toHaveAttribute("src", reef);
        await input.fill("nothing here");
        await expect(panel.getByRole("status")).toContainText("No related content");
        await input.press("Enter");
        await expect(input).toBeFocused();
        await input.fill("");
        await expect(panel.getByRole("option")).toHaveCount(2);
        const first = await selected.getAttribute("data-value");
        const second = first === reef ? river : reef;
        await panel.getByRole("button", {name: "Next"}).click();
        await expect(selected).toHaveAttribute("data-value", second);
        await panel.getByRole("button", {name: "Previous"}).press("Enter");
        await expect(selected).toHaveAttribute("data-value", first);
        await panel.getByRole("option").nth(1).hover();
        await expect(preview).toHaveAttribute("src", second);
        await expect(selected).toHaveAttribute("data-value", second);
        await input.press("Enter");
        await expect.poll(saved).toContain(second);
        expect(await saved()).not.toContain(first);
        await expect(editor.locator(".img img")).toHaveCount(1);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).not.toContain("assets/");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Slash widget picker retries, ignores late results and inserts the selected local widget once", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        const id = await createDoc(app, "Local widgets", "Before\n\nAfter");
        await openDoc(app, id, "Local widgets");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const panel = page.locator(".protyle-util:visible");
        const field = panel.getByRole("combobox", {name: "Widget"});
        const options = panel.getByRole("option");
        const selected = panel.getByRole("option", {selected: true});
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        const open = async () => {
            await editor.getByText("Before", {exact: true}).click();
            await page.keyboard.press("End");
            await page.keyboard.press("Enter");
            await page.keyboard.type("/widget");
            await page.locator('.protyle-hint:visible [data-id="widget"]').first().click({timeout: 5000});
            await expect(field).toBeFocused();
        };
        await open();
        await field.fill("not installed");
        await expect(panel.getByRole("status")).toContainText("No related content");
        await field.press("Enter");
        await expect(field).toBeFocused();
        await field.press("Escape");
        await expect(panel).toHaveCount(0);
        expect(await saved()).not.toContain("/widgets/");
        for (const [name, label] of [["bay", "Bay <East>"], ["shoal", "Shoal chart"]]) {
            const dir = path.join(app.workspace, "data", "widgets", name);
            fs.mkdirSync(dir, {recursive: true});
            fs.writeFileSync(path.join(dir, "widget.json"), JSON.stringify({name, displayName: {en: label}}));
            fs.writeFileSync(path.join(dir, "index.html"), `<p>Local ${name} loaded</p>`);
        }
        const search = "**/api/search/searchWidget";
        await page.route(search, route => route.fulfill({json: {code: -1, msg: "Not ready"}}), {times: 1});
        await open();
        await expect(panel.getByRole("button", {name: "Retry"})).toBeVisible();
        await field.press("Enter");
        await expect(options).toHaveCount(2);
        await expect(selected).toContainText("Bay <East>");
        await field.press("End");
        await expect(selected).toContainText("Shoal chart");
        await field.press("ArrowDown");
        await expect(selected).toContainText("Bay <East>");
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route(search, async route => {
            await gate;
            await route.continue();
        }, {times: 1});
        const pending = page.waitForRequest(search);
        await field.fill("bay");
        await pending;
        await field.press("Enter");
        await expect(options).toHaveCount(0);
        await field.fill("shoal");
        await expect(selected).toContainText("Shoal chart");
        const late = page.waitForResponse(search);
        release();
        await late;
        await expect(selected).toContainText("Shoal chart");
        await field.press("Enter");
        const widget = editor.locator('[data-type="NodeWidget"]');
        await expect(widget).toHaveCount(1);
        await expect(widget.frameLocator("iframe").locator("p")).toHaveText("Local shoal loaded");
        await expect.poll(saved).toContain("/widgets/shoal/");
        expect(await saved()).not.toContain("/widgets/bay/");
        await page.keyboard.press("Control+z");
        await expect.poll(saved).not.toContain("/widgets/");
        await page.keyboard.press("Control+y");
        await expect.poll(saved).toContain("/widgets/shoal/");
        await expect(editor).toContainText("Before");
        await expect(editor).toContainText("After");
        expect(errors).toEqual([]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Slash template picker ignores stale searches and previews and retries one insertion", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const dir = path.join(app.workspace, "data", "templates");
        fs.mkdirSync(dir, {recursive: true});
        fs.writeFileSync(path.join(dir, "AuditA.md"), "River checklist");
        fs.writeFileSync(path.join(dir, "AuditB 50%.md"), "Ocean checklist");
        const id = await createDoc(app, "Template check", "Start here");
        await openDoc(app, id, "Template check");
        await page.setViewportSize({width: 1100, height: 720});
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const panel = page.locator(".protyle-util:visible");
        const input = panel.getByRole("textbox", {name: "Template"});
        const items = panel.locator(".b3-list-item[data-value]");
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        const open = async () => {
            await editor.getByText("Start here", {exact: true}).click();
            await page.keyboard.press("End");
            await page.keyboard.press("Enter");
            await page.keyboard.type("/template");
            await page.locator('.protyle-hint:visible [data-id="template"]').first().click();
            await expect(input).toBeFocused();
        };
        await page.route("**/api/search/searchTemplate", route => route.fulfill({json: {code: -1, msg: "Busy"}}), {times: 1});
        await open();
        await page.route("**/api/template/render", route => route.fulfill({json: {code: -1, msg: "Preview failed"}}), {times: 1});
        await panel.getByRole("button", {name: "Retry"}).click();
        await expect(items).toHaveCount(2);
        await expect(panel).toContainText("Could not preview this template");
        await panel.getByRole("button", {name: "Retry"}).click();
        await expect(panel).toContainText("River checklist");
        let releaseSearch;
        const searchGate = new Promise(resolve => { releaseSearch = resolve; });
        await page.route("**/api/search/searchTemplate", async route => {
            await searchGate;
            await route.continue();
        }, {times: 1});
        const waiting = page.waitForRequest("**/api/search/searchTemplate");
        await input.fill("AuditA");
        await waiting;
        await input.press("Enter");
        await expect(items).toHaveCount(0);
        await input.fill("AuditB");
        await expect(panel).toContainText("Ocean checklist");
        const late = page.waitForResponse("**/api/search/searchTemplate");
        releaseSearch();
        await late;
        await expect(items).toHaveText("AuditB 50%");
        let releasePreview;
        const previewGate = new Promise(resolve => { releasePreview = resolve; });
        let releaseInsert;
        const insertGate = new Promise(resolve => { releaseInsert = resolve; });
        let attempts = 0;
        await page.route("**/api/template/render", async route => {
            const body = route.request().postDataJSON();
            if (body.preview && body.path.endsWith("AuditA.md")) await previewGate;
            if (!body.preview) {
                attempts++;
                if (attempts === 1) await insertGate;
                if (attempts === 2) return route.fulfill({json: {code: -1, msg: "Template unavailable"}});
            }
            await route.continue();
        });
        const preview = page.waitForRequest(req => req.url().endsWith("/api/template/render") && req.postDataJSON().path.endsWith("AuditA.md"));
        await input.fill("Audit");
        await preview;
        await expect(panel.locator(".b3-list-item--focus")).toHaveText("AuditA");
        await panel.getByRole("button", {name: "Next"}).click();
        await expect(panel.locator(".b3-list-item--focus")).toHaveText("AuditB 50%");
        await expect(panel).toContainText("Ocean checklist");
        const latePreview = page.waitForResponse("**/api/template/render");
        releasePreview();
        await latePreview;
        await input.press("Enter");
        await expect(input).toHaveAttribute("aria-busy", "true");
        await input.press("Enter");
        await input.press("Escape");
        const lateInsert = page.waitForResponse("**/api/template/render");
        releaseInsert();
        await lateInsert;
        await expect(panel).toHaveCount(0);
        expect(attempts).toBe(1);
        expect(await saved()).not.toContain("checklist");
        await page.setViewportSize({width: 480, height: 560});
        await open();
        await input.fill("AuditB");
        await expect(items).toHaveCount(1);
        await input.press("Enter");
        await expect(panel.getByRole("alert")).toHaveText("Template unavailable");
        await expect(input).toHaveValue("AuditB");
        const rect = await panel.boundingBox();
        expect(rect.x + rect.width).toBeLessThanOrEqual(480);
        expect(rect.y + rect.height).toBeLessThanOrEqual(560);
        await input.press("Enter");
        await expect.poll(saved).toContain("Ocean checklist");
        expect((await saved()).match(/Ocean checklist/g)).toHaveLength(1);
        expect(attempts).toBe(3);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).not.toContain("checklist");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Deleting the only PlantUML block leaves a writable chapter with working slash commands", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
        await page.locator(".onboarding__close").click();
        await page.locator(".manuscript-shelf:visible summary").click();
        await page.locator(".manuscript-shelf__new:visible").first().click();
        await page.getByLabel("Manuscript title").fill("Diagram chapter");
        await page.keyboard.press("Enter");
        const editor = page.locator(".writer:visible .protyle-wysiwyg");
        const focused = () => editor.evaluate(el => el.contains(getSelection().anchorNode) && el.contains(document.activeElement));
        await expect.poll(focused).toBe(true);
        await page.keyboard.type("/plantuml");
        await page.locator(".protyle-hint:visible [data-id=UML]").click();
        await expect(page.locator(".writer .protyle-util textarea:visible")).toBeFocused();
        await page.keyboard.press("Escape");
        const diagram = editor.locator('[data-subtype="plantuml"]');
        const old = await diagram.getAttribute("data-node-id");
        await diagram.hover();
        await page.locator(`.writer .protyle-gutters [data-node-id="${old}"]:visible`).first().click();
        await menuAction(page, "delete").click();
        await expect(editor.locator(":scope > [data-type=NodeParagraph]")).toHaveCount(1);
        await expect.poll(focused).toBe(true);
        await page.keyboard.type("/h2");
        await page.locator(".protyle-hint:visible [data-id=heading2]").click();
        await page.keyboard.type("After the diagram");
        await expect(editor.locator("[data-subtype=h2]")).toHaveText("After the diagram");
        const replacement = await editor.locator("[data-subtype=h2]").getAttribute("data-node-id");
        expect(replacement).not.toBe(old);
        await page.locator('.writer:visible [data-act="refresh"]').click();
        await expect.poll(async () => (await getBlockKramdown(app, replacement)).kramdown).toContain("## After the diagram");
        await page.reload({waitUntil: "domcontentloaded"});
        await expect(editor.locator("[data-subtype=h2]")).toHaveText("After the diagram");
        await expect(editor.locator(":scope > [data-node-id]")).toHaveCount(1);
        await expect(diagram).toHaveCount(0);
        await expect(page.locator(".b3-snackbar--error")).toHaveCount(0);
        expect(errors).toEqual([]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Slash commands create a heading, a task and an editable table with validated insert counts", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Command audit", "Start here");
        await openDoc(app, id, "Command audit");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        await editor.getByText("Start here", {exact: true}).click();
        const slash = async (query, command) => {
            await page.keyboard.type(`/${query}`);
            const option = page.locator(`.protyle-hint:visible [data-id="${command}"]`).first();
            await option.click({timeout: 5000});
        };
        await page.keyboard.press("End");
        await page.keyboard.press("Enter");
        await slash("h2", "heading2");
        await page.keyboard.type("Overview");
        await expect(editor.locator('[data-type="NodeHeading"][data-subtype="h2"]')).toContainText("Overview");
        await page.keyboard.press("Enter");
        await slash("todo", "check");
        await page.keyboard.type("Review table");
        const task = editor.locator('[data-type="NodeListItem"]').filter({hasText: "Review table"});
        await expect(task).toBeVisible();
        await page.keyboard.press("Enter");
        await page.keyboard.press("Enter");
        await slash("table", "table");
        const table = editor.locator("table");
        const rows = table.locator("tr");
        await expect(rows).toHaveCount(3);
        await table.locator("td").first().click();
        await page.keyboard.type("Plum");
        const cell = table.locator("td").filter({hasText: "Plum"});
        const dimensions = async (height, width) => {
            await expect(rows).toHaveCount(height);
            await expect(rows.first().locator("th")).toHaveCount(width);
            await expect(table.locator("td")).toHaveCount((height - 1) * width);
            await expect(cell).toHaveCount(1);
        };
        for (const [action, invalid, height, width] of [
            ["insertRowBelow", "0", 5, 3], ["insertColumnRight", "-1", 5, 5],
            ["insertRowAbove", "1.5", 7, 5], ["insertColumnLeft", "", 7, 7],
        ]) {
            await cell.click();
            await cell.click({button: "right"});
            const input = menuAction(page, action).locator("input");
            const before = await table.innerText();
            await input.fill(invalid, {timeout: 5000});
            await input.press("Enter");
            await expect(input).toHaveAttribute("aria-invalid", "true");
            expect(await table.innerText()).toBe(before);
            await input.fill("2");
            await input.press("Enter");
            await dimensions(height, width);
        }
        await page.keyboard.press("Control+z");
        await dimensions(7, 5);
        await page.keyboard.press("Control+y");
        await dimensions(7, 7);
        for (const [command, height, width] of [["deleteRow", 6, 7], ["deleteColumn", 6, 6]]) {
            const blank = table.locator("td").last();
            await blank.click();
            await blank.click({button: "right"});
            await menuAction(page, command).click({timeout: 5000});
            await dimensions(height, width);
        }
        await task.locator(".protyle-action").first().click();
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toMatch(/\[x\] Review table[\s\S]*Plum/i);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Inline tag suggestions cancel stale searches and preserve the tag through retry, conversion and Undo", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Tag editing", "One #Aspen# and two #Cedar#");
        await openDoc(app, id, "Tag editing");
        await page.setViewportSize({width: 480, height: 560});
        const tags = page.locator('.layout__wnd--active .protyle-wysiwyg:visible [data-type~="tag"]');
        const field = menuAction(page, "tag");
        const input = field.getByRole("combobox", {name: "Tag"});
        const saved = async () => (await getBlockKramdown(app, id)).kramdown.replace(/\u200b/g, "");
        const edit = async () => {
            await tags.first().click({button: "right"});
            await expect(input).toBeFocused();
        };
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        await edit();
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route("**/api/search/searchTag", async route => {
            await gate;
            await route.fulfill({json: {code: 0, data: {k: "Birch", tags: ["Birchwood"]}}});
        }, {times: 1});
        const pending = page.waitForRequest("**/api/search/searchTag");
        await input.fill("Birch");
        await pending;
        await input.press("Enter");
        await expect(input).toHaveValue("Birch");
        await input.fill("Ced");
        await expect(field.getByRole("option", {selected: true})).toContainText("Cedar");
        const late = page.waitForResponse("**/api/search/searchTag");
        release();
        await late;
        await input.press("ArrowUp");
        await expect(field.getByRole("option", {selected: true})).toContainText("New");
        await input.press("Escape");
        await expect(input).toHaveAttribute("aria-expanded", "false");
        await input.press("Escape");
        await expect(field).toHaveCount(0);
        expect(writes).toBe(0);
        await edit();
        await page.route("**/api/search/searchTag", route => route.fulfill({json: {code: -1, msg: "Search failed"}}), {times: 1});
        await input.fill("Juniper");
        await expect(field.getByRole("alert")).toContainText("Press Down");
        await input.press("ArrowDown");
        const option = field.getByRole("option", {selected: true});
        await expect(option).toContainText("Juniper");
        await option.click({trial: true});
        await page.screenshot({path: path.join(app.artifactDir, "tag-compact.png"), animations: "disabled"});
        await expect.poll(async () => {
            const box = await page.locator("#commonMenu").boundingBox();
            return box.x >= 0 && box.x + box.width <= 480 && box.y >= 0 && box.y + box.height <= 560;
        }).toBe(true);
        await menuAction(page, "cut").click({trial: true});
        expect(await page.locator("#commonMenu > .b3-menu__items").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
        await expect(page.locator(".b3-snackbar:visible").filter({hasText: "Search failed"})).toHaveCount(0);
        await option.click();
        await expect(input).toBeFocused();
        await input.press("Enter");
        await expect.poll(saved).toContain("One #Juniper# and two #Cedar#");
        expect(writes).toBe(1);
        await edit();
        await input.fill("");
        await input.press("Escape");
        await input.press("Enter");
        await expect(field.getByRole("alert")).toContainText("Tag cannot be empty");
        await input.press("Escape");
        await edit();
        await menuAction(page, "turnIntoText").click();
        await expect.poll(saved).toContain("One Juniper and two #Cedar#");
        expect(writes).toBe(2);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toContain("One #Juniper# and two #Cedar#");
        await edit();
        await menuAction(page, "remove").click();
        await expect.poll(saved).not.toContain("Juniper");
        expect(writes).toBe(3);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toContain("One #Juniper# and two #Cedar#");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("A formatted reference converts to an internal link and back without losing its target", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const source = await createDoc(app, "Wetlands", "Field report");
        const id = await createDoc(app, "Conversion", `See **((${source} "Habitat"))** today`);
        await openDoc(app, id, "Conversion");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const ref = editor.locator(`[data-type~="block-ref"][data-id="${source}"]`);
        const link = editor.locator(`[data-type~="a"][data-href="scribli://blocks/${source}"]`);
        await expect(ref).toHaveText("Habitat");
        await expect(ref).toHaveAttribute("data-type", /strong/);
        const block = await ref.evaluate(el => el.closest("[data-node-id]").dataset.nodeId);
        const saved = async () => (await api("/api/block/getBlockDOM", {id: block})).dom;
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        await ref.click({button: "right"});
        await menuAction(page, "turnInto").hover();
        await menuAction(page, "link").click();
        await expect(link).toHaveAttribute("data-type", /strong/);
        await expect.poll(saved).toContain(`scribli://blocks/${source}`);
        await link.click({button: "right"});
        await menuAction(page, "turnIntoRef").click();
        await expect(ref).toHaveText("Habitat");
        await expect(ref).toHaveAttribute("data-type", /strong/);
        await expect.poll(saved).toContain(`data-id="${source}"`);
        expect(writes).toBe(2);
        await page.keyboard.press("Control+z");
        await expect(link).toHaveText("Habitat");
        await page.keyboard.press("Control+y");
        await expect(ref).toHaveText("Habitat");
        await expect(editor).toContainText("See Habitat today");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Block reference anchors cancel, retry and ignore superseded dynamic labels", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const source = await createDoc(app, "Shoreline survey", "Transect A");
        const id = await createDoc(app, "Reference check", `See ((${source} "Fieldwork")) here`);
        await openDoc(app, id, "Reference check");
        const ref = page.locator(`.layout__wnd--active .protyle-wysiwyg:visible [data-type~="block-ref"][data-id="${source}"]`).first();
        const anchor = menuAction(page, "anchor").getByRole("textbox", {name: "Anchor"});
        await expect(ref).toHaveText("Fieldwork");
        const paragraph = await ref.evaluate(el => el.closest("[data-node-id]").dataset.nodeId);
        const saved = async () => (await api("/api/block/getBlockDOM", {id: paragraph})).dom;
        const edit = async (value, key = "Enter") => {
            await ref.click({button: "right"});
            await expect(anchor).toBeFocused();
            await anchor.fill(value);
            await anchor.press(key);
            await expect(anchor).toHaveCount(0);
        };
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        await edit("Not committed", "Escape");
        await expect(ref).toHaveText("Fieldwork");
        expect(writes).toBe(0);
        await page.route("**/api/block/getRefText", route => route.fulfill({json: {code: -1, msg: "Unavailable"}}), {times: 1});
        await edit("");
        await expect(page.getByText(/Could not load the reference text/).first()).toBeVisible();
        await expect(ref).toHaveAttribute("data-subtype", "s");
        expect(writes).toBe(0);
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route("**/api/block/getRefText", async route => {
            await gate;
            await route.fulfill({json: {code: 0, data: "Late result"}});
        }, {times: 1});
        const request = page.waitForRequest("**/api/block/getRefText");
        await edit("");
        await request;
        await edit("Coastal notes");
        const response = page.waitForResponse("**/api/block/getRefText");
        release();
        await response;
        await expect.poll(saved).toContain("Coastal notes");
        await expect(ref).toHaveText("Coastal notes");
        expect(writes).toBe(1);
        let finish;
        const pause = new Promise(resolve => { finish = resolve; });
        await page.route("**/api/block/getRefText", async route => {
            await pause;
            await route.continue();
        }, {times: 1});
        const lookup = page.waitForRequest("**/api/block/getRefText");
        await edit("");
        await lookup;
        await page.locator(`[data-node-id="${paragraph}"] [contenteditable="true"]`).first().click();
        await page.keyboard.press("End");
        await page.keyboard.type(" today");
        await expect.poll(saved).toContain("here today");
        const beforeLabel = writes;
        finish();
        await expect(ref).toHaveText("Shoreline survey");
        await expect.poll(saved).toContain('data-subtype="d"');
        expect(writes).toBe(beforeLabel + 1);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toContain("Coastal notes");
        expect(await saved()).toContain("here today");
        await expect(ref).toHaveAttribute("data-subtype", "s");
        await ref.click({button: "right"});
        await menuAction(page, "openBy").click();
        await expect(page.locator(".layout__wnd--active .protyle-wysiwyg:visible")).toContainText("Transect A");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Link creation cancels without writing and ignores a clipboard result after selection moves", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await isolatedClipboard(page);
        await page.evaluate(() => { navigator.clipboard.read = async () => []; });
        const id = await createDoc(app, "Link creation", "Coast\n\nRiver");
        await openDoc(app, id, "Link creation");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const word = text => editor.locator('[contenteditable="true"]').filter({hasText: text}).first();
        const url = menuAction(page, "linkAndAnchorAndTitle").getByRole("textbox", {name: "Link", exact: true});
        const links = editor.locator('[data-type~="a"]');
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        await word("Coast").dblclick({position: {x: 12, y: 12}});
        await page.keyboard.press("Control+k");
        await url.fill("https://example.invalid/discard");
        await url.press("Escape");
        await expect(links).toHaveCount(0);
        await expect(editor).toContainText("Coast");
        expect(writes).toBe(0);
        await page.evaluate(() => {
            navigator.clipboard.read = () => new Promise(resolve => {
                window.releaseLink = () => resolve([new ClipboardItem({"text/plain": new Blob(["https://example.invalid/late"], {type: "text/plain"})})]);
            });
        });
        await word("Coast").dblclick({position: {x: 12, y: 12}});
        await page.keyboard.press("Control+k");
        await page.waitForFunction(() => !!window.releaseLink);
        await word("River").dblclick({position: {x: 12, y: 12}});
        await page.evaluate(() => {
            window.releaseLink();
            navigator.clipboard.read = async () => [];
        });
        await page.locator('.protyle-toolbar:visible [data-type="a"]').click();
        await url.fill("https://example.invalid/river");
        await url.press("Enter");
        await expect.poll(saved).toContain("[River](https://example.invalid/river)");
        await expect(links).toHaveCount(1);
        expect(writes).toBe(1);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).not.toContain("example.invalid");
        await expect(links).toHaveCount(0);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Image alignment and pointer resizing ignore no-ops and restore dimensions on cancellation", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        fs.copyFileSync(path.join(__dirname, "../../src/assets/icon256.png"), path.join(app.workspace, "data", "assets", "tide.png"));
        const id = await createDoc(app, "Image alignment", "![Tide](assets/tide.png)\n\nField note");
        await openDoc(app, id, "Image alignment");
        const asset = page.locator(".layout__wnd--active .protyle-wysiwyg:visible .img").first();
        const image = asset.locator("img");
        const handle = asset.locator(".protyle-action__drag");
        const block = await asset.evaluate(el => el.closest("[data-node-id]").dataset.nodeId);
        const saved = async () => (await api("/api/block/getBlockDOM", {id: block})).dom;
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        const align = async key => {
            await image.click({button: "right"});
            await menuAction(page, key).click();
        };
        await align("alignCenter");
        await expect.poll(saved).toContain("min-width");
        await align("alignCenter");
        await align("alignLeft");
        await expect.poll(saved).not.toContain("min-width");
        expect(writes).toBe(2);
        await image.click({button: "right"});
        await menuAction(page, "height").hover();
        const height = menuAction(page, "heightInput").getByRole("spinbutton");
        await height.fill("110");
        await height.press("Enter");
        await expect.poll(saved).toContain("110px");
        const drag = async delta => {
            await image.hover();
            await handle.hover();
            const box = await handle.boundingBox();
            await page.mouse.down();
            if (delta) await page.mouse.move(box.x + box.width / 2 + delta, box.y + box.height / 2, {steps: 5});
        };
        for (const action of ["click", "Escape", "blur", "lock"]) {
            await drag(action === "click" ? 0 : 45);
            if (action !== "click") await expect(image).not.toHaveCSS("height", "110px");
            if (action === "Escape") await page.keyboard.press("Escape");
            if (action === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
            const lock = page.locator('.protyle-breadcrumb:visible [data-type="readonly"]').last();
            if (action === "lock") await lock.evaluate(el => el.click());
            await page.mouse.up();
            await expect(image, action).toHaveCSS("height", "110px");
            await expect(asset).not.toHaveClass(/img--drag/);
            if (action === "lock") {
                const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
                await expect(editor).toHaveAttribute("data-readonly", "true");
                await lock.click();
                await expect(editor).toHaveAttribute("data-readonly", "false");
            }
        }
        expect(writes).toBe(3);
        await drag(35);
        await page.mouse.up();
        await expect.poll(saved).toMatch(/width:\s*14\dpx/);
        expect(writes).toBe(4);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toContain("110px");
        await expect(asset).not.toHaveClass(/img--drag/);
        await page.keyboard.press("Control+y");
        await expect.poll(saved).toMatch(/width:\s*14\dpx/);
        await expect(asset).not.toHaveClass(/img--drag/);
        const slider = async key => {
            await image.click({button: "right"});
            await menuAction(page, key).hover();
            const field = menuAction(page, key + "Drag").getByRole("slider");
            await field.focus();
            return field;
        };
        const start = writes;
        const percent = await slider("width");
        await percent.press("End");
        await percent.press("ArrowLeft");
        await expect(percent).toHaveAttribute("aria-valuetext", "99%");
        await percent.press("Escape");
        expect(writes).toBe(start);
        await expect.poll(saved).toMatch(/width:\s*14\dpx/);
        await slider("width");
        await percent.press("End");
        await percent.press("ArrowLeft");
        await percent.press("Enter");
        await expect.poll(saved).toContain("99%");
        expect(writes).toBe(start + 1);
        const vertical = await slider("height");
        await vertical.press("Home");
        await vertical.press("ArrowRight");
        await vertical.press("ArrowRight");
        await vertical.press("Enter");
        await expect.poll(saved).toContain("3vh");
        expect(writes).toBe(start + 2);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toContain("99%");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Local playback, seeking and retry work without editing a locked or editable note", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await isolatedClipboard(page);
        const assets = path.join(app.workspace, "data", "assets");
        // Twelve seconds of silent mono PCM, with enough duration for native keyboard seeking.
        const wav = Buffer.alloc(44 + 12 * 8000 * 2);
        wav.write("RIFF");
        wav.writeUInt32LE(wav.length - 8, 4);
        wav.write("WAVEfmt ", 8);
        wav.writeUInt32LE(16, 16);
        wav.writeUInt16LE(1, 20);
        wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(8000, 24);
        wav.writeUInt32LE(16000, 28);
        wav.writeUInt16LE(2, 32);
        wav.writeUInt16LE(16, 34);
        wav.write("data", 36);
        wav.writeUInt32LE(wav.length - 44, 40);
        const video = await page.evaluate(async () => {
            const canvas = document.createElement("canvas");
            canvas.width = 160;
            canvas.height = 90;
            const context = canvas.getContext("2d");
            const stream = canvas.captureStream(15);
            const recorder = new MediaRecorder(stream, {mimeType: "video/webm;codecs=vp8"});
            const chunks = [];
            recorder.ondataavailable = event => chunks.push(event.data);
            const stopped = new Promise(resolve => { recorder.onstop = resolve; });
            recorder.start();
            for (let frame = 0; frame < 18; frame++) {
                context.fillStyle = `rgb(${frame * 10}, 75, 120)`;
                context.fillRect(0, 0, 160, 90);
                await new Promise(resolve => setTimeout(resolve, 75));
            }
            recorder.stop();
            await stopped;
            stream.getTracks().forEach(track => track.stop());
            return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
        });
        fs.writeFileSync(path.join(assets, "light.webm"), Buffer.from(video));
        const id = await createDoc(app, "Playback", 'Original text\n\n<audio controls src="assets/silence.wav"></audio>\n\n<video controls src="assets/light.webm"></video>');
        await openDoc(app, id, "Playback");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const audio = editor.locator("audio");
        const player = editor.locator("video");
        const block = editor.locator('[data-type="NodeAudio"]');
        const blockID = await block.getAttribute("data-node-id");
        const open = async () => {
            await block.hover({position: {x: 1, y: 1}});
            await page.locator(`.layout__wnd--active .protyle-gutters [data-node-id="${blockID}"]:visible`).first().click({timeout: 5000});
            await menuAction(page, "assetAudio").hover();
        };
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        await expect.poll(() => audio.evaluate(el => !!el.error)).toBe(true);
        fs.writeFileSync(path.join(assets, "silence.wav"), wav);
        await open();
        await menuAction(page, "retryMedia").click();
        await expect.poll(() => audio.evaluate(el => el.duration)).toBe(12);
        const lock = page.locator('.layout__wnd--active [data-type="readonly"]:visible');
        for (const locked of [false, true]) {
            if (locked) {
                await lock.click();
                await expect(editor).toHaveAttribute("data-readonly", "true");
                await open();
                await expect(menuAction(page, "assetAudio").locator('[data-id="asset"],[data-id="rename"]')).toHaveCount(0);
                await menuAction(page, "copyMediaSource").click();
                await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("assets/silence.wav");
            } else {
                await editor.getByText("Original text", {exact: true}).click();
            }
            // Inkwell may emit the same block attributes in a different order on each read.
            const snapshot = async () => (await getBlockKramdown(app, id)).kramdown.replace(/^\{: (.*)\}$/gm,
                (_, attrs) => attrs.match(/\S+="[^"]*"/g).sort().join(" "));
            const initial = await snapshot();
            for (const control of [audio, player]) {
                await control.evaluate(el => { el.currentTime = 0; });
                await control.focus();
                await expect(control).toBeFocused();
                await page.keyboard.press("Space");
                await expect.poll(() => control.evaluate(el => ({
                    playing: el.currentTime > 0.05, paused: el.paused, error: el.error?.message, tag: el.tagName,
                })), {message: `Playback with locked=${locked}`}).toMatchObject({playing: true});
                await page.keyboard.press("Space");
                await expect.poll(() => control.evaluate(el => el.paused && !el.ended)).toBe(true);
                await expect(control).toBeFocused();
            }
            await audio.focus();
            await page.keyboard.press("ArrowRight");
            await expect.poll(() => audio.evaluate(el => el.currentTime)).toBeGreaterThanOrEqual(5);
            await page.keyboard.press("ArrowLeft");
            await expect.poll(() => audio.evaluate(el => el.currentTime)).toBeLessThan(2);
            await page.keyboard.press("ArrowLeft");
            await expect.poll(() => audio.evaluate(el => el.currentTime)).toBe(0);
            await page.keyboard.press("ArrowRight");
            await page.keyboard.press("ArrowRight");
            await page.keyboard.press("ArrowRight");
            await expect.poll(() => audio.evaluate(el => el.currentTime)).toBe(12);
            expect(writes).toBe(0);
            expect(await snapshot()).toBe(initial);
        }
        await page.setViewportSize({width: 480, height: 560});
        for (const control of [audio, player]) {
            await control.scrollIntoViewIfNeeded();
            await expect.poll(() => control.evaluate(el => {
                const bounds = el.closest(".protyle-content").getBoundingClientRect();
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.left >= bounds.left && rect.right <= bounds.right;
            })).toBe(true);
        }
        await audio.focus();
        await page.keyboard.press("Tab");
        await page.screenshot({path: path.join(app.artifactDir, "media-compact.png"), animations: "disabled"});
        const videoBlock = editor.locator('[data-type="NodeVideo"]');
        const videoId = await videoBlock.getAttribute("data-node-id");
        await player.evaluate(el => { el.loop = true; });
        for (const action of ["playMedia", "pauseMedia"]) {
            await videoBlock.hover({position: {x: 1, y: 1}});
            await page.locator(`.layout__wnd--active .protyle-gutters [data-node-id="${videoId}"]:visible`).first().click({timeout: 5000});
            await menuAction(page, "assetVideo").hover();
            await menuAction(page, action).click({timeout: 5000});
            await expect.poll(() => player.evaluate(el => el.paused)).toBe(action === "pauseMedia");
        }
        expect(writes).toBe(0);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Embedded media source controls cancel and commit local audio, video and iframe edits", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const types = [["Audio", "audio", "wav"], ["Video", "video", "mp4"], ["IFrame", "iframe", "html"]];
        const markup = types.map(([, tag, ext]) => `<${tag} src="assets/original.${ext}"${tag === "iframe" ? "" : " controls"}></${tag}>`);
        const id = await createDoc(app, "Media editing", markup.join("\n\n") + "\n\nEnd of report");
        await openDoc(app, id, "Media editing");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        for (const [type, tag, ext] of types) {
            const block = editor.locator(`[data-type="Node${type}"]`).first();
            await expect(block).toBeVisible();
            const blockId = await block.getAttribute("data-node-id");
            const saved = async () => (await api("/api/block/getBlockDOM", {id: blockId})).dom;
            const input = menuAction(page, "asset").getByRole("textbox", {name: "Link"});
            const open = async () => {
                await block.hover({position: {x: 1, y: 1}});
                await page.locator(`.layout__wnd--active .protyle-gutters [data-node-id="${blockId}"]:visible`).first().click({timeout: 5000});
                await menuAction(page, "asset" + type).hover();
                await expect(input).toHaveValue(`assets/original.${ext}`);
            };
            const count = writes;
            await open();
            await input.fill(`assets/cancel.${ext}`);
            await input.press("Escape");
            await expect(block.locator(tag)).toHaveAttribute("src", `assets/original.${ext}`);
            expect(writes).toBe(count);
            await open();
            await input.fill(`assets/changed.${ext}`);
            await input.press("Enter");
            await expect.poll(saved).toContain(`assets/changed.${ext}`);
            expect(writes).toBe(count + 1);
            await page.keyboard.press("Control+z");
            await expect.poll(saved).toContain(`assets/original.${ext}`);
        }
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Image metadata and dimensions cancel, validate and persist without incidental OCR or duplicate writes", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        await isolatedClipboard(page);
        const file = path.join(app.workspace, "data", "assets", "coast.png");
        fs.copyFileSync(path.join(__dirname, "../../src/assets/icon256.png"), file);
        const id = await createDoc(app, "Image checks", 'Start ![Coast](assets/coast.png "Chart") end');
        await openDoc(app, id, "Image checks");
        const image = page.locator(".layout__wnd--active .protyle-wysiwyg:visible .img img").first();
        const block = await image.evaluate(el => el.closest("[data-node-id]").dataset.nodeId);
        const saved = async () => (await api("/api/block/getBlockDOM", {id: block})).dom;
        const fields = menuAction(page, "imageUrlAndTitleAndTooltipText");
        const title = fields.getByRole("textbox", {name: "Title", exact: true});
        const alt = fields.getByRole("textbox", {name: "Tooltip text"});
        const url = fields.getByRole("textbox", {name: "image URL"});
        const open = async () => {
            await image.click({button: "right"});
            await expect(fields).toBeVisible();
        };
        let writes = 0;
        let ocr = 0;
        page.on("request", req => {
            if (req.url().endsWith("/api/transactions")) writes++;
            if (req.url().endsWith("/api/asset/setImageOCRText")) ocr++;
        });
        await page.route("**/api/asset/getImageOCRText", route => route.fulfill({json: {code: 0, data: {text: "Original scan"}}}));
        await open();
        await expect(title).toHaveValue("Chart");
        await url.fill("assets/unsaved.png");
        await url.press("Tab");
        await expect(title).toBeFocused();
        await title.fill("Draft");
        await alt.fill("Draft description");
        await alt.press("F6");
        await page.keyboard.press("Enter");
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("Draft description");
        await page.keyboard.press("Escape");
        await expect(image).toHaveAttribute("data-src", "assets/coast.png");
        await expect(image).toHaveAttribute("alt", "Coast");
        expect(writes).toBe(0);
        await open();
        await title.fill("Survey");
        await alt.fill("Tidal pools");
        await alt.press("Enter");
        await expect.poll(saved).toContain("Tidal pools");
        expect(await saved()).toContain("Survey");
        expect(writes).toBe(1);
        const size = async key => {
            await open();
            await menuAction(page, key).hover();
            return menuAction(page, key + "Input").getByRole("spinbutton");
        };
        const width = await size("width");
        await width.fill("-2");
        await width.press("Enter");
        await expect(width).toBeVisible();
        await width.fill("120");
        await width.press("Escape");
        expect(writes).toBe(1);
        await size("width");
        await width.fill("140");
        await width.press("Enter");
        await expect.poll(saved).toMatch(/width:\s*140px/);
        expect(writes).toBe(2);
        const height = await size("height");
        await height.fill("88");
        await height.press("Enter");
        await expect.poll(saved).toMatch(/height:\s*88px/);
        expect(writes).toBe(3);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toMatch(/width:\s*140px/);
        expect(ocr).toBe(0);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Image OCR retains corrections after rejection and checks uncertain writes before retry", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const asset = "assets/marsh.png";
        fs.copyFileSync(path.join(__dirname, "../../src/assets/icon256.png"), path.join(app.workspace, "data", asset));
        const id = await createDoc(app, "OCR corrections", `![Marsh](${asset})`);
        await openDoc(app, id, "OCR corrections");
        await api("/api/asset/setImageOCRText", {path: asset, text: "Initial scan"});
        const image = page.locator(".layout__wnd--active .protyle-wysiwyg:visible .img img").first();
        const dialog = page.locator('[data-key="image-ocr"]:not([inert])');
        const field = dialog.getByRole("textbox", {name: "OCR result text"});
        const retry = dialog.getByRole("button", {name: "Retry"});
        const open = async () => {
            await image.click({button: "right"});
            await menuAction(page, "ocr").hover();
            await menuAction(page, "ocrResult").click();
        };
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/asset/setImageOCRText")) writes++; });
        await page.route("**/api/asset/getImageOCRText", route => route.fulfill({json: {code: -1, msg: "Scan unavailable"}}), {times: 1});
        await open();
        await expect(retry).toBeFocused();
        await retry.press("Enter");
        await expect(field).toHaveValue("Initial scan");
        await expect(dialog.getByRole("button", {name: "Save"})).toBeDisabled();
        await field.fill("Marsh survey\nWest bank");
        await page.route("**/api/asset/setImageOCRText", route => route.fulfill({json: {code: -1, msg: "Correction refused"}}), {times: 1});
        await field.press("Control+Enter");
        await expect(dialog.getByRole("alert")).toHaveText("Correction refused");
        await expect(field).toHaveValue("Marsh survey\nWest bank");
        await page.evaluate(() => {
            const fetch = window.fetch;
            window.fetch = async (...args) => {
                const response = await fetch(...args);
                if (response.url.endsWith("/api/asset/setImageOCRText")) {
                    window.fetch = fetch;
                    throw new Error("Lost OCR acknowledgement");
                }
                return response;
            };
        });
        await retry.click();
        await expect(dialog.getByRole("alert")).toHaveText("Lost OCR acknowledgement");
        await expect(retry).toBeEnabled();
        await retry.click();
        await expect(dialog).toHaveCount(0);
        expect(writes).toBe(2);
        await open();
        await expect(field).toHaveValue("Marsh survey\nWest bank");
        await field.fill("Unsubmitted correction");
        await api("/api/asset/setImageOCRText", {path: asset, text: "Revised externally"});
        const count = writes;
        await field.press("Control+Enter");
        await expect(dialog.getByRole("alert")).toContainText("saved OCR text changed");
        await expect(field).toHaveValue("Unsubmitted correction");
        expect(writes).toBe(count);
        await dialog.getByRole("button", {name: "Cancel"}).click();
        expect((await api("/api/asset/getImageOCRText", {path: asset})).text).toBe("Revised externally");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Image Cut waits for clipboard approval and preserves the asset on failure and Undo", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        await isolatedClipboard(page);
        const file = path.join(app.workspace, "data", "assets", "delta.png");
        const bytes = fs.readFileSync(path.join(__dirname, "../../src/assets/icon256.png"));
        fs.writeFileSync(file, bytes);
        const id = await createDoc(app, "Image cut", "Before ![Delta](assets/delta.png) after");
        await openDoc(app, id, "Image cut");
        const image = page.locator(".layout__wnd--active .protyle-wysiwyg:visible .img img").first();
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        const cut = async () => {
            await image.click({button: "right"});
            await menuAction(page, "cut").click();
        };
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        await page.evaluate(() => {
            const write = navigator.clipboard.writeText;
            navigator.clipboard.writeText = () => new Promise((resolve, reject) => {
                window.denyImage = () => {
                    navigator.clipboard.writeText = write;
                    reject(new Error("Denied"));
                };
            });
        });
        await cut();
        await expect(image).toBeVisible();
        await page.evaluate(() => window.denyImage());
        await expect(page.getByText(/Could not write to the clipboard/).first()).toBeVisible();
        expect(await saved()).toContain("assets/delta.png");
        expect(writes).toBe(0);
        await cut();
        await expect.poll(saved).not.toContain("assets/delta.png");
        expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("assets/delta.png");
        expect(writes).toBe(1);
        await page.keyboard.press("Control+z");
        await expect.poll(saved).toContain("Before ![Delta](assets/delta.png) after");
        expect(fs.readFileSync(file)).toEqual(bytes);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Link editor cycles both ways and persists the destination, anchor and title", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const id = await createDoc(app, "Link audit", "[Source](https://example.invalid/old)");
        await isolatedClipboard(page);
        await openDoc(app, id, "Link audit");
        const link = page.locator('.layout__wnd--active .protyle-wysiwyg:visible [data-type~="a"]');
        await link.click({button: "right"});
        const fields = menuAction(page, "linkAndAnchorAndTitle");
        const url = fields.getByRole("textbox", {name: "Link", exact: true});
        const anchor = fields.getByRole("textbox", {name: "Anchor", exact: true});
        const title = fields.getByRole("textbox", {name: "Title", exact: true});
        let writes = 0;
        page.on("request", req => { if (req.url().endsWith("/api/transactions")) writes++; });
        await url.fill("https://example.invalid/discard");
        await title.fill("Draft title");
        await anchor.fill("Draft anchor");
        await anchor.press("F6");
        const copy = fields.getByRole("button", {name: "Copy Anchor"});
        await expect(copy).toBeFocused();
        await copy.press("Enter");
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("Draft anchor");
        await copy.press("Escape");
        await expect(fields).toHaveCount(0);
        await expect(link).toHaveText("Source");
        await expect(link).toHaveAttribute("data-href", "https://example.invalid/old");
        expect(writes).toBe(0);
        await link.click({button: "right"});
        await url.fill("https://example.invalid/review", {timeout: 5000});
        await url.press("Shift+Tab");
        await expect(title).toBeFocused();
        await title.fill("Review notes");
        await title.press("Tab");
        await expect(url).toBeFocused();
        await url.press("Tab");
        await expect(anchor).toBeFocused();
        await anchor.fill("Notebook");
        await anchor.press("Enter");
        await expect(link).toHaveText("Notebook");
        await expect(link).toHaveAttribute("data-title", "Review notes");
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toContain('[Notebook](https://example.invalid/review "Review notes")');
        expect(writes).toBe(1);
        await page.keyboard.press("Control+z");
        await expect.poll(async () => (await getBlockKramdown(app, id)).kramdown).toContain("[Source](https://example.invalid/old)");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Editor formatting controls persist separate words and undo and redo the last mark", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page} = app;
    try {
        await page.locator(".onboarding__close").click();
        const words = {strong: "Strawberry", em: "Blueberry", s: "Apricot", u: "Banana", mark: "Peach",
            sup: "Grape", sub: "Apple", kbd: "Cherry", code: "Tangerine"};
        const id = await createDoc(app, "Formatting audit", Object.values(words).join("\n\n"));
        await openDoc(app, id, "Formatting audit");
        const editor = page.locator(".layout__wnd--active .protyle-wysiwyg:visible");
        const toolbar = page.locator(".protyle-toolbar:visible");
        for (const [mark, word] of Object.entries(words)) {
            const block = editor.locator('[data-type="NodeParagraph"]').filter({hasText: word});
            await block.locator('[contenteditable="true"]').dblclick({position: {x: 16, y: 12}});
            await toolbar.locator(`[data-type="${mark}"]`).click({timeout: 5000});
            await expect(block.locator(`[data-type~="${mark}"]`)).toHaveText(word);
        }
        const saved = async () => (await getBlockKramdown(app, id)).kramdown;
        await expect.poll(saved).toContain("`Tangerine`");
        await page.keyboard.press("Control+z");
        await expect.poll(saved).not.toContain("`Tangerine`");
        await page.keyboard.press("Control+y");
        await expect.poll(saved).toContain("`Tangerine`");
        expect(await saved()).toContain("**Strawberry**");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});
