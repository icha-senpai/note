const fs = require("fs");
const {execFile} = require("node:child_process");
const {promisify} = require("node:util");
const {createHash, randomBytes} = require("node:crypto");
const path = require("path");
const {test, expect, chromium} = require("./helpers/playwright");
const codexConnector = require("./helpers/codexConnector");
const {checkBlockExists, closeSharedSession, createAttributeView, createDoc, getBlockKramdown, getCanvas, insertBlock, launchScribli, newNodeID, openDoc, removeDocByID, updateBlock} = require("./helpers/scribli");

test.afterAll(closeSharedSession);

const visibleCanvas = (page) => page.locator(".layout__wnd--active .protyle-wysiwyg .scribli-canvas:visible:has(.scribli-canvas__toolbar)").last();
const visibleEditor = (page) => page.locator(".layout__wnd--active .protyle-wysiwyg:visible").last();
const mcpSession = async (page, token, port) => {
    const headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"};
    if (token) headers.Authorization = `Bearer ${token}`;
    let seq = 0;
    const rpc = async (method, params) => {
        const body = JSON.stringify({jsonrpc: "2.0", id: method.startsWith("notifications/") ? undefined : ++seq, method, params});
        const send = async ({headers, body, url}) => {
            const result = await fetch(url, {method: "POST", headers, body, redirect: "error"});
            return {session: result.headers.get("mcp-session-id"), text: await result.text(), status: result.status};
        };
        const response = token ? await send({headers, body, url: `http://127.0.0.1:${port}/mcp/openai`}) :
            await page.evaluate(send, {headers, body, url: "/mcp"});
        expect(response.status).toBeLessThan(300);
        if (response.session) headers["mcp-session-id"] = response.session;
        if (!response.text) return;
        const message = JSON.parse(response.text);
        expect(message.error).toBeUndefined();
        expect(message.result.isError, message.result.isError ? message.result.content[0].text : undefined).not.toBe(true);
        return message.result;
    };
    await rpc("initialize", {protocolVersion: "2025-11-25", capabilities: {}, clientInfo: {name: "Branch QA", version: "1"}});
    await rpc("notifications/initialized", {});
    return rpc;
};
const branchClient = async (page, context, name = "document_branch") => {
    const rpc = await mcpSession(page);
    return async (action, extra = {}) => (await rpc("tools/call", {name, arguments: {...context, action, ...extra}})).structuredContent;
};
const htmlAttr = (value) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const treeDocRow = (page, id) => page.locator(`.sy__file li[data-node-id="${id}"][data-type="navigation-file"], .sy__file li[data-node-id="${id}"][data-type="navigation-root"]`).first();

const blockIDByText = async (page, text) => page.evaluate((text) => {
    const blocks = Array.from(document.querySelectorAll(".layout__wnd--active .protyle-wysiwyg [data-node-id][data-type]"));
    return blocks.find((block) => (block.textContent || "").includes(text))?.getAttribute("data-node-id") || "";
}, text);

const focusedTreeDocID = async (page) => page.evaluate(() => {
    const row = document.querySelector(".sy__file li.b3-list-item--focus[data-node-id][data-type='navigation-file']");
    return row?.getAttribute("data-node-id") || "";
});

const clickFileTreeRootNew = async (page) => {
    const rootRow = page.locator(".sy__file ul[data-url] > li[data-type='navigation-root']:visible").first();
    await expect(rootRow).toBeVisible();
    await rootRow.hover();
    const newButton = rootRow.locator("[data-type='new']");
    await expect(newButton).toBeVisible();
    await newButton.click({force: true});
};

const typeIntoActiveDoc = async (page, text) => {
    const editor = visibleEditor(page);
    await expect(editor).toBeVisible();
    const editable = editor.locator("[contenteditable='true'], [contenteditable='plaintext-only']").first();
    await expect(editable).toBeVisible();
    await editable.click();
    await page.keyboard.type(text);
    await expect(editor).toContainText(text);
};

test("Native branch discussion stages only the reviewed occurrence and keeps block metadata", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible();
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const document = await createDoc(scribli, "Peer review", "Draft \u{1F4D6} **Draft**\n\nOriginal ending");
        await openDoc(scribli, document, "Peer review");
        const block = await visibleEditor(page).locator("[data-type=NodeParagraph]").first().getAttribute("data-node-id");
        await api("/api/attr/setBlockAttrs", {id: block, attrs: {"custom-review": "preserve"}});
        const client = await branchClient(page, {notebook, document});
        const draft = await client("create", {name: "Editorial"});
        const row = draft.blocks.find(b => b.id === block);
        const context = {branch: draft.branch, block};
        const discussion = {operation: "suggest", hash: row.currentSignature, start: Array.from(row.current.slice(0, row.current.lastIndexOf("Draft"))).length, quote: "Draft", text: "Final"};
        const proposed = await client("discuss", {...context, revision: draft.revision, discussion});
        const id = proposed.blocks.find(b => b.id === block).threads[0].id;
        const reply = await api("/api/history/discussBranch", {...context, document, notebook, revision: proposed.revision, discussion: {id, operation: "reply", text: "Checked the proof"}});
        await expect(client("discuss", {...context, revision: proposed.revision, discussion: {id, operation: "stage"}})).rejects.toThrow(/changed/);
        await visibleEditor(page).locator(`[data-node-id="${block}"]`).hover();
        await page.locator(`.layout__wnd--active .protyle-gutters [data-node-id="${block}"]:visible`).first().click();
        await page.getByText("Comments and suggestions", {exact: true}).last().click();
        const review = page.locator(".history__branches");
        const thread = review.locator(".branch-discussion").first();
        await expect(thread).toContainText("Checked the proof");
        const filter = review.getByLabel("Filter discussions");
        await filter.selectOption("suggest");
        await expect(review.locator("section")).toHaveCount(1);
        await filter.selectOption("stale");
        await expect(review.locator("section")).toHaveCount(0);
        await filter.selectOption("open");
        await thread.getByText("Show passage").click();
        expect(await thread.locator("textarea").first().evaluate(el => el.selectionStart === el.value.lastIndexOf("Draft"))).toBe(true);
        await thread.getByText("Stage suggestion").click();
        await expect(review.locator("section")).toHaveCount(0);
        await filter.selectOption("closed");
        await expect(review.locator("section[data-state=pending]")).toHaveCount(1);
        const staged = await client("get", {branch: draft.branch});
        expect(staged.revision).not.toBe(reply.revision);
        expect(staged.blocks.find(b => b.id === block).threads[0].state).toBe("staged");
        expect((await getBlockKramdown(scribli, block)).kramdown).toContain("**Draft**");
        await review.locator("section[data-state=pending] input").check();
        await review.getByText("Accept selected (1)").click();
        await page.locator("#confirmDialogConfirmBtn").click();
        await expect(review.locator("section[data-state=applied]")).toHaveCount(1);
        const saved = (await getBlockKramdown(scribli, block)).kramdown;
        expect(saved).toContain("Draft \u{1F4D6} **Final**");
        expect((await api("/api/attr/getBlockAttrs", {id: block}))["custom-review"]).toBe("preserve");
        expect((await getBlockKramdown(scribli, document)).kramdown).not.toContain("Checked the proof");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Selected native suggestions combine independent replacements and reject overlaps", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const document = await createDoc(scribli, "Batch proposals", "Old and old");
        await openDoc(scribli, document, "Batch proposals");
        const client = await branchClient(page, {document, notebook});
        let draft = await client("create", {name: "Copy edits"});
        const {id: block, currentSignature: hash} = draft.blocks[0];
        const branch = draft.branch;
        for (const [start, quote, text] of [[0, "Old", "New wording"], [8, "old", "new"], [1, "ld", "ther"]]) {
            draft = await client("discuss", {branch, block, revision: draft.revision, discussion: {operation: "suggest", hash, start, quote, text}});
        }
        const selected = draft.blocks[0].threads.map(t => t.id);
        await expect(client("discuss", {branch, block, revision: draft.revision, selected, discussion: {operation: "stage_selected"}})).rejects.toThrow(/overlap/);
        await visibleEditor(page).locator(`[data-node-id="${block}"]`).hover();
        await page.locator(`.layout__wnd--active .protyle-gutters [data-node-id="${block}"]:visible`).first().click();
        await page.getByText("Comments and suggestions", {exact: true}).last().click();
        const check = page.getByLabel("Include suggestion");
        await check.nth(0).check();
        await check.nth(1).check();
        await page.getByText("Stage selected suggestions (2)").click();
        await expect(page.locator(".history__branches section[data-state=pending]")).toHaveCount(1);
        const result = await api("/api/history/getBranch", {document, notebook, branch});
        expect(result.blocks[0].proposed).toBe("New wording and new");
        expect(result.blocks[0].threads.map(t => t.state)).toEqual(["staged", "staged", "open"]);
        expect((await getBlockKramdown(scribli, block)).kramdown).toContain("Old and old");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Document branches isolate visual drafts until selected approval", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page} = scribli;
    try {
        const title = `Branch ${Date.now()}`;
        await expect(visibleEditor(page)).toBeVisible();
        await page.keyboard.press("Escape");
        const id = await createDoc(scribli, title, "**Original** paragraph\n\nUntouched paragraph");
        await page.evaluate((root) => window.openFileByURL(`scribli://blocks/${root}?focus=1`), id);
        await expect(visibleEditor(page)).toContainText("Untouched paragraph");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Document branches", {exact: true}).last().click();
        const review = page.locator(".history__branches");
        await review.getByPlaceholder("New branch name").fill("Review");
        await review.getByText("Create from current").click();
        await review.locator("[data-action=wysiwyg]").first().click();
        const editor = page.locator(".history__branch-editor");
        const editable = editor.locator('[contenteditable="true"]').first();
        await expect(editable).toContainText("Original");
        await editable.click();
        await page.keyboard.press("End");
        await page.keyboard.type(" revised");
        await editor.getByRole("button", {name: "Apply"}).click();
        await review.getByRole("button", {name: "Save proposals"}).click();
        await expect(review.locator("section[data-state=pending]")).toHaveCount(1);
        expect((await getBlockKramdown(scribli, id)).kramdown).not.toContain("revised");
        await review.locator("section[data-state=pending] input").check();
        await review.getByText("Accept selected (1)").click();
        await page.locator("#confirmDialogConfirmBtn").click();
        await expect(review.locator("section[data-state=applied]")).toHaveCount(1);
        const saved = (await getBlockKramdown(scribli, id)).kramdown;
        expect(saved).toContain("**Original** paragraph revised");
        expect(saved).toContain("Untouched paragraph");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Document branches edit a manuscript and preserve consecutive insertions", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible();
        await page.keyboard.press("Escape");
        const id = await createDoc(scribli, `Manuscript ${Date.now()}`, "## Chapter\n\n**Original** opening\n\nClosing words");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const context = {document: id, notebook};
        const {branch, blocks} = await api("/api/history/createBranch", {...context, name: "Long form"});
        await page.evaluate(root => window.openFileByURL(`scribli://blocks/${root}?focus=1`), id);
        await expect(visibleEditor(page)).toContainText("Closing words");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Document branches", {exact: true}).last().click();
        const review = page.locator(".history__branches");
        await review.getByText("Edit document", {exact: true}).click();
        const visual = page.locator(".history__branch-editor");
        const body = visual.locator(".protyle-wysiwyg");
        await expect(body).toContainText("Chapter");
        await body.getByText("Chapter", {exact: true}).first().click();
        await page.keyboard.press("End");
        await page.keyboard.type(" one");
        await body.getByText("Closing words", {exact: true}).first().click();
        await page.keyboard.press("End");
        for (const line of ["First addition", "Second addition"]) {
            await page.keyboard.press("Enter");
            await page.keyboard.type(line);
        }
        await visual.getByRole("button", {name: "Save proposals"}).click();
        await expect(visual).toHaveCount(0);
        const draft = await api("/api/history/getBranch", {...context, branch});
        expect(draft.blocks.filter(row => row.state === "pending")).toHaveLength(3);
        expect(draft.blocks[3].after).toBe(blocks[2].id);
        expect(draft.blocks[4].after).toBe(draft.blocks[3].id);
        expect((await getBlockKramdown(scribli, id)).kramdown).not.toContain("addition");
        for (const box of await review.locator("section[data-state=pending] input").all()) await box.check();
        await review.getByText("Accept selected (3)").click();
        await page.locator("#confirmDialogConfirmBtn").click();
        await expect(review.locator("section[data-state=applied]")).toHaveCount(3);
        const saved = (await getBlockKramdown(scribli, id)).kramdown;
        expect(saved).toMatch(/## Chapter one[\s\S]*\*\*Original\*\* opening[\s\S]*Closing words[\s\S]*First addition[\s\S]*Second addition/);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Document branches move a paragraph into a quote without replacing either ID", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible();
        await page.keyboard.press("Escape");
        const id = await createDoc(scribli, `Nested ${Date.now()}`, "Move this\n\n> Inside quote\n\nLeave alone");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const context = {document: id, notebook};
        const {branch, blocks} = await api("/api/history/createBranch", {...context, name: "Nested"});
        const quote = blocks.find(row => row.kind === "NodeBlockquote:0");
        const child = blocks.find(row => row.parent === quote.id);
        await page.evaluate(root => window.openFileByURL(`scribli://blocks/${root}?focus=1`), id);
        await expect(visibleEditor(page)).toContainText("Leave alone");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Document branches", {exact: true}).last().click();
        const review = page.locator(".history__branches");
        const row = review.locator("section").first();
        await row.getByLabel("Edit", {exact: true}).selectOption("move");
        await row.getByLabel("Inside", {exact: true}).selectOption(quote.id);
        await row.getByLabel("Place after", {exact: true}).selectOption(child.id);
        await review.getByRole("button", {name: "Save proposals"}).click();
        await review.locator("section[data-state=pending] input").check();
        await review.getByText("Accept selected (1)").click();
        await page.locator("#confirmDialogConfirmBtn").click();
        await expect(review.locator("section[data-state=applied]")).toHaveCount(1);
        const updated = await api("/api/history/getBranch", {...context, branch});
        expect(updated.blocks.find(item => item.id === blocks[0].id)).toMatchObject({
            currentParent: quote.id, currentPrevious: child.id, current: "Move this", state: "applied",
        });
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Workspace kits remap linked schemas, formulas, actions and dashboards without copying rows", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const client = await branchClient(page, {notebook}, "knowledge");
        const host = await createDoc(scribli, "Kit register", "Private source");
        const make = async name => {
            const blockID = await newNodeID(scribli);
            const {id} = await database("create", {name, blockID});
            await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
            return id;
        };
        const a = await make("Roadmap");
        const b = await make("Delivery queue");
        const c = await make("New roadmap");
        const d = await make("New queue");
        const {itemID} = await database("item_add", {id: b, content: "Confidential design draft", detached: true});
        await openDoc(scribli, host, "Kit register");
        await visibleEditor(page).locator(`.av[data-av-id="${a}"] [data-type=av-more]`).click({force: true});
        await page.locator(".av__panel [data-type=database-catalog]").click();
        const explorer = page.locator(".database-catalog");
        const read = async id => (await database("describe", {id, includeItems: true})).database;
        const before = await read(b);
        const old = await read(a);
        const kit = {starter: "projects", databases: [a, b]};
        const preview = await client("preview_kit", {kit});
        expect(preview.kit.impact[1]).toMatchObject({records: 1, fields: 6, views: 3, actions: 1, widgets: 1});
        await database("item_add", {id: a, content: "Parallel edit", detached: true});
        await expect(client("apply_kit", {kit, revision: preview.revision, plan: preview.kit.plan})).rejects.toThrow(/preview changed/);
        expect((await read(b)).revision).toBe(before.revision);
        await explorer.getByText("Workspace kits", {exact: true}).click();
        await explorer.getByText("Projects and tasks", {exact: true}).click();
        await explorer.getByLabel("Destination: Projects").selectOption(a);
        await explorer.getByLabel("Destination: Tasks").selectOption(b);
        await explorer.getByText("Preview installation").click();
        await expect(explorer.getByText("Install kit", {exact: true})).toBeVisible();
        expect((await read(b)).revision).toBe(before.revision);
        await explorer.getByText("Install kit", {exact: true}).click();
        await expect(explorer.getByText("Install kit", {exact: true})).toHaveCount(0);
        const projects = await read(a);
        const tasks = await read(b);
        const field = (db, name) => db.fields.find(f => f.name === name);
        expect(projects.currentView).toBe(old.currentView);
        expect(tasks.items.map(row => row.id)).toEqual([itemID]);
        expect(tasks.currentView).toBe(before.currentView);
        expect(field(tasks, "Project").relation).toMatchObject({avID: a, backKeyID: field(projects, "Work items").id});
        const hours = field(tasks, "Hours").id;
        expect(field(tasks, "Work days").scribliFormula).toContain(hours);
        await database("item_update", {id: b, itemID, keyID: hours, value: JSON.stringify({type: "number", number: {content: 16, isNotEmpty: true}})});
        const dashboard = await api("/api/knowledge/call", {notebook, action: "dashboard"});
        expect(dashboard.widgets[0].report.total.sum).toBe(2);
        expect((await database("project", {id: b})).project.workload[0].hours).toBe(16);
        expect((await database("record", {id: b, itemID})).record.buttons[0].name).toBe("Complete task");
        const exported = await client("export_kit", {kit: {databases: [a, b]}});
        expect(exported.kit.definition).not.toContain("Confidential design draft");
        expect(exported.kit.definition).not.toContain(itemID);
        const definition = JSON.parse(exported.kit.definition);
        definition.databases[1].actions.push({name: "Timed update", trigger: "schedule", start: "2025-01-01T00:00:00Z", disabled: false, field: hours, value: 4});
        const portable = {databases: [c, d], definition: JSON.stringify(definition)};
        const call = (action, args = {}) => api("/api/knowledge/call", {action, notebook, kit: portable, ...args});
        const reviewed = await call("preview_kit");
        await call("apply_kit", {revision: reviewed.revision, plan: reviewed.kit.plan});
        const clone = await read(d);
        expect(clone.records).toBe(0);
        expect(field(clone, "Project").relation.avID).toBe(c);
        const cloneProjects = await read(c);
        expect(field(cloneProjects, "Planned hours").rollup).toMatchObject({relationKeyID: field(cloneProjects, "Work items").id, keyID: field(clone, "Hours").id});
        const copied = JSON.parse((await client("export_kit", {kit: {databases: [c, d]}})).kit.definition);
        expect(copied.databases[1].views.find(view => view.name === "Delivery").colors[0].filter.column).toBe(field(clone, "Completed").id);
        expect(field(clone, "Hours").id).not.toBe(hours);
        expect(field(clone, "Work days").scribliFormula).toContain(field(clone, "Hours").id);
        expect(clone.actions[0].field).toBe(field(clone, "Completed").id);
        expect(clone.actions.find(a => a.trigger === "schedule")).toMatchObject({disabled: true, field: field(clone, "Hours").id});
        expect((await client("dashboard")).workspace.widgets[1].object).toBe(`database:${d}`);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Workspace kits remap timestamp calendars without copying source records", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const client = await branchClient(page, {notebook}, "knowledge");
        const install = async (newDocument, definition) => {
            const kit = {newDocument, definition};
            const preview = await api("/api/knowledge/call", {notebook, action: "preview_kit", kit});
            const result = await api("/api/knowledge/call", {notebook, action: "apply_kit", kit, revision: preview.revision, plan: preview.kit.plan});
            return {id: result.kit.impact[0].database, doc: result.kit.document};
        };
        const cutoff = new Date(2020, 0, 1).getTime();
        const fields = ["created", "updated"].map(type => ({id: type, type, name: `Record ${type}`, [type]: {includeTime: type === "updated"}}));
        const views = fields.map(({type}) => ({name: `By ${type}`, type: "calendar", date: type,
            filters: [{column: type, operator: ">=", value: {type, [type]: {content: cutoff, isNotEmpty: true}}}]}));
        views.push({name: "Activity", type: "feed", projection: {kind: "feed", date: "updated"}});
        const definition = {version: 1, name: "Journal", databases: [{id: "log", name: "Log", fields, views}]};
        const invalid = JSON.parse(JSON.stringify(definition));
        invalid.databases[0].fields[0].formula = "1";
        await expect(client("preview_kit", {kit: {newDocument: "Invalid", definition: JSON.stringify(invalid)}})).rejects.toThrow(/timestamp fields/);
        const source = await install("Source calendar", JSON.stringify(definition));
        const {itemID} = await database("item_add", {id: source.id, content: "Source only", detached: true});
        const read = async id => (await database("describe", {id})).database;
        const before = await read(source.id);
        const exported = (await client("export_kit", {kit: {databases: [source.id]}})).kit.definition;
        expect(exported).not.toContain(itemID);
        expect(exported).not.toContain("Source only");
        const portable = JSON.parse(exported);
        portable.databases[0].name = "New log";
        const {id, doc} = await install("New calendar", JSON.stringify(portable));
        const copy = await read(id);
        expect(copy.records).toBe(0);
        const row = await database("item_add", {id, content: "Destination only", detached: true});
        expect(copy.views.find(v => v.name === "Activity")).toMatchObject({layout: "feed", projection: {kind: "feed", date: copy.fields.find(f => f.type === "updated").id}});
        for (const {type} of fields) {
            const field = copy.fields.find(f => f.type === type);
            expect(field.id).not.toBe(before.fields.find(f => f.type === type).id);
            expect(field[type].includeTime).toBe(type === "updated");
            const view = copy.views.find(v => v.name === `By ${type}`);
            expect(view).toMatchObject({dateKey: field.id, effectiveDateKey: field.id});
            expect(view.filters[0]).toMatchObject({column: field.id, value: {[type]: {content: cutoff}}});
            const rendered = await database("render", {id, viewID: view.id});
            expect(rendered.rows.map(r => r.id)).toEqual([row.itemID]);
        }
        expect((await read(source.id)).revision).toBe(before.revision);
        await openDoc(scribli, doc, "New calendar");
        const calendar = visibleEditor(page).locator(`.av[data-av-id="${id}"] .av__calendar`);
        await expect(calendar.locator(".av__calendar-grid")).toContainText("Destination only");
        await expect(calendar.locator("[data-calendar-action=schedule]")).toHaveCount(0);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Workspace kits create linked databases in a new document and preserve encrypted copies", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api, workspace} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const host = await api("/api/filetree/createDocWithMd", {notebook, path: "/Kit host", markdown: "Unchanged source"});
        await openDoc(scribli, host, "Kit host");
        const original = path.join(workspace, "data", notebook, `${host}.sy`);
        const before = fs.readFileSync(original);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Database explorer", {exact: true}).last().click();
        const explorer = page.locator(".database-catalog");
        await explorer.getByText("Workspace kits", {exact: true}).click();
        await explorer.getByText("Projects and tasks", {exact: true}).click();
        await explorer.getByLabel("Create new databases in one document").check();
        await explorer.getByLabel("New kit document title").fill("Research & delivery");
        await explorer.getByText("Preview installation").click();
        await expect(explorer.locator("main")).toContainText("Tasks -> Research & delivery");
        await explorer.getByLabel("Create under the current document").check();
        await expect(explorer.getByText("Install kit", {exact: true})).toHaveCount(0);
        await explorer.getByText("Preview installation").click();
        await expect(explorer.locator("main")).toContainText("Tasks -> /Kit host/Research & delivery");
        const installed = page.waitForResponse(r => r.url().endsWith("/api/knowledge/desktop") && r.request().postDataJSON().action === "apply_kit");
        await explorer.getByText("Install kit", {exact: true}).click();
        const response = await (await installed).json();
        expect(response.code, response.msg).toBe(0);
        const {document, impact} = response.data.kit;
        expect(response.data.kit.parentID).toBe(host);
        expect(fs.existsSync(path.join(workspace, "data", notebook, host, `${document}.sy`))).toBe(true);
        expect(fs.existsSync(path.join(workspace, "data", notebook, `${document}.sy`))).toBe(false);
        await expect(visibleEditor(page).locator(".av")).toHaveCount(2);
        const db = await branchClient(page, {notebook}, "database");
        const [projects, tasks] = await Promise.all(impact.map(async d => (await db("describe", {id: d.database})).database));
        expect(projects.anchors[0].document).toBe(document);
        expect(tasks.anchors[0].document).toBe(document);
        expect(projects.fields.find(f => f.name === "Work items").relation.avID).toBe(tasks.id);
        expect(tasks.fields.find(f => f.name === "Project").relation.avID).toBe(projects.id);
        const project = await db("item_add", {id: projects.id, content: "Linked project", detached: true});
        const task = await db("item_add", {id: tasks.id, content: "Draft", detached: true});
        const set = (name, value) => db("item_update", {id: tasks.id, itemID: task.itemID,
            keyID: tasks.fields.find(f => f.name === name).id, value: JSON.stringify(value)});
        await set("Project", {type: "relation", relation: {blockIDs: [project.itemID]}});
        await set("Hours", {type: "number", number: {content: 16, isNotEmpty: true}});
        const current = (await db("describe", {id: tasks.id})).database;
        const batch = {revision: current.revision, transfer: {mode: "export", format: "csv", includeRelations: true, includeFormulas: true}};
        const snapshot = (await db("preview_cells", {id: tasks.id, batch})).batch.transfer;
        expect(snapshot.data).toContain(`record:${projects.id}:${project.itemID}`);
        expect(snapshot.data).not.toContain("Linked project");
        expect(snapshot.data).toContain(",16,2,");
        const http = await api("/api/knowledge/call", {notebook, action: "preview_cells", object: `database:${tasks.id}`, batch});
        expect(http.batch.transfer).toEqual(snapshot);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Database explorer", {exact: true}).last().click();
        await explorer.locator(`[data-database="database:${tasks.id}"]`).click();
        await explorer.getByText("CSV and TSV", {exact: true}).click();
        await explorer.getByLabel("Export formula results and errors (read-only)").check();
        await explorer.getByLabel("Export linked record IDs (read-only)").check();
        // Capture the downloadable bytes without invoking the OS save dialog.
        await page.evaluate(() => {
            const click = HTMLAnchorElement.prototype.click;
            HTMLAnchorElement.prototype.click = function () {
                if (!this.download.endsWith(".csv")) return click.call(this);
                HTMLAnchorElement.prototype.click = click;
                window.exportedCSV = fetch(this.href).then(response => response.text());
            };
        });
        await explorer.getByRole("button", {name: "Export", exact: true}).click();
        await expect(explorer.locator("[role=status]")).toContainText("1");
        expect(await page.evaluate(() => window.exportedCSV)).toBe(snapshot.data);
        await explorer.getByLabel("Delimited data with headers").fill(snapshot.data);
        await explorer.getByText("Map columns", {exact: true}).click();
        await expect(explorer.locator("table select:disabled")).toHaveCount(3);
        await page.keyboard.press("Escape");
        expect((await db("describe", {id: tasks.id})).database.revision).toBe(current.revision);
        expect(fs.readFileSync(original)).toEqual(before);
        const password = randomBytes(32).toString("hex");
        await api("/api/notebook/enableEncryptedNotebooks", {password});
        const box = (await api("/api/notebook/createEncryptedNotebook", {name: "Private kits", password})).notebook.id;
        const knowledge = await branchClient(page, {notebook: box}, "knowledge");
        const privateHost = await api("/api/filetree/createDocWithMd", {notebook: box, path: "/Library", markdown: "Keep this note"});
        const imported = {newDocument: "Private imports", import: {format: "tsv", noHeader: true, generateTitles: true, data: "private-values\t\n\t09"}};
        const approval = await knowledge("preview_kit", {kit: imported});
        const seeded = await knowledge("apply_kit", {kit: imported, revision: approval.revision, plan: approval.kit.plan});
        const privateID = seeded.kit.impact[0].database;
        expect(fs.readFileSync(path.join(workspace, "data", box, "storage", "av", `${privateID}.json`)).includes("private-values")).toBe(false);
        expect(fs.existsSync(path.join(workspace, "data", "storage", "av", `${privateID}.json`))).toBe(false);
        const kit = {newDocument: "Private reading", starter: "reading", parentID: privateHost};
        await expect(knowledge("preview_kit", {kit: {...kit, parentID: host}})).rejects.toThrow();
        const initial = await knowledge("preview_kit", {kit});
        expect(initial.kit.parentPath).toBe("/Library");
        await api("/api/filetree/renameDocByID", {id: privateHost, title: "Private library"});
        await expect(knowledge("apply_kit", {kit, revision: initial.revision, plan: initial.kit.plan})).rejects.toThrow(/preview changed/);
        const preview = await knowledge("preview_kit", {kit});
        expect(preview.kit.parentPath).toBe("/Private library");
        expect(preview.kit.impact[0]).toMatchObject({create: true, records: 0});
        const args = {kit, revision: preview.revision, plan: preview.kit.plan};
        await expect(knowledge("apply_kit", {...args, kit: {...kit, newDocument: "Different"}})).rejects.toThrow(/preview changed/);
        await expect(knowledge("apply_kit", {...args, kit: {...kit, parentID: ""}})).rejects.toThrow(/preview changed/);
        const result = (await knowledge("apply_kit", args)).kit;
        expect(fs.readFileSync(path.join(workspace, "data", box, privateHost, `${result.document}.sy`)).includes("Private reading")).toBe(false);
        await expect(knowledge("apply_kit", args)).rejects.toThrow(/preview changed/);
        const id = result.impact[0].database;
        const file = path.join(workspace, "data", box, "storage", "av", `${id}.json`);
        expect(fs.readFileSync(file).includes("Reading list")).toBe(false);
        expect(fs.existsSync(path.join(workspace, "data", "storage", "av", `${id}.json`))).toBe(false);
        const read = () => api("/api/knowledge/call", {action: "describe_database", notebook: box, object: `database:${id}`});
        await api("/api/notebook/closeNotebook", {notebook: box});
        await expect(read()).rejects.toThrow();
        await expect(knowledge("describe_database", {object: `database:${privateID}`})).rejects.toThrow();
        await api("/api/notebook/unlockAndOpenNotebook", {notebook: box, password});
        await expect.poll(() => checkBlockExists(scribli, result.document)).toBeTruthy();
        const privateRows = await api("/api/av/renderAttributeView", {id: privateID});
        expect(privateRows.view.rows.map(r => r.cells[0].value.block.content)).toEqual(["Private imports 1", "Private imports 2"]);
        expect((await read()).database.anchors[0].document).toBe(result.document);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Record forms preserve hidden values and reject stale layouts across clients", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Review register", "Source paragraph");
        const blockID = await newNodeID(scribli);
        const {id} = await database("create", {name: "Review form", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const field = async (name, type) => (await database("key_add", {id, name, type})).keyID;
        const toggle = await field("Estimate enabled", "checkbox");
        const points = await field("Estimate points", "number");
        const notes = await field("Review notes", "text");
        const related = await field("Related", "relation");
        const back = await newNodeID(scribli);
        await api("/api/transactions", {reqId: Date.now(), transactions: [{doOperations: [{
            action: "updateAttrViewColRelation", avID: id, keyID: related, id, backRelationKeyID: back, isTwoWay: true, format: "Related", name: "Origin"
        }]}]});
        const describe = () => database("describe", {id});
        await expect.poll(async () => (await describe()).database.fields.some(f => f.id === back)).toBe(true);
        const {itemID} = await database("item_add", {id, content: "Research", detached: true});
        const peer = await database("item_add", {id, content: "Appendix", detached: true});
        await database("item_update", {id, itemID, keyID: related, value: JSON.stringify({type: "relation", relation: {blockIDs: [peer.itemID]}})});
        await openDoc(scribli, host, "Review register");
        await visibleEditor(page).locator(`.av[data-av-id="${id}"] [data-type=av-more]`).click({force: true});
        await page.locator(".av__panel [data-type=database-catalog]").click();
        const explorer = page.locator(".database-catalog");
        const file = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        const original = fs.readFileSync(file);
        await explorer.getByText("Customize record page", {exact: true}).click();
        const layout = explorer.locator(".record-layout");
        await layout.getByLabel("Open records in").selectOption("wide");
        await layout.getByLabel("Tab name").fill("Plan");
        await layout.getByLabel("Section name").fill("Intake");
        await layout.locator(`[data-placement="${points}"]`).getByLabel("Show when").selectOption(toggle);
        await layout.locator(`[data-placement="${points}"]`).getByLabel("Required").check();
        await layout.locator(`[data-placement="${notes}"]`).getByText("Remove", {exact: true}).click();
        await layout.getByText("Add section", {exact: true}).click();
        await layout.getByLabel("Tab name").last().fill("Editorial");
        await layout.getByLabel("Add field to section").last().selectOption(notes);
        await layout.getByText("Save record layout").click();
        await expect(layout).toHaveCount(0);
        const read = () => database("record", {id, itemID});
        const first = await read();
        expect(first.record.layout.mode).toBe("wide");
        expect(first.record.cells[points].visible).toBe(false);
        expect(first.record.links).toHaveLength(1);
        expect(fs.readFileSync(file)).toEqual(original);
        const call = (action, args = {}) => api("/api/knowledge/call", {action, notebook, object: `database:${id}`, itemID, ...args});
        const change = (keyID, value) => ({itemID, keyID, value});
        const preview = changes => database("preview_record", {id, itemID, revision: first.revision, batch: {revision: first.record.revision, changes}});
        await expect(preview([change(points, 1)])).rejects.toThrow(/visible/);
        await expect(preview([change(toggle, true)])).rejects.toThrow(/required/);
        await expect(preview([{...change(notes, "wrong record"), itemID: peer.itemID}])).rejects.toThrow(/this record/);
        await explorer.getByText("Records and sources", {exact: true}).click();
        await explorer.locator("tr").filter({hasText: "Research"}).getByText("Record page", {exact: true}).click();
        const form = page.locator(`[data-record="record:${id}:${itemID}"]`);
        await expect(form.getByLabel("Estimate points")).toBeHidden();
        await form.getByLabel("Estimate enabled").selectOption("true");
        await form.getByLabel("Estimate points").fill("0");
        await form.getByText("Editorial", {exact: true}).click();
        await form.getByLabel("Review notes").fill("Approved");
        await form.getByText("Preview changes").click();
        await expect(form.getByText("Apply (3)")).toBeVisible();
        expect(fs.readFileSync(file)).toEqual(original);
        await form.getByText("Apply (3)").click();
        await expect.poll(async () => (await read()).record.cells[points].value).toBe(0);
        const saved = await call("record");
        expect(saved.record.cells[notes].value).toBe("Approved");
        const batch = {revision: saved.record.revision, changes: [change(toggle, false)]};
        const draft = await call("preview_record", {revision: saved.revision, batch});
        const updated = await database("save_record_layout", {id, revision: saved.revision, databaseRevision: saved.record.revision,
            recordLayout: {...saved.record.layout, mode: "inline"}});
        await expect(database("apply_record", {id, itemID, revision: saved.revision, batch: {...batch, plan: draft.batch.plan}})).rejects.toThrow(/changed/);
        await expect(database("apply_cells", {id, batch: {...batch, plan: draft.batch.plan}})).rejects.toThrow(/preview/);
        const fresh = await database("preview_record", {id, itemID, revision: updated.revision, batch});
        await call("apply_record", {revision: updated.revision, batch: {...batch, plan: fresh.batch.plan}});
        expect((await read()).record.cells[points]).toMatchObject({visible: false, value: 0});
        const knowledge = await branchClient(page, {notebook}, "knowledge");
        const defined = await knowledge("define", {revision: updated.revision, field: {name: "Review status", type: "text"}});
        const fieldID = defined.fields.find(f => f.name === "Review status").id;
        const collection = await knowledge("collection", {revision: defined.revision, collection: {name: "Review queue",
            query: {kind: "record", databaseID: id, search: "Research"}}});
        const configured = await knowledge("rule", {revision: collection.revision, rule: {name: "Approve research", collectionID: collection.collections[0].id,
            trigger: "button", field: fieldID, value: "Approved"}});
        const ruleID = configured.rules[0].id;
        const object = `record:${id}:${itemID}`;
        const other = `record:${id}:${peer.itemID}`;
        await expect(knowledge("preview_run", {object: other, ruleID})).rejects.toThrow(/conditions/);
        expect((await read()).record.buttons[0].id).toBe(ruleID);
        await form.getByText(/: Appendix$/).click();
        await expect(page.locator(`[data-record="record:${id}:${peer.itemID}"] h2`)).toHaveText("Appendix");
        await page.keyboard.press("Escape");
        await expect(page.locator(`[data-record="record:${id}:${peer.itemID}"]`)).toHaveCount(0);
        await form.getByText("Refresh", {exact: true}).click();
        await expect(explorer.locator(".record-page h2")).toHaveText("Research");
        await expect(explorer.getByLabel("Estimate points")).toBeHidden();
        const beforeButton = fs.readFileSync(file);
        await form.getByText("Approve research", {exact: true}).click();
        await expect(form.locator("[role=status]")).toContainText("Review status");
        expect((await knowledge("get", {object})).objects[0].properties[fieldID]).toBeUndefined();
        await form.getByText("Run (1)", {exact: true}).click();
        await expect.poll(async () => (await knowledge("get", {object})).objects[0].properties[fieldID]).toBe("Approved");
        expect((await knowledge("get", {object: other})).objects[0].properties[fieldID]).toBeUndefined();
        expect((await api("/api/knowledge/call", {notebook, action: "runs", ruleID})).runs[0].trigger).toBe("button");
        expect(fs.readFileSync(file)).toEqual(beforeButton);
        const state = await describe();
        const databaseAction = {name: "Enable costing", trigger: "button", field: toggle, value: true,
            filters: [{field: points, op: "eq", value: 0}]};
        const native = await database("save_database_action", {id, revision: state.revision, databaseRevision: state.database.revision, databaseAction});
        const actionID = native.databaseAction.id;
        await expect(database("preview_cells", {id, batch: {revision: state.database.revision, actionID, itemID: peer.itemID}})).rejects.toThrow(/conditions/);
        await form.getByText("Refresh", {exact: true}).click();
        await form.getByText("Enable costing", {exact: true}).click();
        await expect(form.locator("[role=status]")).toContainText("Estimate enabled");
        expect(fs.readFileSync(file)).toEqual(beforeButton);
        await form.getByText("Run (1)", {exact: true}).click();
        await expect(form.getByLabel("Estimate points")).toHaveValue("0");
        const applied = (await describe()).database;
        expect(applied.executions[0]).toMatchObject({actionID, trigger: "button", source: "local-ui", count: 1});
        const undo = {revision: applied.revision, undo: true};
        const undoPreview = await database("preview_cells", {id, batch: undo});
        await database("apply_cells", {id, batch: {...undo, plan: undoPreview.batch.plan}});
        expect((await read()).record.cells[toggle].value).toBe(false);
        expect((await describe()).database.executions[1].undoOf).toBe(applied.executions[0].id);
        await explorer.getByText("Cancel", {exact: true}).click();
        await explorer.getByText("Database actions", {exact: true}).click();
        await explorer.getByPlaceholder("Rule name").fill("Mark unestimated");
        await explorer.getByLabel("Set field", {exact: true}).selectOption(notes);
        await explorer.getByLabel("New explicit value").fill("Needs estimate");
        await explorer.getByText("Add condition", {exact: true}).click();
        await explorer.getByLabel("Condition field").selectOption(points);
        await explorer.getByLabel("Comparison", {exact: true}).selectOption("missing");
        await explorer.getByText("Save rule", {exact: true}).click();
        await explorer.getByText("Preview changes", {exact: true}).click();
        await expect(explorer.locator("main")).toContainText(peer.itemID);
        await explorer.getByText("Run (1)", {exact: true}).click();
        await expect.poll(async () => (await database("record", {id, itemID: peer.itemID})).record.cells[notes].value).toBe("Needs estimate");
        expect((await read()).record.cells[notes].value).toBe("Approved");
        await explorer.getByText("Run history", {exact: true}).click();
        await expect(explorer.locator("details")).toContainText("manual (1)");
        await explorer.getByText("Cancel", {exact: true}).click();
        const latest = await read();
        await database("save_record_layout", {id, revision: latest.revision, databaseRevision: latest.record.revision,
            recordLayout: {...latest.record.layout, mode: "dialog"}});
        await explorer.getByText("Records and sources", {exact: true}).click();
        await explorer.locator("tr").filter({hasText: "Research"}).getByText("Record page", {exact: true}).click();
        await expect(form.locator("h2")).toHaveText("Research");
        await expect(explorer.locator(".record-page")).toHaveCount(0);
        await expect(form.getByText(/: Appendix$/)).toBeVisible();
        await expect(form.getByLabel("Estimate points")).toBeHidden();
        await form.getByText("Editorial", {exact: true}).click();
        await expect(form.getByLabel("Review notes")).toHaveValue("Approved");
        expect((await call("record")).record.layout.mode).toBe("dialog");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Native schedules require reviewed activation and run once on the notebook clock", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    test.setTimeout(110000);
    const scribli = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Clock QA", "Source paragraph");
        const blockID = await newNodeID(scribli);
        const {id} = await db("create", {name: "Clock", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID} = await db("key_add", {id, name: "Review", type: "text"});
        const {itemID} = await db("item_add", {id, content: "First", detached: true});
        const describe = () => db("describe", {id});
        await openDoc(scribli, host, "Clock QA");
        await visibleEditor(page).locator(`.av[data-av-id="${id}"] [data-type=av-more]`).click({force: true});
        await page.locator(".av__panel [data-type=database-catalog]").click();
        const explorer = page.locator(".database-catalog");
        await explorer.getByText("Database actions", {exact: true}).click();
        await explorer.getByPlaceholder("Rule name").fill("Scheduled review");
        await explorer.getByLabel("Trigger", {exact: true}).selectOption("schedule");
        await explorer.getByLabel("First run (local time)").fill("2025-03-01T12:00");
        await explorer.getByLabel("Set field", {exact: true}).selectOption(keyID);
        await explorer.getByLabel("New explicit value").fill("Review now");
        await explorer.getByText("Save paused schedule", {exact: true}).click();
        await explorer.getByText("Preview schedule", {exact: true}).click();
        await expect(explorer.locator("main")).toContainText(itemID);
        const {database, revision} = await describe();
        const action = database.actions[0];
        expect(action).toMatchObject({disabled: true, trigger: "schedule"});
        const batch = {revision: database.revision, actionID: action.id};
        const {plan} = (await db("preview_cells", {id, batch})).batch;
        const activate = {id, databaseRevision: database.revision, revision, databaseAction: {...action, disabled: false}};
        await expect(db("save_database_action", activate)).rejects.toThrow(/preview/);
        await expect(db("apply_cells", {id, batch: {...batch, plan}})).rejects.toThrow(/clock/);
        await expect(api("/api/knowledge/call", {...activate, notebook, object: `database:${id}`, action: "save_database_action", plan})).rejects.toThrow(/preview/);
        await db("item_add", {id, content: "Second", detached: true});
        await expect(db("save_database_action", {...activate, plan})).rejects.toThrow(/changed/);
        await explorer.getByText("Activate schedule", {exact: true}).click();
        await expect(explorer.getByRole("status")).toContainText("changed");
        const current = await describe();
        batch.revision = current.database.revision;
        const fresh = (await db("preview_cells", {id, batch})).batch;
        expect(fresh.changes).toHaveLength(2);
        await db("save_database_action", {...activate, databaseRevision: batch.revision, plan: fresh.plan});
        // Two identical effects in one clock tick: the second receipt must
        // not displace the first run's undo, regardless of action ID order.
        const twin = await db("save_database_action", {id, revision: (await describe()).revision, databaseRevision: batch.revision,
            databaseAction: {...action, id: "", name: "Review duplicate"}});
        const second = (await db("preview_cells", {id, batch: {...batch, actionID: twin.databaseAction.id}})).batch;
        await db("save_database_action", {id, revision: twin.revision, databaseRevision: batch.revision,
            databaseAction: {...twin.databaseAction, disabled: false}, plan: second.plan});
        const call = (action, args) => api("/api/knowledge/call", {notebook, object: `database:${id}`, action, ...args});
        const paused = await call("save_database_action", {revision: (await describe()).revision, databaseRevision: batch.revision,
            databaseAction: {...action, id: "", name: "Revoked", value: "Should not run"}});
        const extra = paused.database.actions[0];
        const reviewed = await call("preview_cells", {batch: {revision: batch.revision, actionID: extra.id}});
        await call("save_database_action", {revision: paused.revision, databaseRevision: batch.revision,
            databaseAction: {...extra, disabled: false}, plan: reviewed.batch.plan});
        await page.keyboard.press("Escape");
        await expect(explorer).toHaveCount(0);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Properties and relationships", {exact: true}).last().click();
        const access = page.locator(".knowledge__access");
        await access.locator("summary").click();
        await access.getByLabel("HTTP").selectOption("read");
        const policy = page.waitForResponse(r => r.url().endsWith("/api/knowledge/desktop") && r.request().postDataJSON().action === "access");
        await access.getByText("Save access").click();
        expect((await (await policy).json()).code).toBe(0);
        await page.keyboard.press("Escape");
        await expect(access).toHaveCount(0);
        await expect.poll(async () => (await describe()).database.executions?.length, {timeout: 75000, intervals: [1000, 2000]}).toBe(2);
        const result = (await describe()).database;
        expect(result.executions.map(e => e.actionID).sort()).toEqual([action.id, twin.databaseAction.id].sort());
        expect(result.executions[0]).toMatchObject({trigger: "schedule", source: "mcp", count: 2, slot: new Date(action.start).toISOString().replace("000Z", "000000000Z")});
        expect(result.executions[1]).toMatchObject({trigger: "schedule", source: "mcp", count: 0});
        const undo = {revision: result.revision, undo: true};
        const proposed = (await db("preview_cells", {id, batch: undo})).batch;
        expect(proposed.changes).toHaveLength(2);
        expect((await call("preview_cells", {batch: undo})).batch.changes).toEqual(proposed.changes);
        expect((await db("record", {id, itemID})).record.cells[keyID].value).toBe("Review now");
        await openDoc(scribli, host, "Clock QA");
        await expect(visibleEditor(page).locator(`.av[data-av-id="${id}"]`)).toContainText("Review now");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Database explorer", {exact: true}).last().click();
        await explorer.locator(`[data-database="database:${id}"]`).click();
        await explorer.getByText("Database actions", {exact: true}).click();
        await explorer.getByLabel("Database actions", {exact: true}).selectOption(action.id);
        await expect(explorer.getByText("Pause and save schedule", {exact: true})).toBeVisible();
        await explorer.getByText("Run history", {exact: true}).click();
        await expect(explorer.locator("details")).toContainText("Scheduled for");
        await explorer.getByText("Pause and save schedule", {exact: true}).click();
        await explorer.getByText("Preview schedule", {exact: true}).click();
        await explorer.getByText("Activate schedule", {exact: true}).click();
        await expect(explorer.getByText("Pause and save schedule", {exact: true})).toBeVisible();
        expect((await describe()).database.executions).toHaveLength(2);
        await explorer.locator(`[data-database="database:${id}"]`).click();
        await explorer.getByText("Bulk edit", {exact: true}).click();
        await explorer.getByText("Preview last batch undo", {exact: true}).click();
        await explorer.getByText("Undo (2)", {exact: true}).click();
        await expect.poll(async () => (await describe()).database.executions[2]?.undoOf).toBe(result.executions[0].id);
        await expect(db("apply_cells", {id, batch: {...undo, plan: proposed.plan}})).rejects.toThrow(/changed/);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Project timeline reviews cascades, preserves task IDs and compares captured schedules", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Project register", "Release plan");
        const blockID = await newNodeID(scribli);
        const {id} = await database("create", {name: "Schedule", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const field = async (name, type) => (await database("key_add", {id, name, type})).keyID;
        const schedule = await field("Dates", "date");
        const repeat = await field("Cadence", "text");
        const hours = await field("Estimate", "number");
        const owner = await field("Team", "text");
        const milestone = await field("Gate", "checkbox");
        const completed = await field("Done", "checkbox");
        const predecessors = await field("Waits for", "relation");
        const back = await newNodeID(scribli);
        await api("/api/transactions", {reqId: Date.now(), transactions: [{doOperations: [{
            action: "updateAttrViewColRelation", avID: id, keyID: predecessors, id, backRelationKeyID: back, isTwoWay: true, format: "Waits for", name: "Next"
        }]}]});
        const describe = async () => (await database("describe", {id})).database;
        await expect.poll(async () => (await describe()).fields.some(f => f.id === back)).toBe(true);
        const ids = [];
        const changes = [];
        const day = n => new Date(2027, 2, n).getTime();
        for (const [i, content] of ["Draft", "Review", "Publish"].entries()) {
            const {itemID} = await database("item_add", {id, content, detached: true});
            ids.push(itemID);
            const date = {start: day(12 + i * 2), dateOnly: true};
            if (i === 2) changes.push({itemID, keyID: repeat, value: "weekly"});
            if (i !== 2) date.end = day(13 + i * 2);
            for (const [keyID, value] of [[schedule, date], [hours, 4 - i * 2], [owner, "Editorial"], [milestone, i === 2], [completed, false]]) {
                changes.push({itemID, keyID, value});
            }
        }
        const batch = {revision: (await describe()).revision, changes};
        const preview = await database("preview_cells", {id, batch});
        await database("apply_cells", {id, batch: {...batch, plan: preview.batch.plan}});
        const link = (i, j) => database("item_update", {id, itemID: ids[i], keyID: predecessors,
            value: JSON.stringify({type: "relation", relation: {blockIDs: [ids[j]]}})});
        await link(1, 0);
        await link(2, 1);
        await openDoc(scribli, host, "Project register");
        await visibleEditor(page).locator(`.av[data-av-id="${id}"] [data-type=av-more]`).click({force: true});
        await page.locator(".av__panel [data-type=database-catalog]").click();
        const explorer = page.locator(".database-catalog");
        const baseline = "2025-03-12-101112-update";
        const dir = path.join(scribli.workspace, "history", baseline, "storage", "av");
        fs.mkdirSync(dir, {recursive: true});
        const file = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        const before = fs.readFileSync(file);
        fs.writeFileSync(path.join(dir, `${id}.json`), before);
        const project = {schedule, hours, owner, milestone, completed, predecessors, baseline, repeat};
        const read = async extra => (await database("project", {id, project: {...project, ...extra}})).project;
        const initial = await read();
        const retained = (await database("save_checkpoint", {id, databaseRevision: initial.revision, checkpointName: "Editorial baseline"})).checkpoint;
        expect((await read({baseline: retained.id})).tasks.map(t => t.slip)).toEqual([0, 0, 0]);
        expect(initial.workload).toEqual([{owner: "Editorial", open: 3, hours: 6, unestimated: 0}]);
        expect(initial.tasks[2]).toMatchObject({milestone: true, blocked: true, slip: 0});
        const move = {revision: initial.revision, move: ids[0], days: 3, cascade: true};
        const proposed = await read(move);
        expect(proposed.tasks.map(t => t.slip)).toEqual([3, 3, 3]);
        expect(proposed.tasks[2].schedule.start).toBe("2027-03-19");
        await explorer.getByText("Project timeline", {exact: true}).click();
        await explorer.getByLabel("Predecessors").selectOption(predecessors);
        await explorer.getByLabel("Milestone").selectOption(milestone);
        await explorer.getByLabel("Baseline").selectOption(baseline);
        await expect(explorer.locator(".project-baseline")).toHaveCount(3);
        await explorer.getByText("Save project fields").click();
        await expect(explorer.getByText("Project fields saved")).toBeVisible();
        const saved = await database("project", {id});
        expect(saved.project.tasks[2].milestone).toBe(true);
        expect((await describe()).project).toMatchObject({schedule, predecessors, milestone, baseline});
        await database("save_project", {id, revision: saved.revision, project: {...project, revision: saved.project.revision}});
        await expect(database("save_project", {id, revision: saved.revision, project: {...project, revision: saved.project.revision}})).rejects.toThrow(/changed/);
        await explorer.getByText("Cancel", {exact: true}).click();
        await explorer.getByText("Project timeline", {exact: true}).click();
        await expect(explorer.getByLabel("Estimated hours")).toHaveValue(hours);
        await expect(explorer.getByLabel("Repeat field")).toHaveValue(repeat);
        await expect(explorer.locator(".project-baseline")).toHaveCount(3);
        await explorer.getByLabel("Reschedule task").selectOption(ids[0]);
        await explorer.getByLabel("Shift by days").fill("3");
        await explorer.getByLabel("Push overlapping successors").check();
        await explorer.getByText("Preview changes").click();
        await expect(explorer.locator(`[data-project-item="${ids[2]}"]`)).toContainText("2027-03-19");
        expect(fs.readFileSync(file)).toEqual(before);
        await explorer.getByText("Apply (3)").click();
        await expect.poll(async () => (await read()).tasks.map(t => t.slip)).toEqual([3, 3, 3]);
        expect((await read({baseline: retained.id})).tasks.map(t => t.slip)).toEqual([3, 3, 3]);
        await expect(read(move)).rejects.toThrow(/changed/);
        const current = (await api("/api/knowledge/call", {notebook, action: "database_project", object: `database:${id}`, project})).project;
        expect(current.tasks).toEqual(proposed.tasks);
        expect(current.tasks.map(t => t.itemID)).toEqual(ids);
        await database("item_update", {id, itemID: ids[2], keyID: completed, value: JSON.stringify({type: "checkbox", checkbox: {checked: true}})});
        await explorer.getByLabel("Repeat field").selectOption(repeat);
        await explorer.getByLabel("Completed", {exact: true}).selectOption(completed);
        await expect(explorer.locator(`[data-project-item="${ids[2]}"]`)).toContainText("2027-03-26");
        await explorer.getByLabel("Reschedule task").selectOption(ids[2]);
        await explorer.getByText("Preview next occurrence").click();
        await expect(explorer.locator("main")).toContainText("Reopen task");
        await explorer.getByText("Apply (1)").click();
        await expect.poll(async () => (await read()).tasks[2].schedule.start).toBe("2027-03-26");
        expect((await read()).tasks[2]).toMatchObject({itemID: ids[2], completed: false, next: "2027-04-02"});
        const afterSchedule = fs.readFileSync(file);
        const client = await branchClient(page, {notebook}, "knowledge");
        const record = `record:${id}:${ids[2]}`;
        await explorer.getByText("Time tracking", {exact: true}).click();
        await explorer.getByLabel("Track time for").selectOption(record);
        await explorer.getByLabel("Minutes", {exact: true}).fill("45");
        await explorer.getByText("Log time", {exact: true}).click();
        await expect(explorer.locator("details")).toContainText("0:45:00");
        const logged = await client("time_log");
        expect(logged.timeLog.totals[record]).toBe(2700000);
        await explorer.getByText("Start timer", {exact: true}).click();
        await expect(explorer.getByText("Stop timer", {exact: true})).toBeVisible();
        const running = await api("/api/knowledge/call", {action: "time_log", notebook});
        expect(running.timeLog.active.record).toBe(record);
        const timeChange = {operation: "stop", id: running.timeLog.active.id};
        await expect(client("time_change", {revision: logged.revision, timeChange})).rejects.toThrow(/changed/);
        await expect(client("time_change", {revision: running.revision, timeChange: {operation: "start", record}})).rejects.toThrow(/active timer/);
        const stopped = await client("time_change", {revision: running.revision, timeChange});
        expect(stopped.timeLog.entries).toHaveLength(2);
        expect(stopped.timeLog.totals[record]).toBeGreaterThan(2700000);
        const corrected = await api("/api/knowledge/call", {action: "time_change", notebook, revision: stopped.revision,
            timeChange: {operation: "void", id: logged.timeLog.entries[0].id}});
        expect(corrected.timeLog.totals[record]).toBe(stopped.timeLog.totals[record] - 2700000);
        expect((await client("time_log", {at: logged.revision})).timeLog.totals[record]).toBe(2700000);
        expect(fs.readFileSync(file)).toEqual(afterSchedule);
        await explorer.getByText("Cancel", {exact: true}).click();
        await explorer.getByText("Project timeline", {exact: true}).click();
        const reopened = (await database("project", {id})).project;
        const httpProject = (await api("/api/knowledge/call", {notebook, action: "database_project", object: `database:${id}`})).project;
        expect(httpProject.tasks).toEqual(reopened.tasks);
        expect(httpProject.workload).toEqual(initial.workload);
        expect(reopened.tasks[2]).toMatchObject({milestone: true, next: "2027-04-02", slip: 10});
        await expect(explorer.getByLabel("Baseline")).toHaveValue(baseline);
        await expect(explorer.locator("table tr").filter({hasText: "Editorial"}).last().locator("td")).toHaveText(["Editorial", "3", "6", "0"]);
        expect((await client("time_log")).timeLog.totals).toEqual(corrected.timeLog.totals);
        await page.keyboard.press("Escape");
        await expect(explorer).toHaveCount(0);
        const gantt = await database("view_add", {id, layout: "gantt"});
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        await block.locator(`.item[data-id="${gantt.viewID}"]`).click();
        const planner = block.locator(".av__project");
        await planner.locator("summary").first().click();
        await expect(planner.locator(".project-baseline")).toHaveCount(3);
        await planner.getByLabel("Checkpoint name").fill("Before reschedule");
        await planner.getByText("Capture baseline").click();
        await expect(planner.getByLabel("Baseline").locator("option:checked")).toContainText("Before reschedule");
        await planner.getByLabel("Reschedule task").selectOption(ids[0]);
        await planner.getByLabel("Shift by days").fill("1");
        await planner.getByLabel("Push overlapping successors").check();
        const snapshot = fs.readFileSync(file);
        await planner.getByText("Preview changes").click();
        await expect(planner.getByText("Apply (2)")).toBeVisible();
        expect(fs.readFileSync(file).equals(snapshot)).toBe(true);
        await planner.getByText("Apply (2)").click();
        await expect.poll(async () => (await read()).tasks.map(t => t.slip)).toEqual([4, 4, 10]);
        await link(0, 2);
        const cyclic = await read();
        expect(cyclic.tasks.every(t => t.cycle)).toBe(true);
        await expect(read({...move, revision: cyclic.revision})).rejects.toThrow(/cycle/);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Load more retries the same page without losing rows or expanding the other placement", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "More records", "Sample plots");
        const first = await newNodeID(app);
        const second = await newNodeID(app);
        const {id} = await db("create", {name: "Counts", blockID: first});
        for (const blockID of [first, second]) {
            await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        }
        for (let i = 0; i < 112; i++) await db("item_add", {id, content: `Sample ${i}`, detached: true});
        const viewID = (await db("view_add", {id, layout: "gallery", name: "Cards"})).viewID;
        await db("view_select", {id, blockID: second, viewID});
        await openDoc(app, host, "More records");
        const block = blockID => visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const rows = block(first).locator(".av__row[data-id]");
        const cards = block(second).locator(".av__gallery-item[data-id]");
        const more = blockID => block(blockID).locator('[data-type="av-load-more"]');
        await expect(more(first)).toBeVisible();
        await expect(more(second)).toBeVisible();
        const original = await rows.evaluateAll(items => items.map(item => item.dataset.id));
        const count = await cards.count();
        const requests = [];
        await page.route("**/api/av/renderAttributeView", async route => {
            const request = route.request().postDataJSON();
            if (request.id === id && request.blockID === first && request.pageSize > original.length) {
                requests.push(request.pageSize);
                if (requests.length === 1) {
                    await gate;
                    return route.fulfill({json: {code: -1, msg: "Page interrupted"}});
                }
            }
            await route.continue();
        });
        await more(first).press("Enter");
        await expect(more(first)).toHaveAttribute("aria-busy", "true");
        await db("item_add", {id, content: "New sample", detached: true});
        await expect(block(first)).toHaveAttribute("data-refresh-after-paging", "true");
        await more(first).press("Enter");
        release();
        await expect(block(first).getByRole("alert")).toContainText("Page interrupted");
        await expect(rows).toHaveCount(original.length);
        await expect(rows.first()).toContainText("New sample");
        expect(await rows.evaluateAll(items => items.slice(1).map(item => item.dataset.id))).toEqual(original.slice(0, -1));
        await more(first).press("Space");
        await expect(rows.nth(original.length)).toBeVisible();
        await expect(rows.nth(original.length).locator('[data-type="av-row-open"]')).toBeFocused();
        await expect(block(first).getByRole("alert")).toHaveCount(0);
        expect(requests).toEqual([original.length * 2, original.length * 2]);
        await expect(cards).toHaveCount(count);
        const expanded = await rows.count();
        await more(second).press("Enter");
        await expect(cards.nth(count)).toBeFocused();
        await expect(rows).toHaveCount(expanded);
        await more(second).press("Space");
        await expect(more(second)).toBeHidden();
        await expect(block(second).locator('.av__gallery-item[data-index="100"]')).toBeFocused();
        await expect(block(second).locator('.av__gallery-item[data-index="111"]')).toBeVisible();
    } finally {
        release();
        await app.close({preserveArtifacts: true});
    }
});

test("Virtual gallery restores keyboard access after scrolling past the first hundred records and back", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Gallery scroll", "Bird count");
        const blockID = await newNodeID(app);
        const {id} = await db("create", {name: "Transects", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {viewID} = await db("view_add", {id, layout: "gallery", name: "Transects"});
        const names = new Map();
        for (let i = 1; i <= 112; i++) {
            const content = `Plot ${i}`;
            const {itemID} = await db("item_add", {id, content, detached: true});
            names.set(itemID, content);
        }
        await db("view_select", {id, blockID, viewID});
        const {view} = await api("/api/av/renderAttributeView", {id, blockID, viewID, pageSize: 120});
        expect(view.cards).toHaveLength(112);
        await page.route("**/api/av/renderAttributeView", route => {
            const body = route.request().postDataJSON();
            return body.id === id ? route.continue({postData: JSON.stringify({...body, pageSize: 120})}) : route.continue();
        });
        await page.setViewportSize({width: 800, height: 560});
        await openDoc(app, host, "Gallery scroll");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const cards = block.locator(".av__gallery-item[data-id]");
        const card = i => block.locator(`.av__gallery-item[data-id="${view.cards[i].id}"]`);
        await expect(cards).toHaveCount(100);
        await card(0).focus();
        await page.keyboard.press("End");
        await expect(card(99)).toBeFocused();
        await expect(card(100)).toHaveAttribute("tabindex", "-1");
        await expect(card(0)).toHaveCount(0);
        await page.keyboard.press("ArrowDown");
        await expect(card(100)).toBeFocused();
        await expect(card(100)).toHaveAccessibleName(names.get(view.cards[100].id));
        await page.keyboard.press("Enter");
        await expect(page.locator(".b3-dialog--open .record-page h2")).toHaveText(names.get(view.cards[100].id));
        await page.keyboard.press("Escape");
        await expect(card(100)).toBeFocused();
        await block.evaluate(el => { el.closest(".protyle-content").scrollTop = 0; });
        await expect(card(0)).toHaveAttribute("tabindex", "0");
        await expect(card(100)).toHaveCount(0);
        await expect(block.locator('.av__gallery-item[tabindex="0"]')).toHaveCount(1);
        await card(0).press("ArrowDown");
        await expect(card(1)).toBeFocused();
        await block.locator('[data-type="av-search-icon"]').press("Enter");
        const search = block.locator('[data-type="av-search"]');
        await search.fill("Plot 112");
        await expect(cards).toHaveCount(1);
        await expect(cards.first()).toHaveAccessibleName("Plot 112");
        await search.press("Escape");
        await expect(cards).toHaveCount(100);
        await card(0).press("End");
        await expect(card(100)).toHaveAttribute("tabindex", "-1");
        await page.keyboard.press("ArrowDown");
        await expect(card(100)).toBeFocused();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Group settings validate decimal intervals, retry failures and follow ISO week and month changes", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Counting stations", "Review ranges");
        const blockID = await newNodeID(app);
        const {id} = await db("create", {name: "Depth", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const depth = (await db("key_add", {id, name: "Depth", type: "number"})).keyID;
        const date = (await db("key_add", {id, name: "Visit", type: "date"})).keyID;
        const a = (await db("item_add", {id, content: "Lake", detached: true})).itemID;
        const b = (await db("item_add", {id, content: "Pool", detached: true})).itemID;
        const apply = async changes => {
            const revision = (await db("describe", {id})).database.revision;
            const batch = changes ? {revision, changes} : {revision, undo: true};
            const {plan} = (await db("preview_cells", {id, batch})).batch;
            await db("apply_cells", {id, batch: {...batch, plan}});
        };
        const visit = (itemID, day) => ({itemID, keyID: date, value: {start: new Date(2021, 0, day, 12).getTime(), dateOnly: false}});
        await apply([{itemID: a, keyID: depth, value: -0.1}, {itemID: b, keyID: depth, value: 0}, visit(a, 1), visit(b, 4)]);
        await page.setViewportSize({width: 640, height: 560});
        await openDoc(app, host, "Counting stations");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const panel = page.locator(".av__panel");
        const control = type => panel.locator(`[data-type="${type}"]`);
        const titles = block.locator(".av__group-name");
        const endpoint = "**/api/av/setAttrViewGroup";
        const reject = () => page.route(endpoint, route => route.fulfill({json: {code: -1, msg: "Grouping rejected"}}), {times: 1});
        await block.locator("[data-type=av-more]").click();
        await control("goGroups").click();
        await control("setGroupMethod").and(panel.locator(`[data-id="${depth}"]`)).click();
        await control("getGroupsNumber").click();
        const start = panel.getByLabel("Range start");
        const end = panel.getByLabel("Range end");
        const step = panel.getByLabel("Group interval");
        let writes = 0;
        page.on("request", request => { if (request.url().endsWith("/api/av/setAttrViewGroup")) writes++; });
        await start.fill("-1");
        await end.fill("0");
        for (const value of ["0", "-1", "0.1oops", ""]) {
            await step.fill(value);
            await step.press("Enter");
            await expect(panel.getByRole("alert")).toContainText("positive interval");
            await expect(step).toBeFocused();
        }
        expect(writes).toBe(0);
        await step.fill("0.1");
        await reject();
        await step.press("Enter");
        await expect(panel.getByRole("alert")).toHaveText("Grouping rejected");
        await expect(end).toHaveValue("0");
        await expect(control("applyGroupRange")).toBeInViewport({ratio: 1});
        await expect(panel.getByRole("alert")).toBeInViewport({ratio: 1});
        await control("applyGroupRange").click({trial: true});
        await page.screenshot({path: path.join(app.artifactDir, "range-retry.png"), animations: "disabled"});
        await control("applyGroupRange").press("Enter");
        await expect(titles).toHaveText(["-0.1 - 0"]);
        await expect(block.locator(".av__group-counter")).toHaveText("2");
        await control("getGroupsNumber").click();
        await expect(end).toHaveValue("0");
        await step.fill("0.5");
        await panel.getByRole("button", {name: "Back", exact: true}).press("Enter");
        expect(writes).toBe(2);
        await apply([{itemID: a, keyID: depth, value: -0.7}]);
        await expect(titles).toHaveText(["-0.7 - -0.6", "-0.1 - 0"]);
        await apply();
        await expect(titles).toHaveText(["-0.1 - 0"]);
        await apply([{itemID: a, keyID: depth, value: -0.7}]);
        await expect(titles).toHaveCount(2);
        const sort = async order => {
            await control("goGroupsSort").click();
            await page.locator("#commonMenu").getByText(order, {exact: true}).click();
        };
        await reject();
        await sort("Descending");
        await expect(panel.getByRole("alert")).toHaveText("Grouping rejected");
        await expect(control("goGroupsSort")).toContainText("Ascending");
        await sort("Descending");
        await expect(titles).toHaveText(["-0.1 - 0", "-0.7 - -0.6"]);
        const hide = panel.getByLabel("Hide empty groups");
        await reject();
        await hide.click();
        await expect(panel.getByRole("alert")).toHaveText("Grouping rejected");
        await expect(hide).toBeChecked();
        await hide.click();
        await expect(panel.getByRole("alert")).toHaveCount(0);
        await expect(hide).not.toBeChecked();
        await expect(titles).toHaveCount(3);
        await hide.click();
        await expect(titles).toHaveCount(2);
        await control("goGroupsMethod").click();
        await control("setGroupMethod").and(panel.locator(`[data-id="${date}"]`)).click();
        const choose = async name => {
            await control("goGroupsDate").click();
            await page.locator("#commonMenu").getByText(name, {exact: true}).click();
        };
        await expect(control("goGroupsDate")).toContainText("Relative date");
        await reject();
        await choose("Week");
        await expect(panel.getByRole("alert")).toContainText("Grouping rejected");
        await expect(control("goGroupsDate")).toContainText("Relative date");
        await choose("Week");
        await expect(titles).toHaveText(["2020-W53", "2021-W01"]);
        await apply([visit(a, 5)]);
        await expect(titles).toHaveText(["2021-W01"]);
        await apply();
        await expect(titles).toHaveText(["2020-W53", "2021-W01"]);
        await choose("Month");
        await expect(titles).toHaveText(["2021-01"]);
        await choose("Year");
        await expect(titles).toHaveText(["2021"]);
        await choose("Day");
        await expect(titles).toHaveText(["2021-01-01", "2021-01-04"]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Filtered group controls match the saved query and reject concurrent same-field changes", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Filtered visits", "Sampling sites");
        const blockID = await newNodeID(app);
        const {id, viewID} = await db("create", {name: "Visit counts", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const zone = (await db("key_add", {id, name: "Zone", type: "text"})).keyID;
        const count = (await db("key_add", {id, name: "Count", type: "number"})).keyID;
        for (const [name, n] of [["East", 0], ["West", 1], ["South", 2]]) {
            const {itemID} = await db("item_add", {id, content: `${name} lake`, detached: true});
            for (const [keyID, cell] of [[zone, {type: "text", text: {content: name}}], [count, {type: "number", number: {content: n, isNotEmpty: true}}]]) {
                await db("item_update", {id, itemID, keyID, value: JSON.stringify(cell)});
            }
        }
        const group = {field: zone, order: 0, method: 0, hideEmpty: true};
        const set = order => api("/api/av/setAttrViewGroup", {avID: id, blockID, group: {...group, order}});
        await set(0);
        const describe = async () => (await db("describe", {id})).database;
        const filter = async filters => {
            const batch = {revision: (await describe()).revision, schema: {action: "view_query", viewID, filters}};
            const {plan} = (await db("preview_cells", {id, batch})).batch;
            await db("apply_cells", {id, batch: {...batch, plan}});
        };
        await filter([{column: count, operator: ">", value: {type: "number", number: {content: 0, isNotEmpty: true}}}]);
        await openDoc(app, host, "Filtered visits");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const titles = block.locator(".av__group-name");
        const panel = page.locator(".av__panel");
        const button = name => panel.getByRole("button", {name, exact: true});
        const open = async () => {
            await block.locator("[data-type=av-more]").click();
            await panel.locator('[data-type="goGroups"]').click();
        };
        const close = async () => {
            await page.keyboard.press("Escape");
            await expect(panel).toHaveCount(0);
        };
        await expect(titles).toHaveText(["South", "West"]);
        await open();
        await expect(button("East")).toHaveAttribute("aria-pressed", "false");
        await expect(button("West")).toHaveAttribute("aria-pressed", "true");
        await set(1);
        await expect(titles).toHaveText(["West", "South"]);
        const revision = (await describe()).revision;
        await panel.getByLabel("Hide empty groups").click();
        await expect(panel.getByRole("alert")).toContainText("reload before saving");
        await expect(panel.getByLabel("Hide empty groups")).toBeChecked();
        expect((await describe()).revision).toBe(revision);
        await page.route("**/api/av/renderAttributeView", route => route.fulfill({json: {code: -1, msg: "Read interrupted"}}), {times: 1});
        await button("Refresh").press("Enter");
        await expect(panel.getByRole("alert")).toContainText("Read interrupted");
        await expect(button("Refresh")).toBeFocused();
        await button("Refresh").press("Space");
        await expect(panel.locator('[data-type="goGroupsSort"]')).toContainText("Descending");
        await expect(panel.locator('[data-type="goGroupsMethod"]')).toBeFocused();
        expect((await describe()).revision).toBe(revision);
        await set(0);
        await expect(titles).toHaveText(["South", "West"]);
        const changed = (await describe()).revision;
        await button("Hide all").press("Enter");
        await expect(panel.getByRole("alert")).toContainText("not saved");
        expect((await describe()).revision).toBe(changed);
        await button("Refresh").click();
        await expect(panel.locator('[data-type="goGroupsSort"]')).toContainText("Ascending");
        await expect(button("East")).toHaveAttribute("aria-pressed", "false");
        await button("South").press("Enter");
        await expect(titles).toHaveText(["West"]);
        await close();
        await filter([]);
        await expect(titles).toHaveText(["East", "West"]);
        await open();
        await expect(button("East")).toHaveAttribute("aria-pressed", "true");
        await expect(button("South")).toHaveAttribute("aria-pressed", "false");
        await close();
        await block.locator('[data-type="av-search-icon"]').press("Enter");
        const search = block.getByRole("searchbox", {name: "Search"});
        await search.fill("West lake");
        await expect(titles).toHaveText(["West"]);
        await open();
        await expect(button("East")).toHaveAttribute("aria-pressed", "false");
        expect((await set(1)).view.group.order).toBe(1);
        await panel.getByLabel("Hide empty groups").click();
        await button("Refresh").press("Enter");
        await expect(panel.locator('[data-type="goGroupsSort"]')).toContainText("Descending");
        await expect(button("East")).toHaveAttribute("aria-pressed", "false");
        await expect(button("West")).toHaveAttribute("aria-pressed", "true");
        await close();
        await expect(search).toHaveText("West lake");
        await search.press("Escape");
        await expect(titles).toHaveText(["West", "East"]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Group visibility and removal preserve mixed settings across rejection, Undo, Redo and reopening", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Visibility", "Group sample");
        const blockID = await newNodeID(app);
        const {id, viewID} = await db("create", {name: "Visits", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID} = await db("key_add", {id, name: "Zone", type: "text"});
        for (const zone of ["East", "North", "West"]) {
            const {itemID} = await db("item_add", {id, content: `${zone} lake`, detached: true});
            await db("item_update", {id, itemID, keyID, value: JSON.stringify({type: "text", text: {content: zone}})});
        }
        await api("/api/av/setAttrViewGroup", {avID: id, blockID, group: {field: keyID, method: 0, hideEmpty: true}});
        const state = async () => {
            const saved = (await api("/api/av/getAttributeView", {id})).av.views.find(view => view.id === viewID);
            return saved.groups?.map(g => [g.id, g.groupHidden, g.groupFolded, g.groupSort]).sort() || [];
        };
        await page.setViewportSize({width: 640, height: 560});
        await openDoc(app, host, "Visibility");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const titles = block.locator(".av__group-name");
        const panel = page.locator(".av__panel");
        const button = name => panel.getByRole("button", {name, exact: true});
        const open = async () => {
            await block.locator("[data-type=av-more]").click();
            await panel.locator('[data-type="goGroups"]').click();
        };
        const close = async () => {
            await page.keyboard.press("Escape");
            await expect(panel).toHaveCount(0);
        };
        const reject = async (name, key = "Enter") => {
            const before = await state();
            await page.route("**/api/transactions", route => route.fulfill({json: {code: -1, msg: "Visibility rejected"}}), {times: 1});
            await button(name).press(key);
            await expect(panel.getByRole("alert")).toContainText("Group change not saved");
            await expect(button(name)).toBeFocused();
            expect(await state()).toEqual(before);
        };
        const undo = async () => {
            await visibleEditor(page).locator('[data-type="NodeParagraph"]').first().click();
            await page.keyboard.press("Control+z");
        };
        await expect(titles).toHaveText(["East", "North", "West"]);
        await open();
        await expect(button("North")).toHaveAttribute("aria-pressed", "true");
        const sort = panel.locator('[data-type="goGroupsSort"]');
        await reject("North", "Alt+ArrowUp");
        await expect(sort).toContainText("Ascending");
        await button("North").press("Alt+ArrowUp");
        await expect(titles).toHaveText(["North", "East", "West"]);
        await expect(button("North")).toBeFocused();
        await expect(sort).toContainText("Custom Sorting");
        await close();
        await undo();
        await expect(titles).toHaveText(["East", "North", "West"]);
        await open();
        await expect(sort).toContainText("Ascending");
        const drag = async cancel => {
            const rect = await button("East").boundingBox();
            await button("West").locator(".fn__grab").hover();
            await page.mouse.down();
            try {
                await page.mouse.move(rect.x + 10, rect.y + 5, {steps: 10});
                await expect(button("East")).toHaveClass(/dragover__top/);
                if (cancel) await page.keyboard.press("Escape");
            } finally {
                await page.mouse.up();
            }
            await expect(panel.locator(".dragover__bottom, .dragover__top")).toHaveCount(0);
        };
        await drag(true);
        await expect(sort).toContainText("Ascending");
        await drag(false);
        await expect(titles).toHaveText(["West", "East", "North"]);
        await button("West").press("Alt+ArrowDown");
        await expect(titles).toHaveText(["East", "West", "North"]);
        await reject("North");
        await button("North").press("Space");
        await expect(titles).toHaveText(["East", "West"]);
        await expect(button("North")).toHaveAttribute("aria-pressed", "false");
        const mixed = await state();
        await reject("Hide all");
        await button("Hide all").click();
        await expect(button("Show all")).toBeFocused();
        await expect(titles).toHaveCount(0);
        await close();
        await undo();
        await expect(titles).toHaveText(["East", "West"]);
        expect(await state()).toEqual(mixed);
        await page.keyboard.press("Control+y");
        await expect(titles).toHaveCount(0);
        await open();
        await reject("Show all");
        await button("Show all").press("Enter");
        await expect(titles).toHaveCount(4);
        await button("North").click();
        await expect(titles).toHaveCount(3);
        await close();
        const fold = block.locator('[data-type="av-group-fold"][aria-label="West"]');
        await fold.press("Enter");
        await expect(fold).not.toHaveAttribute("aria-busy", "true");
        const prior = await state();
        await open();
        await reject("Remove group");
        await button("Remove group").press("Enter");
        await expect(titles).toHaveCount(0);
        await expect(block.locator(".av__row[data-id]")).toHaveCount(3);
        await close();
        await undo();
        await expect(titles).toHaveCount(3);
        expect(await state()).toEqual(prior);
        await page.keyboard.press("Control+w");
        await expect(block).toHaveCount(0);
        await openDoc(app, host, "Visibility");
        await expect(fold).toHaveAttribute("aria-expanded", "false");
        await expect(titles.filter({hasText: "North"})).toHaveCount(0);
        await open();
        await expect(button("North")).toHaveAttribute("aria-pressed", "false");
        await expect(panel.locator('[data-type="removeGroups"]')).toBeInViewport({ratio: 1});
        await page.screenshot({path: path.join(app.artifactDir, "visibility.png"), animations: "disabled"});
        await panel.locator('[data-type="goGroupsMethod"]').click();
        await button("None").press("Enter");
        await expect(block.locator(".av__row[data-id]")).toHaveCount(3);
        await expect(titles).toHaveCount(0);
        await close();
        await undo();
        await expect(fold).toHaveAttribute("aria-expanded", "false");
        expect(await state()).toEqual(prior);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Open grouped tables follow external text and checkbox edits and Undo without changing revision", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Survey groups", "Field visits");
        const blockID = await newNodeID(app);
        const {id} = await db("create", {name: "Plots", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const field = async type => (await db("key_add", {id, name: type, type})).keyID;
        const site = await field("text");
        const visited = await field("checkbox");
        const record = async content => (await db("item_add", {id, content, detached: true})).itemID;
        const a = await record("Brook");
        const b = await record("Creek");
        const revision = async () => (await db("describe", {id})).database.revision;
        const apply = async changes => {
            const batch = {revision: await revision(), ...(changes ? {changes} : {undo: true})};
            const {plan} = (await db("preview_cells", {id, batch})).batch;
            return (await db("apply_cells", {id, batch: {...batch, plan}})).batch.revision;
        };
        const group = field => api("/api/av/setAttrViewGroup", {avID: id, blockID, group: {field, method: 0, hideEmpty: true}});
        await group(site);
        await openDoc(app, host, "Survey groups");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const titles = block.locator(".av__group-title .av__group-name");
        const row = id => block.locator(`.av__row[data-id="${id}"]`);
        await expect(row(a)).toBeVisible();
        const label = "North <ridge> & marsh";
        const first = await apply([{itemID: a, keyID: site, value: label}, {itemID: b, keyID: site, value: label}]);
        await expect(titles).toHaveText([label]);
        await expect(block.locator(".av__group-counter")).toHaveText("2");
        expect(await revision()).toBe(first);
        await apply([{itemID: b, keyID: site, value: "South"}]);
        await expect(titles).toHaveCount(2);
        await expect(row(b)).toHaveCount(1);
        await apply();
        await expect(titles).toHaveText([label]);
        await group(visited);
        const checked = block.locator('.av__group-title:has([data-type="av-group-fold"][aria-label="Checked"]) + .av__body');
        await expect(block.locator(".av__group-name svg")).toHaveCount(1);
        const second = await apply([{itemID: a, keyID: visited, value: true}, {itemID: b, keyID: visited, value: false}]);
        await expect(block.locator(".av__group-name svg")).toHaveCount(2);
        await expect(checked.locator(".av__row[data-id]")).toHaveAttribute("data-id", a);
        expect(await revision()).toBe(second);
        await apply([{itemID: a, keyID: visited, clear: true}]);
        await expect(block.locator(".av__group-name svg")).toHaveCount(1);
        await expect(block.locator(".av__group-counter")).toHaveText("2");
        await apply();
        await expect(checked.locator(".av__row[data-id]")).toHaveAttribute("data-id", a);
        const fold = name => block.getByRole("button", {name, exact: true}).and(block.locator('[data-type="av-group-fold"]'));
        const yes = fold("Checked");
        const no = fold("Unchecked");
        await page.route("**/api/transactions", route => route.fulfill({json: {code: -1, msg: "Fold rejected"}}), {times: 1});
        await yes.press("Enter");
        await expect(page.locator("#message")).toContainText("Fold rejected");
        await expect(yes).toHaveAttribute("aria-expanded", "true");
        await expect(row(a)).toBeVisible();
        await yes.press("Space");
        await no.press("Enter");
        for (const button of [yes, no]) {
            await expect(button).toHaveAttribute("aria-expanded", "false");
            await expect(button).not.toHaveAttribute("aria-busy", "true");
        }
        await page.keyboard.press("Control+w");
        await expect(block).toHaveCount(0);
        await openDoc(app, host, "Survey groups");
        await expect(yes).toHaveAttribute("aria-expanded", "false");
        await expect(no).toHaveAttribute("aria-expanded", "false");
        await expect(row(a)).toBeHidden();
        await expect(row(b)).toBeHidden();
        await yes.press("Enter");
        await expect(row(a)).toBeVisible();
        await expect(row(b)).toBeHidden();
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Board columns retain rejected drafts and cancel pending validation without submitting", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Field stages", "Samples");
        const blockID = await newNodeID(app);
        const {id} = await db("create", {name: "Review board", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        await db("item_add", {id, content: "Brook", detached: true});
        const {viewID} = await db("view_add", {id, layout: "kanban", name: "Review"});
        await db("view_select", {id, blockID, viewID});
        await openDoc(app, host, "Field stages");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const add = block.getByRole("button", {name: "Add column", exact: true});
        const input = block.getByRole("textbox", {name: "Column name"});
        const rename = name => block.getByRole("button", {name: `Rename column ${name}`, exact: true});
        const options = async () => (await api("/api/av/getAttributeView", {id})).av.keyValues
            .flatMap(col => (col.key.options || []).map(option => option.name));
        await block.locator('[data-type="av-kanban-starter"]').click();
        await expect(rename("Done")).toBeVisible();
        let changes = 0;
        page.on("request", request => {
            if (request.url().endsWith("/api/transactions") && request.postData()?.includes("updateAttrViewColOption")) changes++;
        });
        await add.press("Space");
        await input.fill("Cancelled");
        const lookup = "**/api/av/getAttributeViewKeysByAvID";
        await page.route(lookup, async route => {
            await gate;
            await route.continue();
        }, {times: 1});
        const response = page.waitForResponse(lookup);
        await input.press("Enter");
        await expect(input).toHaveAttribute("readonly", "");
        await input.press("Escape");
        release();
        await response;
        await expect(add).toBeFocused();
        expect(changes).toBe(0);
        const oldAdd = await add.elementHandle();
        await db("item_add", {id, content: "Focus sample", detached: true});
        await expect.poll(() => oldAdd.evaluate(button => button.isConnected)).toBe(false);
        await expect(add).toBeFocused();
        await page.keyboard.press("Enter");
        await input.fill("Done");
        await input.press("Enter");
        await expect(input).toHaveAttribute("aria-invalid", "true");
        await input.fill("_@reserved@_");
        await input.press("Enter");
        await expect(input).toHaveAttribute("aria-invalid", "true");
        expect(changes).toBe(0);
        const reject = () => page.route("**/api/transactions", route => route.fulfill({json: {code: -1, msg: "Stage rejected"}}), {times: 1});
        await reject();
        await input.fill("Checked");
        await input.press("Enter");
        await expect(input).toHaveAttribute("aria-invalid", "true");
        await expect(input).toHaveValue("Checked");
        await input.press("Tab");
        expect(await options()).not.toContain("Checked");
        expect(changes).toBe(1);
        await input.press("Enter");
        await expect(rename("Checked")).toBeVisible();
        expect(await options()).toContain("Checked");
        await rename("Checked").press("Enter");
        await input.fill("Verified");
        await reject();
        await input.press("Enter");
        await expect(input).toHaveAttribute("aria-invalid", "true");
        await expect(input).toHaveValue("Verified");
        expect(await options()).toContain("Checked");
        await input.press("Enter");
        await expect(rename("Verified")).toBeVisible();
        await rename("Verified").press("Enter");
        await input.press("Enter");
        await expect(rename("Verified")).toBeFocused();
        expect(changes).toBe(4);
        expect(await options()).toEqual(["To do", "In progress", "Done", "Verified"]);
        const menu = page.locator("#commonMenu");
        const settings = block.getByRole("button", {name: "Column settings for Verified"});
        const delayMenu = async () => {
            const endpoint = "**/api/av/getAttributeViewKeysByAvID";
            let resume;
            const gate = new Promise(resolve => { resume = resolve; });
            await page.route(endpoint, async route => {
                await gate;
                await route.continue();
            }, {times: 1});
            const started = page.waitForRequest(endpoint);
            await settings.press("Enter");
            const request = await started;
            return async () => {
                resume();
                await (await request.response()).finished();
            };
        };
        const cancelledMenu = await delayMenu();
        await page.keyboard.press("Escape");
        await cancelledMenu();
        await expect(menu.getByText("Move left", {exact: true})).not.toBeVisible();
        const oldMenuButton = await settings.elementHandle();
        const refreshedMenu = await delayMenu();
        await db("item_add", {id, content: "Refresh sample", detached: true});
        await expect.poll(() => oldMenuButton.evaluate(button => button.isConnected)).toBe(false);
        await refreshedMenu();
        await menu.getByText("Move left", {exact: true}).click();
        const titles = block.locator('[data-type="av-kanban-rename-column"]');
        await expect(titles).toHaveText(["To do", "In progress", "Verified", "Done"]);
        await block.getByRole("button", {name: "Column settings for Verified"}).press("Enter");
        await menu.getByText("Move right", {exact: true}).click();
        await expect(titles).toHaveText(["To do", "In progress", "Done", "Verified"]);
        await block.locator("[data-type=av-more]").click();
        await page.locator('.av__panel [data-type="goGroups"]').click();
        await expect(page.locator('.av__panel [data-type="hideGroups"]')).toBeVisible();
        await expect(page.locator('.av__panel [data-type="removeGroups"]')).toHaveCount(0);
        await page.keyboard.press("Escape");
        const lanes = block.locator(".av__kanban-group");
        const lane = name => lanes.filter({has: page.getByRole("button", {name: `Rename column ${name}`, exact: true})});
        const send = async (name, destination) => {
            const card = block.locator(".av__gallery-item").filter({hasText: name});
            await card.press("Shift+F10");
            await menu.getByText("Move to column...", {exact: true}).click();
            await menu.getByText(destination, {exact: true}).click();
            await expect(lane(destination).locator(".av__gallery-item").filter({hasText: name})).toBeVisible();
        };
        await send("Brook", "In progress");
        const more = [];
        for (let index = 0; index < 12; index++) {
            const content = `Station ${String(index).padStart(2, "0")}`;
            more.push((await db("item_add", {id, content, detached: true})).itemID);
        }
        const database = (await db("describe", {id, includeItems: true})).database;
        const keyID = database.fields.find(field => field.options?.some(option => option.name === "Verified")).id;
        const batch = {revision: database.revision, changes: more.map((itemID, index) => ({itemID, keyID, value: [index < 6 ? "To do" : "Done"]}))};
        const {plan} = (await db("preview_cells", {id, batch})).batch;
        const result = await db("apply_cells", {id, batch: {...batch, plan}});
        expect(result.batch.applied).toBe(true);
        await expect(lane("To do").locator(".av__gallery-item")).toHaveCount(6);
        await expect(lane("Done").locator(".av__gallery-item")).toHaveCount(6);
        await page.keyboard.press("Control+w");
        await expect(block).toHaveCount(0);
        await openDoc(app, host, "Field stages");
        await expect(block.locator(".av__gallery-item")).toHaveCount(15);
        const todo = lane("To do").locator(".av__gallery-item");
        await expect(todo).toHaveCount(6);
        await expect(lane("Done").locator(".av__gallery-item")).toHaveCount(6);
        await todo.last().press("ArrowRight");
        await expect(block.locator(".av__gallery-item").filter({hasText: "Brook"})).toBeFocused();
        const undo = {revision: result.batch.revision, undo: true};
        const reviewed = (await db("preview_cells", {id, batch: undo})).batch;
        await db("apply_cells", {id, batch: {...undo, plan: reviewed.plan}});
        const restored = (await api("/api/av/renderAttributeView", {id, blockID, viewID})).view.groups;
        expect(restored.slice(0, 4).map(group => [group.name, group.cardCount])).toEqual([
            ["To do", 0], ["In progress", 1], ["Done", 0], ["Verified", 0],
        ]);
        expect(restored[4].cardCount).toBe(14);
        await expect(todo).toHaveCount(0);
        await expect(lane("Done").locator(".av__gallery-item")).toHaveCount(0);
    } finally {
        release();
        await app.close({preserveArtifacts: true});
    }
});

test("Board moves keep the selected record, respect adjacent columns and allow locked reading", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Board checks", "Water samples");
        const blockID = await newNodeID(app);
        const {id} = await db("create", {name: "Sampling", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const ids = [];
        for (const content of ["North", "South", "West", "East"]) {
            ids.push((await db("item_add", {id, content, detached: true})).itemID);
        }
        await db("view_add", {id, layout: "kanban", name: "Stages"});
        await openDoc(app, host, "Board checks");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        await block.locator('.av__views .item[data-av-type="kanban"]').press("Enter");
        const starter = block.locator('[data-type="av-kanban-starter"]');
        const lookup = "**/api/av/getAttributeViewKeysByAvID";
        let resumeStarter;
        const gate = new Promise(resolve => { resumeStarter = resolve; });
        let lookups = 0;
        await page.route(lookup, async route => {
            lookups++;
            await gate;
            await route.continue();
        });
        const oldStarter = await starter.elementHandle();
        await starter.press("Enter");
        await expect.poll(() => lookups).toBe(1);
        await db("key_add", {id, name: "Notes", type: "text"});
        await expect.poll(() => oldStarter.evaluate(button => button.isConnected)).toBe(false);
        await starter.press("Enter");
        resumeStarter();
        const columns = block.locator(".av__kanban-group");
        await expect(columns).toHaveCount(4);
        expect(lookups).toBe(1);
        await page.unroute(lookup);
        const column = name => columns.filter({has: page.locator(".av__group-title").filter({hasText: name})});
        const card = index => block.locator(`.av__gallery-item[data-id="${ids[index]}"]`);
        const menu = page.locator("#commonMenu");
        const move = async (index, name) => {
            await card(index).press("Shift+F10");
            await menu.getByText("Move to column...", {exact: true}).click();
            await menu.getByText(name, {exact: true}).click();
            await expect(column(name).locator(`.av__gallery-item[data-id="${ids[index]}"]`)).toBeVisible();
        };
        let writes = 0;
        page.on("request", request => {
            if (request.url().endsWith("/api/transactions") && request.postData()?.includes("updateAttrViewCell")) writes++;
        });
        await card(0).press("Shift+F10");
        await menu.getByText("Move to column...", {exact: true}).click();
        await page.route("**/api/transactions", route => route.fulfill({json: {code: -1, msg: "Move rejected"}}), {times: 1});
        await menu.getByText("To do", {exact: true}).click();
        await expect(page.locator("#message")).toContainText("Move rejected");
        await expect(column("Uncategorized").locator(`.av__gallery-item[data-id="${ids[0]}"]`)).toBeVisible();
        await expect(card(0)).toBeFocused();
        await move(0, "To do");
        await move(1, "In progress");
        await move(2, "Done");
        const saved = async () => {
            const {av} = await api("/api/av/getAttributeView", {id});
            const field = av.keyValues.find(col => col.key.options?.some(option => option.name === "Done"));
            return ids.map(item => field.values.find(value => value.blockID === item)?.mSelect?.[0]?.content || "");
        };
        await expect.poll(saved).toEqual(["To do", "In progress", "Done", ""]);
        await move(2, "Done");
        await page.setViewportSize({width: 800, height: 560});
        const ordered = columns.locator(".av__gallery-item[data-id]");
        await ordered.first().focus();
        for (let i = 1; i < 4; i++) {
            await page.keyboard.press("ArrowRight");
            await expect(ordered.nth(i)).toBeFocused();
            await expect(ordered.nth(i)).toBeInViewport();
        }
        await page.keyboard.press("ArrowLeft");
        await expect(ordered.nth(2)).toBeFocused();
        await page.screenshot({path: path.join(app.artifactDir, "board-columns.png"), animations: "disabled"});
        const lock = page.locator('.layout__wnd--active .protyle-breadcrumb:visible [data-type="readonly"]');
        await lock.click();
        await expect(visibleEditor(page)).toHaveAttribute("data-readonly", "true");
        await expect(block.locator(".av__kanban-column-actions")).toBeHidden();
        await card(1).focus();
        await expect(card(1).locator(".av__gallery-actions")).toBeHidden();
        await expect(card(1).locator(".av__row-actions")).toBeHidden();
        await page.keyboard.press("Shift+F10");
        await expect(menu).toBeHidden();
        await page.keyboard.press("Enter");
        const record = page.locator(".b3-dialog--open .record-page");
        await expect(record.locator("h2")).toHaveText("South");
        await expect(record.locator("input, textarea, select")).toHaveCount(0);
        await expect(record.getByText("Preview changes")).toHaveCount(0);
        await record.getByText("Refresh", {exact: true}).click();
        await expect(record.locator("h2")).toBeFocused();
        await expect(record.locator("input, textarea, select")).toHaveCount(0);
        await page.keyboard.press("Escape");
        await expect(card(1)).toBeFocused();
        await lock.click();
        await expect(card(1).locator(".av__gallery-actions")).toBeVisible();
        expect(writes).toBe(4);
        expect(await saved()).toEqual(["To do", "In progress", "Done", ""]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Gallery and board cards traverse with the keyboard, expose actions and restore focus after opening records", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Keyboard cards", "Habitats");
        const blockID = await newNodeID(app);
        const {id} = await db("create", {name: "Sightings", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const names = new Map();
        for (const content of ["Heron", "Rail", "Harrier", "Snipe", "Egret", "Bittern"]) {
            const {itemID} = await db("item_add", {id, content, detached: true});
            names.set(itemID, content);
        }
        await db("view_add", {id, layout: "gallery", name: "Cards"});
        await db("view_add", {id, layout: "kanban", name: "Board"});
        await openDoc(app, host, "Keyboard cards");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const cards = block.locator(".av__gallery-item[data-id]:visible");
        const dialog = page.locator(".b3-dialog--open .record-page");
        for (const layout of ["gallery", "kanban"]) {
            await block.locator(`.av__views .item[data-av-type="${layout}"]`).press("Enter");
            await expect(block).toHaveAttribute("data-av-type", layout);
            await expect(cards).toHaveCount(6);
            const first = cards.first();
            await expect(first).toHaveAttribute("tabindex", "0");
            await block.locator('[data-type="av-add-template"]').press("Tab");
            for (let i = 0; i < 6 && !await first.evaluate(el => el === document.activeElement); i++) {
                await page.keyboard.press("Tab");
            }
            await expect(first).toBeFocused();
            await page.keyboard.press("End");
            await expect(cards.last()).toBeFocused();
            await page.keyboard.press("Home");
            await expect(first).toBeFocused();
            await page.keyboard.press(layout === "gallery" ? "ArrowRight" : "ArrowDown");
            const next = cards.nth(1);
            await expect(next).toBeFocused();
            await expect(block.locator(".av__gallery-item[tabindex='0']")).toHaveCount(1);
            const item = await next.getAttribute("data-id");
            await expect(next).toHaveAccessibleName(names.get(item));
            await page.keyboard.press("Tab");
            await expect(next.locator('[data-type="av-row-open"]')).toBeFocused();
            await page.keyboard.press("Tab");
            await expect(next.locator('[data-type="av-row-more"]')).toBeFocused();
            await page.keyboard.press("Tab");
            const edit = next.locator('[data-type="av-gallery-edit"]');
            await expect(edit).toBeFocused();
            await page.keyboard.press("Space");
            await expect(edit).toHaveAttribute("aria-pressed", "true");
            await expect(edit).toHaveAccessibleName("Hide empty fields");
            await page.keyboard.press("Enter");
            await expect(edit).toHaveAttribute("aria-pressed", "false");
            await page.keyboard.press("Tab");
            await expect(next.locator('[data-type="av-gallery-more"]')).toBeFocused();
            await page.keyboard.press("Escape");
            await expect(next).toBeFocused();
            await page.screenshot({path: path.join(app.artifactDir, `${layout}-keyboard.png`), animations: "disabled"});
            let release;
            const gate = new Promise(resolve => { release = resolve; });
            const isRecord = request => request.url().endsWith("/api/knowledge/desktop") && request.postDataJSON().action === "record";
            const delay = async route => {
                if (isRecord(route.request())) await gate;
                await route.continue();
            };
            await page.route("**/api/knowledge/desktop", delay);
            const pending = page.waitForRequest(isRecord);
            const completed = page.waitForResponse(response => isRecord(response.request()));
            try {
                await page.keyboard.press("Enter");
                await pending;
                await page.keyboard.press("Home");
                await expect(first).toBeFocused();
            } finally {
                release();
            }
            await completed;
            await page.unroute("**/api/knowledge/desktop", delay);
            await expect(next).not.toHaveAttribute("aria-busy", "true");
            await expect(dialog).toHaveCount(0);
            await expect(first).toBeFocused();
            await page.keyboard.press(layout === "gallery" ? "ArrowRight" : "ArrowDown");
            await expect(next).toBeFocused();
            await page.keyboard.press("Enter");
            await expect(dialog).toHaveAttribute("data-record", `record:${id}:${item}`);
            await expect(dialog.locator("h2")).toHaveText(names.get(item));
            await expect(dialog.locator("h2")).toBeFocused();
            await page.keyboard.press("Escape");
            await expect(next).toBeFocused();
            await page.keyboard.press("Shift+F10");
            await expect(page.locator("#commonMenu")).toBeVisible();
            if (layout === "kanban") await expect(page.locator("#commonMenu")).toContainText("Move to column");
            await page.keyboard.press("Escape");
            await expect(page.locator("#commonMenu")).toBeHidden();
        }
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Compact database toolbar keeps New, templates and search clickable when the document dock is open", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Plots", "Survey");
        const blockID = await newNodeID(app);
        const {id, viewID} = await db("create", {name: "Wetlands", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        for (const content of ["Reeds", "Rushes"]) await db("item_add", {id, content, detached: true});
        await db("view_add", {id, layout: "gallery", name: "Cards"});
        await db("view_add", {id, layout: "kanban", name: "Board"});
        await page.setViewportSize({width: 640, height: 560});
        await openDoc(app, host, "Plots");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const toolbar = block.locator(".av__views");
        const action = name => toolbar.locator(`[data-type="av-${name}"]`);
        const count = async () => (await api("/api/av/renderAttributeView", {id, blockID, viewID})).view.rows.length;
        const check = async () => {
            await expect(action("add-more")).toBeVisible();
            await expect.poll(() => toolbar.evaluate(el => {
                const bounds = el.getBoundingClientRect();
                return Array.from(el.querySelectorAll("button[data-type], span[data-type], [role=searchbox][tabindex='0']")).filter(item => {
                    const r = item.getBoundingClientRect();
                    return r.width && (r.right > bounds.right + 1 || r.left < bounds.left - 1 ||
                        !item.contains(document.elementFromPoint(r.right - 3, r.top + r.height / 2)));
                }).map(item => item.dataset.type);
            }), {timeout: 3000}).toEqual([]);
        };
        await expect(block).toContainText("Reeds");
        for (const width of [640, 480, 800, 1280]) {
            await page.setViewportSize({width, height: 640});
            await check();
            await action("search-icon").click();
            const search = toolbar.getByRole("searchbox");
            await expect(search).toBeFocused();
            await search.fill("Reeds");
            await expect(block).not.toContainText("Rushes");
            await check();
            await page.screenshot({path: path.join(app.artifactDir, `toolbar-${width}.png`), animations: "disabled"});
            await search.press("Escape");
            await expect(block).toContainText("Rushes");
            await expect(action("search-icon")).toBeFocused();
        }
        await page.setViewportSize({width: 640, height: 640});
        await action("add-template").press("Space");
        await expect(page.locator("#commonMenu")).toContainText("Create item with template");
        await page.keyboard.press("Escape");
        expect(await count()).toBe(2);
        await action("switcher").click();
        const chooser = page.locator(".av__panel .b3-text-field");
        await chooser.fill("Cards");
        await chooser.press("Enter");
        await expect(block).toHaveAttribute("data-av-type", "gallery");
        await expect(toolbar.locator('.item[data-av-type="gallery"]')).toHaveAttribute("aria-pressed", "true");
        await check();
        await action("search-icon").press("Space");
        await toolbar.getByRole("searchbox").fill("Reeds");
        await expect(block).not.toContainText("Rushes");
        await toolbar.getByRole("searchbox").press("Escape");
        await expect(block).toContainText("Rushes");
        await expect(action("search-icon")).toBeFocused();
        await toolbar.locator('.item[data-av-type="table"]').press("Enter");
        await expect(block).toHaveAttribute("data-av-type", "table");
        await check();
        await action("add-more").press("Enter");
        await expect.poll(count).toBe(3);
        await expect(block.locator(".av__row[data-id]")).toHaveCount(3);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Database toolbar searches stay independent, recover failures and filter gallery and board cards", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const title = "Search controls";
        const host = await createDoc(app, title, "Local orchard");
        const placements = [await newNodeID(app), await newNodeID(app)];
        const {id} = await db("create", {name: "Orchard", blockID: placements[0]});
        for (const blockID of placements) {
            await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        }
        for (const content of ["Apricot", "Blueberry"]) {
            await db("item_add", {id, content, detached: true});
        }
        await db("view_add", {id, layout: "gallery", name: "Cards"});
        await db("view_add", {id, layout: "kanban", name: "Board"});
        await openDoc(app, host, title);
        const [first, second] = placements.map(key => visibleEditor(page).locator(`.av[data-node-id="${key}"]`));
        const field = block => block.getByRole("searchbox", {name: "Search"});
        const trigger = block => block.locator('[data-type="av-search-icon"]');
        const body = block => block.locator(".av__body");
        const filtered = async (block, found, missing) => {
            await expect(block.locator(".av__body").filter({hasText: found}).first()).toBeVisible();
            await expect(block).not.toContainText(missing);
        };
        await expect(body(first)).toContainText("Apricot");
        await expect(body(second)).toContainText("Blueberry");
        const file = path.join(app.workspace, "data", "storage", "av", `${id}.json`);
        const before = fs.readFileSync(file);
        await trigger(first).press("Enter");
        await expect(field(first)).toBeFocused();
        await field(first).fill("Apricot");
        await trigger(second).press("Space");
        await field(second).fill("Blueberry");
        await filtered(first, "Apricot", "Blueberry");
        await filtered(second, "Blueberry", "Apricot");
        await field(second).press("Escape");
        await expect(trigger(second)).toBeFocused();
        await expect(body(second)).toContainText("Apricot");
        await first.locator(".b3-form__icon-clear:visible").first().click();
        await expect(body(first)).toContainText("Blueberry");
        for (const action of ["filter", "sort", "switcher", "more"]) {
            await first.locator(`[data-type="av-${action}"]`).press("Enter");
            await expect(page.locator(".av__panel .b3-menu").first()).toBeVisible();
            await page.keyboard.press("Escape");
            await expect(page.locator(".av__panel")).toHaveCount(0);
        }
        await trigger(first).click();
        let release;
        const delayed = new Promise(resolve => { release = resolve; });
        const endpoint = "**/api/av/renderAttributeView";
        const earlier = page.waitForRequest(req => req.url().endsWith("/api/av/renderAttributeView") && req.postDataJSON().query === "Apricot");
        await page.route(endpoint, async route => {
            await delayed;
            await route.continue();
        }, {times: 1});
        try {
            await field(first).fill("Apricot");
            await earlier;
            await field(first).fill("Blueberry");
            await filtered(first, "Blueberry", "Apricot");
        } finally {
            release();
        }
        await (await earlier).response();
        await field(first).press("Enter");
        await expect(field(first)).toHaveText("Blueberry");
        await filtered(first, "Blueberry", "Apricot");
        await field(first).press("Escape");
        await expect(body(first)).toContainText("Apricot");
        for (const layout of ["gallery", "kanban"]) {
            if (layout === "gallery") {
                await first.locator('[data-type="av-switcher"]').press("Enter");
                const chooser = page.locator(".av__panel .b3-text-field");
                await chooser.fill("Cards missing");
                await expect(page.locator("[data-switcher-empty]")).toBeVisible();
                await chooser.fill("  cards  ");
                await chooser.press("Enter");
                await expect(page.locator(".av__panel")).toHaveCount(0);
            } else {
                await first.locator(`.av__views .item[data-av-type="${layout}"]`).press("Enter");
            }
            await expect(first).toHaveAttribute("data-av-type", layout);
            await expect(first).toContainText("Blueberry");
            await trigger(first).click();
            await page.route(endpoint, route => route.fulfill({
                json: {code: -1, msg: "Simulated search failure", data: null},
            }), {times: 1});
            await field(first).fill("Apricot");
            await expect(first.getByRole("alert")).toContainText("Simulated search failure");
            await expect(field(first)).toHaveText("Apricot");
            await first.getByRole("button", {name: "Retry", exact: true}).click();
            await expect(first.getByRole("alert")).toHaveCount(0);
            await filtered(first, "Apricot", "Blueberry");
            await expect(first.locator(".av__views .item--focus")).toHaveAttribute("data-av-type", layout);
            await field(first).press("Escape");
            await expect(first).toContainText("Blueberry");
        }
        expect(fs.readFileSync(file)).toEqual(before);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Database placements keep independent tabs without changing shared records or defaults", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Independent placements", "Two placements");
        const first = await newNodeID(scribli);
        const second = await newNodeID(scribli);
        const {id, viewID} = await database("create", {name: "Shared tasks", blockID: first});
        for (const blockID of [first, second]) {
            await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        }
        const {itemID} = await database("item_add", {id, content: "Review", detached: true});
        const gallery = (await database("view_add", {id, name: "Cards", layout: "gallery"})).viewID;
        await openDoc(scribli, host, "Independent placements");
        const block = blockID => visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const tab = (blockID, selected) => block(blockID).locator(`.av__views .item[data-id="${selected}"]`);
        await expect(tab(second, viewID)).toHaveClass(/item--focus/);
        const file = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        const before = fs.readFileSync(file);
        const read = async blockID => (await database("render", {id, blockID})).viewID;
        const http = async blockID => (await api("/api/av/renderAttributeView", {id, blockID})).viewID;
        await tab(first, gallery).click();
        await expect(tab(first, gallery)).toHaveClass(/item--focus/);
        await expect.poll(() => read(first)).toBe(gallery);
        expect(await http(first)).toBe(gallery);
        expect(await http(second)).toBe(viewID);
        expect(await read(second)).toBe(viewID);
        await database("view_select", {id, blockID: second, viewID: gallery});
        await api("/api/av/setDatabaseBlockView", {id: first, avID: id, viewID});
        await expect.poll(() => read(first)).toBe(viewID);
        expect(await http(second)).toBe(gallery);
        expect((await database("render", {id, blockID: second})).rows[0].id).toBe(itemID);
        await expect(database("view_select", {id, blockID: host, viewID: gallery})).rejects.toThrow(/does not embed/);
        await expect(database("view_select", {id, blockID: first, viewID: await newNodeID(scribli)})).rejects.toThrow();
        expect((await database("render", {id})).viewID).toBe(viewID);
        expect(fs.readFileSync(file)).toEqual(before);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Database formulas preview live, follow IDs and reject cycles and direct writes", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const accessibility = process.platform === "win32" && process.env.SCRIBLI_TEST_UIA === "1";
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false, accessibility});
    const reportButtons = async () => {
        const {stdout} = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-File",
            path.join(__dirname, "helpers", "report-accessibility.ps1"), "-ElectronPid", String(scribli.process.pid)],
        {windowsHide: true, timeout: 15000});
        return JSON.parse(stdout);
    };
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Formula register", "Formula fixture");
        const blockID = await newNodeID(scribli);
        const {id, viewID} = await database("create", {name: "Costs", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {itemID} = await database("item_add", {id, content: "Design", detached: true});
        const {keyID} = await database("key_add", {id, name: "Hours", type: "number"});
        const set = (keyID, content) => database("item_update", {id, itemID, keyID, value: JSON.stringify({type: "number", number: {content, isNotEmpty: true}})});
        await set(keyID, 7);
        const views = [viewID];
        for (const layout of ["gallery", "kanban", "calendar"]) views.push((await database("view_add", {id, layout})).viewID);
        await openDoc(scribli, host, "Formula register");
        const embedded = visibleEditor(page).locator(`.av[data-av-id="${id}"]`);
        await embedded.locator("[data-type=av-more]").click({force: true});
        await page.locator(".av__panel [data-type=database-catalog]").click();
        const explorer = page.locator(".database-catalog");
        await explorer.getByText("Manage fields", {exact: true}).click();
        const file = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        const before = fs.readFileSync(file);
        await explorer.getByLabel("Field operation").selectOption("newFormula");
        await explorer.getByPlaceholder("New field name").fill("Cost");
        const search = explorer.getByPlaceholder("Find a field or function");
        await search.fill("Hours");
        await search.press("Enter");
        const expression = explorer.getByLabel("Formula expression");
        await expect(expression).toHaveValue(`field("${keyID}")`);
        await expression.press("End");
        await expression.pressSequentially(" * 3");
        await expect(explorer.locator("[role=status]")).toContainText("21");
        expect(fs.readFileSync(file)).toEqual(before);
        await explorer.getByText("Apply field change", {exact: true}).click();
        await expect(explorer.getByText("Manage fields", {exact: true})).toBeVisible();
        const read = async () => (await database("describe", {id})).database;
        const db = await read();
        const cost = db.fields.find(f => f.name === "Cost").id;
        expect(db.dependencies).toContainEqual({kind: "formula", fieldID: cost, databaseID: id, targetID: keyID});
        const cell = async (field, viewID) => (await database("render", {id, viewID})).rows[0].cells.find(c => c.keyID === field);
        for (const view of views) expect(await cell(cost, view)).toMatchObject({typed: 21, computed: true});
        const historical = path.join(scribli.workspace, "history", "2025-03-12-101112-update", "storage", "av");
        const created = String(new Date(2025, 2, 12, 10, 11, 12).getTime() / 1000);
        fs.mkdirSync(historical, {recursive: true});
        fs.writeFileSync(path.join(historical, `${id}.json`), fs.readFileSync(file));
        const review = async schema => {
            const batch = {revision: (await read()).revision, schema};
            const {plan, fieldID} = (await database("preview_cells", {id, batch})).batch;
            if (schema.action === "create") schema.newID = fieldID;
            return (await api("/api/knowledge/call", {action: "apply_cells", notebook, object: `database:${id}`, batch: {...batch, plan}})).batch;
        };
        await review({action: "rename", keyID, name: "Billable time"});
        const next = await review({action: "create", name: "Cost plus tax", type: "number", formula: `field("${cost}") + 5`});
        expect((await cell(next.fieldID, viewID)).typed).toBe(26);
        const protectedBytes = fs.readFileSync(file);
        await expect(review({action: "formula", keyID: cost, formula: `field("${next.fieldID}") + 1`})).rejects.toThrow(/circular/);
        await expect(review({action: "formula", keyID: cost, formula: "true"})).rejects.toThrow(/expected number/);
        await expect(set(cost, 20)).rejects.toThrow(/read-only/);
        expect(fs.readFileSync(file)).toEqual(protectedBytes);
        await set(keyID, 0);
        expect((await cell(next.fieldID, viewID)).typed).toBe(5);
        await review({action: "formula", keyID: cost, formula: `100 / field("${keyID}")`});
        expect(await cell(cost, viewID)).toMatchObject({typed: null, error: "division by zero"});
        const failed = (await database("report", {id, report: {measure: next.fieldID, explainItem: itemID, revision: (await read()).revision}})).report;
        expect(failed.calculation).toMatchObject([
            {name: "Cost plus tax", state: {error: "division by zero"}},
            {name: "Cost", state: {error: "division by zero"}},
            {name: "Billable time", state: {value: 0}},
        ]);
        await set(keyID, 4);
        expect((await cell(next.fieldID, viewID)).typed).toBe(30);
        const live = fs.readFileSync(file);
        const history = await database("history", {id, viewID, created});
        expect(history.rows[0].cells.find(c => c.keyID === cost).typed).toBe(21);
        const http = await api("/api/av/renderHistoryAttributeView", {id, viewID, created});
        expect(http.view.rows[0].cells.find(c => c.value.keyID === cost).value.number.content).toBe(21);
        const report = async params => (await database("report", {id, report: params})).report;
        const current = await report({measure: cost});
        expect(current.total.sum).toBe(25);
        const capture = "2025-03-12-101112-update";
        expect(current.captures).toContain(capture);
        const past = await report({measure: cost, capture});
        expect(past.total.sum).toBe(21);
        const explain = {measure: cost, explainItem: itemID, revision: past.revision, capture};
        const steps = (await report(explain)).calculation;
        expect(steps).toMatchObject([
            {name: "Cost", formula: `field("${keyID}") * 3`, inputs: [keyID], state: {value: 21}},
            {name: "Hours", field: keyID, state: {value: 7, origin: itemID}},
        ]);
        const inspected = await api("/api/knowledge/call", {notebook, object: `database:${id}`, action: "database_report", report: explain});
        expect(inspected.report.calculation).toEqual(steps);
        await expect(report({...explain, capture: ""})).rejects.toThrow(/changed/);
        await expect(report({...explain, revision: ""})).rejects.toThrow(/changed/);
        await expect(report({...explain, measure: keyID})).rejects.toThrow(/computed/);
        await expect(report({...explain, explainItem: await newNodeID(scribli)})).rejects.toThrow(/unavailable/);
        const oldReport = await api("/api/knowledge/call", {notebook, object: `database:${id}`, action: "database_report",
            report: {measure: cost, capture, drill: past.cells[0].id, revision: past.revision}});
        expect(oldReport.report.records[0]).toMatchObject({itemID, value: 21});
        await expect(report({measure: cost, revision: past.revision, drill: past.cells[0].id})).rejects.toThrow(/changed/);
        await expect(report({measure: next.fieldID, capture})).rejects.toThrow(/unavailable/);
        await expect(report({capture: "../storage"})).rejects.toThrow(/not captured/);
        await explorer.getByText("Charts and pivots", {exact: true}).click();
        await explorer.getByLabel("Measure", {exact: true}).selectOption(cost);
        const chart = explorer.locator(".database-report__chart");
        await expect(chart.getByRole("button", {name: "25"})).toBeVisible();
        await explorer.getByLabel("Compare with").selectOption(capture);
        await expect(chart).toContainText("Change: 4");
        await explorer.getByLabel("Presentation").selectOption("pivot");
        const currentValue = chart.getByRole("button", {name: /^25 .*Cost .*Sum .*Current database/});
        const oldValue = chart.getByRole("button", {name: /^21 .*Cost .*Sum .*2025-03-12/});
        await expect(chart.locator('button[tabindex="0"]')).toHaveCount(1);
        await currentValue.press("ArrowRight");
        await expect(oldValue).toBeFocused();
        if (accessibility) {
            const buttons = await reportButtons();
            for (const value of [currentValue, oldValue]) {
                expect(buttons).toContainEqual({name: await value.getAttribute("aria-label"), enabled: true, focusable: true, invokable: true});
            }
        }
        await page.keyboard.press("Enter");
        const detail = explorer.locator(".database-report__detail");
        await expect(detail).toBeFocused();
        await expect(explorer.locator(`[data-item="${itemID}"]`)).toContainText("Design");
        await expect(explorer.locator(`[data-item="${itemID}"]`)).toContainText("21");
        await expect(detail.getByRole("button", {name: "Design"})).toHaveCount(0);
        if (accessibility) {
            const buttons = await reportButtons();
            expect(buttons.some(b => b.name === "Design")).toBe(false);
            expect(buttons).toContainEqual({name: "Back to report value", enabled: true, focusable: true, invokable: true});
            expect(buttons).toContainEqual(expect.objectContaining({name: "Explain calculation", enabled: true, focusable: true, disclosure: "Collapsed"}));
        }
        await detail.getByText("Explain calculation", {exact: true}).press("Enter");
        await expect(detail.locator("h4")).toBeFocused();
        await expect(detail.locator("section")).toContainText("Hours: 7");
        if (accessibility) {
            expect(await reportButtons()).toContainEqual(expect.objectContaining({name: "Explain calculation", disclosure: "Expanded"}));
        }
        await expect(detail.locator("section")).not.toContainText("Billable time");
        await page.keyboard.press("Escape");
        await expect(oldValue).toBeFocused();
        await page.keyboard.press("Home");
        await expect(currentValue).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(explorer.locator(`[data-item="${itemID}"]`)).toContainText("25");
        if (accessibility) {
            expect(await reportButtons()).toContainEqual({name: "Design", enabled: true, focusable: true, invokable: true});
        }
        await detail.getByText("Explain calculation", {exact: true}).press("Enter");
        await expect(detail.locator("section")).toContainText("Billable time: 4");
        await expect(detail.locator("section")).toContainText("Cost: 25");
        await detail.getByRole("button", {name: "Back to report value"}).press("Enter");
        await expect(currentValue).toBeFocused();
        const historyFile = path.join(historical, `${id}.json`);
        const originalHistory = fs.readFileSync(historyFile);
        const windowInfo = current.historyWindows.find(w => w.capture === capture);
        expect(windowInfo).toMatchObject({eligible: true, bytes: originalHistory.length});
        expect(oldReport.report.historyWindows).toEqual(current.historyWindows);
        await explorer.getByLabel("Compare with").selectOption("");
        await explorer.locator("summary").filter({hasText: "Saved checkpoints"}).click();
        await explorer.locator("summary").filter({hasText: "Eligible for cleanup"}).click();
        await explorer.getByRole("button", {name: capture, exact: true}).press("Enter");
        await expect(explorer.getByLabel("Report version")).toHaveValue(capture);
        await expect(chart.getByRole("button", {name: /^21 /})).toBeVisible();
        await explorer.getByLabel("Checkpoint name").fill("Original cost");
        const keep = explorer.getByRole("button", {name: "Keep selected history version"});
        fs.writeFileSync(historyFile, live);
        await keep.click();
        await expect(explorer.getByRole("status").filter({hasText: /changed/i})).toBeVisible();
        expect((await report({})).checkpoints || []).toHaveLength(0);
        fs.writeFileSync(historyFile, originalHistory);
        await keep.press("Enter");
        await expect(explorer.getByLabel("Report version")).toHaveValue(/^saved-/);
        const retainedID = await explorer.getByLabel("Report version").inputValue();
        const retainArgs = {databaseRevision: past.revision, historyCapture: capture, checkpointName: "Original cost"};
        const retained = (await database("save_checkpoint", {id, ...retainArgs})).checkpoint;
        expect(retained).toMatchObject({id: retainedID, sourceCapture: capture, revision: past.revision});
        expect((await api("/api/knowledge/call", {action: "save_database_checkpoint", notebook, object: `database:${id}`, ...retainArgs})).checkpoint).toEqual(retained);
        expect(fs.readFileSync(historyFile)).toEqual(originalHistory);
        fs.renameSync(historyFile, `${historyFile}.outside-coverage`);
        await expect(report({capture})).rejects.toThrow(/not captured/);
        expect((await report({measure: cost, capture: retainedID})).total.sum).toBe(21);
        expect((await report({...explain, capture: retainedID})).calculation).toEqual(steps);
        expect((await report({measure: cost})).total.sum).toBe(25);
        await expect(chart.getByRole("button", {name: /^21 .*Original cost/})).toBeVisible();
        expect(fs.readFileSync(file)).toEqual(live);
        await page.keyboard.press("Escape");
        await expect(embedded.locator(`.av__row[data-id="${itemID}"] [data-col-id="${cost}"]`)).toContainText("25");
        const stored = JSON.parse(fs.readFileSync(file, "utf8")).keyValues.find(c => c.key.id === cost);
        expect(stored.values || []).toHaveLength(0);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Database linked values and totals track related edits after an empty rollup", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Reporting", "Linked values");
        const create = async name => {
            const blockID = await newNodeID(scribli);
            const {id} = await database("create", {name, blockID});
            await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
            return id;
        };
        const id = await create("Projects");
        const tasks = await create("Tasks");
        const add = async (owner, content) => (await database("item_add", {id: owner, content, detached: true})).itemID;
        const project = await add(id, "Launch");
        const a = await add(tasks, "Draft");
        const b = await add(tasks, "Review");
        const {keyID: hours} = await database("key_add", {id: tasks, name: "Hours", type: "number"});
        const set = (itemID, content) => database("item_update", {id: tasks, keyID: hours, itemID, value: JSON.stringify({type: "number", number: {content, isNotEmpty: true}})});
        await set(a, 0);
        await set(b, 8);
        await database("key_add", {id, name: "Unconfigured", type: "rollup"});
        const {keyID} = await database("key_add", {id, name: "Tasks", type: "relation"});
        await api("/api/transactions", {reqId: Date.now(), transactions: [{doOperations: [{
            action: "updateAttrViewColRelation", avID: id, keyID, id: tasks, isTwoWay: false, format: "Tasks"
        }]}]});
        const read = async owner => (await database("describe", {id: owner})).database;
        await expect.poll(async () => (await read(id)).fields.find(f => f.id === keyID).relation?.avID).toBe(tasks);
        await database("item_update", {id, keyID, itemID: project, value: JSON.stringify({type: "relation", relation: {blockIDs: [a, b]}})});
        await openDoc(scribli, host, "Reporting");
        const embedded = visibleEditor(page).locator(`.av[data-av-id="${id}"]`);
        await embedded.locator("[data-type=av-more]").click({force: true});
        await page.locator(".av__panel [data-type=database-catalog]").click();
        const explorer = page.locator(".database-catalog");
        await explorer.getByText("Manage fields", {exact: true}).click();
        await explorer.getByPlaceholder("New field name").fill("Total hours");
        await explorer.getByLabel("Type", {exact: true}).selectOption("rollup");
        await explorer.getByLabel("Linked field").selectOption(hours);
        await explorer.getByLabel("Calculation").selectOption("Sum");
        await explorer.getByText("Preview changes", {exact: true}).click();
        await explorer.getByText("Apply field change", {exact: true}).click();
        await explorer.locator("summary").click();
        await expect(explorer.locator("details")).toContainText("Reads field");
        const db = await read(id);
        const total = db.fields.find(f => f.name === "Total hours").id;
        expect(db.dependencies).toContainEqual({kind: "lookup", fieldID: total, databaseID: tasks, targetID: hours});
        const typed = async key => (await database("render", {id})).rows[0].cells.find(c => c.keyID === key).typed;
        expect(await typed(total)).toEqual([8]);
        const make = async () => {
            const batch = {revision: (await read(id)).revision, schema: {action: "create", name: "Values", type: "rollup", lookup: {
                relationID: keyID, databaseID: tasks, revision: (await read(tasks)).revision, fieldID: hours, operator: ""
            }}};
            const {fieldID, plan} = (await database("preview_cells", {id, batch})).batch;
            return {...batch, plan, schema: {...batch.schema, newID: fieldID}};
        };
        const stale = await make();
        await set(b, 12);
        await expect(database("apply_cells", {id, batch: stale})).rejects.toThrow(/database changed/);
        const batch = await make();
        await api("/api/knowledge/call", {notebook, action: "apply_cells", object: `database:${id}`, batch});
        expect(await typed(batch.schema.newID)).toEqual([0, 12]);
        expect(await typed(total)).toEqual([12]);
        const reverse = (await database("describe", {id: tasks, includeIncoming: true})).database.incoming;
        const http = await api("/api/knowledge/call", {action: "describe_database", notebook, object: `database:${tasks}`, includeIncoming: true});
        expect(http.database.incoming).toEqual(reverse);
        expect(reverse.unavailable).toEqual([]);
        expect(reverse.references.filter(ref => ref.targetID === hours).map(ref => ref.ownerName).sort()).toEqual(["Total hours", "Values"]);
        await explorer.locator(`[data-database="database:${tasks}"]`).click();
        await explorer.getByText("Where used", {exact: true}).click();
        await explorer.locator("main select").selectOption(hours);
        await expect(explorer.locator("main tr")).toHaveCount(2);
        await explorer.locator("main tr").filter({hasText: "Total hours"}).getByText("Projects", {exact: true}).click();
        await expect(explorer.locator("main h2")).toHaveText("Projects");
        await page.keyboard.press("Escape");
        await expect(embedded.locator(`.av__row[data-id="${project}"] [data-col-id="${total}"]`)).toContainText("12");

        // A sparse historical target has only the second task. Its label must
        // not inherit the missing first task's ID or imply a complete sum.
        const dir = path.join(scribli.workspace, "history", "2025-03-12-101112-update", "storage", "av");
        fs.mkdirSync(dir, {recursive: true});
        const file = owner => path.join(scribli.workspace, "data", "storage", "av", `${owner}.json`);
        const partial = JSON.parse(fs.readFileSync(file(tasks), "utf8"));
        for (const col of partial.keyValues) {
            if (col.values) col.values = col.values.filter(v => v.blockID !== a);
        }
        fs.writeFileSync(path.join(dir, `${tasks}.json`), JSON.stringify(partial));
        fs.copyFileSync(file(id), path.join(dir, `${id}.json`));
        const created = String(new Date(2025, 2, 12, 10, 11, 12).getTime() / 1000);
        const past = (await database("history", {id, created})).rows[0].cells;
        expect(past.find(c => c.keyID === keyID)).toMatchObject({typed: [a, b], value: "Review"});
        expect(past.find(c => c.keyID === total)).toMatchObject({typed: null, unavailable: true});
        const historical = await api("/api/av/renderHistoryAttributeView", {id, created});
        const cells = historical.view.rows[0].cells;
        expect(cells.find(c => c.value.keyID === total).value.rollup.unavailable).toBe(true);
        expect(cells.find(c => c.value.keyID === keyID).value.relation.contents[0].blockID).toBe(b);
        // Exercise the native cell renderer with the actual history response
        // without requiring the background document history search index.
        const preview = await createDoc(scribli, "Sparse preview", "Saved rows");
        const placement = await newNodeID(scribli);
        await insertBlock(scribli, `<div class="av" data-node-id="${placement}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: preview});
        const route = async handler => {
            if (handler.request().postDataJSON()?.blockID !== placement) return handler.continue();
            return handler.fulfill({json: {code: 0, msg: "", data: historical}});
        };
        await page.route("**/api/av/renderAttributeView", route);
        await openDoc(scribli, preview, "Sparse preview");
        const rendered = visibleEditor(page).locator(`.av[data-node-id="${placement}"] .av__row[data-id="${project}"]`);
        const badge = rendered.locator(`[data-col-id="${keyID}"] .av__cell--relation`);
        await expect(badge).toHaveText("Review");
        await expect(badge).toHaveAttribute("data-row-id", b);
        await expect(rendered.locator(`[data-col-id="${total}"]`)).toContainText("Unavailable");
        await page.unroute("**/api/av/renderAttributeView", route);
        expect(await typed(total)).toEqual([12]);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Historical calendar clocks ignore current linked dates and preserve missing timestamps", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Calendar history", "Past dates");
        const source = await createDoc(scribli, "Live source", "Current dates");
        const blockID = await newNodeID(scribli);
        const {id} = await database("create", {name: "Archive", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID: entered} = await database("key_add", {id, name: "Entered", type: "created"});
        const {keyID: edited} = await database("key_add", {id, name: "Edited", type: "updated"});
        const {viewID} = await database("view_add", {id, name: "Archive", layout: "calendar"});
        const linked = await database("item_add", {id, blockID: source});
        const missing = await database("item_add", {id, content: "Unknown dates", detached: true});
        const file = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        const live = fs.readFileSync(file);
        const old = JSON.parse(live.toString());
        const rows = old.keyValues.find(c => c.key.type === "block").values;
        const times = {created: new Date(2018, 2, 10, 10, 0, 0, 123).getTime(), updated: new Date(2019, 2, 11, 14, 0, 0, 456).getTime()};
        Object.assign(rows.find(r => r.blockID === linked.itemID).block, times);
        const blank = rows.find(r => r.blockID === missing.itemID).block;
        delete blank.created;
        delete blank.updated;
        const dir = path.join(scribli.workspace, "history", "2025-03-12-101112-update", "storage", "av");
        fs.mkdirSync(dir, {recursive: true});
        const saved = path.join(dir, `${id}.json`);
        const original = JSON.stringify(old);
        fs.writeFileSync(saved, original);
        const created = String(new Date(2025, 2, 12, 10, 11, 12).getTime() / 1000);
        const history = await database("history", {id, viewID, created});
        const http = await api("/api/av/renderHistoryAttributeView", {id, viewID, created});
        const current = await database("render", {id, viewID});
        const cell = (data, item, key) => data.rows.find(r => r.id === item.itemID).cells.find(c => c.keyID === key);
        for (const [key, type] of [[entered, "created"], [edited, "updated"]]) {
            expect(cell(history, linked, key).timestamp).toBe(times[type]);
            expect(cell(current, linked, key).timestamp).toBeGreaterThan(times[type]);
            expect(cell(history, missing, key)).not.toHaveProperty("timestamp");
            expect(cell(history, missing, key).value).toBe("");
            const native = http.view.rows.find(r => r.id === linked.itemID).cells.find(c => c.value.keyID === key);
            expect(native.value[type].content).toBe(times[type]);
        }
        expect(fs.readFileSync(saved, "utf8")).toBe(original);
        expect(fs.readFileSync(file).equals(live)).toBe(true);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Record timestamp pivots use the selected checkpoint and ignore live source dates", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Record clocks", "Stored dates");
        const source = await createDoc(scribli, "Linked article", "Live source");
        const blockID = await newNodeID(scribli);
        const {id} = await database("create", {name: "Articles", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID: created} = await database("key_add", {id, name: "Entered", type: "created"});
        const {keyID: updated} = await database("key_add", {id, name: "Edited", type: "updated"});
        const {keyID} = await database("key_add", {id, name: "Notes", type: "text"});
        const {itemID} = await database("item_add", {id, blockID: source});
        const file = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        const fixture = JSON.parse(fs.readFileSync(file, "utf8"));
        const entry = fixture.keyValues.find(c => c.key.type === "block").values[0];
        entry.block.created = new Date(2019, 11, 10, 12).getTime();
        entry.block.updated = new Date(2020, 0, 15, 12).getTime();
        fs.writeFileSync(file, JSON.stringify(fixture));
        const revision = (await database("describe", {id})).database.revision;
        const cp = (await database("save_checkpoint", {id, databaseRevision: revision, checkpointName: "Before edits"})).checkpoint;
        const batch = {revision, changes: [{itemID, keyID, value: "Reviewed"}]};
        await database("apply_cells", {id, batch: {...batch, plan: (await database("preview_cells", {id, batch})).batch.plan}});
        const live = fs.readFileSync(file);
        const bounds = {row: updated, column: created, period: "month", dateField: updated, from: "2020-01-15", through: "2020-01-15"};
        expect((await database("report", {id, report: bounds})).report.total.count).toBe(0);
        const report = {...bounds, capture: cp.id};
        const past = (await database("report", {id, report})).report;
        expect(past.cells).toMatchObject([{row: {value: "2020-01"}, column: {value: "2019-12"}, stats: {count: 1}}]);
        const drill = await api("/api/knowledge/call", {notebook, object: `database:${id}`, action: "database_report",
            report: {...report, revision: past.revision, drill: past.cells[0].id}});
        expect(drill.report.records.map(r => r.itemID)).toEqual([itemID]);
        await openDoc(scribli, host, "Record clocks");
        await visibleEditor(page).locator(`.av[data-av-id="${id}"] [data-type=av-more]`).click({force: true});
        await page.locator(".av__panel [data-type=database-catalog]").click();
        const explorer = page.locator(".database-catalog");
        await explorer.getByText("Charts and pivots", {exact: true}).click();
        await explorer.getByLabel("Report version", {exact: true}).selectOption(cp.id);
        await explorer.getByLabel("Row field").selectOption(updated);
        await explorer.getByLabel("Group dates by").selectOption("month");
        await explorer.getByLabel("Filter by start date").selectOption(updated);
        await explorer.getByLabel("Through date", {exact: true}).fill(bounds.through);
        await expect(explorer.locator(".database-report__chart")).toContainText("2020-01");
        expect(fs.readFileSync(file).equals(live)).toBe(true);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Reviewed edits advance the Updated calendar for changed records only", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Calendar clocks", "Reviewed changes");
        const blockID = await newNodeID(scribli);
        const {id} = await database("create", {name: "Editing", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID} = await database("key_add", {id, name: "Notes", type: "text"});
        await database("key_add", {id, name: "Last edit", type: "updated"});
        const {viewID} = await database("view_add", {id, name: "Last edit", layout: "calendar"});
        await database("view_select", {id, blockID, viewID});
        const changed = await database("item_add", {id, content: "Edited", detached: true});
        const same = await database("item_add", {id, content: "Unchanged", detached: true});
        const file = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        // Simulate an older workspace without depending on the test crossing midnight.
        const fixture = JSON.parse(fs.readFileSync(file, "utf8"));
        const old = new Date(2020, 0, 15, 12).getTime();
        for (const entry of fixture.keyValues.find(c => c.key.type === "block").values) {
            entry.updatedAt = entry.block.updated = old;
        }
        fs.writeFileSync(file, JSON.stringify(fixture));
        const original = fs.readFileSync(file);
        const http = async (action, batch) => (await api("/api/knowledge/call", {action, notebook, object: `database:${id}`, batch})).batch;
        const batch = {revision: (await database("describe", {id})).database.revision,
            changes: [{itemID: changed.itemID, keyID, value: "New note"}, {itemID: same.itemID, keyID, clear: true}]};
        const preview = (await database("preview_cells", {id, batch})).batch;
        expect(preview.changes).toHaveLength(1);
        expect(fs.readFileSync(file).equals(original)).toBe(true);
        const saved = await http("apply_cells", {...batch, plan: preview.plan});
        await openDoc(scribli, host, "Calendar clocks");
        const grid = visibleEditor(page).locator(`.av[data-node-id="${blockID}"] .av__calendar-grid`);
        await expect(grid.locator(`[data-calendar-row="${changed.itemID}"]`)).toBeVisible();
        await expect(grid.locator(`[data-calendar-row="${same.itemID}"]`)).toHaveCount(0);
        const undo = {revision: saved.revision, undo: true};
        await database("apply_cells", {id, batch: {...undo, plan: (await http("preview_cells", undo)).plan}});
        await expect(grid.locator("[data-calendar-row]")).toHaveCount(0);
        expect(fs.readFileSync(file).equals(original)).toBe(true);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Native projections share records and retain per-tab settings across desktop, HTTP and MCP", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "View register", "Shared records");
        const blockID = await newNodeID(scribli);
        const {id, viewID: original} = await db("create", {name: "Places", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const field = async (name, type) => (await db("key_add", {id, name, type})).keyID;
        const lat = await field("Latitude", "number");
        const lon = await field("Longitude", "number");
        const date = await field("Visit", "date");
        const parent = await field("Parent", "relation");
        await api("/api/transactions", {reqId: Date.now(), transactions: [{doOperations: [{
            action: "updateAttrViewColRelation", avID: id, keyID: parent, id, isTwoWay: false, format: "Parent"
        }]}]});
        const first = (await db("item_add", {id, content: "Origin", detached: true})).itemID;
        const second = (await db("item_add", {id, content: "Destination", detached: true})).itemID;
        const set = (itemID, keyID, type, value) => db("item_update", {id, itemID, keyID, value: JSON.stringify({type, [type]: value})});
        await set(first, lat, "number", {content: 0, isNotEmpty: true});
        await set(first, lon, "number", {content: 0, isNotEmpty: true});
        await set(first, date, "date", {content: Date.now(), isNotEmpty: true});
        await set(second, parent, "relation", {blockIDs: [first]});
        const gallery = (await db("view_add", {id, layout: "gallery"})).viewID;
        const board = (await db("view_add", {id, layout: "kanban"})).viewID;
        await db("view_select", {id, blockID, viewID: gallery});
        const read = async () => (await db("describe", {id})).database;
        const names = ["List", "Timeline", "Gantt", "Chart", "Pivot", "Map", "Graph", "Hierarchy", "Form", "Dashboard", "Feed"];
        expect((await read()).layouts).toHaveLength(15);
        await openDoc(scribli, host, "View register");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        let chart;
        for (const name of names) {
            const layout = name.toLowerCase();
            await block.locator(".av__header").hover();
            const choice = page.locator(".b3-menu__item:visible").getByText(name, {exact: true});
            await block.locator('[data-type="av-add"]').click();
            await choice.click();
            const body = block.locator(`.av__projection[data-layout="${layout}"]`);
            await expect(body).toBeVisible();
            await page.locator('.av__panel [data-type="close"]').first().click({position: {x: 5, y: 5}});
            const viewID = await block.locator(".av__views .item--focus").getAttribute("data-id");
            const result = await db("render", {id, viewID, pageSize: 1});
            expect(result.layout).toBe(layout);
            expect(result.rows.map(r => r.id).sort()).toEqual([first, second].sort());
            expect((await api("/api/av/renderAttributeView", {id, viewID, pageSize: 1})).viewType).toBe(layout);
            if (layout === "chart") {
                chart = viewID;
                await body.locator("[data-role=chart]").selectOption("line");
                await expect.poll(async () => (await db("render", {id, viewID})).projection.chart).toBe("line");
            }
            if (["chart", "map", "graph", "dashboard"].includes(layout)) await expect(body.locator("canvas").first()).toBeVisible();
            if (layout === "dashboard") {
                await body.getByText("Arrange widgets").click();
                await body.getByText("Add widget", {exact: true}).click();
                const metric = body.locator("[data-arrange]").last();
                await metric.getByLabel("Widget name").fill("Total longitude");
                await metric.getByLabel("Metric").selectOption(lon);
                await metric.getByLabel("Full width").check();
                await metric.getByLabel("Widget height").press("Home");
                await metric.getByText("Move up").click();
                await body.locator("[data-arrange]").first().getByLabel("Row field").selectOption((await read()).fields.find(f => f.type === "block").id);
                await body.getByText("Save dashboard layout").click();
                await expect(body.locator(".av__metric")).toHaveText("24");
                const stored = (await db("render", {id, viewID})).projection;
                expect(stored.widgets[1]).toMatchObject({style: "metric", measure: lon, name: "Total longitude", height: 140, wide: true});
                const invalid = {revision: (await read()).revision, schema: {action: "projection", viewID,
                    projection: {kind: "dashboard", widgets: [stored.widgets[1], stored.widgets[1]]}}};
                await expect(db("preview_cells", {id, batch: invalid})).rejects.toThrow(/duplicate ID/);
                await body.locator(".av__matrix tbody tr").first().locator("button").click();
                await expect(body.locator(".av__widgets .av__entry")).toHaveCount(1);
                await body.getByText("Reset dashboard filters").click();
                await expect(body.locator(".av__widgets .av__entry")).toHaveCount(2);
            }
            if (layout === "map") await expect(body.locator(`[data-view-row="${first}"]`)).not.toContainText("Not plotted");
            if (layout === "hierarchy") await expect(body.locator(`details [data-view-row="${second}"]`)).toBeVisible();
            if (layout === "gantt") await expect(body).toContainText("Predecessors");
            if (layout === "timeline") await expect(body.locator(".av__track button")).toHaveCount(1);
            if (layout === "form") {
                await body.getByLabel("Records", {exact: true}).selectOption(first);
                const form = body.locator(`[data-record="record:${id}:${first}"]`);
                await form.getByLabel("Longitude").fill("24");
                await form.getByText("Preview changes").click();
                await form.getByText("Apply (1)").click();
                await expect.poll(async () => (await db("record", {id, itemID: first})).record.cells[lon].value).toBe(24);
            }
            if (layout === "pivot") await expect(body.locator("table tr").last()).toContainText("2");
            if (layout === "feed" || layout === "list") await expect(body).toContainText("Origin");
        }
        const apply = async schema => {
            const batch = {revision: (await read()).revision, schema};
            const {plan} = (await db("preview_cells", {id, batch})).batch;
            await api("/api/knowledge/call", {action: "apply_cells", notebook, object: `database:${id}`, batch: {...batch, plan}});
        };
        await apply({action: "projection", viewID: chart, projection: {kind: "chart", chart: "bar", measure: lat}});
        await apply({action: "view_query", viewID: chart, filters: [{column: lat, operator: "=", value: {type: "number", number: {content: 0, isNotEmpty: true}}}]});
        const saved = await db("render", {id, viewID: chart});
        expect(saved.projection.measure).toBe(lat);
        expect(saved.rows.map(r => r.id)).toEqual([first]);
        expect((await db("render", {id, viewID: original})).rows).toHaveLength(2);
        await block.locator(`.av__views .item[data-id="${board}"]`).click();
        await expect(block.locator(".av__kanban").first()).toBeVisible();
        await block.locator(`.av__views .item[data-id="${chart}"]`).click();
        await expect(block.locator("[data-role=measure]")).toHaveValue(lat);
        await block.locator(".av__matrix tr").last().locator("button").click();
        await expect(block.locator(`[data-view-row="${first}"]`)).toBeVisible();
        const copy = await db("view_add", {id, copyViewID: chart, name: "Copy"});
        await db("view_update", {id, viewID: copy.viewID, previousID: "", name: "First chart"});
        expect((await read()).views[0]).toMatchObject({id: copy.viewID, name: "First chart", layout: "chart", projection: saved.projection});
        await apply({action: "view_query", viewID: copy.viewID, filters: []});
        expect((await db("render", {id, viewID: copy.viewID})).rows).toHaveLength(2);
        expect((await db("render", {id, viewID: chart})).rows).toHaveLength(1);
        await db("view_layout", {id, blockID, layout: "list"});
        await expect(block.locator(".av__projection[data-layout=list]")).toBeVisible();
        await db("view_group", {id, blockID, keyID: lat});
        await expect(block.locator(`.av__projection details [data-view-row="${first}"]`)).toBeVisible();
        expect((await db("render", {id, viewID: chart})).rows.map(r => r.id)).toEqual([first]);
        await block.locator(`.av__views .item[data-id="${original}"]`).click();
        await expect(block.locator(`.av__row[data-id="${first}"]`)).toBeVisible();
        await block.locator('.av__views .item[data-av-type="form"]').click();
        await expect(block.locator(".record-page h2")).toBeVisible();
        await block.locator('[data-type="av-add-more"]').click();
        await block.getByPlaceholder("Record title").fill("Third stop");
        await block.getByPlaceholder("Record title").press("Enter");
        await expect(block.locator(".record-page h2")).toHaveText("Third stop");
        await page.reload({waitUntil: "domcontentloaded"});
        await page.waitForFunction(() => Boolean(window.scribli?.layout?.centerLayout?.children?.length && window.openFileByURL));
        await openDoc(scribli, host, "View register");
        await expect(block.locator('.av__projection[data-layout="form"]')).toBeVisible();
        await block.locator(`.av__views .item[data-id="${copy.viewID}"]`).click();
        await expect(block.locator("[data-role=measure]")).toHaveValue(lat);
        await expect(block.locator(".av__matrix tr").last()).toContainText("0");
        // Start a separate engine from the persisted database alone, without editor or in-memory state.
        const file = path.join("storage", "av", `${id}.json`);
        const persisted = fs.readFileSync(path.join(scribli.workspace, "data", file));
        const clean = await launchScribli(testInfo, {workspaceArg: false});
        try {
            const dest = path.join(clean.workspace, "data", file);
            fs.mkdirSync(path.dirname(dest), {recursive: true});
            fs.writeFileSync(dest, persisted, {flag: "wx"});
            const fresh = await branchClient(clean.page, {}, "database");
            const result = await fresh("render", {id, viewID: copy.viewID});
            expect(result).toMatchObject({layout: "chart", projection: {kind: "chart", measure: lat}});
            expect(result.rows).toHaveLength(3);
            expect((await fresh("view_list", {id})).items[0].id).toBe(copy.viewID);
            expect(fs.readFileSync(dest).equals(persisted)).toBe(true);
        } finally {
            await clean.close({preserveArtifacts: true});
        }
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Calendar date selection follows the saved view without rewriting dates", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Calendar review", "Two dates");
        const blockID = await newNodeID(scribli);
        const {id, viewID: table} = await database("create", {name: "Calendar", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const dates = [];
        for (const name of ["Draft", "Publish"]) {
            dates.push((await database("key_add", {id, name, type: "date"})).keyID);
        }
        const {itemID} = await database("item_add", {id, content: "Article", detached: true});
        const {viewID} = await database("view_add", {id, name: "Deadlines", layout: "calendar"});
        await database("view_select", {id, blockID, viewID});
        const read = async () => (await database("describe", {id})).database;
        const view = db => db.views.find(v => v.id === viewID);
        const http = (action, batch) => api("/api/knowledge/call", {action, notebook, object: `database:${id}`, batch});
        const first = view(await read()).effectiveDateKey;
        expect(dates).toContain(first);
        const second = dates.find(key => key !== first);
        const now = new Date();
        const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
        for (const [keyID, day] of [[first, 10], [second, 20]]) {
            const content = new Date(now.getFullYear(), now.getMonth(), day, 12).getTime();
            await database("item_update", {id, itemID, keyID, value: JSON.stringify({type: "date", date: {content, isNotEmpty: true}})});
        }
        const file = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        const original = fs.readFileSync(file);
        const batch = {revision: (await read()).revision, schema: {action: "calendar", viewID, dateKey: second}};
        const preview = (await database("preview_cells", {id, batch})).batch;
        expect(fs.readFileSync(file).equals(original)).toBe(true);
        const saved = (await http("apply_cells", {...batch, plan: preview.plan})).batch;
        await expect(database("apply_cells", {id, batch: {...batch, plan: preview.plan}})).rejects.toThrow(/changed/);
        expect(await database("render", {id, viewID})).toMatchObject({dateKey: second, effectiveDateKey: second});
        const undo = {revision: saved.revision, undo: true};
        await database("apply_cells", {id, batch: {...undo, plan: (await http("preview_cells", undo)).batch.plan}});
        expect(fs.readFileSync(file).equals(original)).toBe(true);
        await openDoc(scribli, host, "Calendar review");
        const calendar = visibleEditor(page).locator(`.av[data-node-id="${blockID}"] .av__calendar`);
        const day = n => calendar.locator(`[data-calendar-day="${month}-${n}"] [data-calendar-row="${itemID}"]`);
        await expect(day(10)).toContainText("Article");
        const select = calendar.locator("select");
        await select.selectOption(second);
        await expect.poll(async () => view((await http("describe_database")).database).dateKey).toBe(second);
        await expect(day(20)).toContainText("Article");
        const reset = {revision: (await read()).revision, schema: {action: "calendar", viewID, dateKey: ""}};
        await database("apply_cells", {id, batch: {...reset, plan: (await http("preview_cells", reset)).batch.plan}});
        await expect(select).toHaveValue(first);
        await expect(day(10)).toContainText("Article");
        await expect(day(20)).toHaveCount(0);
        expect(view(await read()).effectiveDateKey).toBe(first);
        expect((await database("render", {id, viewID})).effectiveDateKey).toBe(first);
        const final = JSON.parse(fs.readFileSync(file, "utf8"));
        const initial = JSON.parse(original.toString());
        expect(final.keyValues).toEqual(initial.keyValues);
        expect(final.views.find(v => v.id === table)).toEqual(initial.views.find(v => v.id === table));
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Saved columns move with their fields and hide without clearing record values", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Column review", "Saved layout");
        const blockID = await newNodeID(scribli);
        const {id, viewID} = await database("create", {name: "Quotes", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const add = async name => (await database("key_add", {id, name, type: "number"})).keyID;
        const hours = await add("Hours");
        const rate = await add("Rate");
        const cost = await add("Cost");
        const {itemID} = await database("item_add", {id, content: "Proofreading", detached: true});
        for (const [keyID, content] of [[hours, 2], [rate, 15], [cost, 30]]) {
            await database("item_update", {id, keyID, itemID, value: JSON.stringify({type: "number", number: {content, isNotEmpty: true}})});
        }
        const gallery = (await database("view_add", {id, name: "All fields", layout: "gallery"})).viewID;
        const read = async () => (await database("describe", {id})).database;
        const http = async (action, batch) => api("/api/knowledge/call", {action, notebook, object: `database:${id}`, batch});
        const file = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        const original = fs.readFileSync(file);
        const before = await read();
        const view = db => db.views.find(v => v.id === viewID);
        const first = view(before).columns.filter(key => ![rate, cost, hours].includes(key));
        const columns = [...first, cost, rate, hours];
        const schema = {action: "view_columns", viewID, columns, hidden: [rate]};
        const batch = {revision: before.revision, schema};
        const {plan} = (await http("preview_cells", batch)).batch;
        expect(fs.readFileSync(file).equals(original)).toBe(true);
        await expect(database("apply_cells", {id, batch: {...batch, plan, schema: {...schema, hidden: []}}})).rejects.toThrow(/exact batch/);
        const saved = (await database("apply_cells", {id, batch: {...batch, plan}})).batch;
        await expect(database("apply_cells", {id, batch: {...batch, plan}})).rejects.toThrow(/changed/);
        const after = (await http("describe_database")).database;
        expect(view(after)).toMatchObject({columns, hidden: [rate]});
        expect(view(await read())).toEqual(view(after));
        expect(after.views.find(v => v.id === gallery)).toEqual(before.views.find(v => v.id === gallery));
        const undo = {revision: saved.revision, undo: true};
        await http("apply_cells", {...undo, plan: (await database("preview_cells", {id, batch: undo})).batch.plan});
        expect(fs.readFileSync(file).equals(original)).toBe(true);
        const update = async changes => {
            const batch = {revision: (await read()).revision, schema: {action: "view_columns", viewID, ...changes}};
            await http("apply_cells", {...batch, plan: (await database("preview_cells", {id, batch})).batch.plan});
        };
        await update({hidden: [rate]});
        await update({columns});
        await openDoc(scribli, host, "Column review");
        const embedded = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const row = embedded.locator(`.av__row[data-id="${itemID}"]`);
        await expect(row.locator(`[data-col-id="${cost}"]`)).toContainText("30");
        await expect(row.locator(`[data-col-id="${rate}"]`)).not.toBeVisible();
        await expect(row.locator(`[data-col-id="${cost}"], [data-col-id="${hours}"]`)).toHaveText([/30/, /2/]);
        await update({hidden: []});
        await expect(row.locator(`[data-col-id="${rate}"]`)).toContainText("15");
        expect(view(await read())).toMatchObject({columns, hidden: []});
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Database grouped filters combine nested Or with outer And and retain values when reopened", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Wetlands", "Filter observations");
        const blockID = await newNodeID(app);
        const {id, viewID} = await db("create", {name: "Counts", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const names = ["East reed", "West reed", "East pond", "West bank"];
        const ids = [];
        for (const content of names) ids.push((await db("item_add", {id, content, detached: true})).itemID);
        await page.setViewportSize({width: 480, height: 640});
        await openDoc(app, host, "Wetlands");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const filter = block.locator('[data-type="av-filter"]');
        const panel = page.locator(".av__filter-panel");
        const add = path => panel.locator(`[data-type="addFilterCondition"][data-path="${path}"]`);
        const values = panel.getByRole("textbox", {name: "Filter value"});
        const menu = text => page.locator("#commonMenu .b3-menu__item:visible").getByText(text, {exact: true});
        const condition = async (index, text) => {
            await values.nth(index).fill(text);
            await values.nth(index).press("Enter");
        };
        const check = async indices => {
            const expected = indices.map(i => ids[i]).sort();
            await expect.poll(async () => (await api("/api/av/renderAttributeView", {id, blockID, viewID})).view.rows.map(row => row.id).sort()).toEqual(expected);
            await expect.poll(() => block.locator(".av__row[data-id]").evaluateAll(rows => rows.map(row => row.dataset.id).sort())).toEqual(expected);
        };
        await filter.press("Enter");
        await add("").press("Enter");
        await menu("Add filter group").click();
        await expect(panel.locator(".av__filter-group-item")).toHaveCount(1);
        let writes = 0;
        page.on("request", request => {
            if (request.url().endsWith("/api/transactions") && request.postDataJSON().transactions[0].doOperations.some(op => op.action === "setAttrViewFilters")) writes++;
        });
        await page.route("**/api/transactions", route => route.fulfill({json: {code: -1, msg: "Filter rejected"}}), {times: 1});
        await condition(0, "reed");
        await expect(page.locator("#message")).toContainText("Filter rejected");
        await expect(values.first()).toHaveValue("reed");
        await expect(values.first()).toHaveAttribute("aria-invalid", "true");
        await values.first().press("Tab");
        await check([0, 1, 2, 3]);
        expect(writes).toBe(1);
        await values.first().press("Enter");
        await check([0, 1]);
        await expect(values.first()).not.toHaveAttribute("aria-invalid", "true");
        await values.first().press("Tab");
        await expect(panel.locator('[data-type="moreFilter"][data-path="0,0"]')).toBeFocused();
        expect(writes).toBe(2);
        const append = async path => {
            await add(path).press("Space");
            await menu("Add filter").click();
            await menu("Primary Key").click();
        };
        await append("0");
        await condition(1, "pond");
        await check([]);
        const join = panel.getByRole("combobox", {name: "Combine conditions"});
        await join.selectOption("or");
        await check([0, 1, 2]);
        await expect(join).toBeFocused();
        await append("");
        await condition(2, "East");
        await check([0, 2]);
        await page.keyboard.press("Escape");
        await expect(panel).toHaveCount(0);
        await page.setViewportSize({width: 480, height: 420});
        await filter.click();
        await expect(join.first()).toHaveValue("or");
        await expect(join.last()).toHaveValue("and");
        await expect(values.nth(2)).toHaveValue("East");
        await page.screenshot({path: path.join(app.artifactDir, "grouped-filters.png"), animations: "disabled"});
        expect(await panel.locator(".b3-menu__items").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        await panel.locator('[data-type="removeFilters"]').scrollIntoViewIfNeeded();
        await expect(panel.locator('[data-type="removeFilters"]')).toBeInViewport({ratio: 0.95});
        await panel.locator('[data-type="moreFilter"][data-path="0"]').press("Enter");
        await menu("Delete").click();
        await expect(values).toHaveCount(1);
        await expect(values.first()).toHaveValue("East");
        await condition(0, "West");
        await check([1, 3]);
        await panel.locator('[data-type="removeFilters"]').press("Enter");
        await check([0, 1, 2, 3]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Database sort priority survives drag cancellation, rejected moves, keyboard retry and reopening", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Priority controls", "Fieldwork");
        const blockID = await newNodeID(app);
        const {id, viewID} = await db("create", {name: "Visits", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID} = await db("key_add", {id, name: "Hours", type: "number"});
        const ids = [];
        for (const [content, hours] of [["Brook", 2], ["Marsh", 1], ["Lake", 2]]) {
            const {itemID} = await db("item_add", {id, content, detached: true});
            ids.push(itemID);
            await db("item_update", {id, keyID, itemID, value: JSON.stringify({type: "number", number: {content: hours, isNotEmpty: true}})});
        }
        await openDoc(app, host, "Priority controls");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const panel = page.locator(".av__panel");
        const trigger = block.locator('[data-type="av-sort"]');
        const fields = panel.locator("[data-sort-field]");
        const up = panel.getByRole("button", {name: "Move Up", exact: true});
        const down = panel.getByRole("button", {name: "Move Down", exact: true});
        const stored = async () => (await api("/api/av/renderAttributeView", {id, blockID, viewID})).view.rows.map(row => row.id);
        const check = async (first, expected) => {
            await expect.poll(stored).toEqual(expected);
            await expect.poll(() => block.locator(".av__row[data-id]").evaluateAll(rows => rows.map(row => row.dataset.id))).toEqual(expected);
            await expect(fields.first().locator("option:checked")).toHaveText(first);
            await expect(up.first()).toBeDisabled();
            await expect(down.last()).toBeDisabled();
        };
        await trigger.click();
        for (const name of ["Hours", "Primary Key"]) {
            await panel.locator('[data-type="addSort"]').click();
            await page.locator("#commonMenu .b3-menu__item:visible").filter({hasText: name}).click();
        }
        const numeric = [ids[1], ids[0], ids[2]];
        const alphabetic = [ids[0], ids[2], ids[1]];
        await check("Hours", numeric);
        let writes = 0;
        await page.route("**/api/transactions", route => {
            if (!route.request().postDataJSON().transactions[0].doOperations.some(op => op.action === "setAttrViewSorts")) return route.continue();
            writes++;
            if (writes === 1) return route.fulfill({json: {code: -1, msg: "Sort rejected"}});
            return route.continue();
        });
        await down.first().press("Enter");
        await expect(page.locator("#message")).toContainText("Could not save the sort order");
        await expect(down.first()).toBeFocused();
        await check("Hours", numeric);
        await down.first().press("Space");
        await check("Primary Key", alphabetic);
        await expect(fields.last()).toBeFocused();
        const rules = panel.locator('[draggable="true"]');
        const drag = async cancel => {
            const handle = rules.last().locator(".fn__grab");
            const rect = await rules.first().boundingBox();
            await handle.hover();
            await page.mouse.down();
            try {
                await page.mouse.move(rect.x + 10, rect.y + 5, {steps: 10});
                await expect(rules.first()).toHaveClass(/dragover__top/, {timeout: 3000});
                if (cancel) await page.keyboard.press("Escape");
            } finally {
                await page.mouse.up();
            }
            await expect(panel.locator(".dragover__bottom, .dragover__top")).toHaveCount(0);
        };
        await drag(true);
        await check("Primary Key", alphabetic);
        expect(writes).toBe(2);
        await drag(false);
        await check("Hours", numeric);
        await page.keyboard.press("Escape");
        await expect(panel).toHaveCount(0);
        await page.setViewportSize({width: 640, height: 560});
        await trigger.click();
        await check("Hours", numeric);
        expect(await fields.first().evaluate(el => el.clientWidth)).toBeGreaterThan(115);
        await expect(page.locator("#message")).not.toContainText("Could not save the sort order");
        await page.screenshot({path: path.join(app.artifactDir, "sort-priority.png"), animations: "disabled"});
        await up.last().press("Enter");
        await check("Primary Key", alphabetic);
        expect(writes).toBe(4);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Gallery attachments reorder only after confirmation and keep other records intact", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Gallery files", "Field reports");
        const blockID = await newNodeID(app);
        const {id, viewID} = await db("create", {name: "Survey", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID} = await db("key_add", {id, name: "Files", type: "mAsset"});
        const ids = [];
        const initial = [["Chart", "Journal", "Map"], ["Photo"]];
        for (const names of initial) {
            const {itemID} = await db("item_add", {id, content: `Site ${ids.length}`, detached: true});
            ids.push(itemID);
            const mAsset = names.map(name => ({type: "file", name, content: `assets/${name}.txt`}));
            await db("item_update", {id, keyID, itemID, value: JSON.stringify({type: "mAsset", mAsset})});
        }
        const gallery = (await db("view_add", {id, layout: "gallery", name: "Cards"})).viewID;
        await db("view_select", {id, blockID, viewID: gallery});
        const read = async () => {
            const {view} = await api("/api/av/renderAttributeView", {id, blockID, viewID});
            const col = view.columns.findIndex(c => c.id === keyID);
            return ids.map(rowID => view.rows.find(r => r.id === rowID).cells[col].value.mAsset.map(a => a.name));
        };
        await openDoc(app, host, "Gallery files");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const card = block.locator(`.av__gallery-item[data-id="${ids[0]}"]`);
        const cell = card.locator(`.av__cell[data-field-id="${keyID}"]`);
        await expect(cell).toContainText("Journal", {timeout: 4000});
        await cell.click({position: {x: 2, y: 2}});
        const panel = page.locator(".av__panel > .b3-menu");
        const rows = panel.locator("button[data-index]");
        await expect(rows).toHaveCount(3, {timeout: 4000});
        const order = () => rows.evaluateAll(items => items.map(item => item.dataset.name));
        let writes = 0;
        page.on("request", req => {
            if (req.url().endsWith("/api/transactions") && req.postData()?.includes("updateAttrViewCell")) writes++;
        });
        await rows.first().press("Alt+ArrowUp");
        expect(writes).toBe(0);
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        await page.route("**/api/transactions", async route => {
            await gate;
            await route.fulfill({json: {code: -1, msg: "Reorder rejected"}});
        }, {times: 1});
        await rows.first().press("Alt+ArrowDown");
        await expect(panel).toHaveAttribute("aria-busy", "true");
        expect(await order()).toEqual(initial[0]);
        release();
        await expect(panel.getByRole("alert")).toBeVisible();
        expect(await read()).toEqual(initial);
        await rows.first().press("Alt+ArrowDown");
        await expect.poll(read).toEqual([["Journal", "Chart", "Map"], ["Photo"]]);
        await expect.poll(order).toEqual(["Journal", "Chart", "Map"]);
        await rows.last().dragTo(rows.first(), {targetPosition: {x: 15, y: 2}});
        await expect.poll(read).toEqual([["Map", "Journal", "Chart"], ["Photo"]]);
        await expect.poll(order).toEqual(["Map", "Journal", "Chart"]);
        expect(writes).toBe(3);
        await page.keyboard.press("Escape");
        await expect(panel).toHaveCount(0);
        await page.keyboard.press("Control+z");
        await expect.poll(read).toEqual([["Journal", "Chart", "Map"], ["Photo"]]);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Database attachments preserve independent files across multi-row append, rejection and Undo", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Attachment audit", "Records");
        const blockID = await newNodeID(app);
        const {id, viewID} = await db("create", {name: "Evidence", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID} = await db("key_add", {id, name: "Attachments", type: "mAsset"});
        const ids = [];
        for (const name of ["Coast", "Marsh"]) {
            const {itemID} = await db("item_add", {id, content: name, detached: true});
            ids.push(itemID);
            await db("item_update", {id, keyID, itemID, value: JSON.stringify({type: "mAsset", mAsset: [
                {type: "file", content: `assets/${name}.txt`, name},
            ]})});
        }
        await openDoc(app, host, "Attachment audit");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const row = n => block.locator(`.av__row[data-id="${ids[n]}"]`);
        const cell = n => row(n).locator(`[data-col-id="${keyID}"]`);
        const read = async () => {
            const {view} = await api("/api/av/renderAttributeView", {id, blockID, viewID});
            const column = view.columns.findIndex(c => c.id === keyID);
            return ids.map(rowID => view.rows.find(r => r.id === rowID).cells[column].value.mAsset.map(a => a.content));
        };
        const initial = [["assets/Coast.txt"], ["assets/Marsh.txt"]];
        await expect(cell(0)).toContainText("Coast");
        expect(await read()).toEqual(initial);
        const panel = page.locator(".av__panel > .b3-menu");
        const link = panel.locator('[data-type="addAssetLink"]');
        const menu = page.locator('#commonMenu[data-name="av-asset-edit"]');
        const url = menu.getByRole("textbox", {name: "Link"});
        const title = menu.getByRole("textbox", {name: "Title"});
        const multi = async () => {
            await block.locator(".av__row--header .av__firstcol").first().click();
            await expect(block.locator(".av__row--select:not(.av__row--header)")).toHaveCount(2);
            await cell(0).click({button: "right"});
            await page.locator('#commonMenu [data-id="fields"]').hover({timeout: 4000});
            await page.locator('#commonMenu [data-id="fields"] .b3-menu__item').filter({hasText: "Attachments"}).click({timeout: 4000});
            await expect(link).toBeVisible();
        };
        let writes = 0;
        page.on("request", req => {
            if (req.url().endsWith("/api/transactions") && req.postData()?.includes("updateAttrViewCell")) writes++;
        });
        const add = async key => {
            await link.click();
            await url.fill("assets/shared.txt");
            await url.press("Tab");
            await expect(title).toBeFocused();
            await title.fill("Shared");
            await title.press(key);
        };
        await multi();
        await expect(panel).toContainText("different attachments");
        await expect(panel.locator('[data-type="editAssetItem"]')).toHaveCount(0);
        await add("Escape");
        expect(writes).toBe(0);
        await page.route("**/api/transactions", route => route.fulfill({json: {code: -1, msg: "Attachment rejected"}}), {times: 1});
        await add("Enter");
        await expect(panel.getByRole("alert")).toContainText("attachment change");
        await expect(panel).not.toContainText("Shared");
        expect(await read()).toEqual(initial);
        await add("Enter");
        const appended = initial.map(values => [...values, "assets/shared.txt"]);
        await expect.poll(read).toEqual(appended);
        await expect(cell(1)).toContainText("Marsh");
        await expect(cell(1)).toContainText("Shared");
        expect(writes).toBe(2);
        await page.keyboard.press("Escape");
        await page.keyboard.press("Control+z");
        await expect.poll(read).toEqual(initial);
        await expect(cell(0)).not.toContainText("Shared");
        const file = await page.evaluate(async () => {
            const data = new FormData();
            data.append("file[]", new Blob(["Evidence note"]), "report.txt");
            return (await (await fetch("/upload", {method: "POST", body: data})).json()).data.succMap["report.txt"];
        });
        await cell(0).click({position: {x: 4, y: 4}});
        const existing = panel.locator('[data-type="addAssetExist"]');
        await existing.click({timeout: 4000});
        const picker = page.locator('#commonMenu[data-name="background-asset"]');
        await picker.getByRole("combobox").fill("report");
        await expect(picker.getByRole("option")).toHaveAttribute("data-value", file);
        await picker.getByRole("option").click();
        const next = [[...initial[0], file], initial[1]];
        await expect.poll(read).toEqual(next);
        const edit = panel.locator(`[data-content="${file}"] [data-type="editAssetItem"]`);
        await edit.press("Enter", {timeout: 5000});
        await expect(url).toHaveValue(file);
        const beforeCancel = writes;
        await title.fill("Discard this");
        await title.press("Escape");
        expect(writes).toBe(beforeCancel);
        await edit.press("Space");
        await title.fill("Survey report");
        await title.press("Enter");
        await expect(cell(0)).toContainText("Survey report");
        await expect(panel).toHaveAttribute("aria-busy", "false");
        await expect(panel.locator(`[data-content="${file}"]`)).toHaveAttribute("data-name", "Survey report");
        await expect.poll(read).toEqual(next);
        await edit.press("Space");
        await expect(title).toHaveValue("Survey report");
        await title.fill("Uncommitted change");
        await menu.locator('[data-id="delete"]').click();
        await expect.poll(read).toEqual(initial);
        expect(writes).toBe(beforeCancel + 2);
        expect(fs.existsSync(path.join(app.workspace, "data", file))).toBe(true);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Database cell cancellation preserves records and sort controls keep field choices independent", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Sort controls", "Three records");
        const blockID = await newNodeID(app);
        const {id, viewID} = await db("create", {name: "Planning", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID} = await db("key_add", {id, name: "Hours", type: "number"});
        const notes = (await db("key_add", {id, name: "Notes & details", type: "text"})).keyID;
        const ids = [];
        for (const n of [3, 8, 1]) {
            const {itemID} = await db("item_add", {id, content: `Job ${n}`, detached: true});
            ids.push(itemID);
            await db("item_update", {id, keyID, itemID, value: JSON.stringify({type: "number", number: {content: n, isNotEmpty: true}})});
        }
        await openDoc(app, host, "Sort controls");
        const block = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        const row = block.locator(`.av__row[data-id="${ids[0]}"]`);
        const hours = row.locator(`[data-col-id="${keyID}"]`);
        const text = row.locator(`[data-col-id="${notes}"]`);
        const editor = page.locator(".av__mask .b3-text-field");
        const read = async () => (await api("/api/av/renderAttributeView", {id, blockID, viewID})).view;
        const order = async () => (await read()).rows.map(item => item.id);
        const original = await order();
        await expect(hours).toContainText("3");
        await hours.click();
        await expect(editor).toHaveAccessibleName(/Hours/);
        await editor.pressSequentially("1e");
        await editor.press("Tab");
        await expect(editor).toBeFocused();
        await expect(hours).toContainText("3");
        await editor.fill("99");
        await editor.press("Escape");
        await expect(editor).toHaveCount(0);
        await text.click();
        await editor.fill("Keep this note");
        await editor.press("Enter");
        await expect(text).toContainText("Keep this note");
        await text.click();
        await editor.fill("Discard this");
        await editor.press("Escape");
        await hours.click();
        await expect(editor).toHaveValue("3");
        await editor.fill("0");
        await editor.press("Enter");
        await expect(hours).toHaveText("0");
        await hours.click();
        await editor.fill("");
        await editor.press("Enter");
        await expect(hours).toHaveText("");
        await hours.click();
        await editor.fill("5.25");
        await editor.press("Enter");
        await expect(hours).toContainText("5.25");
        await hours.click();
        await editor.fill("5");
        await editor.press("Enter");
        await expect(hours).toContainText("5");
        const trigger = block.locator('[data-type="av-sort"]');
        const panel = page.locator(".av__panel");
        const add = async name => {
            await panel.locator('[data-type="addSort"]').click();
            await page.locator("#commonMenu .b3-menu__item:visible").filter({hasText: name}).click();
        };
        const fields = panel.getByRole("combobox", {name: "Sort field"});
        const directions = panel.getByRole("combobox", {name: "Sort direction"});
        await trigger.click();
        await add("Hours");
        await expect.poll(order).toEqual([ids[2], ids[0], ids[1]]);
        await directions.first().selectOption("DESC");
        await expect.poll(order).toEqual([ids[1], ids[0], ids[2]]);
        await add("Notes & details");
        await expect(fields).toHaveCount(2);
        await expect(fields.first().locator(`option[value="${notes}"]`)).toBeDisabled();
        await expect(fields.last().locator(`option[value="${keyID}"]`)).toBeDisabled();
        await fields.last().selectOption({label: "Primary Key"});
        await expect(fields.first().locator(`option[value="${notes}"]`)).toBeEnabled();
        await expect.poll(async () => (await read()).sorts.map(rule => rule.column)).toEqual([keyID, await row.locator('[data-dtype="block"]').first().getAttribute("data-col-id")]);
        await page.keyboard.press("Escape");
        await trigger.click();
        await expect(directions.first()).toHaveValue("DESC");
        await panel.getByRole("button", {name: "Remove sort"}).last().press("Enter");
        await expect.poll(async () => (await read()).sorts.length).toBe(1);
        await panel.locator('[data-type="removeSorts"]').click();
        await expect.poll(order).toEqual(original);
        await expect.poll(async () => (await read()).sorts).toEqual([]);
        await page.keyboard.press("Escape");
        const filter = block.locator('[data-type="av-filter"]');
        await filter.click();
        await panel.locator('[data-type="addFilterCondition"]').click();
        await page.locator("#commonMenu .b3-menu__item:visible").filter({hasText: "Add filter"}).first().click();
        await page.locator("#commonMenu .b3-menu__item:visible").filter({hasText: "Hours"}).click();
        const value = panel.getByRole("spinbutton", {name: "Filter value"});
        await panel.getByRole("combobox", {name: "Filter operator"}).selectOption(">");
        await value.fill("5.5");
        await value.press("Enter");
        await expect.poll(order).toEqual([ids[1]]);
        await value.selectText();
        await value.pressSequentially("1e");
        await value.press("Enter");
        await expect(value).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(panel).toHaveCount(0);
        await filter.click();
        await expect(value).toHaveValue("5.5");
        await panel.locator('[data-type="removeFilters"]').click();
        await expect.poll(order).toEqual(original);
        await page.keyboard.press("Escape");
        const saved = (await read()).rows.find(item => item.id === ids[0]);
        expect(JSON.stringify(saved)).toContain("Keep this note");
        expect(JSON.stringify(saved)).not.toContain("Discard this");
        await expect(hours).toContainText("5");
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Saved view queries preserve other placements, reject stale changes and undo exactly", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Saved queries", "Shared records");
        const blockID = await newNodeID(scribli);
        const {id, viewID: table} = await database("create", {name: "Estimates", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID} = await database("key_add", {id, name: "Hours", type: "number"});
        const ids = [];
        for (const n of [3, 0, 8]) {
            const {itemID} = await database("item_add", {id, content: `Task ${n}`, detached: true});
            ids.push(itemID);
            await database("item_update", {id, keyID, itemID, value: JSON.stringify({type: "number", number: {content: n, isNotEmpty: true}})});
        }
        const gallery = (await database("view_add", {id, name: "Estimates only", layout: "gallery"})).viewID;
        await database("view_select", {id, blockID, viewID: gallery});
        const file = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        const read = async () => (await database("describe", {id})).database;
        const rows = async viewID => (await database("render", {id, viewID})).rows.map(r => r.id);
        const http = async (action, batch) => (await api("/api/knowledge/call", {action, notebook, object: `database:${id}`, batch})).batch;
        const originalRows = await rows(table);
        const before = fs.readFileSync(file);
        const {revision} = await read();
        const sorts = [{column: keyID, order: "DESC"}];
        const filters = [{column: keyID, operator: ">", value: {type: "number", number: {content: 0, isNotEmpty: true}}}];
        const schema = {action: "view_query", viewID: gallery, filters, sorts};
        const batch = {revision, schema};
        const preview = (await database("preview_cells", {id, batch})).batch;
        expect(await http("preview_cells", batch)).toMatchObject(preview);
        expect(fs.readFileSync(file).equals(before)).toBe(true);
        await expect(database("apply_cells", {id, batch: {...batch, plan: preview.plan, schema: {...schema, sorts: []}}})).rejects.toThrow(/exact batch/);
        const saved = await http("apply_cells", {...batch, plan: preview.plan});
        await expect(database("apply_cells", {id, batch: {...batch, plan: preview.plan}})).rejects.toThrow(/changed/);
        const view = (await read()).views.find(v => v.id === gallery);
        expect(view).toMatchObject({filters: [{combination: "and", filters}], sorts});
        expect(await api("/api/av/getAttributeViewFilterSort", {id, blockID})).toEqual({filters: view.filters, sorts});
        expect(await rows(gallery)).toEqual([ids[2], ids[0]]);
        expect(await rows(table)).toEqual(originalRows);
        const undo = {revision: saved.revision, undo: true};
        await database("apply_cells", {id, batch: {...undo, plan: (await http("preview_cells", undo)).plan}});
        expect(fs.readFileSync(file).equals(before)).toBe(true);
        const apply = async schema => {
            const batch = {revision: (await read()).revision, schema};
            await database("apply_cells", {id, batch: {...batch, plan: (await http("preview_cells", batch)).plan}});
        };
        await apply(schema);
        await apply({action: "view_query", viewID: gallery, filters: []});
        expect(await rows(gallery)).toEqual([ids[2], ids[0], ids[1]]);
        await apply({action: "view_query", viewID: gallery, filters});
        await openDoc(scribli, host, "Saved queries");
        const embedded = visibleEditor(page).locator(`.av[data-node-id="${blockID}"]`);
        await expect(embedded).toContainText("Task 8");
        await expect(embedded).toContainText("Task 3");
        await expect(embedded).not.toContainText("Task 0");
        await embedded.locator(`.av__views .item[data-id="${table}"]`).click();
        await expect(embedded).toContainText("Task 0");
        const primary = (await read()).fields.find(f => f.type === "block").id;
        const sensitive = {column: primary, operator: "Contains", value: {type: "block", block: {content: "secret=fixture-only"}}};
        const guarded = {revision: (await read()).revision, schema: {...schema, filters: [sensitive], sorts: []}};
        const privatePreview = await http("preview_cells", guarded);
        const externalPreview = await database("preview_cells", {id, batch: guarded});
        expect(JSON.stringify(externalPreview)).not.toContain("fixture-only");
        expect(JSON.stringify(externalPreview)).toContain("[REDACTED]");
        await http("apply_cells", {...guarded, plan: privatePreview.plan});
        const redacted = (await read()).views.find(v => v.id === gallery);
        expect(redacted.sorts).toEqual([]);
        expect(JSON.stringify(redacted.filters)).toContain("[REDACTED]");
        expect(JSON.stringify(redacted.filters)).not.toContain("fixture-only");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Database presentation reviews per-view colors, numeric formats, stale changes and undo", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Presentation register", "Formatting fixture");
        const blockID = await newNodeID(scribli);
        const {id} = await database("create", {name: "Presentation", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID} = await database("key_add", {id, name: "Cost", type: "number"});
        const {itemID} = await database("item_add", {id, content: "Free sample", detached: true});
        await database("item_update", {id, keyID, itemID, value: JSON.stringify({type: "number", number: {content: 0, isNotEmpty: true}})});
        const read = async () => (await database("describe", {id})).database;
        const table = (await read()).currentView;
        const gallery = (await database("view_add", {id, name: "Cards", layout: "gallery"})).viewID;
        await openDoc(scribli, host, "Presentation register");
        await visibleEditor(page).locator(`.av[data-av-id="${id}"] [data-type=av-more]`).click({force: true});
        await page.locator(".av__panel [data-type=database-catalog]").click();
        const explorer = page.locator(".database-catalog");
        // The preview table has an identically named heading while Save is pending.
        const formatting = explorer.getByRole("button", {name: "Field and view formatting", exact: true});
        const open = () => formatting.click();
        await open();
        const before = await read();
        const cost = (operator, content) => ({column: keyID, operator, value: {type: "number", number: {content, isNotEmpty: true}}});
        const schema = {action: "colors", viewID: gallery, colors: [{id: await newNodeID(scribli), enabled: true, color: "#ff8800",
            filter: {combination: "and", filters: [cost(">=", 0), {combination: "or", filters: [cost("=", 0), cost(">", 10)]}]}}]};
        const batch = {revision: before.revision, schema};
        const preview = async batch => (await database("preview_cells", {id, batch})).batch;
        const apply = async batch => api("/api/knowledge/call", {notebook, action: "apply_cells", object: `database:${id}`, batch: {...batch, plan: (await preview(batch)).plan}});
        await explorer.getByLabel("Number format").selectOption("USD");
        await explorer.getByText("Preview changes", {exact: true}).click();
        await expect(explorer.locator("[role=status]")).toContainText("USD");
        await apply(batch);
        const savedRules = (await read()).views.find(view => view.id === gallery).conditionalColors;
        expect(savedRules).toMatchObject(schema.colors);
        const revised = {revision: (await read()).revision, schema: {...schema, colors: savedRules}};
        await expect(preview(revised)).rejects.toThrow(/conditional colors have not changed/);
        savedRules[0].color = "#112233";
        const httpPreview = await api("/api/knowledge/call", {notebook, action: "preview_cells", object: `database:${id}`, batch: revised});
        expect((await preview(revised)).changes).toEqual(httpPreview.batch.changes);
        expect((await read()).revision).toBe(revised.revision);
        const render = async viewID => (await database("render", {id, viewID})).rows.find(row => row.id === itemID);
        expect((await render(gallery)).color).toBe("#ff8800");
        expect((await render(table)).color).toBeUndefined();
        await explorer.getByText("Save", {exact: true}).click();
        await expect(explorer.locator("[role=status]")).toContainText(/changed|stale/);
        await apply({revision: (await read()).revision, undo: true});
        expect((await read()).revision).toBe(before.revision);
        await explorer.getByText("Cancel", {exact: true}).click();
        await open();
        await explorer.getByLabel("Views", {exact: true}).selectOption(table);
        await explorer.getByText("Conditional colors", {exact: true}).click();
        await page.locator("[data-color-action=add]").click();
        await page.locator("[data-color-control=field]").selectOption(keyID);
        await page.locator("[data-color-control=operator]").selectOption("=");
        await page.locator("[data-color-control=value]").fill("0");
        await page.locator("[data-color-action=save]").click();
        await explorer.getByText("Save", {exact: true}).click();
        await open();
        expect((await render(table)).color).toBe("#ea6565");
        expect((await render(gallery)).color).toBeUndefined();
        await explorer.getByLabel("Number format").selectOption("USD");
        await explorer.getByText("Preview changes", {exact: true}).click();
        await explorer.getByText("Save", {exact: true}).click();
        await expect(formatting).toBeVisible();
        expect((await read()).fields.find(f => f.id === keyID).numberFormat).toBe("USD");
        expect((await render(table)).cells.find(cell => cell.keyID === keyID)).toMatchObject({typed: 0, value: "$0.00"});
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Canvas record pages recover from changes and skip unavailable databases", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const canvas = await branchClient(page, {}, "canvas");
        const host = await createDoc(scribli, "Paging fixture", "Record sources");
        const blockID = await newNodeID(scribli);
        const {id} = await database("create", {name: "Paged ledger", blockID});
        const missing = await newNodeID(scribli);
        for (const [block, db] of [[blockID, id], [await newNodeID(scribli), missing]]) {
            await insertBlock(scribli, `<div class="av" data-node-id="${block}" data-av-id="${db}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        }
        const {revision} = (await database("describe", {id})).database;
        const batch = {revision, transfer: {mode: "append", format: "csv", fields: ["title"],
            data: ["Name", ...Array.from({length: 101}, (_, i) => `Entry ${i}`)].join("\n")}};
        const {plan} = (await database("preview_cells", {id, batch})).batch;
        await database("apply_cells", {id, batch: {...batch, plan}});
        const board = (await canvas("create", {title: "Paged board"})).id;
        const doc = await createDoc(scribli, "Paged board", `\`\`\`scribli-canvas\n${board}\n\`\`\``);
        await openDoc(scribli, doc, "Paged board");
        const surface = visibleCanvas(page);
        const contextBlock = await surface.evaluate(el => el.closest("[data-subtype=scribli-canvas]").dataset.nodeId);
        const query = {id: board, contextBlock, search: "paged ledger"};
        const first = await canvas("records", query);
        expect(first).toMatchObject({total: 101, nextPage: 2, unavailable: [missing]});
        await expect(canvas("records", {...query, page: 2})).rejects.toThrow(/scan/);
        const last = (await api("/api/canvas/call", {action: "records", ...query, page: 2, scan: first.scan})).structuredContent;
        expect(new Set([...first.items, ...last.items].map(item => item.id)).size).toBe(101);
        await surface.locator("[data-type=canvas-add-record]").click();
        const picker = page.locator("[data-key=canvas-reference-picker] .b3-dialog__content:visible").last();
        await picker.locator("[data-type=reference-search]").fill(query.search);
        const pages = picker.locator("[data-type=reference-pages]");
        await expect(pages).toContainText("1 / 2");
        await expect(picker.locator("[data-type=reference-warning]")).toContainText("skipped: 1");
        await database("item_add", {id, content: "New entry", detached: true});
        const before = (await canvas("get", {id: board})).revision;
        await expect(canvas("link_record", {...query, revision: before, refID: first.items[0].id, scan: first.scan})).rejects.toThrow(/changed/);
        expect((await canvas("get", {id: board})).revision).toBe(before);
        await pages.locator("button").last().click();
        await expect(picker.locator("[role=alert]")).toContainText("results changed");
        await picker.locator("[data-type=reference-retry]").press("Enter");
        await expect(picker.locator("[data-type=reference-search]")).toBeFocused();
        await pages.locator("button").last().click();
        await expect(pages).toContainText("2 / 2");
        const refreshed = await canvas("records", query);
        const tail = await canvas("records", {...query, scan: refreshed.scan, page: 2});
        expect(tail.items).toHaveLength(2);
        await picker.getByText(tail.items[1].title, {exact: true}).click();
        await expect(surface.locator(`[data-ref-id="${tail.items[1].id}"]`)).toHaveCount(1);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Spatial views preserve zero coordinates and open original graph records from Canvas", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Places register", "Location fixture");
        const blockID = await newNodeID(scribli);
        const {id} = await database("create", {name: "Places", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const add = async content => (await database("item_add", {id, content, detached: true})).itemID;
        const a = await add("Equator");
        const b = await add("Unknown");
        const c = await add("Beyond range");
        const field = async (name, type) => (await database("key_add", {id, name, type})).keyID;
        const latitude = await field("Latitude", "number");
        const longitude = await field("Longitude", "number");
        const keyID = await field("Route", "relation");
        const back = await newNodeID(scribli);
        await api("/api/transactions", {reqId: Date.now(), transactions: [{doOperations: [{
            action: "updateAttrViewColRelation", avID: id, keyID, id, backRelationKeyID: back, isTwoWay: true, format: "Route", name: "Return"
        }]}]});
        const read = async () => (await database("describe", {id})).database;
        await expect.poll(async () => (await read()).fields.some(f => f.id === back)).toBe(true);
        const link = (itemID, to) => database("item_update", {id, keyID, itemID, value: JSON.stringify({type: "relation", relation: {blockIDs: [to]}})});
        const number = (itemID, keyID, content) => database("item_update", {id, keyID, itemID, value: JSON.stringify({type: "number", number: {content, isNotEmpty: true}})});
        await number(a, latitude, 0);
        await number(a, longitude, 0);
        await number(c, latitude, 95);
        await link(a, b);
        const record = item => `record:${id}:${item}`;
        const spatial = {mode: "graph", focus: record(a), depth: 2};
        const graph = async () => (await database("spatial", {id, spatial})).spatial;
        const old = await graph();
        expect(old.links).toHaveLength(1);
        await link(b, c);
        await expect(database("save_spatial_canvas", {id, spatial, plan: old.plan})).rejects.toThrow(/changed/);
        const current = await graph();
        expect(current.links).toHaveLength(2);
        expect(current.nodes.find(n => n.id === record(c)).distance).toBe(2);
        const map = {mode: "map", latitude, longitude};
        const view = (await database("spatial", {id, spatial: map})).spatial;
        expect(view.nodes.find(n => n.id === record(a))).toMatchObject({latitude: 0, longitude: 0});
        expect(view.nodes.find(n => n.id === record(b)).issue).toBe("missing");
        expect(view.nodes.find(n => n.id === record(c)).issue).toBe("invalid");
        const http = await api("/api/knowledge/call", {action: "database_spatial", notebook, object: `database:${id}`, spatial: map});
        expect(http.spatial.nodes).toEqual(view.nodes);
        await openDoc(scribli, host, "Places register");
        await visibleEditor(page).locator(`.av[data-av-id="${id}"] [data-type=av-more]`).click({force: true});
        await page.locator(".av__panel [data-type=database-catalog]").click();
        const explorer = page.locator(".database-catalog");
        await explorer.getByText("Graph and locations", {exact: true}).click();
        await expect(explorer.locator("[role=status]")).toContainText("Database links: 2");
        await explorer.getByLabel("Graph and locations").selectOption("map");
        await expect(explorer.locator("[role=status]")).toContainText("Not plotted: 2");
        await expect(explorer.locator(".database-spatial__list")).toContainText("0, 0");
        await expect(explorer.locator("canvas")).toBeVisible();
        await explorer.getByLabel("Graph and locations").selectOption("graph");
        const before = await read();
        await explorer.getByText("Save graph to Canvas").click();
        const status = explorer.locator("[role=status]");
        await expect(status).toContainText("Saved to Canvas library");
        const board = (await status.innerText()).split(": ").pop();
        const canvas = await branchClient(page, {}, "canvas");
        const saved = (await canvas("get", {id: board})).canvas;
        expect(saved.edges).toHaveLength(2);
        expect(saved.nodes.map(n => n.scribli.refID).sort()).toEqual([a, b, c].map(record).sort());
        expect((await read()).revision).toBe(before.revision);
        await page.keyboard.press("Escape");
        const doc = await createDoc(scribli, "Locations board", `\`\`\`scribli-canvas\n${board}\n\`\`\``);
        await openDoc(scribli, doc, "Locations board");
        const knowledge = await branchClient(page, {notebook}, "knowledge");
        const check = async () => (await knowledge("health", {kind: "canvasLink"})).health;
        const healthy = await check();
        expect(healthy.checked.canvasLinks).toBe(2);
        expect(healthy.total).toBe(0);
        expect((await canvas("list", {searchIn: "cards", search: record(a)})).items).toMatchObject([{id: board, matchingCards: 1}]);
        await link(b, a);
        await expect(knowledge("health", {kind: "canvasLink", healthScan: healthy.scan})).rejects.toThrow(/findings changed/);
        const findings = await check();
        expect(findings.total).toBeGreaterThan(0);
        expect(findings.issues.every(item => saved.edges.some(e => e.scribli.relationship === item.target))).toBe(true);
        expect((await canvas("get", {id: board})).canvas).toEqual(saved);
        await visibleCanvas(page).locator("[data-type=canvas-add-database]").click();
        const picker = page.locator("[data-key=canvas-reference-picker] .b3-dialog__content:visible").last();
        await picker.locator("[data-type=reference-search]").fill("Places");
        await picker.getByText("Places", {exact: true}).first().click();
        await expect(visibleCanvas(page).locator(`[data-database-id="${id}"][data-ref-id="${blockID}"]`)).toHaveCount(1);
        const surface = visibleCanvas(page);
        const contextBlock = await surface.evaluate(el => el.closest("[data-subtype=scribli-canvas]").dataset.nodeId);
        const rev = (await canvas("get", {id: board})).revision;
        const recordSourceRevision = (await read()).revision;
        const request = {id: board, contextBlock, revision: rev, refID: record(b)};
        await expect(canvas("link_record", {...request, contextBlock: blockID})).rejects.toThrow(/embedding/);
        await expect(canvas("link_record", {...request, replaceNode: saved.nodes.find(n => n.scribli.refID === record(a)).id})).rejects.toThrow(/endpoint/);
        await expect(canvas("link_record", {...request, refID: record(await newNodeID(scribli))})).rejects.toThrow(/unavailable/);
        const choose = async title => {
            await picker.locator("[data-type=reference-search]").fill(title);
            await picker.getByText(title, {exact: true}).press("Enter");
        };
        await surface.locator("[data-type=canvas-add-record]").click();
        await choose("Unknown");
        await expect(surface.locator(`[data-ref-id="${record(b)}"]`)).toHaveCount(2);
        const added = (await canvas("get", {id: board})).canvas.nodes.at(-1);
        expect(added.scribli).toMatchObject({kind: "record", refID: record(b), notebook, label: "Unknown"});
        await expect(canvas("link_record", request)).rejects.toThrow(/changed/);
        const placed = surface.locator(`.scribli-canvas__node[data-node-id="${added.id}"]`);
        await placed.locator("[data-type=canvas-node-edit-info]").click();
        await choose("Beyond range");
        await expect(placed).toHaveAttribute("data-ref-id", record(c));
        const after = await canvas("get", {id: board});
        expect(after.canvas.edges).toEqual(saved.edges);
        expect(after.canvas.nodes.at(-1)).toMatchObject({id: added.id, x: added.x, y: added.y, text: "Beyond range"});
        const changed = await canvas("link_record", {...request, revision: after.revision, replaceNode: added.id, label: "Ignored"});
        expect(changed.node).toMatchObject({id: added.id, text: "Unknown"});
        expect((await read()).revision).toBe(recordSourceRevision);
        await visibleCanvas(page).locator(`[data-ref-id="${record(a)}"] [data-type=canvas-open-node]`).click();
        await expect(page.locator(".record-page h2")).toHaveText("Equator");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Database reciprocal replacements update both directions for self and external records", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Relations register", "Relations fixture");
        const create = async name => {
            const blockID = await newNodeID(scribli);
            const {id} = await database("create", {name, blockID});
            await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
            return id;
        };
        const id = await create("Projects");
        const add = async (owner, content) => (await database("item_add", {id: owner, content, detached: true})).itemID;
        const project = await add(id, "Main project");
        const sibling = await add(id, "Other project");
        for (const dest of [id, await create("Tasks")]) {
            const a = await add(dest, "Alpha");
            const b = await add(dest, "Beta");
            const c = await add(dest, "Gamma");
            const {keyID} = await database("key_add", {id, name: "Links", type: "relation"});
            const back = await newNodeID(scribli);
            await api("/api/transactions", {reqId: Date.now(), transactions: [{doOperations: [{
                action: "updateAttrViewColRelation", avID: id, keyID, id: dest, backRelationKeyID: back, isTwoWay: true, format: "Links", name: "Projects"
            }]}]});
            const read = async () => (await api("/api/av/getAttributeView", {id: dest})).av.keyValues.find(k => k.key.id === back);
            await expect.poll(async () => !!await read()).toBe(true);
            const set = (itemID, blockIDs) => database("item_update", {id, keyID, itemID, value: JSON.stringify({type: "relation", relation: {blockIDs}})});
            const refs = async item => ((await read()).values.find(v => v.blockID === item)?.relation.blockIDs || []).sort();
            await set(project, [a, b]);
            await set(sibling, [a]);
            await set(project, [b, c]);
            expect(await refs(a)).toEqual([sibling]);
            expect(await refs(b)).toEqual([project]);
            expect(await refs(c)).toEqual([project]);
            await set(project, [a]);
            expect(await refs(a)).toEqual([sibling, project].sort());
            expect(await refs(b)).toEqual([]);
            expect(await refs(c)).toEqual([]);
            await expect(set(project, [await newNodeID(scribli)])).rejects.toThrow(/not found/);
            expect(await refs(a)).toEqual([sibling, project].sort());
            await set(project, []);
            expect(await refs(a)).toEqual([sibling]);
            const constrain = async (owner, field, validation) => {
                const {revision} = (await database("describe", {id: owner})).database;
                const batch = {revision, schema: {action: "validate", keyID: field, validation}};
                const {plan} = (await database("preview_cells", {id: owner, batch})).batch;
                return api("/api/knowledge/call", {notebook, object: `database:${owner}`, action: "apply_cells", batch: {...batch, plan}});
            };
            if (dest === id) {
                await set(project, [sibling]);
                await openDoc(scribli, host, "Relations register");
                const embedded = visibleEditor(page).locator(`.av[data-av-id="${id}"]`);
                await embedded.locator("[data-type=av-more]").click({force: true});
                await page.locator(".av__panel [data-type=database-catalog]").click();
                const explorer = page.locator(".database-catalog");
                await explorer.getByText("Manage fields", {exact: true}).click();
                await explorer.getByLabel("Field operation").selectOption("validate");
                await explorer.getByLabel("Field", {exact: true}).selectOption(keyID);
                await explorer.getByLabel("Use as parent field", {exact: false}).check();
                await explorer.getByText("Preview changes", {exact: true}).click();
                await explorer.getByText("Apply field change", {exact: true}).click();
                await explorer.getByText("Show hierarchy", {exact: true}).click();
                await expect(explorer.locator("[data-depth='2'] button")).toHaveText("Main project");
                const describe = async () => (await database("describe", {id, includeItems: true})).database;
                const tree = await describe();
                expect(tree.hierarchies[keyID].find(item => item.itemID === project)).toEqual({itemID: project, parentID: sibling, depth: 2});
                await expect(set(a, [project])).rejects.toThrow(/hierarchy cycle/);
                await expect(set(project, [b, c])).rejects.toThrow(/too many links/);
                expect((await describe()).revision).toBe(tree.revision);
                await page.keyboard.press("Escape");
                await expect(explorer).toHaveCount(0);
            } else {
                await constrain(id, keyID, {maxLinks: 1});
                await constrain(dest, back, {maxLinks: 1});
                const files = () => [id, dest].map(owner => fs.readFileSync(path.join(scribli.workspace, "data", "storage", "av", `${owner}.json`)));
                const before = files();
                await expect(set(project, [b, c])).rejects.toThrow(/too many links/);
                await expect(set(project, [a])).rejects.toThrow(/too many links/);
                expect(files()).toEqual(before);
                await set(project, [b]);
                expect(await refs(b)).toEqual([project]);
                const knowledge = await branchClient(page, {notebook}, "knowledge");
                const linkAt = async owner => (await database("describe", {id: owner, includeLinks: true})).database.links.find(link =>
                    [link.from, link.to].includes(`record:${dest}:${b}`) && [link.from, link.to].includes(`record:${id}:${project}`));
                const edge = await linkAt(id);
                expect((await linkAt(dest)).id).toBe(edge.id);
                const initial = await knowledge("get");
                const defined = await knowledge("define", {revision: initial.revision, field: {name: "Allocation", type: "number"}});
                const field = defined.fields.find(f => f.name === "Allocation");
                const unchanged = files();
                const embedded = visibleEditor(page).locator(`.av[data-av-id="${id}"]`);
                await embedded.locator("[data-type=av-more]").click({force: true});
                await page.locator(".av__panel [data-type=database-catalog]").click();
                const explorer = page.locator(".database-catalog");
                await explorer.getByText("Database links", {exact: true}).click();
                await explorer.locator(`button[title="${edge.id}"]`).click();
                const panel = page.locator(".knowledge");
                await panel.getByLabel("Allocation").fill("25");
                await panel.getByRole("button", {name: "Save", exact: true}).click();
                await expect(panel.getByRole("button", {name: "Clear", exact: true})).toBeVisible();
                const stored = await api("/api/knowledge/call", {notebook, action: "get", object: edge.id});
                expect(stored.objects[0].properties[field.id]).toBe(25);
                const query = await knowledge("query", {query: {kind: "relationship", relation: "native", from: edge.from, to: edge.to}});
                expect(query.total).toBe(1);
                expect(query.objects[0].properties[field.id]).toBe(25);
                expect(files()).toEqual(unchanged);
                await page.keyboard.press("Escape");
                await expect(panel).toHaveCount(0);
                await page.keyboard.press("Escape");
                await expect(explorer).toHaveCount(0);
                await set(project, []);
                await expect(knowledge("get", {object: edge.id})).rejects.toThrow();
                await set(project, [b]);
                const fresh = await linkAt(dest);
                expect(fresh.id).not.toBe(edge.id);
                expect((await knowledge("get", {object: fresh.id})).objects[0].properties[field.id]).toBeUndefined();
                const remove = {id: dest, itemIDs: [b, c].join(",")};
                const preview = () => database("preview_removal", {...remove, operation: "item_remove"});
                const stale = await preview();
                await set(project, []);
                await expect(database("item_remove", {...remove, plan: stale.plan})).rejects.toThrow(/changed/);
                await set(project, [b]);
                const reviewed = await preview();
                expect(reviewed.impact).toMatchObject({rows: 2, links: 1});
                await database("item_remove", {...remove, plan: reviewed.plan});
                await expect(database("item_remove", {...remove, plan: reviewed.plan})).rejects.toThrow();
                expect(await linkAt(id)).toBeUndefined();
                expect(await refs(a)).toEqual([sibling]);
                const key = {operation: "key_remove", id, notebook, keyID, removeRelationDest: true};
                const paired = await api("/api/av/previewRemoval", key);
                expect(paired.fields).toBe(2);
                await api("/api/av/applyRemoval", {...key, plan: paired.plan});
                expect(await read()).toBeUndefined();
                expect((await database("describe", {id})).database.fields.some(f => f.id === keyID)).toBe(false);
            }
        }
        await openDoc(scribli, host, "Relations register");
        await expect(visibleEditor(page).locator(`.av[data-av-id="${id}"]`)).toContainText("Other project");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Database validation checks existing records and protects native and reviewed edits", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Validation register", "Validation fixture");
        const blockID = await newNodeID(scribli);
        const {id} = await database("create", {name: "Review scores", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID} = await database("key_add", {id, name: "Score", type: "number"});
        const first = await database("item_add", {id, content: "First", detached: true});
        const second = await database("item_add", {id, content: "Second", detached: true});
        const number = content => ({type: "number", number: {content, isNotEmpty: true}});
        const set = (itemID, n) => database("item_update", {id, itemID, keyID, value: JSON.stringify(number(n))});
        await set(first.itemID, 0);
        await set(second.itemID, 5);
        await openDoc(scribli, host, "Validation register");
        const embedded = visibleEditor(page).locator(`.av[data-av-id="${id}"]`);
        await expect(embedded).toContainText("Second");
        await embedded.locator("[data-type=av-more]").click({force: true});
        await page.locator(".av__panel [data-type=database-catalog]").click();
        const explorer = page.locator(".database-catalog");
        await expect(explorer.locator("h2")).toHaveText("Review scores");
        await explorer.getByText("Manage fields", {exact: true}).click();
        await explorer.getByLabel("Field operation").selectOption("validate");
        await explorer.getByLabel("Field", {exact: true}).selectOption(keyID);
        await explorer.getByLabel("Unique nonblank values").check();
        await explorer.getByLabel("Whole numbers only").check();
        await explorer.getByLabel("Minimum").fill("1");
        await explorer.getByLabel("Maximum", {exact: true}).fill("10");
        const preview = () => explorer.getByText("Preview changes", {exact: true}).click();
        const file = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        const before = fs.readFileSync(file);
        await preview();
        await expect(explorer.locator("[role=status]")).toContainText("minimum is 1");
        expect(fs.readFileSync(file)).toEqual(before);
        await explorer.getByLabel("Minimum").fill("0");
        await preview();
        await explorer.getByText("Apply field change", {exact: true}).click();
        await expect(explorer.getByText("Manage fields", {exact: true})).toBeVisible();
        const db = (await database("describe", {id})).database;
        expect(db.fields.find(f => f.id === keyID).scribliValidation).toEqual({unique: true, integer: true, minimum: 0, maximum: 10});
        const protectedBytes = fs.readFileSync(file);
        await expect(set(second.itemID, 0)).rejects.toThrow(/duplicate values/);
        await expect(api("/api/av/setAttributeViewBlockAttr", {avID: id, itemID: first.itemID, keyID, value: number(11)})).rejects.toThrow(/maximum is 10/);
        await expect(database("preview_cells", {id, batch: {revision: db.revision, changes: [{itemID: first.itemID, keyID, value: 2.5}]}})).rejects.toThrow(/whole number/);
        const legacy = (a, b) => api("/api/av/batchSetAttributeViewBlockAttrs", {avID: id, values: [
            {keyID, itemID: first.itemID, value: number(a)}, {keyID, itemID: second.itemID, value: number(b)}
        ]});
        await expect(legacy(3, 12)).rejects.toThrow(/maximum is 10/);
        expect(fs.readFileSync(file)).toEqual(protectedBytes);
        const batch = {revision: db.revision, changes: [{itemID: first.itemID, keyID, value: 5}, {itemID: second.itemID, keyID, value: 0}]};
        const {plan} = (await database("preview_cells", {id, batch})).batch;
        await database("apply_cells", {id, batch: {...batch, plan}});
        const native = (await api("/api/av/getAttributeView", {id})).av;
        expect(native.keyValues.find(c => c.key.id === keyID).values.find(v => v.blockID === first.itemID).number.content).toBe(5);
        await legacy(0, 5);
        const swapped = (await database("render", {id})).rows;
        expect(swapped.find(r => r.id === first.itemID).cells.find(c => c.keyID === keyID).typed).toBe(0);
        expect(swapped.find(r => r.id === second.itemID).cells.find(c => c.keyID === keyID).typed).toBe(5);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Database schema previews preserve field identities, source values and native layouts", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Schema register", "Schema fixture");
        const blockID = await newNodeID(scribli);
        const {id, viewID} = await database("create", {name: "Field tests", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {itemID} = await database("item_add", {id, content: "First", detached: true});
        const views = [viewID];
        for (const layout of ["calendar", "gallery", "kanban"]) views.push((await database("view_add", {id, layout})).viewID);
        await openDoc(scribli, host, "Schema register");
        await expect(visibleEditor(page).locator(`.av[data-av-id="${id}"]`)).toContainText("First");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Database explorer", {exact: true}).last().click();
        const explorer = page.locator(".database-catalog");
        await explorer.locator("input").fill("Field tests");
        const manage = () => explorer.getByText("Manage fields", {exact: true}).click();
        const preview = () => explorer.getByText("Preview changes", {exact: true}).click();
        const confirm = () => explorer.getByText("Apply field change", {exact: true}).click();
        const read = async () => (await database("describe", {id})).database;
        const file = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        await manage();
        const original = fs.readFileSync(file);
        await explorer.getByPlaceholder("New field name").fill("Estimate");
        await preview();
        await expect(explorer.locator("[role=status]")).toContainText("Estimate");
        expect(fs.readFileSync(file)).toEqual(original);
        await confirm();
        await expect(explorer.locator("main table")).not.toHaveCount(0);
        const keyID = (await read()).fields.find(f => f.name === "Estimate").id;
        const set = value => database("item_update", {id, itemID, keyID, value: JSON.stringify({type: "text", text: {content: value}})});
        await set("001");
        const schema = {action: "convert", keyID, name: "Hours", type: "number"};
        const invalid = {revision: (await read()).revision, schema};
        await expect(database("preview_cells", {id, batch: invalid})).rejects.toThrow(/round-trips/);
        expect((await read()).revision).toBe(invalid.revision);
        await set("12.5");
        const before = fs.readFileSync(file);
        await explorer.getByText("Refresh", {exact: true}).click();
        await manage();
        await explorer.getByLabel("Field operation").selectOption("convert");
        await explorer.getByLabel("Field", {exact: true}).selectOption(keyID);
        await explorer.getByLabel("Type", {exact: true}).selectOption("number");
        await explorer.getByPlaceholder("New field name").fill("Hours");
        await preview();
        await expect(explorer.locator("[role=status]")).toContainText("12.5");
        await confirm();
        await expect(explorer.locator("main h2")).toHaveText("Field tests");
        const converted = await read();
        const newID = converted.fields.find(f => f.name === "Hours").id;
        expect(newID).not.toBe(keyID);
        for (const selected of views) {
            const cells = (await database("render", {id, viewID: selected})).rows[0].cells;
            expect(cells.find(c => c.keyID === newID).typed).toBe(12.5);
            expect(cells.find(c => c.keyID === keyID).typed).toBe("12.5");
        }
        const apply = async batch => {
            const {plan} = (await database("preview_cells", {id, batch})).batch;
            return (await api("/api/knowledge/call", {notebook, action: "apply_cells", object: `database:${id}`, batch: {...batch, plan}})).batch;
        };
        const renamed = await apply({revision: converted.revision, schema: {action: "rename", keyID: newID, name: "Time"}});
        expect((await read()).fields.find(f => f.name === "Time").id).toBe(newID);
        const restored = await apply({revision: renamed.revision, undo: true});
        expect(restored.revision).toBe(converted.revision);
        await apply({revision: restored.revision, undo: true});
        expect(fs.readFileSync(file)).toEqual(before);
        const template = await database("key_add", {id, name: "Summary", type: "template"});
        await api("/api/transactions", {reqId: Date.now(), transactions: [{doOperations: [{
            action: "updateAttrViewColTemplate", id: template.keyID, avID: id, data: "Time: .action{.Estimate}", type: "template"
        }]}]});
        const summary = async () => (await database("render", {id, viewID})).rows[0].cells.find(c => c.keyID === template.keyID).value;
        await expect.poll(summary).toBe("Time: 12.5");
        const migrated = await apply({revision: (await read()).revision, schema: {action: "rename", keyID, name: "Duration"}});
        expect(migrated.changes).toHaveLength(2);
        expect(await summary()).toBe("Time: 12.5");
        await set("17");
        await expect.poll(summary).toBe("Time: 17");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Database import history retries, switches reviewed receipts and retires stale approvals", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const client = await branchClient(page, {notebook}, "knowledge");
        const create = async name => {
            const kit = {newDocument: name, import: {format: "csv", data: `Title,Count\n${name} one,1\n${name} two,2`}};
            const plan = await client("preview_kit", {kit});
            const result = await client("apply_kit", {kit, revision: plan.revision, plan: plan.kit.plan});
            return result.kit.impact[0].database;
        };
        const first = await create("Red ledger");
        const second = await create("Blue ledger");
        const rows = async id => (await api("/api/av/renderAttributeView", {id})).view.rows.map(row => row.id);
        const before = await rows(first);
        await page.locator("#barWorkspace").click();
        await page.locator('#commonMenu [data-id="dataMigration"]:visible').click();
        await page.locator('[data-type="table-import"]:visible').click();
        const target = page.getByRole("combobox", {name: "Target notebook"});
        await expect(target).toBeFocused();
        await target.selectOption(notebook);
        await page.locator(".b3-dialog").filter({has: target}).getByRole("button", {name: "Confirm"}).click();
        const wizard = page.locator(".table-import");
        const history = wizard.locator("details").filter({hasText: "Database import history"});
        const failOnce = () => page.route("**/api/knowledge/desktop", route => route.fulfill({
            json: {code: -1, msg: "Simulated history failure", data: null},
        }), {times: 1});
        await failOnce();
        await history.locator("summary").click();
        await expect(wizard.getByRole("alert")).toContainText("Simulated history failure");
        await history.getByRole("button", {name: "Retry"}).click();
        const red = history.locator("section").filter({hasText: "Red ledger"});
        const blue = history.locator("section").filter({hasText: "Blue ledger"});
        const review = section => section.getByRole("button", {name: "Review rollback"});
        const apply = history.getByRole("button", {name: "Apply", exact: true});
        await review(red).click();
        await expect(red).toContainText("Records affected: (2)");
        await review(blue).click();
        await expect(blue).toContainText("Records affected: (2)");
        await expect(apply).toHaveCount(1);
        await blue.getByRole("button", {name: "Cancel"}).click();
        await expect(review(blue)).toBeFocused();
        await expect(apply).toHaveCount(0);
        await review(blue).click();
        await expect(apply).toBeVisible();
        await failOnce();
        await apply.click();
        await expect(wizard.getByRole("alert")).toContainText("Simulated history failure");
        await expect(apply).toHaveCount(0);
        expect(await rows(second)).toHaveLength(2);
        await review(blue).click();
        await apply.click();
        await expect(blue).toContainText("Imported records rolled back.");
        await expect(review(blue)).toBeDisabled();
        expect(await rows(second)).toEqual([]);
        expect(await rows(first)).toEqual(before);
    } finally {
        await app.close({preserveArtifacts: true});
    }
});

test("Table import creates a reviewed child database and binds approvals to actual data", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, notebook, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const host = await createDoc(scribli, "Incoming files", "Drop here");
        await openDoc(scribli, host, "Incoming files");
        const drop = await page.evaluateHandle(() => {
            const dt = new DataTransfer();
            dt.items.add(new File(["Name;Code;Qty;Due;Done;Status\nA;0001;0;2026-04-01;false;Ready\nB;0002;12;2026-04-02;true;Waiting"], "Orders.csv", {type: "text/csv"}));
            return dt;
        });
        await visibleEditor(page).locator("[data-type=NodeParagraph]").first().dispatchEvent("drop", {dataTransfer: drop});
        const wizard = page.locator(".table-import");
        await expect(wizard.getByLabel("New document and database name")).toHaveValue("Orders");
        await wizard.getByText("Map columns").click();
        const col = i => wizard.getByLabel(`Destination column ${i}`, {exact: true});
        for (const [i, value] of ["title", "text", "number", "date", "checkbox"].entries()) await expect(col(i + 1)).toHaveValue(value);
        await col(6).selectOption("select");
        await wizard.getByLabel("Save mapping as (optional)").fill("Order mapping");
        await wizard.getByText("Preview changes").click();
        await expect(wizard.getByText("Import (2)")).toBeVisible();
        await wizard.getByLabel("New field name 3").fill("Units");
        await expect(wizard.getByText("Import (2)")).toHaveCount(0);
        await wizard.getByText("Preview changes").click();
        const applied = page.waitForResponse(r => r.url().endsWith("/api/knowledge/desktop") && r.request().postDataJSON().action === "apply_kit");
        await wizard.getByText("Import (2)").click();
        const result = await (await applied).json();
        expect(result.code, result.msg).toBe(0);
        const {parentID, impact} = result.data.kit;
        expect(parentID).toBe(host);
        const id = impact[0].database;
        await expect(visibleEditor(page).locator(`.av[data-av-id="${id}"]`)).toContainText("0001");
        const db = await branchClient(page, {notebook}, "database");
        const schema = (await db("describe", {id})).database;
        expect(schema.detached).toBe(2);
        expect(schema.fields.find(f => f.name === "Units").type).toBe("number");
        const client = await branchClient(page, {notebook}, "knowledge");
        const kit = {newDocument: "From JSON", import: {format: "json", data: '[{"title":"One","n":0},{"title":"Two","n":2}]'}};
        const preview = await client("preview_kit", {kit});
        expect(preview.kit.impact[0].records).toBe(2);
        const apply = data => client("apply_kit", {revision: preview.revision, plan: preview.kit.plan, kit: {...kit, import: {...kit.import, data}}});
        await expect(apply(kit.import.data.replace("Two", "Three"))).rejects.toThrow(/preview changed/);
        const copy = await apply(kit.import.data);
        const read = await api("/api/av/renderAttributeView", {id: copy.kit.impact[0].database});
        expect(read.view.rows).toHaveLength(2);
        const history = (await client("preview_kit", {kit: {importHistory: true}})).kit.history;
        expect(history.find(r => r.database === id).profile).toBe("Order mapping");
        await expect(client("preview_kit", {kit: {...kit, newDocument: "Copy"}})).rejects.toThrow(/already imported/);
        const linked = {newDocument: "Airtable links", import: {format: "csv", data: "Title,Target\nTask,One", links: [{column: 1, database: copy.kit.impact[0].database}]}};
        const install = async input => {
            const checked = await client("preview_kit", {kit: input});
            return (await client("apply_kit", {kit: input, revision: checked.revision, plan: checked.kit.plan})).kit.impact[0].database;
        };
        const childID = await install(linked);
        const xl = path.join(scribli.artifactDir, "xl");
        fs.mkdirSync(path.join(xl, "_rels"), {recursive: true});
        fs.mkdirSync(path.join(xl, "worksheets"));
        fs.writeFileSync(path.join(xl, "workbook.xml"), "<workbook><sheets><sheet name='Blank' id='a'/><sheet name='Orders' id='b'/></sheets></workbook>");
        fs.writeFileSync(path.join(xl, "_rels", "workbook.xml.rels"), "<Relationships><Relationship Id='a' Target='worksheets/a.xml'/><Relationship Id='b' Target='worksheets/b.xml'/></Relationships>");
        fs.writeFileSync(path.join(xl, "worksheets", "a.xml"), "<worksheet><sheetData/></worksheet>");
        fs.writeFileSync(path.join(xl, "styles.xml"), "<styleSheet><cellXfs><xf numFmtId='0'/><xf numFmtId='10'/><xf numFmtId='22'/></cellXfs></styleSheet>");
        fs.writeFileSync(path.join(xl, "worksheets", "b.xml"), `<worksheet><sheetData>
            <row>${["Name", "Units", "Total", "Share", "Meeting", "Combined", "Discount", "Running total"].map(h => `<c t="inlineStr"><is><t>${h}</t></is></c>`).join("")}</row>
            <row><c t="inlineStr"><is><t>Parts</t></is></c><c r="B2"><v>3</v></c><c r="C2"><f t="shared" si="0">B2*4</f><v>12</v></c>
            <c r="D2" s="1"><v>0.25</v></c><c r="E2" s="2"><v>45292.5</v></c><c r="F2"><f>SUM(B2:C2)</f><v>15</v></c>
            <c r="G2"><f>IF(AND(B2>4,C2>15),ROUND(PRODUCT(SUM(B2:C2),12.5%),2),0)</f><v>0</v></c><c r="H2"><f>SUM($B$2:B2)</f><v>3</v></c></row>
            <row><c t="inlineStr"><is><t>Labor</t></is></c><c r="B3"><v>2</v></c><c r="C3"><f t="shared" si="0"/><v>8</v></c>
            <c r="D3" s="1"><v>0.75</v></c><c r="E3" s="2"><v>45293.5</v></c><c r="F3"><f>SUM(B3:C3)</f><v>10</v></c>
            <c r="G3"><f>IF(AND(B3>4,C3>15),ROUND(PRODUCT(SUM(B3:C3),12.5%),2),0)</f><v>0</v></c><c r="H3"><f>SUM($B$2:B3)</f><v>5</v></c></row>
            </sheetData></worksheet>`);
        await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", "Compress-Archive -LiteralPath xl -DestinationPath sheet.zip"], {cwd: scribli.artifactDir});
        const workbook = {format: "xlsx", allTables: true, data: fs.readFileSync(path.join(scribli.artifactDir, "sheet.zip")).toString("base64")};
        const inspection = await client("preview_kit", {kit: {import: {...workbook, inspect: true}}});
        expect(inspection.kit.import.tables[0].cachedColumns).toEqual([7]);
        expect(inspection.kit.import.tables[0].formulas.map(f => f.column)).toEqual([2, 5, 6]);
        const spreadsheet = await install({newDocument: "Calculated workbook", import: {...workbook, liveFormulas: true}});
        const calculated = (await db("describe", {id: spreadsheet, includeItems: true})).database;
        const units = calculated.fields.find(f => f.name === "Units").id;
        expect(calculated.fields.find(f => f.name === "Total").scribliFormula).toContain(units);
        expect(calculated.fields.find(f => f.name === "Share").numberFormat).toBe("percent");
        expect(calculated.fields.find(f => f.name === "Meeting").type).toBe("date");
        expect(calculated.fields.find(f => f.name === "Combined").scribliFormula).toContain(units);
        expect(calculated.fields.find(f => f.name === "Discount").scribliFormula).toContain(units);
        await db("item_update", {id: spreadsheet, itemID: calculated.items[0].id, keyID: units, value: JSON.stringify({type: "number", number: {content: 7, isNotEmpty: true}})});
        const update = await api("/api/av/renderAttributeView", {id: spreadsheet});
        expect(update.view.rows[0].cells.some(c => c.value?.number?.content === 28)).toBe(true);
        expect(update.view.rows[0].cells.some(c => c.value?.number?.content === 35)).toBe(true);
        expect(update.view.rows[0].cells.some(c => c.value?.number?.content === 4.38)).toBe(true);
        expect(update.view.rows[0].cells.some(c => c.value?.number?.content === 3)).toBe(true);
        expect(update.view.rows[1].cells.some(c => c.value?.number?.content === 10)).toBe(true);
        const stream = {job: "a".repeat(64), part: 1, total: 3};
        const streamed = await install({newDocument: "Streamed records", import: {format: "csv", data: "Name,Code\nFirst,001", stream}});
        const progress = async () => (await db("describe", {id: streamed, includeItems: true})).database;
        const original = await progress();
        const part = {format: "csv", data: "Name,Code\nSecond,002", stream: {...stream, part: 2}};
        const reviewPart = async (revision, transfer) => (await db("preview_cells", {id: streamed, batch: {revision, transfer}})).batch;
        const mapping = (await reviewPart(original.revision, {...part, mode: "inspect"})).transfer;
        expect(mapping.completed).toBe(1);
        const next = {...part, mode: "append", fields: mapping.fields};
        const repeated = {...next, data: "Name,Code\nFirst,001\nFirst,001\nSecond,002"};
        expect((await reviewPart(original.revision, {...repeated, mode: "inspect", fields: undefined})).transfer.duplicates).toBe(2);
        await expect(reviewPart(original.revision, repeated)).rejects.toThrow(/duplicate rows/);
        const accepted = await reviewPart(original.revision, {...repeated, allowDuplicate: true});
        expect(accepted.changes.length).toBeGreaterThan(0);
        await expect(reviewPart(original.revision, {...next, stream: {...stream, part: 3}})).rejects.toThrow(/next unprocessed/);
        const proposedPart = await reviewPart(original.revision, next);
        await db("apply_cells", {id: streamed, batch: {revision: original.revision, transfer: next, plan: proposedPart.plan}});
        const resumed = await progress();
        expect(resumed.items).toHaveLength(2);
        await expect(reviewPart(resumed.revision, next)).rejects.toThrow(/next unprocessed/);
        const undoPart = {revision: resumed.revision, undo: true};
        const undoPlan = (await db("preview_cells", {id: streamed, batch: undoPart})).batch.plan;
        await db("apply_cells", {id: streamed, batch: {...undoPart, plan: undoPlan}});
        expect((await progress()).revision).toBe(original.revision);
        expect((await reviewPart(original.revision, {...part, mode: "inspect"})).transfer.duplicates || 0).toBe(0);
        const appendPart = async (revision, transfer) => {
            const {plan} = await reviewPart(revision, transfer);
            return (await db("apply_cells", {id: streamed, batch: {revision, transfer, plan}})).batch.revision;
        };
        const secondJob = {job: "b".repeat(64), part: 1, total: 2};
        const mid = await appendPart(original.revision, {...next, stream: secondJob});
        const rollbackJob = (revision, job) => ({revision, undo: true, undoStream: job});
        const partial = (await db("preview_cells", {id: streamed, batch: rollbackJob(mid, secondJob.job)})).batch;
        const last = await appendPart(mid, {...next, stream: {...secondJob, part: 2}, data: "Name,Code\nThird,003"});
        await expect(db("apply_cells", {id: streamed, batch: {...rollbackJob(last, secondJob.job), plan: partial.plan}})).rejects.toThrow();
        await expect(db("preview_cells", {id: streamed, batch: rollbackJob(last, stream.job)})).rejects.toThrow(/chain/);
        const all = rollbackJob(last, secondJob.job);
        const checked = (await db("preview_cells", {id: streamed, batch: all})).batch;
        expect(checked.changes.map(d => d.before)).toEqual(["Third", "Second"]);
        await db("apply_cells", {id: streamed, batch: {...all, plan: checked.plan}});
        expect((await progress()).revision).toBe(original.revision);
        const linkedSchema = (await db("describe", {id: childID})).database;
        expect(linkedSchema.fields.find(f => f.type === "relation").relation.avID).toBe(copy.kit.impact[0].database);
        await expect(db("preview_cells", {id: history[0].database, batch: {revision: history[0].revision, undo: true}})).rejects.toThrow(/references these imported rows/);
        const board = {lists: [{id: "q", name: "Queue", pos: 20}, {id: "empty", name: "Waiting", pos: 10}],
            members: [{id: "lead", fullName: "Alex"}, {id: "reviewer", fullName: "Alex", username: "alex2"}],
            customFields: [{id: "pts", name: "Points", type: "number"}, {id: "p", name: "Priority", type: "list",
                options: [{id: "1", value: {text: "Urgent"}}, {id: "2", value: {text: "Later"}}]}],
            actions: [{type: "commentCard", date: "2026-01-02", memberCreator: {fullName: "Alex"}, data: {card: {id: "alpha"}, text: "Keep this comment"}}],
            cards: [{id: "alpha", idList: "q", name: "Test", due: "2027-01-02T00:00:00Z", labels: [{name: "Red"}],
                customFieldItems: [{idCustomField: "pts", value: {number: "17"}}, {idCustomField: "p", idValue: "1"}]}],
            checklists: [{idCard: "alpha", name: "Test steps", checkItems: [{id: "step", name: "Confirm", state: "complete", idMember: "reviewer", due: "2027-01-01T16:30:00Z"}]}]};
        const boardID = await install({newDocument: "Trello board", import: {format: "trello", data: JSON.stringify(board)}});
        const trello = (await db("describe", {id: boardID})).database;
        expect(trello.detached).toBe(2);
        const members = trello.fields.find(f => f.name === "Members");
        expect(members.type).toBe("mSelect");
        expect(members.options.map(o => o.name)).toEqual(["Alex", "Alex (alex2)"]);
        expect(trello.fields.find(f => f.name === "Points").type).toBe("number");
        expect(trello.fields.find(f => f.name === "Priority").options.map(o => o.name)).toEqual(["Urgent", "Later"]);
        expect(trello.fields.find(f => f.name === "List").options.map(o => o.name)).toEqual(["Waiting", "Queue", "Checklist"]);
        expect(trello.views.find(v => v.layout === "calendar").dateKey).toBe(trello.fields.find(f => f.name === "Due").id);
        const table = await api("/api/av/renderAttributeView", {id: boardID});
        expect(JSON.stringify(table.view.rows)).toContain("Alex: Keep this comment");
        const step = table.view.rows.find(row => row.cells.some(c => c.value?.text?.content === "step"));
        expect(step.cells.some(c => c.value?.mSelect?.[0]?.content === "Alex (alex2)")).toBe(true);
        expect(step.cells.some(c => c.value?.date?.content === Date.parse("2027-01-01T16:30:00Z"))).toBe(true);
        expect(trello.views.some(v => v.layout === "kanban")).toBe(true);
        const kanban = trello.views.find(v => v.layout === "kanban");
        const rendered = await api("/api/av/renderAttributeView", {id: boardID, viewID: kanban.id});
        const lanes = rendered.view.groups.map(g => g.groupValue.mSelect?.[0]?.content).filter(Boolean);
        expect(lanes).toEqual(["Waiting", "Queue", "Checklist"]);
        const grouped = {newDocument: "Project portfolio", import: {format: "csv", allTables: true, profile: "Portfolio",
            tables: [{name: "Teams", data: "Name,Code\nAlpha,001\nBeta,002"}, {name: "Tasks", data: "Name,Teams,Days\nPlan,\"Alpha, Beta\",2",
                columns: [{name: "Task", type: "title"}, {name: "Owners", type: "mSelect"}, {name: "Duration", type: "number"}]}],
            relations: [{from: "Tasks", columns: ["Teams"], to: "Teams", keys: ["Name"], multiple: true}]}};
        const proposed = await client("preview_kit", {kit: grouped});
        const approve = input => client("apply_kit", {kit: input, revision: proposed.revision, plan: proposed.kit.plan});
        const changed = structuredClone(grouped);
        changed.import.tables[0].data = changed.import.tables[0].data.replace("001", "003");
        await expect(approve(changed)).rejects.toThrow(/preview changed/);
        const renamed = structuredClone(grouped);
        renamed.import.tables[1].columns[2].name = "Weeks";
        await expect(approve(renamed)).rejects.toThrow(/preview changed/);
        const created = (await approve(grouped)).kit;
        const [teams, tasks] = created.impact.map(t => t.database);
        const inspectGroup = async id => (await db("describe", {id, includeItems: true})).database;
        const teamInfo = await inspectGroup(teams);
        const taskInfo = await inspectGroup(tasks);
        expect(taskInfo.fields.find(f => f.name === "Duration").type).toBe("number");
        expect(taskInfo.fields.find(f => f.name === "Owners").options.map(o => o.name)).toEqual(["Alpha", "Beta"]);
        const portfolio = (await client("preview_kit", {kit: {importHistory: true}})).kit.history.filter(h => h.profile === "Portfolio");
        expect(portfolio).toHaveLength(2);
        expect(portfolio.find(h => h.database === tasks).columns[2]).toMatchObject({name: "Duration", type: "number"});
        const forward = taskInfo.fields.find(f => f.type === "relation");
        const reverse = teamInfo.fields.find(f => f.type === "relation");
        expect(forward.relation.backKeyID).toBe(reverse.id);
        expect(reverse.relation.backKeyID).toBe(forward.id);
        const taskRows = (await api("/api/av/renderAttributeView", {id: tasks})).view.rows;
        expect(JSON.stringify(taskRows)).toContain(teamInfo.items[0].id);
        expect(JSON.stringify(taskRows)).toContain(teamInfo.items[1].id);
        const undoGroup = {rollbackImport: created.document};
        const checkUndo = await client("preview_kit", {kit: undoGroup});
        expect(checkUndo.kit.impact.map(t => t.records)).toEqual([2, 1]);
        const clearGroup = () => client("apply_kit", {kit: undoGroup, revision: checkUndo.revision, plan: checkUndo.kit.plan});
        await clearGroup();
        await expect(clearGroup()).rejects.toThrow();
        for (const id of [teams, tasks]) {
            const empty = await inspectGroup(id);
            expect(empty.items || []).toHaveLength(0);
            expect(empty.fields.some(f => f.type === "relation")).toBe(true);
        }
        const batch = {revision: history.find(r => r.database === id).revision, undo: true};
        const rollback = (await db("preview_cells", {id, batch})).batch;
        await db("apply_cells", {id, batch: {...batch, plan: rollback.plan}});
        expect((await inspectGroup(id)).items || []).toHaveLength(0);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("SQLite group maps circular foreign keys and keeps an empty table through rollback", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false});
    const {page, artifactDir} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        const host = await createDoc(scribli, "Group landing", "Drop here");
        await openDoc(scribli, host, "Group landing");
        const file = path.join(artifactDir, "Portfolio.sqlite");
        const {DatabaseSync} = require("node:sqlite");
        const database = new DatabaseSync(file);
        database.exec(`PRAGMA foreign_keys=OFF; CREATE TABLE teams(code INTEGER PRIMARY KEY, lead TEXT REFERENCES people);
            CREATE TABLE people(name TEXT COLLATE NOCASE PRIMARY KEY, team TEXT REFERENCES teams);
            CREATE TABLE inventory(code TEXT, qty INTEGER);
            INSERT INTO teams VALUES(1,'JANE'); INSERT INTO people VALUES('Jane','001')`);
        database.close();
        const drop = await page.evaluateHandle(bytes => {
            const dt = new DataTransfer();
            dt.items.add(new File([Uint8Array.from(bytes)], "Portfolio.sqlite"));
            return dt;
        }, Array.from(fs.readFileSync(file)));
        await visibleEditor(page).locator("[data-type=NodeParagraph]").first().dispatchEvent("drop", {dataTransfer: drop});
        const wizard = page.locator(".table-import");
        await wizard.getByText("Import related tables together").click();
        await wizard.locator("input[multiple]").setInputFiles([
            {name: "Teams.csv", mimeType: "text/csv", buffer: Buffer.from("Name,Code\nAlpha,001\nBeta,002")},
            {name: "Tasks.csv", mimeType: "text/csv", buffer: Buffer.from("Name,Teams,Days\nPlan,\"Alpha, Beta\",2")},
        ]);
        await wizard.getByText("Map CSV files", {exact: true}).click();
        await expect(wizard.getByLabel("Teams / Destination column 2")).toHaveValue("text");
        await expect(wizard.getByLabel("Tasks / Destination column 3")).toHaveValue("number");
        await wizard.getByLabel("Tasks / Destination column 2").selectOption("mSelect");
        await wizard.getByLabel("Tasks / New field name 2").fill("Owners");
        await wizard.getByText("Preview changes").click();
        await expect(wizard.getByText("Tasks.Teams -> Teams.Name")).toBeVisible();
        await expect(wizard.getByText("Import (3)")).toBeVisible();
        await wizard.getByLabel("Tasks / New field name 2").fill("Assignees");
        await expect(wizard.getByText("Import (3)")).toHaveCount(0);
        await wizard.getByText("Map all SQLite tables").click();
        await expect(wizard.getByText("teams.lead -> people.name")).toBeVisible();
        await wizard.getByText("Preview changes").click();
        const applied = page.waitForResponse(r => r.url().endsWith("/api/knowledge/desktop") && r.request().postDataJSON().action === "apply_kit");
        await wizard.getByText("Import (2)").click();
        const result = await (await applied).json();
        expect(result.code, result.msg).toBe(0);
        const {notebook} = result.data;
        const {impact, document} = result.data.kit;
        expect(impact.map(t => t.records)).toEqual([0, 1, 1]);
        const tableRows = async index => (await scribli.api("/api/av/renderAttributeView", {id: impact[index].database})).view.rows;
        const [person] = await tableRows(1);
        const [team] = await tableRows(2);
        const peers = row => row.cells.filter(cell => cell.value?.relation).map(cell => cell.value.relation.blockIDs);
        expect(peers(person)).toEqual([[team.id], [team.id]]);
        expect(peers(team)).toEqual([[person.id], [person.id]]);
        expect(person.cells.some(cell => cell.value?.block?.content === "001" || cell.value?.text?.content === "001")).toBe(true);
        const client = await branchClient(page, {notebook}, "knowledge");
        const kit = {rollbackImport: document};
        const preview = await client("preview_kit", {kit});
        await page.locator("#barWorkspace").click();
        await page.locator('#commonMenu [data-id="dataMigration"]:visible').click();
        await page.locator('[data-type="table-import"]:visible').click();
        const target = page.getByRole("combobox", {name: "Target notebook"});
        await target.selectOption(notebook);
        await page.locator(".b3-dialog").filter({has: target}).getByRole("button", {name: "Confirm"}).click();
        const ledger = wizard.locator("details").filter({hasText: "Database import history"});
        const summary = ledger.locator("summary");
        await summary.click();
        const reviews = ledger.getByRole("button", {name: "Review rollback"});
        await expect(reviews).toHaveCount(3);
        await reviews.first().click();
        const detail = ledger.getByRole("status");
        await expect(detail).toContainText("all tables");
        for (const entry of preview.kit.impact) await expect(detail).toContainText(`${entry.name}: ${entry.records}`);
        await detail.getByRole("button", {name: "Cancel"}).press("Enter");
        expect(await tableRows(1)).toHaveLength(1);
        await reviews.last().click();
        let release;
        const delay = new Promise(resolve => {release = resolve;});
        await expect(detail.getByRole("button", {name: "Apply"})).toBeVisible();
        await page.route("**/api/knowledge/desktop", async route => {
            await delay;
            await route.continue();
        }, {times: 1});
        try {
            await detail.getByRole("button", {name: "Apply"}).click();
            await expect(wizard).toContainText("Applying rollback...");
            await page.keyboard.press("Escape");
            await expect(wizard.locator("xpath=ancestor::*[contains(@class,'b3-dialog--open')]")).toHaveCount(1);
        } finally {
            release();
        }
        const completed = ledger.getByText("Imported records rolled back.", {exact: true});
        await expect(completed).toHaveCount(3);
        await summary.click();
        await expect(completed).toHaveCount(0);
        await summary.click();
        await expect(completed).toHaveCount(3);
        for (const control of await reviews.all()) await expect(control).toBeDisabled();
        expect((await client("preview_kit", {kit: {importHistory: true}})).kit.rolledBackGroups).toContain(document);
        await expect(client("apply_kit", {kit, revision: preview.revision, plan: preview.kit.plan})).rejects.toThrow(/already rolled back/);
        const db = await branchClient(page, {notebook}, "database");
        const inventory = (await db("describe", {id: impact[0].database, includeItems: true})).database;
        expect(await tableRows(1)).toHaveLength(0);
        expect(await tableRows(2)).toHaveLength(0);
        expect(inventory.fields.map(f => f.name)).toEqual(expect.arrayContaining(["code", "qty"]));
        expect(inventory.fields.find(f => f.name === "qty").type).toBe("number");
        expect(inventory.items || []).toHaveLength(0);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Notebook migration publishes ENEX attachments and installs an Anki deck", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false});
    const {api, page, artifactDir} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        const run = async (localPath, name, repeated = false) => {
            const {taskID} = await api("/api/import/startObsidianVaultAnalysis", {localPath});
            const wait = async stage => {
                let task;
                await expect.poll(async () => {
                    task = await api("/api/import/getObsidianVaultTask", {taskID});
                    if (task.state === "failed") throw new Error(JSON.stringify(task));
                    return task.state;
                }, {timeout: 30000}).toBe(stage);
                return task;
            };
            const review = await wait("ready");
            expect(review.analysis.export).toBe(true);
            if (name === "Evernote stack") expect(review.analysis.evernoteBooks).toEqual(["Work/Meetings", "Work/Projects"]);
            if (repeated) {
                expect(review.analysis.previousImports).toContain("OneNote lesson");
                await expect(api("/api/import/startObsidianVaultImport", {taskID, notebookName: name})).rejects.toThrow(/repeated/);
            }
            await api("/api/import/startObsidianVaultImport", {taskID, notebookName: name, allowDuplicate: repeated});
            return (await wait("completed")).result;
        };
        const mht = path.join(artifactDir, "Lesson.mht");
        fs.writeFileSync(mht, ["Content-Type: multipart/related; boundary=web", "", "--web", "Content-Type: text/html; charset=utf-8",
            "Content-Location: file:///D:/Lesson.htm", "", "<p>Lesson</p><img src='cid:logo'><a href='Notes.htm'>Notes</a>",
            "--web", "Content-Type: image/png", "Content-ID: <logo>", "Content-Location: diagram.png", "Content-Transfer-Encoding: base64", "", "YWJj",
            "--web", "Content-Type: text/html", "Content-Location: Notes.htm", "", "<p>Second page</p>", "--web--", ""].join("\r\n"));
        expect(await run(mht, "OneNote lesson")).toMatchObject({markdownCount: 2, importedAttachmentCount: 1, convertedLinkCount: 2, preservedUnresolvedCount: 0});
        expect((await run(mht, "OneNote copy", true)).markdownCount).toBe(2);
        const htmlExport = path.join(artifactDir, "Tasks.htm");
        fs.writeFileSync(htmlExport, Buffer.from("\ufeff<p>R\u00e9sum\u00e9</p><p><input type='checkbox' checked>Review</p><img src='data:image/png;base64,YWJj'><object data='data:application/pdf;base64,ZGVm'></object>", "utf16le"));
        const htmlNotes = await run(htmlExport, "Standalone notes");
        expect(htmlNotes).toMatchObject({markdownCount: 1, importedAttachmentCount: 2, convertedLinkCount: 2, preservedUnresolvedCount: 0});
        const htmlDir = path.join(scribli.workspace, "data", htmlNotes.notebookID);
        const editable = fs.readdirSync(htmlDir, {recursive: true}).filter(f => f.endsWith(".sy"))
            .map(f => fs.readFileSync(path.join(htmlDir, f), "utf8")).find(raw => JSON.parse(raw).Properties.title === "Tasks");
        expect(editable).toContain("R\u00e9sum\u00e9");
        expect(editable).toContain("NodeTaskListItemMarker");
        expect(editable).not.toContain("base64,");
        if (process.env.SCRIBLI_ONE_FIXTURE) {
            // onenote.rs parser sample "New Section 1.one", not part of our distribution.
            const one = path.join(artifactDir, "Section.one");
            fs.copyFileSync(process.env.SCRIBLI_ONE_FIXTURE, one);
            const pkg = path.join(artifactDir, "Course.onepkg");
            await promisify(execFile)("makecab.exe", [one, pkg]);
            for (const input of [one, pkg]) {
                const importedSection = await run(input, `Native ${path.extname(input).slice(1)}`);
                expect(importedSection).toMatchObject({markdownCount: 1, importedAttachmentCount: 2});
                const dir = path.join(scribli.workspace, "data", importedSection.notebookID);
                const pageData = fs.readdirSync(dir, {recursive: true}).filter(f => f.endsWith(".sy"))
                    .map(f => fs.readFileSync(path.join(dir, f), "utf8")).find(raw => JSON.parse(raw).Properties.title === "Test Page");
                expect(pageData).toContain("ABCDEF");
                expect(pageData).toContain("NodeTable");
                expect(pageData).toContain("https://example.com");
                expect(pageData).toContain("strong");
                expect(pageData).not.toContain("HYPERLINK");
                expect(pageData).toContain(".jpg");
                expect(pageData).toContain(".svg");
                expect(pageData).not.toContain("media/one-");
                const receipt = JSON.parse(fs.readFileSync(path.join(dir, ".scribli", "import.json"), "utf8"));
                const [layoutID] = Object.keys(receipt.layouts);
                expect(pageData).toContain(layoutID);
                const layout = await getCanvas(scribli, layoutID);
                expect(layout.scribli.title).toBe("Test Page");
                expect(layout.nodes.some(n => n.text?.includes("ABCDEF") && n.x === 48 && n.height > 100)).toBe(true);
                expect(layout.nodes.some(n => n.file?.startsWith("assets/") && n.file.endsWith(".svg"))).toBe(true);
                const handwriting = layout.nodes.find(n => n.scribli?.kind === "ink");
                expect(handwriting.scribli.ink.strokes.length).toBeGreaterThan(0);
                expect(handwriting.scribli.ink.strokes[0].points.length).toBeGreaterThan(3);
                expect(JSON.stringify(layout)).not.toContain("media/one-");
                const archiveRequest = {notebook: importedSection.notebookID};
                await api("/api/import/archiveNotebookImport", archiveRequest);
                await api("/api/canvas/call", {action: "add_node", id: layoutID, node: {type: "text", text: "Edited layout"}});
                await expect(api("/api/import/archiveNotebookImport", archiveRequest)).rejects.toThrow(/Canvas changed/);
            }
        }
        if (process.env.SCRIBLI_ONE_LINK_FIXTURE) {
            const links = path.join(artifactDir, "Links.one");
            fs.copyFileSync(process.env.SCRIBLI_ONE_LINK_FIXTURE, links);
            const linkBook = await run(links, "Multilingual links");
            const dir = path.join(scribli.workspace, "data", linkBook.notebookID);
            const pages = fs.readdirSync(dir, {recursive: true}).filter(f => f.endsWith(".sy"))
                .map(f => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
            const local = pages.find(doc => doc.Properties.title === "\u98ce\u666f");
            const source = JSON.stringify(pages.find(doc => doc.Properties.title.includes("Web view")));
            expect(source).not.toContain("HYPERLINK");
            expect(source.split(local.ID)).toHaveLength(3);
            expect(source).toContain("block-ref");
            expect(JSON.stringify(pages)).toContain("https://zh.wikipedia.org/");
            expect(JSON.stringify(pages)).toContain("88D803A5");
        }
        if (process.env.SCRIBLI_INK_FIXTURE) {
            const ink = path.join(artifactDir, "Handwriting.one");
            fs.copyFileSync(process.env.SCRIBLI_INK_FIXTURE, ink);
            const inkBook = await run(ink, "Handwritten pages");
            const dir = path.join(scribli.workspace, "data", inkBook.notebookID);
            const pages = fs.readdirSync(dir, {recursive: true}).filter(f => f.endsWith(".sy"))
                .map(f => fs.readFileSync(path.join(dir, f), "utf8"));
            const written = pages.find(raw => raw.includes("Hello World"));
            expect(written.match(/\.svg/g)).toHaveLength(1);
            expect(written).toContain(".jpg");
            const original = createHash("sha256").update(written).digest("hex");
            const boards = JSON.parse(fs.readFileSync(path.join(dir, ".scribli", "import.json"), "utf8")).layouts;
            const boardID = Object.keys(boards).find(key => written.includes(key));
            const canvas = await branchClient(page, {}, "canvas");
            const snapshot = await canvas("get", {id: boardID});
            const inkNode = snapshot.canvas.nodes.find(n => n.scribli?.kind === "ink");
            const source = path.join(scribli.workspace, "data", inkNode.file);
            const svg = fs.readFileSync(source);
            const strokes = inkNode.scribli.ink.strokes;
            expect(strokes.length).toBeGreaterThan(60);
            const update = () => canvas("update", {id: boardID, revision: snapshot.revision, canvas: snapshot.canvas});
            strokes.push(strokes[0]);
            await expect(update()).rejects.toThrow(/stroke/);
            strokes.pop();
            strokes[0].color = "#164177";
            await update();
            const edited = await getCanvas(scribli, boardID);
            expect(edited.nodes.find(n => n.id === inkNode.id).scribli.ink.strokes[0].color).toBe("#164177");
            expect(fs.readFileSync(source).equals(svg)).toBe(true);
            const saved = fs.readdirSync(dir, {recursive: true}).find(f => f.endsWith(`${JSON.parse(written).ID}.sy`));
            expect(createHash("sha256").update(fs.readFileSync(path.join(dir, saved))).digest("hex")).toBe(original);
            expect(pages.some(raw => JSON.parse(raw).Properties.title === "Test Page (2)")).toBe(true);
        }
        const enex = path.join(artifactDir, "sample.enex");
        fs.writeFileSync(enex, "<en-export><note><title>Archive</title><content><![CDATA[<en-note><div>Saved note</div><en-media type=\"image/png\" hash=\"900150983cd24fb0d6963f7d28e17f72\"/></en-note>]]></content><resource><data>YWJj</data><mime>image/png</mime></resource></note></en-export>");
        const guid = "12345678-1234-4321-a321-123456789abc";
        fs.writeFileSync(enex, fs.readFileSync(enex, "utf8")
            .replace("Saved note", `<a href="evernote:///view/37/s1/${guid}/${guid}/">Saved note</a>`)
            .replace("<resource>", "<tag>Ideas</tag><tag>Draft</tag><note-attributes><author>Ada</author><reminder-time>20280203T120000Z</reminder-time></note-attributes><resource>")
            .replace("</en-export>", `<note><title>Reference</title><guid>${guid}</guid><content><![CDATA[<en-note>Related page</en-note>]]></content></note></en-export>`));
        const evernote = await run(enex, "Evernote test");
        expect(evernote.importedAttachmentCount).toBe(1);
        expect(evernote.convertedLinkCount).toBe(2);
        const properties = async notebook => (await api("/api/knowledge/call", {notebook, action: "preview_kit", kit: {importHistory: true}})).kit.history;
        const reminder = (await properties(evernote.notebookID))[0];
        const reminderDB = (await api("/api/knowledge/call", {notebook: evernote.notebookID, action: "describe_database", object: `database:${reminder.database}`})).database;
        expect(reminderDB.views.some(v => v.layout === "calendar")).toBe(true);
        expect(reminderDB.fields.find(f => f.name === "Done").type).toBe("checkbox");
        expect(reminderDB.fields.find(f => f.name === "Tags").type).toBe("mSelect");
        const meetings = await api("/api/av/renderAttributeView", {id: reminder.database});
        expect(meetings.view.rows.flatMap(row => row.cells).some(cell => cell.value?.date?.content === Date.parse("2028-02-03T12:00:00Z") && !cell.value.date.isNotTime)).toBe(true);
        const work = path.join(artifactDir, "Work");
        fs.mkdirSync(work);
        const [projectNote, meetingNote] = fs.readFileSync(enex, "utf8").split("</note><note>");
        fs.writeFileSync(path.join(work, "Projects.enex"), `${projectNote}</note></en-export>`);
        const recognition = Buffer.from('<recoIndex><item><t w="10">Miss</t><t w="98">Legible</t></item></recoIndex>').toString("base64");
        fs.writeFileSync(path.join(work, "Meetings.enex"), `<en-export><note>${meetingNote.replace("Reference", "Archive").replace("</note>",
            `<resource><data>ZGVm</data><mime>image/png</mime><recognition>${recognition}</recognition></resource></note>`)}`);
        await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", "Compress-Archive -LiteralPath Work -DestinationPath books.zip"], {cwd: artifactDir});
        const books = await run(path.join(artifactDir, "books.zip"), "Evernote stack");
        expect(books).toMatchObject({markdownCount: 2, importedAttachmentCount: 4, convertedLinkCount: 3});
        const stackRoot = path.join(scribli.workspace, "data", books.notebookID);
        const pages = fs.readdirSync(stackRoot, {recursive: true}).filter(f => f.endsWith(".sy"))
            .map(f => JSON.parse(fs.readFileSync(path.join(stackRoot, f), "utf8")));
        const notes = pages.filter(d => d.Properties.title === "Archive");
        expect(notes).toHaveLength(2);
        const related = notes.find(d => JSON.stringify(d).includes("Related page"));
        expect(JSON.stringify(related)).toContain("Legible");
        expect(JSON.stringify(related)).not.toContain("Miss");
        const project = notes.find(d => d !== related);
        expect(JSON.stringify(project)).toContain(related.ID);
        expect(JSON.stringify(project)).not.toContain("evernote:///");
        for (const doc of notes) {
            const file = JSON.stringify(doc).match(/assets\/[^"\\]+\.png/)[0];
            expect(fs.readFileSync(path.join(scribli.workspace, "data", file), "utf8")).toBe(doc === related ? "def" : "abc");
        }
        const [index] = await properties(books.notebookID);
        const stackDB = (await api("/api/knowledge/call", {notebook: books.notebookID, action: "describe_database", object: `database:${index.database}`})).database;
        expect(stackDB.fields.map(field => field.name)).toEqual(expect.arrayContaining(["Evernote stack", "Evernote notebook"]));
        expect(stackDB.views.some(v => v.layout === "calendar")).toBe(true);
        await api("/api/import/archiveNotebookImport", {notebook: books.notebookID});
        fs.mkdirSync(path.join(artifactDir, "Notes"));
        fs.writeFileSync(path.join(artifactDir, "Notes", "Projects.csv"), "Title,Code,Cost,Assigned,Deadline\nNew,0003,3.75,true,2028-03-01\nDone,0004,0,false,2028-03-02");
        fs.writeFileSync(path.join(artifactDir, "Notes", "Index.md"), "[Projects](Projects.csv)");
        await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", "Compress-Archive -LiteralPath Notes -DestinationPath notes.zip"], {cwd: artifactDir});
        const archive = await run(path.join(artifactDir, "notes.zip"), "Notion export");
        const ledger = await api("/api/knowledge/call", {notebook: archive.notebookID, action: "preview_kit", kit: {importHistory: true}});
        expect(ledger.kit.history[0]).toMatchObject({name: "Projects", rows: 2});
        const native = await api("/api/av/renderAttributeView", {id: ledger.kit.history[0].database});
        expect(JSON.stringify(native.view.rows)).toContain("0003");
        const checkColumns = async (notebook, database) => {
            const {fields} = (await api("/api/knowledge/call", {notebook, action: "describe_database", object: `database:${database}`})).database;
            expect(Object.fromEntries(fields.map(f => [f.name, f.type]))).toMatchObject({
                Code: "text", Cost: "number", Assigned: "checkbox", Deadline: "date",
            });
        };
        await checkColumns(archive.notebookID, ledger.kit.history[0].database);
        const team = "11111111111111111111111111111111";
        fs.mkdirSync(path.join(artifactDir, "Notes", "Projects"));
        fs.writeFileSync(path.join(artifactDir, "Notes", "Projects", `New ${team}.md`), "---\npriority: 3\npinned: false\ncode: '0001'\n---\n\nNew page");
        fs.writeFileSync(path.join(artifactDir, "Notes", "Tasks.csv"), `Name,Project\nWrite,New (https://www.notion.so/New-${team})`);
        const sourceView = path.join(artifactDir, "Notes", `Books ${"3".repeat(32)}`);
        fs.writeFileSync(`${sourceView}_all.csv`, "Name,Code,Status\nAlpha,001,Read\nBeta,002,Waiting\nGamma,003,Waiting");
        fs.writeFileSync(`${sourceView}.csv`, "Code,Name\n002,Beta");
        await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", "Compress-Archive -LiteralPath Notes -DestinationPath linked.zip"], {cwd: artifactDir});
        const linked = await run(path.join(artifactDir, "linked.zip"), "Linked export");
        const history = await properties(linked.notebookID);
        expect(history.filter(h => h.group)).toHaveLength(3);
        const bookID = history.find(h => h.name === "Books").database;
        const booksInfo = (await api("/api/knowledge/call", {notebook: linked.notebookID, action: "describe_database", object: `database:${bookID}`})).database;
        const exportedView = booksInfo.views.find(view => view.name === "Exported view");
        const visibleBooks = async () => (await api("/api/av/renderAttributeView", {id: bookID, viewID: exportedView.id})).view.rows;
        const selectedBooks = await visibleBooks();
        expect(selectedBooks).toHaveLength(1);
        expect(JSON.stringify(selectedBooks)).toContain("002");
        const allBooks = (await api("/api/av/renderAttributeView", {id: bookID})).view.rows;
        expect(allBooks).toHaveLength(3);
        const updateBook = await branchClient(page, {notebook: linked.notebookID}, "database");
        const membership = booksInfo.fields.find(field => field.name === "In exported view");
        const bookSchema = (await updateBook("describe", {id: bookID})).database;
        const subset = bookSchema.views.find(view => view.id === exportedView.id);
        expect(subset.hidden).toContain(booksInfo.fields.find(field => field.name === "Status").id);
        expect(subset.hidden).not.toContain(booksInfo.fields.find(field => field.name === "Code").id);
        await updateBook("item_update", {id: bookID, itemID: allBooks.find(row => JSON.stringify(row).includes("Gamma")).id,
            keyID: membership.id, value: JSON.stringify({type: "checkbox", checkbox: {checked: true}})});
        await expect.poll(async () => (await visibleBooks()).length).toBe(2);
        await expect(api("/api/import/archiveNotebookImport", {notebook: linked.notebookID})).rejects.toThrow(/changed/);
        const fields = history.find(h => h.name === "Note properties");
        const catalog = (await api("/api/knowledge/call", {notebook: linked.notebookID, action: "describe_database", object: `database:${fields.database}`})).database;
        expect(catalog.fields.find(f => f.name === "priority").type).toBe("number");
        expect(catalog.fields.find(f => f.name === "pinned").type).toBe("checkbox");
        expect(catalog.fields.find(f => f.name === "code").type).toBe("text");
        const projects = history.find(h => h.name === "Projects");
        await checkColumns(linked.notebookID, projects.database);
        const projectRows = (await api("/api/av/renderAttributeView", {id: projects.database})).view.rows;
        expect(JSON.stringify(projectRows)).toContain("scribli://blocks/");
        const boardDir = path.join(artifactDir, "Board");
        fs.mkdirSync(path.join(boardDir, "attachments", "photo"), {recursive: true});
        fs.writeFileSync(path.join(boardDir, "attachments", "photo", "file.txt"), "Packaged attachment");
        fs.writeFileSync(path.join(boardDir, "board.json"), JSON.stringify({name: "Local board", lists: [{id: "in", name: "Incoming"}],
            cards: [{id: "test", idList: "in", name: "Read", attachments: [{id: "photo", name: "file.txt", url: "https://example.invalid/remote"}]}]}));
        await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", "Compress-Archive -LiteralPath Board -DestinationPath board.zip"], {cwd: artifactDir});
        const board = await run(path.join(artifactDir, "board.zip"), "Trello package");
        expect(board.importedAttachmentCount).toBe(2);
        const boardTable = (await properties(board.notebookID))[0];
        expect(boardTable.name).toBe("Local board");
        const boardRows = (await api("/api/av/renderAttributeView", {id: boardTable.database})).view.rows;
        expect(JSON.stringify(boardRows)).toContain("scribli://blocks/");
        const boardData = path.join(scribli.workspace, "data", board.notebookID);
        expect(fs.readdirSync(boardData, {recursive: true}).filter(f => f.endsWith(".sy")).some(f =>
            /assets\/file-[a-z0-9-]+\.txt/.test(fs.readFileSync(path.join(boardData, f), "utf8")))).toBe(true);
        const source = path.join(artifactDir, "collection.anki2");
        const {DatabaseSync} = require("node:sqlite");
        const database = new DatabaseSync(source);
        database.exec(`CREATE TABLE col(crt,decks);INSERT INTO col VALUES(1704067200,'{"1":{"name":"Course"}}');
            CREATE TABLE cards(id,did,ord,queue,due,ivl,reps,lapses,nid,type,odid,odue,data);INSERT INTO cards VALUES(1,9,0,-1,-10,10,4,1,2,2,1,30,'{"s":7.8,"d":6.25}');
            CREATE TABLE revlog(id,cid,ease,ivl,type);INSERT INTO revlog VALUES(1704100000000,1,1,-60,0),(1704200000000,1,3,2,1),(1704300000000,1,0,1,4),(1705800000000,1,4,10,1);
            CREATE TABLE notes(id,flds,tags);INSERT INTO notes VALUES(2,'Question'||char(31)||'Answer','quiz')`);
        database.close();
        const apkg = path.join(artifactDir, "course.apkg");
        await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", "Compress-Archive -LiteralPath collection.anki2 -DestinationPath course.zip"], {cwd: artifactDir});
        fs.renameSync(path.join(artifactDir, "course.zip"), apkg);
        expect((await run(apkg, "Course notes")).markdownCount).toBe(1);
        const course = (await api("/api/riff/getRiffDecks")).find(d => d.name === "Course");
        expect(course.size).toBe(1);
        const reviews = await api("/api/riff/study", {action: "history", deckID: course.id});
        expect(reviews.reviews.map(r => r.rating)).toEqual([4, 3, 1]);
        expect(reviews.reviews[0]).toMatchObject({reviewed: 1705800000, scheduledDays: 10});
        const notebooks = await branchClient(page, {}, "notebook");
        const imported = (await notebooks("imports")).imports;
        const checkpoint = imported.find(r => r.cards === 1).studyBackup;
        expect(checkpoint).toBeTruthy();
        const snapshot = await api("/api/riff/study", {action: "preview_restore", backupID: checkpoint, revision: reviews.revision});
        expect(snapshot.reviewDiff).toMatchObject({unchanged: 3, liveOnly: 0, backupOnly: 0});
        const study = await branchClient(page, {deckID: course.id}, "study");
        const paused = await study("cards");
        expect(paused.cards[0].pausedUntil).toBe(-1);
        expect(paused.decks.find(d => d.id === course.id).due).toBe(0);
        const resume = {cardID: paused.cards[0].id, revision: paused.revision};
        await expect(study("review", {cardID: resume.cardID, rating: 3, scheduleRevision: paused.cards[0].scheduleRevision})).rejects.toThrow(/paused/);
        const resumePlan = await study("preview_resume", resume);
        const resumed = await api("/api/riff/study", {action: "resume", deckID: course.id, ...resume, plan: resumePlan.plan});
        expect(resumed.cards[0]).toMatchObject({due: paused.cards[0].due, reps: 4, reviews: 3});
        expect(resumed.decks.find(d => d.id === course.id).due).toBe(1);
        await expect(study("resume", {...resume, plan: resumePlan.plan})).rejects.toThrow(/changed/);
        const pause = {...resume, revision: resumed.revision};
        const pausedAgain = await study("pause", {...pause, plan: (await study("preview_pause", pause)).plan});
        expect(pausedAgain.cards[0].pausedUntil).toBe(-1);
        const recovery = await branchClient(page, {}, "study");
        const scope = {importID: imported.find(r => r.cards === 1).notebook, backupID: checkpoint};
        const otherDoc = await createDoc(scribli, "Later study", "Unrelated learning");
        await openDoc(scribli, otherDoc, "Later study");
        const otherBlock = await blockIDByText(page, "Unrelated learning");
        await api("/api/riff/addRiffCards", {deckID: course.id, blockIDs: [otherBlock]});
        const other = (await study("cards")).cards.find(c => c.blockID === otherBlock);
        const rate = c => study("review", {cardID: c.id, rating: 3, scheduleRevision: c.scheduleRevision});
        const reenable = {...resume, revision: (await study("cards")).revision};
        const enabled = await study("resume", {...reenable, plan: (await study("preview_resume", reenable)).plan});
        await rate(enabled.cards[0]);
        const staleArgs = {...scope, revision: (await study("cards")).revision};
        const staleScope = await recovery("preview_restore_import", staleArgs);
        await rate(other);
        await expect(recovery("restore_import", {...staleArgs, plan: staleScope.plan})).rejects.toThrow(/changed/);
        const later = await study("cards", {cardID: other.id});
        const args = {...scope, revision: later.revision};
        await expect(recovery("preview_restore", {revision: args.revision, backupID: checkpoint})).rejects.toThrow(/membership/);
        await expect(recovery("preview_restore_import", {...args, importID: archive.notebookID})).rejects.toThrow(/checkpoint/);
        const scoped = await recovery("preview_restore_import", args);
        expect(scoped.reviewDiff.liveOnly).toBe(1);
        expect(scoped.reviewDiff.unchanged).toBe(3);
        expect(scoped.changedSchedules).toBe(1);
        const recovered = await api("/api/riff/study", {action: "restore_import", ...args, plan: scoped.plan});
        expect(recovered.previous.revision).toBe(args.revision);
        expect((await study("cards", {cardID: other.id})).cards).toEqual(later.cards);
        expect((await study("history", {cardID: other.id})).reviews).toHaveLength(1);
        expect((await study("cards", {cardID: resume.cardID})).cards[0]).toMatchObject({pausedUntil: -1, reviews: 3, reps: 4});
        expect((await study("history", {cardID: resume.cardID})).reviews).toEqual(reviews.reviews);
        const restoredScope = {...scope, revision: recovered.revision};
        expect((await recovery("preview_restore_import", restoredScope)).reviewDiff).toEqual({liveOnly: 0, backupOnly: 0, changed: 0, unchanged: 3});
        await api("/api/riff/removeRiffCards", {deckID: course.id, blockIDs: [paused.cards[0].blockID]});
        await expect(recovery("preview_restore_import", {...scope, revision: (await study("cards")).revision})).rejects.toThrow(/membership/);
        expect((await study("cards", {cardID: other.id})).cards).toEqual(later.cards);
        expect(imported.find(r => r.notebook === archive.notebookID)).toMatchObject({format: "zip", tables: 1, incomplete: false});
        await expect(notebooks("preview_import_archive", {id: imported.find(r => r.cards === 1).notebook})).rejects.toThrow(/study/);
        const item = {id: books.notebookID};
        const first = (await notebooks("preview_import_archive", item)).receipt;
        const boardPreview = (await notebooks("preview_import_archive", {id: board.notebookID})).receipt;
        const boardClient = await branchClient(page, {notebook: board.notebookID}, "database");
        const details = (await boardClient("describe", {id: boardTable.database, includeItems: true})).database;
        await boardClient("item_update", {id: boardTable.database, itemID: details.items[0].id,
            keyID: details.fields.find(f => f.name === "Description").id, value: JSON.stringify({type: "text", text: {content: "Edited after review"}})});
        await expect(notebooks("archive_import", {id: board.notebookID, plan: boardPreview.plan})).rejects.toThrow(/changed/);
        await createDoc({...scribli, notebook: books.notebookID}, "Later work", "Do not archive this");
        await expect(notebooks("archive_import", {...item, plan: first.plan})).rejects.toThrow();
        const receipt = await api("/api/import/archiveNotebookImport", {notebook: archive.notebookID});
        await notebooks("archive_import", {id: archive.notebookID, plan: receipt.plan});
        const removed = (await notebooks("removed")).histories.flatMap(h => h.items).find(i => i.title === "Notion export");
        const restore = (await notebooks("preview_restore", {historyPath: removed.path})).recovery;
        expect(restore).toMatchObject({verified: true, occupied: false, notebook: archive.notebookID});
        expect((await notebooks("imports")).imports.some(r => r.notebook === books.notebookID)).toBe(true);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Database transfers append detached CSV rows and map reordered TSV updates without altering documents", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Transfer register", "Original content");
        const blockID = await newNodeID(scribli);
        const {id} = await database("create", {name: "Import review", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const field = async (name, type) => (await database("key_add", {id, name, type})).keyID;
        const code = await field("Reference", "text");
        const hours = await field("Hours", "number");
        await openDoc(scribli, host, "Transfer register");
        await visibleEditor(page).locator(`.av[data-av-id="${id}"] [data-type=av-more]`).click({force: true});
        await page.locator(".av__panel").getByText("Import CSV / TSV").click();
        const explorer = page.locator(".database-catalog");
        const read = async () => (await database("describe", {id, includeItems: true})).database;
        const before = await read();
        const dir = path.join(scribli.workspace, "data", notebook);
        const doc = path.join(dir, fs.readdirSync(dir, {recursive: true}).find(file => path.basename(file) === `${host}.sy`));
        const original = fs.readFileSync(doc);
        await expect(explorer.getByLabel("Import mode")).toHaveValue("append");
        const data = explorer.getByLabel("Delimited data with headers");
        const map = async value => {
            await explorer.getByLabel("Import file").setInputFiles({name: "records.csv", mimeType: "text/csv", buffer: Buffer.from(value)});
            await expect(data).toHaveValue(value);
            await explorer.getByText("Map columns", {exact: true}).click();
            await explorer.getByLabel("Destination column 1").selectOption("title");
            await explorer.getByLabel("Destination column 3").selectOption(hours);
            await explorer.getByText("Preview changes", {exact: true}).click();
        };
        await map("Name,Reference,Duration\n\"Alpha, beta\",A,0\nReview,B,bad");
        await expect(explorer.locator("[role=status]")).toContainText("row 3");
        expect((await read()).revision).toBe(before.revision);
        await map("Name,Reference,Duration\n\"Alpha, beta\",A,0\nReview,B,3");
        await explorer.getByText("Import (6)", {exact: true}).click();
        await expect(explorer.getByText("CSV and TSV", {exact: true})).toBeVisible();
        const appended = await read();
        expect(appended.detached).toBe(2);
        const ids = appended.items.map(row => row.id);
        const batch = {revision: appended.revision, transfer: {mode: "update", format: "tsv", data: "Code\tTime\nB\t7\nA\t2", fields: [code, hours], match: code}};
        const {plan, changes} = (await database("preview_cells", {id, batch})).batch;
        expect(changes.find(c => c.before === 0).after).toBe(2);
        const apply = () => api("/api/knowledge/call", {action: "apply_cells", notebook, object: `database:${id}`, batch: {...batch, plan}});
        const updated = await apply();
        await expect(database("apply_cells", {id, batch: {...batch, plan}})).rejects.toThrow(/changed|stale/);
        const exported = (await database("preview_cells", {id, batch: {revision: updated.batch.revision, transfer: {mode: "export", format: "csv"}}})).batch.transfer;
        expect(exported.data).toContain("\"Alpha, beta\"");
        expect(exported.data).toContain(",B,7");
        expect(exported.data).toContain(",A,2");
        expect((await read()).items.map(row => row.id)).toEqual(ids);
        expect(fs.readFileSync(doc)).toEqual(original);
        await expect(visibleEditor(page).locator(`.av[data-av-id="${id}"]`)).toContainText("Alpha, beta");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Database bulk edit retries a rejected subset through a new preview and blocks stale Apply", async ({browserName}, testInfo) => {
    expect(browserName).toBe("chromium");
    const app = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = app;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    try {
        await page.locator(".onboarding__close").click();
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const db = await branchClient(page, {notebook}, "database");
        const host = await createDoc(app, "Survey batch", "Observations");
        const blockID = await newNodeID(app);
        const {id} = await db("create", {name: "Samples", blockID});
        await insertBlock(app, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID} = await db("key_add", {id, name: "Depth", type: "number"});
        const ids = [];
        for (const content of ["Upper", "Middle", "Lower"]) ids.push((await db("item_add", {id, content, detached: true})).itemID);
        const read = async () => (await db("render", {id})).rows.filter(row => row.cells.some(cell =>
            cell.keyID === keyID && cell.typed === 2.5)).map(row => row.id).sort();
        await openDoc(app, host, "Survey batch");
        await expect(visibleEditor(page).locator(`.av[data-av-id="${id}"]`)).toContainText("Lower");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().press("Enter");
        await page.getByText("Database explorer", {exact: true}).last().click();
        const catalog = page.locator(".database-catalog");
        await page.setViewportSize({width: 540, height: 640});
        await catalog.getByRole("searchbox").fill("Samples");
        const button = name => catalog.getByRole("button", {name, exact: true});
        const form = catalog.locator("form");
        const value = form.getByRole("spinbutton", {name: "New value"});
        const rows = form.getByRole("listbox");
        const status = catalog.locator("[role=status]");
        await expect(button("Bulk edit")).toBeVisible();
        let loads = 0, applies = 0, previews = 0;
        await page.route("**/api/knowledge/desktop", async route => {
            const request = route.request().postDataJSON();
            if (request.action === "describe_database" && request.includeItems && ++loads === 1) {
                return route.fulfill({json: {code: -1, msg: "Lookup interrupted"}});
            }
            if (request.action === "preview_cells") previews++;
            if (request.action === "apply_cells" && ++applies === 1) {
                await gate;
                return route.fulfill({json: {code: -1, msg: "Batch rejected"}});
            }
            return route.continue();
        });
        await button("Bulk edit").click();
        await expect(button("Retry")).toBeFocused();
        await button("Retry").press("Enter");
        await expect(form.getByRole("combobox").first()).toBeFocused();
        await rows.selectOption([ids[0], ids[2]]);
        await value.fill("3");
        await value.press("Control+Enter");
        await expect(button("Apply (2)")).toBeVisible();
        await value.fill("2.5");
        await expect(button("Apply (2)")).toHaveCount(0);
        await value.press("Control+Enter");
        await expect(status.locator("tbody tr")).toHaveCount(2);
        await expect(status.locator("tbody td")).toHaveText(["Empty", "2.5", "Empty", "2.5"]);
        await expect(status).not.toContainText("Middle");
        await button("Apply (2)").press("Enter");
        await expect(form).toHaveAttribute("inert", "");
        await expect(button("Cancel")).toBeDisabled();
        await expect(button("Preview last batch undo")).toBeDisabled();
        release();
        await expect(button("Preview again")).toBeFocused();
        await expect(value).toHaveValue("2.5");
        expect(await read()).toEqual([]);
        await button("Preview again").press("Space");
        await expect(button("Apply (2)")).toBeVisible();
        await expect(button("Apply (2)")).toBeInViewport();
        await expect.poll(() => status.locator("tbody td").last().evaluate(el => {
            const rect = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(rect.left + 10, rect.top + rect.height / 2));
        })).toBe(true);
        await page.screenshot({path: path.join(app.artifactDir, "subset-preview.png"), animations: "disabled"});
        expect(await catalog.locator("main").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        expect(applies).toBe(1);
        expect(previews).toBe(3);
        await button("Apply (2)").click();
        await expect(button("Bulk edit")).toBeVisible();
        await expect.poll(read).toEqual([ids[0], ids[2]].sort());
        await button("Bulk edit").click();
        await button("Preview last batch undo").click();
        await expect(button("Undo (2)")).toBeVisible();
        await page.evaluate(() => { window.scribli.config.readonly = true; });
        await button("Undo (2)").click();
        await expect(status).toContainText("Read only");
        await button("Cancel").click();
        await expect(catalog.locator("main h2")).toHaveText("Samples");
        await expect(button("Bulk edit")).toHaveCount(0);
        expect(applies).toBe(2);
        expect(await read()).toEqual([ids[0], ids[2]].sort());
    } finally {
        release();
        await app.close({preserveArtifacts: true});
    }
});

test("Database bulk edits reject stale previews and undo only the reviewed revision", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const host = await createDoc(scribli, "Batch register", "Batch fixture");
        const blockID = await newNodeID(scribli);
        const {id} = await database("create", {name: "Bulk hours", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID} = await database("key_add", {id, name: "Hours", type: "number"});
        for (const content of ["First", "Second"]) await database("item_add", {id, content, detached: true});
        await openDoc(scribli, host, "Batch register");
        await expect(visibleEditor(page).locator(`.av[data-av-id="${id}"]`)).toContainText("Second");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click();
        await page.getByText("Database explorer", {exact: true}).last().click();
        const explorer = page.locator(".database-catalog");
        await explorer.locator("input").fill("Bulk hours");
        const edit = async () => {
            await explorer.getByText("Bulk edit", {exact: true}).click();
            await explorer.getByText("Select all", {exact: true}).click();
            await explorer.locator("input[type=number]").fill("0");
            await explorer.getByText("Preview changes", {exact: true}).click();
            await expect(explorer.locator("[role=status] tbody tr")).toHaveCount(2);
        };
        await edit();
        const read = async () => (await database("describe", {id, includeItems: true})).database;
        const start = await read();
        const changes = start.items.map(({id: itemID}) => ({itemID, keyID, value: 8}));
        const batch = {revision: start.revision, changes};
        const preview = (await database("preview_cells", {id, batch})).batch;
        expect(preview.changes.every(d => d.before === null)).toBe(true);
        const apply = b => api("/api/knowledge/call", {action: "apply_cells", notebook, object: `database:${id}`, batch: b});
        await expect(database("apply_cells", {id, batch: {...batch, changes: changes.slice(1), plan: preview.plan}})).rejects.toThrow(/preview/);
        expect((await read()).revision).toBe(start.revision);
        const committed = await apply({...batch, plan: preview.plan});
        expect(committed.batch.applied).toBe(true);
        await explorer.getByText("Apply (2)", {exact: true}).click();
        await expect(explorer.locator("[role=status]")).toContainText("database changed");
        await explorer.getByText("Cancel", {exact: true}).click();
        await edit();
        await explorer.getByText("Apply (2)", {exact: true}).click();
        await expect(explorer.getByText("Bulk edit", {exact: true})).toBeVisible();
        const numbers = async () => (await database("render", {id})).rows.map(row => row.cells.find(c => c.keyID === keyID).typed);
        expect(await numbers()).toEqual([0, 0]);
        await expect(database("preview_cells", {id, batch: {revision: committed.batch.revision, undo: true}})).rejects.toThrow(/database changed/);
        await explorer.getByText("Bulk edit", {exact: true}).click();
        await explorer.getByText("Preview last batch undo", {exact: true}).click();
        await explorer.getByText("Undo (2)", {exact: true}).click();
        await expect.poll(numbers).toEqual([8, 8]);
        expect((await read()).revision).toBe(committed.batch.revision);
        const date = await database("key_add", {id, name: "Window", type: "date"});
        await explorer.getByText("Refresh", {exact: true}).click();
        await explorer.getByText("Bulk edit", {exact: true}).click();
        await explorer.locator("form select").first().selectOption(date.keyID);
        await explorer.getByLabel("Start date", {exact: true}).fill("2027-02-05");
        await explorer.getByLabel("End date", {exact: true}).fill("2027-02-02");
        await explorer.getByText("Select all", {exact: true}).click();
        await explorer.getByText("Preview changes", {exact: true}).click();
        await expect(explorer.locator("[role=status]")).toContainText("expected date");
        await explorer.getByLabel("End date", {exact: true}).fill("2027-02-08");
        await explorer.getByText("Preview changes", {exact: true}).click();
        await explorer.getByText("Apply (2)", {exact: true}).click();
        await expect(explorer.getByText("Bulk edit", {exact: true})).toBeVisible();
        const range = {start: new Date(2027, 1, 5).getTime(), end: new Date(2027, 1, 8).getTime(), dateOnly: true};
        const rendered = await database("render", {id});
        expect(rendered.rows.map(row => row.cells.find(c => c.keyID === date.keyID).typed)).toEqual([range, range]);
        const native = (await api("/api/av/getAttributeView", {id})).av;
        expect(native.keyValues.find(col => col.key.id === date.keyID).values.map(v => v.date.content2)).toEqual([range.end, range.end]);
        await explorer.getByText("Bulk edit", {exact: true}).click();
        await explorer.getByRole("checkbox", {name: "Paste spreadsheet rows"}).check();
        await explorer.getByText("Select all", {exact: true}).click();
        const sheet = explorer.locator("textarea");
        await sheet.fill("Hours\n4");
        await sheet.press("Control+Enter");
        await expect(explorer.locator("[role=status]")).toContainText("number of selected records");
        const itemOrder = await explorer.locator("form > select option").evaluateAll(options => options.map(o => o.value));
        await sheet.fill(`Hours\t${date.keyID}\n4\t${range.end}\n6\t`);
        await sheet.press("Control+Enter");
        await explorer.getByText("Apply (3)", {exact: true}).click();
        await expect(explorer.getByText("Bulk edit", {exact: true})).toBeVisible();
        const pasted = (await database("render", {id})).rows;
        for (const [index, item] of itemOrder.entries()) {
            const cells = pasted.find(row => row.id === item).cells;
            expect(cells.find(c => c.keyID === keyID).typed).toBe(index === 0 ? 4 : 6);
            expect(cells.find(c => c.keyID === date.keyID).typed.start).toBe(index === 0 ? range.end : range.start);
        }
        const report = {measure: keyID, dateField: date.keyID, from: "2027-02-08"};
        const recent = (await database("report", {id, report})).report;
        expect(recent.total.sum).toBe(4);
        const prior = await api("/api/knowledge/call", {notebook, action: "database_report", object: `database:${id}`,
            report: {measure: keyID, dateField: date.keyID, through: "2027-02-05", revision: recent.revision}});
        expect(prior.report.total.sum).toBe(6);
        await explorer.getByText("Charts and pivots", {exact: true}).click();
        await explorer.getByLabel("Measure", {exact: true}).selectOption(keyID);
        await explorer.getByLabel("Filter by start date").selectOption(date.keyID);
        await explorer.getByLabel("From date").fill("2027-02-08");
        await explorer.getByLabel("Compare through").fill("2027-02-05");
        const chart = explorer.locator(".database-report__chart");
        await expect(chart).toContainText("Change: -2");
        await chart.getByRole("button", {name: /^6 .*2027-02-05/}).click();
        await expect(explorer.locator(".database-report__detail [data-item]")).toHaveAttribute("data-item", itemOrder[1]);
        await chart.getByRole("button", {name: /^4 .*2027-02-08/}).click();
        await expect(explorer.locator(".database-report__detail [data-item]")).toHaveAttribute("data-item", itemOrder[0]);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Database memberships preserve one source in two databases and agree across native layouts", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {}, "database");
        const knowledge = await branchClient(page, {notebook}, "knowledge");
        const host = await createDoc(scribli, "Project register", "Current projects");
        const reference = await createDoc(scribli, "Evidence", "Baseline evidence");
        const project = await createDoc(scribli, "Alpha project", `Preserved passage ((${reference} 'Evidence'))`);
        const rows = [];
        for (const name of ["Projects", "Review queue"]) {
            const blockID = await newNodeID(scribli);
            const {id, viewID} = await database("create", {name, blockID});
            await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
            const {itemID} = await database("item_add", {id, viewID, blockID: project});
            expect(itemID).toBeTruthy();
            expect((await database("item_add", {id, viewID, blockID: project})).itemID).toBe(itemID);
            const mapping = await api("/api/av/getAttributeViewItemIDsByBoundIDs", {avID: id, blockIDs: [project]});
            expect(mapping[project]).toBe(itemID);
            rows.push({id, blockID, viewID, itemID});
        }
        expect(rows[0].itemID).not.toBe(rows[1].itemID);
        const {id, itemID, viewID} = rows[0];
        const tasksBlock = await newNodeID(scribli);
        const {id: tasks} = await database("create", {name: "Delivery tasks", blockID: tasksBlock});
        const cleanup = {operation: "clean", id: tasks};
        const unused = await database("preview_removal", cleanup);
        await insertBlock(scribli, `<div class="av" data-node-id="${tasksBlock}" data-av-id="${tasks}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        await expect(database("clean", {id: tasks, plan: unused.plan})).rejects.toThrow(/unused|changed/);
        const task = (await database("item_add", {id: tasks, content: "Deliver evidence", detached: true})).itemID;
        const done = (await database("key_add", {id: tasks, name: "Done", type: "checkbox"})).keyID;
        await database("item_update", {id: tasks, itemID: task, keyID: done, value: JSON.stringify({type: "checkbox", checkbox: {checked: false}})});
        const owner = (await database("key_add", {id: tasks, name: "Project", type: "relation"})).keyID;
        const back = await newNodeID(scribli);
        await api("/api/transactions", {reqId: Date.now(), transactions: [{doOperations: [{
            action: "updateAttrViewColRelation", avID: tasks, keyID: owner, id, backRelationKeyID: back, isTwoWay: true, format: "Project", name: "Tasks"
        }]}]});
        await expect.poll(async () => (await database("describe", {notebook, id})).database.fields.some(f => f.id === back)).toBe(true);
        await database("item_update", {id: tasks, itemID: task, keyID: owner, value: JSON.stringify({type: "relation", relation: {blockIDs: [itemID]}})});
        const totals = async () => (await database("report", {notebook, id: tasks, report: {measure: done}})).report.total;
        expect((await totals()).sum).toBe(0);
        const {keyID} = await database("key_add", {id, name: "Hours", type: "number"});
        await database("item_update", {id, itemID, keyID, value: JSON.stringify({type: "number", number: {content: 0, isNotEmpty: true}})});
        const databaseFile = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        const captured = fs.readFileSync(databaseFile);
        const moment = new Date(2025, 2, 12, 10, 11, 12);
        const created = String(moment.getTime() / 1000);
        const historical = path.join(scribli.workspace, "history", "2025-03-12-101112-update", "storage", "av");
        fs.mkdirSync(historical, {recursive: true});
        await expect(database("history", {id, created})).rejects.toThrow(/not captured/);
        const old = JSON.parse(captured);
        old.keyValues.find(k => k.key.id === keyID).values[0].number.content = 7;
        old.views[0].sorts = [{column: "unavailable-field", order: "ASC"}];
        fs.writeFileSync(path.join(historical, `${id}.json`), JSON.stringify(old));
        const httpHistory = await api("/api/av/renderHistoryAttributeView", {id, created});
        expect(httpHistory.view.rows[0].cells.find(c => c.value.keyID === keyID).value.number.content).toBe(7);
        const history = await database("history", {id, created});
        expect(history.rows[0].cells.find(c => c.keyID === keyID).typed).toBe(7);
        expect(fs.readFileSync(databaseFile)).toEqual(captured);
        for (const layout of ["table", "gallery", "calendar", "kanban"]) {
            const selected = layout === "table" ? viewID : (await database("view_add", {id, layout})).viewID;
            const before = fs.readFileSync(databaseFile);
            const data = await database("render", {id, viewID: selected});
            expect(fs.readFileSync(databaseFile), layout).toEqual(before);
            expect(data.rows, layout).toHaveLength(1);
            expect(data.rows[0].id, layout).toBe(itemID);
            expect(data.rows[0].blockID, layout).toBe(project);
            expect(data.rows[0].cells.find(c => c.keyID === keyID)?.typed, layout).toBe(0);
        }
        await openDoc(scribli, host, "Project register");
        await visibleEditor(page).locator(`.av[data-av-id="${tasks}"] .av__row[data-id="${task}"] [data-col-id="${done}"] .av__checkbox`).click();
        await expect.poll(async () => (await totals()).sum).toBe(1);
        const schemaChange = async schema => {
            const batch = {revision: (await database("describe", {notebook, id})).database.revision, schema};
            const change = (await database("preview_cells", {notebook, id, batch})).batch;
            if (schema.action === "create") schema.newID = change.fieldID;
            await api("/api/knowledge/call", {notebook, object: `database:${id}`, action: "apply_cells", batch: {...batch, plan: change.plan}});
            return change.fieldID;
        };
        const formula = await schemaChange({action: "create", name: "Remaining", type: "number", formula: `field("${keyID}") + 1`});
        await schemaChange({action: "rename", keyID, name: "Planned effort"});
        expect((await database("render", {id, viewID})).rows[0].cells.find(c => c.keyID === formula).typed).toBe(1);
        for (const row of rows) {
            await expect(visibleEditor(page).locator(`.av[data-av-id="${row.id}"]`)).toContainText("Alpha project");
        }
        const bound = async () => (await knowledge("query", {kind: "record", document: host})).objects.filter(o => o.boundBlock === project);
        await expect.poll(async () => (await bound()).length).toBe(2);
        const catalog = await database("describe", {notebook, id});
        const metadata = await api("/api/knowledge/call", {notebook, action: "describe_database", object: `database:${id}`});
        expect(catalog.database).toEqual(metadata.database);
        expect(catalog.database.revision).toHaveLength(64);
        expect(catalog.database.views.map(v => v.layout)).toEqual(["table", "gallery", "calendar", "kanban"]);
        expect((await database("memberships", {notebook, blockID: project})).total).toBe(2);
        await openDoc(scribli, project, "Alpha project");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Database explorer", {exact: true}).last().click();
        const explorer = page.locator(".database-catalog");
        await explorer.locator("select").selectOption("member");
        await expect(explorer.locator("[data-database]")).toHaveCount(2);
        await explorer.locator("input").fill("Projects");
        // Opening the bound document can refresh cached native title metadata.
        const current = await database("describe", {notebook, id});
        expect(current.database.revision).toBe(require("node:crypto").createHash("sha256").update(fs.readFileSync(databaseFile)).digest("hex"));
        await expect(explorer.locator("main")).toContainText(current.database.revision);
        await expect(explorer.locator("main")).toContainText("Planned effort");
        await expect(explorer.locator("main")).toContainText("Remaining");
        await expect(explorer.locator("main")).toContainText(keyID);
        await expect(explorer.locator("main")).toContainText("Record properties");
        const original = fs.readFileSync(databaseFile);
        const defined = await knowledge("define", {revision: (await knowledge("get")).revision, field: {name: "Estimate", type: "number"}});
        const field = defined.fields.find(f => f.name === "Estimate");
        const source = await knowledge("set", {revision: defined.revision, object: project, field, value: 12});
        const recordID = `record:${id}:${itemID}`;
        await knowledge("set", {revision: source.revision, object: recordID, field, value: 0});
        const request = {includeSources: true, query: {kind: "record", databaseID: id}};
        const records = await knowledge("query", request);
        expect(records.total).toBe(1);
        expect(records.objects[0].properties[field.id]).toBe(0);
        expect(records.objects[0].boundSource.properties[field.id]).toBe(12);
        await explorer.getByText("Records and sources", {exact: true}).click();
        await expect(explorer.locator("main td").first()).toContainText("Estimate: 0");
        await expect(explorer.locator("main td").last()).toContainText("Estimate: 12");
        await explorer.locator(`[data-object="${project}"]`).click();
        const properties = page.locator(".knowledge");
        await properties.getByLabel("Estimate", {exact: true}).fill("18");
        await properties.getByRole("button", {name: "Save", exact: true}).click();
        const query = () => api("/api/knowledge/call", {notebook, action: "query", ...request});
        await expect.poll(async () => (await query()).objects[0].boundSource.properties[field.id]).toBe(18);
        await properties.getByLabel("Object scope").selectOption("record");
        await properties.getByLabel("Limit records to database").selectOption(id);
        await expect(properties.locator(".knowledge__list [data-object]")).toHaveCount(1);
        await expect(properties.locator(".knowledge__list [data-object]")).toHaveAttribute("data-object", recordID);
        await properties.getByText("Filters and totals", {exact: true}).click();
        await properties.getByPlaceholder("Collection name").fill("Scoped estimates");
        await properties.getByText("Save collection", {exact: true}).click();
        await expect.poll(async () => (await knowledge("get")).collections.find(c => c.name === "Scoped estimates")?.query.databaseID).toBe(id);
        const collectionID = (await knowledge("get")).collections.find(c => c.name === "Scoped estimates").id;
        expect((await knowledge("query", {collectionID})).objects.map(o => o.id)).toEqual([recordID]);
        await page.keyboard.press("Escape");
        await explorer.locator("main").getByText("Refresh", {exact: true}).click();
        await expect(explorer.locator("main td").last()).toContainText("Estimate: 18");
        expect((await query()).objects[0].properties[field.id]).toBe(0);
        const second = await knowledge("query", {includeSources: true, query: {kind: "record", databaseID: rows[1].id}});
        expect(second.objects[0].properties[field.id]).toBeUndefined();
        expect(second.objects[0].boundSource.properties[field.id]).toBe(18);
        expect(fs.readFileSync(databaseFile)).toEqual(original);
        await explorer.locator("main").getByText("Cancel", {exact: true}).click();
        await explorer.getByText("Remove fields or memberships", {exact: true}).click();
        await explorer.locator("select[multiple]").selectOption(itemID);
        await explorer.getByText("Review membership removal").click();
        await expect(page.getByText(/Sources to unlink: 1/)).toBeVisible();
        await page.locator("#confirmDialogConfirmBtn").click();
        await expect.poll(async () => (await bound()).map(o => o.nativeID)).toEqual([rows[1].itemID]);
        expect((await database("describe", {notebook, id: tasks, includeLinks: true})).database.links || []).toEqual([]);
        await explorer.locator("input").fill("");
        await explorer.getByText("Refresh", {exact: true}).click();
        await expect(explorer.locator("[data-database]")).toHaveCount(1);
        await expect(explorer.locator("main h2")).toHaveText("Review queue");
        await explorer.locator("main button").last().click();
        await expect(explorer).toHaveCount(0);
        await expect(visibleEditor(page).locator(`.av[data-av-id="${rows[1].id}"]`)).toContainText("Alpha project");
        await openDoc(scribli, project, "Alpha project");
        await expect(visibleEditor(page)).toContainText("Preserved passage");
        await expect(visibleEditor(page).locator(`[data-type~="block-ref"][data-id="${reference}"]`)).toHaveText("Evidence");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Selective history stages snapshot and file text without replacing current metadata or unrelated blocks", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false, localSnapshots: true});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const document = await createDoc(scribli, "Selective recovery", "Earlier **passage**\n\nLost paragraph\n\nSecond loss\n\nUntouched ending");
        await openDoc(scribli, document, "Selective recovery");
        const ids = await visibleEditor(page).locator("[data-type=NodeParagraph]").evaluateAll(nodes => nodes.map(n => n.dataset.nodeId));
        const [first, lost, second, ending] = ids;
        await api("/api/history/createDocHistory", {id: document});
        const query = {query: document, notebook, op: "all", type: 3};
        const created = (await api("/api/history/searchHistory", {...query, page: 1})).histories[0];
        const version = {type: "history", path: (await api("/api/history/getHistoryItems", {...query, created})).items[0].path};
        await api("/api/repo/createSnapshot", {memo: "Earlier chapter"});
        const file = (await api("/api/repo/searchRepoFile", {keyword: document, page: 1})).files[0];
        const snapshot = {type: "snapshot", id: file.fileID, snapshot: file.indexID};
        const client = await branchClient(page, {notebook, document});
        await updateBlock(scribli, first, "New paragraph");
        const stale = await client("preview_restore", {version});
        await api("/api/attr/setBlockAttrs", {id: first, attrs: {"custom-keep": "newer"}});
        await api("/api/block/deleteBlock", {id: lost});
        await api("/api/block/deleteBlock", {id: second});
        await updateBlock(scribli, ending, "Latest ending");
        await expect(client("create", {name: "Obsolete", version, revision: stale.revision, selected: [first]})).rejects.toThrow(/fresh/);
        const preview = await client("preview_restore", {version: snapshot});
        expect(preview.blocks.filter(b => b.action === "insert").map(b => b.id)).toEqual([lost, second]);
        const proposal = await client("create", {name: "Snapshot recovery", version: snapshot, revision: preview.revision, selected: [lost, second]});
        const copies = proposal.blocks.filter(b => b.action === "insert");
        expect(copies[1].after).toBe(copies[0].id);
        expect(copies.every(b => !ids.includes(b.id))).toBe(true);
        const dir = path.join(scribli.workspace, "data", notebook);
        const filePath = path.join(dir, fs.readdirSync(dir, {recursive: true}).find(name => path.basename(name) === `${document}.sy`));
        const current = fs.readFileSync(filePath);
        expect(current.includes("Lost paragraph")).toBe(false);
        expect(current.includes("Latest ending")).toBe(true);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("File history", {exact: true}).last().click();
        await page.locator(`.history__side [data-created="${created}"]`).first().click();
        await page.locator('[data-type="compareVersions"]:visible').click();
        await page.getByText("Restore selected passages", {exact: true}).last().click();
        const choices = page.locator(".history__restore");
        await expect(choices.locator("label")).toHaveCount(4);
        await choices.locator("label").filter({hasText: "Earlier"}).locator("input").check();
        await choices.getByLabel("New branch name").fill("Recover text");
        await page.getByRole("button", {name: "Create review branch (1)"}).click();
        const review = page.locator(".history__branches");
        await expect(review.locator("section[data-state=pending]")).toHaveCount(1);
        expect(fs.readFileSync(filePath)).toEqual(current);
        await review.locator("section[data-state=pending] input").check();
        await review.getByText("Accept selected (1)").click();
        await page.locator("#confirmDialogConfirmBtn").click();
        await expect(review.locator("section[data-state=applied]")).toHaveCount(1);
        expect((await getBlockKramdown(scribli, first)).kramdown).toContain("Earlier **passage**");
        expect((await api("/api/attr/getBlockAttrs", {id: first}))["custom-keep"]).toBe("newer");
        expect((await getBlockKramdown(scribli, ending)).kramdown).toContain("Latest ending");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Reusable passage placement, usage discovery and source repair preserve block identity", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const client = await branchClient(page, {notebook}, "knowledge");
        const document = await createDoc(scribli, "Placement index", "Before quote\n\nAfter quote\n\nShared evidence\n\nCorrected evidence");
        await openDoc(scribli, document, "Placement index");
        const [embedAfter, end, target, embedReplacement] = await visibleEditor(page).locator("[data-type=NodeParagraph]").evaluateAll(nodes => nodes.map(n => n.dataset.nodeId));
        const args = {document, embedAfter, target, embedMode: "pinned"};
        const {revision, plan} = await client("preview_embed", args);
        await expect(client("apply_embed", {...args, embedAfter: end, revision, plan})).rejects.toThrow(/changed/);
        await visibleEditor(page).locator(`[data-node-id="${embedAfter}"]`).hover();
        await page.locator(`.layout__wnd--active .protyle-gutters [data-node-id="${embedAfter}"]:visible`).first().click();
        await page.getByText("Insert reusable passage below", {exact: true}).last().click();
        const editor = page.locator(".reusable-editor");
        await editor.getByLabel("Find a block or paste its ID").fill(target);
        await expect(editor.getByLabel("Passage source")).toHaveValue(target);
        await editor.getByLabel("Passage mode").selectOption("pinned");
        await page.getByRole("button", {name: "Insert reusable passage below"}).click();
        const placement = visibleEditor(page).locator(".reusable-placement");
        await expect(placement).toContainText("Shared evidence");
        const uses = await client("embed_sources", {target});
        expect(uses.objects).toHaveLength(1);
        const object = uses.objects[0].id;
        expect(uses.objects[0]).toMatchObject({document, role: "pinned", boundBlock: target});
        const order = await visibleEditor(page).locator(":scope > [data-node-id]").evaluateAll(nodes => nodes.map(n => n.dataset.nodeId));
        expect(order.slice(0, 3)).toEqual([embedAfter, object, end]);
        await api("/api/history/createDocHistory", {id: document});
        const live = {document, object, target, embedMode: "live"};
        const unpin = await client("preview_embed", live);
        await client("apply_embed", {...live, revision: unpin.revision, plan: unpin.plan});
        await api("/api/block/deleteBlock", {id: target});
        await expect.poll(async () => (await client("embed", {document, object})).embed.missing).toBe(true);
        const broken = (await client("health", {kind: "passage"})).health;
        expect(broken.issues).toContainEqual(expect.objectContaining({object, target}));
        const past = {...live, embedMode: "pinned", embedPastPins: true};
        const pins = await client("preview_embed", past);
        expect(pins.plan).toBeFalsy();
        const prior = await client("preview_embed", {...past, embedVersion: pins.embed.versions[0].id});
        expect(prior.embed.selectedMarkdown).toBe("Shared evidence");
        await placement.getByText("Recover a previous pin").click();
        const versions = editor.getByLabel("Select a saved pin from this document");
        await expect(versions.locator("option").nth(1)).toBeAttached();
        await versions.selectOption({index: 1});
        await expect(editor.locator("[data-latest]")).toHaveText("Shared evidence");
        await page.getByRole("button", {name: "Use reviewed version"}).click();
        await expect(editor).toHaveCount(0);
        await expect(placement).toContainText("Shared evidence");
        const recovered = (await client("embed", {document, object})).embed;
        expect(recovered).toMatchObject({mode: "pinned", missing: true, source: target});
        await expect(client("health", {healthScan: broken.scan})).rejects.toThrow(/findings changed/);
        expect((await api("/api/knowledge/call", {notebook, action: "health", kind: "pin"})).health.issues)
            .toContainEqual(expect.objectContaining({object, target}));
        expect(recovered.pinnedVersion).toBeUndefined();
        const repair = {document, object, target, embedReplacement, embedMode: "live"};
        const checked = await client("preview_embed", repair);
        await expect(client("apply_embed", {...repair, embedReplacement: end, revision: checked.revision, plan: checked.plan})).rejects.toThrow(/changed/);
        await placement.getByText("Change passage source").click();
        await editor.getByLabel("Find a block or paste its ID").fill(embedReplacement);
        await expect(editor.getByLabel("Passage source")).toHaveValue(embedReplacement);
        await editor.getByLabel("Passage mode").selectOption("live");
        await page.getByRole("button", {name: "Use reviewed version"}).click();
        await expect(placement).toContainText("Corrected evidence");
        expect((await client("health", {kind: "pin"})).health.total).toBe(0);
        expect((await client("embed_sources", {target})).objects).toEqual([]);
        const http = await api("/api/knowledge/call", {notebook, action: "embed_sources", target: embedReplacement});
        expect(http.objects[0]).toMatchObject({id: object, document, role: "live"});
        await placement.getByText("Where this passage is used").click();
        await expect(page.locator(".reusable-uses")).toContainText("Placement index");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Snapshot viewer keeps captured passages separate from current placements", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false, localSnapshots: true});
    const {page, api, workspace} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const client = await branchClient(page, {notebook}, "knowledge");
        const source = await createDoc(scribli, "Snapshot origin", "Archived **quotation**");
        await openDoc(scribli, source, "Snapshot origin");
        const target = await visibleEditor(page).locator("[data-type=NodeParagraph]").first().getAttribute("data-node-id");
        const document = await createDoc(scribli, "Snapshot citations", "Editorial notes");
        const save = async (embedMode, object) => {
            const args = {document, target, embedMode, object};
            const {plan, revision} = await client("preview_embed", args);
            return (await client("apply_embed", {...args, plan, revision})).embed;
        };
        const pinned = await save("pinned");
        const live = await save("live");
        await api("/api/repo/createSnapshot", {memo: "Original quotation"});
        await updateBlock(scribli, target, "Current replacement");
        await expect.poll(async () => (await client("embed", {document, object: live.id})).embed.markdown).toBe("Current replacement");
        expect((await save("live", pinned.id)).markdown).toBe("Current replacement");
        const dir = path.join(workspace, "data", notebook);
        const read = id => fs.readFileSync(path.join(dir, fs.readdirSync(dir, {recursive: true}).find(file => path.basename(file) === `${id}.sy`)));
        const original = [read(source), read(document)];
        await page.keyboard.press("Alt+h");
        await page.locator('.item[data-type="repo"]').click();
        const search = page.locator('#historyContainer [data-type="repoSearch"]');
        await search.fill(document);
        await search.press("Enter");
        const item = page.locator('#historyContainer [data-type="searchFileItem"]').filter({hasText: "Snapshot citations"}).first();
        await item.hover();
        await item.locator('[data-type="view"]').click();
        const preview = page.locator(".b3-dialog__content .protyle-wysiwyg:visible").filter({hasText: "Editorial notes"}).last();
        await expect(preview.locator(`[data-node-id="${pinned.id}"]`)).toContainText("Archived **quotation**");
        await expect(preview.locator(`[data-node-id="${live.id}"]`)).toContainText("Live passage text was not saved");
        await expect(preview).not.toContainText("Current replacement");
        await expect(preview.locator(".reusable-placement")).toHaveCount(0);
        expect([read(source), read(document)]).toEqual(original);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Reusable passages follow edits independently and reject a stale pin", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const client = await branchClient(page, {notebook}, "knowledge");
        const source = await createDoc(scribli, "Reusable origin", "Shared **evidence**");
        await openDoc(scribli, source, "Reusable origin");
        const target = await visibleEditor(page).locator("[data-type=NodeParagraph]").first().getAttribute("data-node-id");
        const document = await createDoc(scribli, "Reusable destination", "Keep this paragraph");
        const dir = path.join(scribli.workspace, "data", notebook);
        const filename = id => path.join(dir, fs.readdirSync(dir, {recursive: true}).find(file => path.basename(file) === `${id}.sy`));
        const original = fs.readFileSync(filename(source));
        const dest = filename(document);
        const before = fs.readFileSync(dest);
        const args = {document, target, embedMode: "live"};
        const plan = await client("preview_embed", args);
        expect(fs.readFileSync(dest)).toEqual(before);
        const live = await api("/api/knowledge/call", {notebook, action: "apply_embed", ...args, revision: plan.revision, plan: plan.plan});
        expect(live.embed.markdown).toContain("**evidence**");
        await expect(client("apply_embed", {...args, revision: plan.revision, plan: plan.plan})).rejects.toThrow(/changed/);
        await openDoc(scribli, document, "Reusable destination");
        const placements = visibleEditor(page).locator(".reusable-placement");
        await expect(placements.first().locator("strong")).toHaveText("evidence");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Reusable passage", {exact: true}).last().click();
        const editor = page.locator(".reusable-editor");
        await editor.getByLabel("Find a block or paste its ID").fill("Shared evidence");
        await expect.poll(async () => (await client("embed_sources", {search: "Shared evidence"})).objects[0]?.id).toBe(target);
        await expect(editor.getByLabel("Passage source")).toHaveValue(target);
        await editor.getByLabel("Passage mode").selectOption("pinned");
        await expect(editor.locator("[data-latest]")).toContainText("evidence");
        await page.getByRole("button", {name: "Append passage"}).click();
        await expect(placements).toHaveCount(2);
        await expect(placements.last()).toContainText("Pinned passage");
        const object = await placements.last().locator("..").getAttribute("data-node-id");
        const pin = {document, object, embedMode: "pinned"};
        const stale = await client("preview_embed", pin);
        expect(stale.embed).not.toHaveProperty("pinnedVersion");
        expect(fs.readFileSync(filename(source))).toEqual(original);
        const pinnedBytes = fs.readFileSync(dest);
        await api("/api/history/createDocHistory", {id: source});
        await updateBlock(scribli, target, "Revised evidence");
        await expect.poll(async () => (await client("embed", {document, object})).embed.liveMarkdown).toBe("Revised evidence");
        await expect(client("apply_embed", {...pin, revision: stale.revision, plan: stale.plan})).rejects.toThrow(/changed/);
        await expect(placements.first()).toContainText("Revised evidence");
        await expect(placements.last()).toContainText("Source changed");
        await expect(placements.last().locator("strong")).toHaveText("evidence");
        expect(fs.readFileSync(dest)).toEqual(pinnedBytes);
        const publication = await api("/api/export/exportMdContent", {id: document, yfm: false});
        expect(publication.content).toContain("Revised evidence");
        expect(publication.content).toContain("Shared **evidence**");
        expect(publication.content).not.toContain("scribli-embed-v1");
        await placements.last().getByText("Review passage").click();
        await expect(editor.locator("[data-old]")).toContainText("Shared");
        await expect(editor.locator("[data-latest]")).toContainText("Revised");
        await page.getByRole("button", {name: "Use reviewed version"}).click();
        await expect(placements.last()).toContainText("Revised evidence");
        expect((await client("embed", {document, object})).embed).toMatchObject({id: object, mode: "pinned", markdown: "Revised evidence"});
        await placements.last().getByText("Review passage").click();
        const versions = editor.getByLabel("Source document versions");
        await expect(versions.locator("option").nth(1)).toBeAttached();
        await versions.selectOption({index: 1});
        await expect(editor.locator("[data-latest]")).toContainText("Shared");
        const embedVersion = await versions.inputValue();
        const preview = await client("preview_embed", {...pin, embedVersion});
        expect(preview.embed.selectedMarkdown).toContain("Shared **evidence**");
        await page.getByRole("button", {name: "Use reviewed version"}).click();
        await expect(placements.last().locator("strong")).toHaveText("evidence");
        await expect(placements.first()).toContainText("Revised evidence");
        const selected = preview.embed.versions.find(v => v.id === embedVersion);
        const revisedSource = fs.readFileSync(filename(source));
        const saved = (await client("embed", {document, object})).embed;
        expect(saved).toMatchObject({markdown: preview.embed.selectedMarkdown, pinnedVersion: selected});
        const http = await api("/api/knowledge/call", {notebook, action: "embed", document, object});
        expect(http.embed.pinnedVersion).toEqual(selected);
        await api("/api/history/createDocHistory", {id: document});
        const query = {query: document, notebook, op: "all", type: 3};
        const created = (await api("/api/history/searchHistory", {...query, page: 1})).histories[0];
        const historyPath = (await api("/api/history/getHistoryItems", {...query, created})).items[0].path;
        await placements.last().getByText("Review passage").click();
        const stamp = editor.locator("[data-old] time");
        await expect(stamp).toHaveAttribute("title", embedVersion);
        await expect(stamp).toHaveAttribute("datetime", new Date(Number(selected.created) * 1000).toISOString());
        await editor.getByLabel("Passage mode").selectOption("live");
        await page.getByRole("button", {name: "Use reviewed version"}).click();
        await expect(placements.last()).toContainText("Live passage");
        const resumed = (await client("embed", {document, object})).embed;
        expect(resumed).toMatchObject({id: object, mode: "live", markdown: "Revised evidence"});
        expect(resumed).not.toHaveProperty("pinnedVersion");
        const reviewPins = {...pin, embedPastPins: true};
        const availablePins = await client("preview_embed", reviewPins);
        const captured = availablePins.embed.versions.find(v => v.created === String(created));
        expect(captured).toBeDefined();
        const restore = await client("preview_embed", {...reviewPins, embedVersion: captured.id});
        expect(restore.embed.recoveredVersion).toEqual(selected);
        expect(restore.embed.selectedMarkdown).toBe(saved.markdown);
        expect((await client("embed", {document, object})).embed.mode).toBe("live");
        expect(fs.readFileSync(dest).includes("custom-scribli-pin-version")).toBe(false);
        const liveBytes = fs.readFileSync(dest);
        const archived = await api("/api/history/getDocHistoryContent", {historyPath});
        expect(archived.content).toContain("Shared **evidence**");
        expect(archived.content).not.toContain("scribli-embed-v1");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("File history", {exact: true}).last().click();
        await page.locator(`.history__side [data-created="${created}"]`).first().click();
        const past = page.locator('.history__text[data-type="docPanel"]:visible');
        await expect(past.locator(`[data-node-id="${object}"]`)).toContainText("Shared **evidence**");
        await expect(past).toContainText("Live passage text was not saved");
        await expect(past).not.toContainText("Revised evidence");
        await expect(past.locator(".reusable-placement")).toHaveCount(0);
        expect(fs.readFileSync(dest)).toEqual(liveBytes);
        expect(fs.readFileSync(filename(source))).toEqual(revisedSource);
        expect(fs.readFileSync(dest).includes("Keep this paragraph")).toBe(true);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

const openBookPanel = async (page, title, panel) => {
    const shelf = page.locator(".manuscript-shelf:visible");
    if (await shelf.evaluate(el => el.open)) await shelf.locator(".manuscript-shelf__refresh").click();
    else await shelf.locator("summary").click();
    await shelf.getByText(title, {exact: true}).click();
    const writer = page.locator(".writer:visible");
    await writer.locator(`[data-act="${panel}"]`).click();
    await expect(page.locator(`.desk-guide--${panel}`)).toBeVisible();
    return writer;
};

test("Publish embeds only reviewed source images in an offline proof", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api, workspace} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const client = await branchClient(page, {notebook}, "knowledge");
        const asset = `assets/figure-${await newNodeID(scribli)}.png`;
        const file = path.join(workspace, "data", asset);
        const original = Buffer.concat([fs.readFileSync(path.join(__dirname, "../../src/assets/icon256.png")), Buffer.from("private metadata")]);
        fs.writeFileSync(file, original);
        const title = "Illustrated chapter";
        const doc = await createDoc(scribli, title, `Research figure\n\n![Chapter diagram](${asset})\n\n![Missing figure](assets/not-present.png)`);
        await openDoc(scribli, doc, title);
        const first = await client("manuscripts");
        const saved = await client("save_manuscript", {revision: first.revision, manuscript: {title: "Illustrated report",
            sections: [{object: doc, heading: "Evidence", pinned: true, notes: "Editorial only"}]}});
        expect(saved.draft.html).not.toContain("<img");
        const query = {manuscriptID: saved.draft.id, includeImages: true};
        const {draft} = await client("manuscripts", query);
        expect(draft.imagesIncluded).toBe(1);
        expect(draft.imagesOmitted).toBe(1);
        expect(draft.html).not.toContain("Editorial only");
        expect(draft.html).not.toContain(asset);
        expect(draft.html).toContain("Missing figure");
        expect(draft.html).toBe((await api("/api/knowledge/call", {notebook, action: "manuscripts", ...query})).draft.html);
        await openBookPanel(page, "Illustrated report", "publish");
        const desk = page.locator(".desk-guide--publish");
        await desk.getByLabel("Include local images").check();
        await expect(desk.locator("[data-image-summary]")).toHaveText("Images included: 1 / Images omitted: 1");
        const image = desk.frameLocator("iframe").getByAltText("Chapter diagram");
        await expect(image).toBeVisible();
        await expect.poll(() => image.evaluate(el => el.naturalWidth)).toBeGreaterThan(0);
        const src = await image.getAttribute("src");
        expect(src).toMatch(/^data:image\/png;base64,/);
        expect(Buffer.from(src.split(",")[1], "base64").includes("private metadata")).toBe(false);
        const preview = await desk.locator("iframe").evaluate(el => el.srcdoc);
        expect(preview).toBe(draft.html);
        const browser = await chromium.launch({channel: "msedge", headless: true});
        try {
            const proof = await browser.newPage({offline: true});
            await proof.setContent(preview);
            await proof.getByAltText("Chapter diagram").evaluate(img => img.decode());
            const pdf = await proof.pdf({preferCSSPageSize: true, printBackground: true});
            expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
            expect(pdf.toString("latin1")).toMatch(/\/Subtype\s*\/Image/);
        } finally {
            await browser.close();
        }
        await desk.getByLabel("Include local images").uncheck();
        await expect(image).toHaveCount(0);
        expect(fs.readFileSync(file)).toEqual(original);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Research shares sources and restores one earlier edition without rewriting other citations", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const client = await branchClient(page, {notebook}, "knowledge");
        const title = `Field study ${Date.now()}`;
        const doc = await createDoc(scribli, title, "One finding\n\nAnother finding");
        await openDoc(scribli, doc, title);
        const blocks = await visibleEditor(page).locator("[data-type=NodeParagraph]").evaluateAll(nodes => nodes.slice(0, 2).map(node => node.dataset.nodeId));
        const dir = path.join(scribli.workspace, "data", notebook);
        const file = path.join(dir, fs.readdirSync(dir, {recursive: true}).find(name => path.basename(name) === `${doc}.sy`));
        const original = fs.readFileSync(file);
        const initial = await client("manuscripts");
        const saved = await client("save_manuscript", {revision: initial.revision, manuscript: {title: "Methods",
            layout: {references: true}, sections: blocks.map(object => ({object, pinned: true}))}});
        const manuscriptID = saved.draft.id;
        const read = () => api("/api/knowledge/call", {notebook, action: "manuscripts", manuscriptID});
        await openBookPanel(page, "Methods", "research");
        const desk = page.locator(".desk-guide--research");
        await desk.getByText("Add research source", {exact: true}).click();
        await desk.getByLabel("Source title", {exact: true}).fill("First edition");
        await desk.getByLabel("Author or speaker").fill("A. Writer");
        await expect(desk.getByLabel("Author or speaker")).toHaveValue("A. Writer");
        for (const [index, locator] of ["p. 12", "00:31:05"].entries()) {
            const section = desk.locator("main section").nth(index);
            await section.locator("[data-citations] summary").click();
            await section.getByText("Cite source", {exact: true}).click();
            await section.getByLabel("Page, chapter or timestamp").fill(locator);
        }
        await expect(desk.getByText("Remove unused source")).toBeDisabled();
        await desk.locator("[data-w=save]").click();
        await expect(desk.getByText("Sections citing this source: 2")).toBeVisible();
        await expect.poll(async () => (await read()).draft.sources?.length).toBe(1);
        const first = await read();
        expect(first.draft.sources[0].author).toBe("A. Writer");
        expect(first.draft.html.match(/First edition/g)).toHaveLength(1);
        expect(first.draft.html.match(/href="#ref-1"/g)).toHaveLength(2);
        expect(first.draft.markdown).toContain("[1], 00:31:05");
        const manuscript = {id: manuscriptID, title: "Methods", layout: {references: true},
            sources: [{...first.draft.sources[0], title: "Second edition"}],
            sections: first.draft.sections.map(({id, object, hash, pinned, citations}) => ({id, object, hash, pinned, citations}))};
        const changed = await client("save_manuscript", {revision: first.revision, manuscript});
        expect(changed.draft.markdown).not.toContain("First edition");
        await desk.getByLabel("Source title", {exact: true}).fill("Stale edit");
        await desk.locator("[data-w=save]").click();
        await expect(desk.getByRole("status").first()).toContainText(/changed|revision/i);
        const past = await client("manuscripts", {manuscriptID, at: first.revision});
        expect(past.draft.html).toBe(first.draft.html);
        const restored = await api("/api/knowledge/call", {notebook, action: "save_manuscript", manuscriptID,
            revision: changed.revision, restoreRevision: first.revision, restoreSection: manuscript.sections[0].id});
        expect(restored.draft.markdown).toContain("1. A. Writer. First edition");
        expect(restored.draft.markdown).toContain("2. A. Writer. Second edition");
        expect(fs.readFileSync(file)).toEqual(original);
    } finally {
        await scribli.close();
    }
});

test("Manuscript panels assemble native sections, compare pins and restore reviewed text", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const client = await branchClient(page, {notebook}, "knowledge");
        const title = `Chapter ${Date.now()}`;
        const doc = await createDoc(scribli, title, "A **reviewed** paragraph");
        await openDoc(scribli, doc, title);
        const paragraph = await visibleEditor(page).locator("[data-type=NodeParagraph]").first().getAttribute("data-node-id");
        const dir = path.join(scribli.workspace, "data", notebook);
        const nativePath = path.join(dir, fs.readdirSync(dir, {recursive: true}).find(file => path.basename(file) === `${doc}.sy`));
        const before = fs.readFileSync(nativePath);
        const first = await client("manuscripts");
        const saved = await client("save_manuscript", {revision: first.revision, manuscript: {title: "Field notes", goal: 500,
            sections: [{object: paragraph, heading: "Evidence", pinned: true, notes: "Not for publication", citation: "Interview 7"}]}});
        const manuscriptID = saved.draft.id;
        expect(saved.draft.markdown).toContain("**reviewed**");
        const writer = await openBookPanel(page, "Field notes", "add");
        const desk = page.locator(".writing-desk");
        const switchPanel = async key => {
            await desk.getByText("Back to writing", {exact: true}).click();
            await expect(desk).toHaveCount(0);
            await writer.locator(`[data-act="${key}"]`).click();
            await expect(page.locator(`.desk-guide--${key}`)).toBeVisible();
        };
        const confirm = page.locator(".b3-dialog--open #confirmDialogConfirmBtn");
        await expect(desk.locator("main pre")).toContainText("reviewed");
        await desk.getByLabel("Section source", {exact: true}).selectOption(doc);
        await desk.getByText("Add section", {exact: true}).click();
        const second = desk.locator("main section").nth(1);
        await second.getByPlaceholder("Optional heading").fill("Introduction");
        await second.getByLabel("Editorial stage").selectOption("review");
        await second.getByText("Move up", {exact: true}).click();
        await desk.locator("[data-w=save]").click();
        await expect(desk.locator("[data-w=save]")).toBeDisabled();
        await expect(desk.locator("main pre").first()).toContainText("reviewed");
        const read = () => api("/api/knowledge/call", {action: "manuscripts", notebook, manuscriptID});
        const edited = await read();
        expect(edited.draft.sections.map(p => p.object)).toEqual([doc, paragraph]);
        expect(edited.draft.sections[0].stage).toBe("review");
        expect(edited.draft.markdown).not.toContain("Not for publication");
        expect(edited.draft.markdown).toContain("Interview 7");
        expect(fs.readFileSync(nativePath)).toEqual(before);
        await updateBlock(scribli, paragraph, "Changed after review");
        await expect.poll(async () => (await read()).draft.sections[1].changed).toBe(true);
        await switchPanel("review");
        await desk.locator("nav button").first().click();
        await expect(desk.locator(".review-reader:visible")).toHaveText("Changed after review");
        await desk.locator("nav button").nth(1).click();
        await expect(second.locator(".review-reader")).toContainText("reviewed");
        await second.getByText("Compare current source").click();
        await second.getByText("Use current source").click();
        await desk.locator("[data-w=save]").click();
        await expect.poll(async () => (await client("manuscripts", {manuscriptID})).draft.sections[1].markdown).toBe("Changed after review");
        await switchPanel("history");
        await desk.getByLabel("Manuscript versions").selectOption(edited.revision);
        await desk.getByText("Preview version").click();
        await expect(second.locator("pre").first()).toContainText("reviewed");
        await desk.getByText("Restore version").click();
        await confirm.click();
        await expect(desk.locator("[data-w=restore]")).toBeHidden();
        const restored = await read();
        expect(restored.draft.sections[1].markdown).toContain("reviewed");
        expect(restored.draft.sections[0].markdown).toBe("Changed after review");
        const current = restored.draft.sections[0];
        const suggestion = await client("editorial", {revision: restored.revision, manuscriptID, editorial: {
            section: current.id, operation: "suggest", hash: current.hash, start: 8, quote: "after", text: "during",
        }});
        const thread = suggestion.draft.sections[0].threads[0];
        expect(thread.state).toBe("open");
        await switchPanel("review");
        await desk.locator("nav button").first().click();
        const panel = desk.locator(".writing-review").first();
        await panel.locator(".review-item").first().click();
        await expect(panel.locator("del")).toHaveText("after");
        await expect(panel.locator("ins")).toHaveText("during");
        await expect(panel.locator("mark.current")).toHaveText("after");
        await panel.getByPlaceholder("Reply").fill("Confirmed against the transcript");
        await panel.getByRole("button", {name: "Reply", exact: true}).click();
        await expect(panel).toContainText("Confirmed against the transcript");
        await panel.getByText("Accept and pin").click();
        await expect(panel.locator(".review-reader")).toHaveText("Changed during review");
        const accepted = await read();
        expect(accepted.draft.sections[0].pinned).toBe(true);
        expect(accepted.draft.markdown).toContain("Changed during review");
        expect(accepted.draft.markdown).not.toContain("Confirmed against");
        expect((await getBlockKramdown(scribli, paragraph)).kramdown).toContain("Changed after review");
        await panel.locator(".review-reader").evaluate(el => {
            window.getSelection().setBaseAndExtent(el.firstChild, 0, el.firstChild, 7);
            el.dispatchEvent(new MouseEvent("mouseup"));
        });
        await panel.locator("[data-proposal]").fill("Verify first word");
        await panel.getByText("Add comment", {exact: true}).click();
        await expect(panel.locator(".review-history")).toContainText("Verify first word");
        const reviewed = await client("manuscripts", {manuscriptID});
        const comment = reviewed.draft.sections[0].threads[1];
        expect(comment.quote).toBe("Changed");
        const resolved = await api("/api/knowledge/call", {notebook, manuscriptID, revision: reviewed.revision, action: "editorial",
            editorial: {operation: "resolve", id: comment.id, section: current.id}});
        expect(resolved.draft.sections[0].threads[1].state).toBe("resolved");
        await desk.locator("[data-w=reload]").click();
        await expect(panel.locator(".review-body article")).toHaveAttribute("data-state", "resolved");
        await switchPanel("publish");
        await desk.getByText("Print layout", {exact: true}).click();
        await desk.getByPlaceholder("Author or byline").fill("Research team");
        await expect(desk.getByPlaceholder("Author or byline")).toHaveValue("Research team");
        await desk.getByLabel("Paper size").selectOption("A5");
        await desk.getByLabel("Numbered references").check();
        await desk.getByLabel("Table of contents").check();
        await desk.getByLabel("Start sections on new pages").check();
        await desk.locator("[data-w=save]").click();
        await expect(desk.getByText("Download HTML")).toBeEnabled();
        await desk.getByText("Split preview").click();
        const proof = desk.frameLocator("iframe");
        await expect(proof.locator("nav li")).toHaveCount(2);
        await expect(proof.locator("body")).toContainText("Research team");
        await expect(proof.locator("body")).not.toContainText("Not for publication");
        await expect(proof.locator("body")).not.toContainText("Verify first word");
        await expect(proof.locator("footer li")).toHaveText("Interview 7");
        await expect(proof.locator("section").first()).toHaveCSS("break-before", "page");
        const publication = await client("manuscripts", {manuscriptID});
        expect(publication.draft.layout.paper).toBe("A5");
        expect(publication.draft.layout.byline).toBe("Research team");
        expect(publication.draft.html).toBe((await read()).draft.html);
        expect(publication.draft.html).toContain("size:A5");
        const geometry = await desk.evaluate(el => {
            const a = el.querySelector("main").getBoundingClientRect();
            const b = el.querySelector("iframe").getBoundingClientRect();
            return a.right <= b.left && a.top === b.top && b.width > 200;
        });
        expect(geometry).toBe(true);
        await desk.getByText("Split preview").click();
        await switchPanel("review");
        await desk.locator("nav button").first().click();
        await panel.getByText("New comment", {exact: true}).click();
        await panel.getByText("Track changes in Markdown").click();
        await panel.getByLabel("Edit proposed text").fill("Changed before review");
        await panel.getByText("Submit as one suggestion").click();
        const last = panel.locator(".review-body article").last();
        await expect(last.locator("del")).toHaveText("during");
        await expect(last.locator("ins")).toHaveText("before");
        await last.getByText("Accept and pin").click();
        await expect(panel.locator(".review-reader")).toHaveText("Changed before review");
        await switchPanel("history");
        await desk.getByLabel("Manuscript versions").selectOption(edited.revision);
        await desk.getByText("Preview version").click();
        await desk.getByText("Restore only this section").first().click();
        await confirm.click();
        await expect(desk.locator("[data-w=restore]")).toBeHidden();
        const partial = await read();
        expect(partial.draft.layout.byline).toBe("Research team");
        expect(partial.draft.sections[0].pinned).toBe(false);
        expect(partial.draft.sections[0].markdown).toBe("Changed after review");
        expect(partial.draft.sections[1].markdown).toBe(publication.draft.sections[1].markdown);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Capture document filing reviews literal text, preserves provenance and handles interrupted retries", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api, workspace} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const doc = await createDoc(scribli, "Source notes", "Do not modify");
        await openDoc(scribli, doc, "Source notes");
        const client = await branchClient(page, {notebook}, "knowledge");
        const capture = {title: "Evidence & notes", origin: doc, text: "Literal **stars**\n\n{{title}}\n<script>literal</script>"};
        const saved = await client("capture", {revision: (await client("get")).revision, capture});
        const object = saved.objects[0].id;
        const preview = await api("/api/knowledge/call", {notebook, action: "preview_capture", object});
        const id = preview.captureDocument.id;
        const dir = path.join(workspace, "data", notebook);
        const parentFile = path.join(dir, fs.readdirSync(dir, {recursive: true}).find(name => path.basename(name) === `${doc}.sy`));
        const parentBytes = fs.readFileSync(parentFile);
        const file = path.join(parentFile.slice(0, -3), `${id}.sy`);
        expect(fs.existsSync(file)).toBe(false);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Capture inbox", {exact: true}).last().click();
        const inbox = page.locator(".notebook-inbox");
        await inbox.locator("[data-list] button").filter({hasText: capture.title}).click();
        await inbox.locator("[data-i=preview]").press("Enter");
        await expect(inbox.locator("section pre")).toHaveText(capture.text);
        const changed = await client("capture", {object, revision: preview.revision, capture: {...capture, text: `${capture.text}\nUpdated`}});
        await inbox.getByText("Create document from capture").click();
        await expect(inbox.getByRole("status")).toContainText("changed");
        expect(fs.existsSync(file)).toBe(false);
        await inbox.getByText("Compare with latest").click();
        await inbox.locator("section button").first().click();
        await inbox.getByLabel("Filing document", {exact: true}).selectOption(doc);
        await inbox.getByText("Preview as child note").click();
        await expect(inbox.locator("section strong")).toContainText("/Source notes/Evidence & notes");
        await expect(inbox.locator("section pre")).toContainText("Updated");
        const fresh = await client("preview_capture", {object, captureParent: doc});
        expect(fresh.captureDocument.id).toBe(id);
        expect(fresh.captureDocument.parentID).toBe(doc);
        await expect(client("file_capture", {object, revision: fresh.revision, plan: fresh.plan})).rejects.toThrow(/preview/);
        expect(fs.existsSync(path.join(dir, `${id}.sy`))).toBe(false);
        await inbox.getByText("Create document from capture").click();
        await expect(inbox.getByLabel("Capture status")).toHaveValue("filed");
        const before = fs.readFileSync(file);
        const filed = await client("get", {object});
        expect(filed.objects[0].capture).toMatchObject({source: "mcp", origin: doc, filedUnder: id, state: "filed"});
        expect((await client("get", {object, at: changed.revision})).objects[0].capture.state).toBe("inbox");
        await expect(client("file_capture", {object, revision: fresh.revision, plan: fresh.plan})).rejects.toThrow();
        await inbox.getByText("Return to inbox").click();
        await inbox.getByLabel("Filing document", {exact: true}).selectOption(doc);
        await inbox.getByText("Preview as child note").click();
        await inbox.getByText("Finish filing", {exact: true}).click();
        await expect(inbox.getByLabel("Capture status")).toHaveValue("filed");
        expect(fs.readFileSync(file)).toEqual(before);
        expect(fs.readFileSync(parentFile)).toEqual(parentBytes);
        await inbox.getByText("Open filing document").click();
        await expect(visibleEditor(page)).toContainText("Literal **stars**");
        await expect(visibleEditor(page)).toContainText("<script>literal</script>");
        await expect(visibleEditor(page)).toContainText("Updated");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Notebook capture inbox preserves drafts, provenance and encrypted filing history", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false, encrypted: "Inbox QA"});
    const {page, api, workspace} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const {notebook, password} = scribli;
        const doc = await api("/api/filetree/createDocWithMd", {notebook, path: "/Interview", markdown: "Interview transcript"});
        await page.evaluate(id => window.openFileByURL(`scribli://blocks/${id}?focus=1`), doc);
        await expect(visibleEditor(page)).toContainText("Interview transcript");
        const client = await branchClient(page, {notebook}, "knowledge");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Capture inbox", {exact: true}).last().click();
        const inbox = page.locator(".notebook-inbox");
        const body = inbox.locator("textarea");
        await body.fill("Private interview question\nCheck supporting evidence");
        await body.press("Control+Enter");
        await expect(inbox.locator("[data-list] button")).toHaveText("Private interview question");
        const initial = await client("query", {query: {kind: "capture", captureState: "inbox", search: "evidence"}});
        expect(initial.total).toBe(1);
        const item = initial.objects[0];
        expect(item.capture.origin).toBe(doc);
        expect(item.capture.source).toBe("local-ui");
        await body.fill("Working draft");
        const competing = await client("capture", {revision: initial.revision, object: item.id, capture: {text: "New evidence"}});
        await inbox.getByText("Save capture").click();
        await expect(inbox.getByRole("status")).toContainText("refresh");
        await expect(body).toHaveValue("Working draft");
        await inbox.getByText("Compare with latest").click();
        await expect(inbox.locator("pre")).toContainText("New evidence");
        await inbox.getByText("Keep my text").click();
        await inbox.getByLabel("Filing document").selectOption(doc);
        await inbox.getByText("File under document").click();
        await expect(inbox.getByLabel("Capture status")).toHaveValue("filed");
        const filed = await api("/api/knowledge/call", {notebook, action: "get", object: item.id});
        expect(filed.objects[0].capture.text).toBe("Working draft");
        expect(filed.objects[0].document).toBe(doc);
        expect((await client("get", {object: item.id, at: competing.revision})).objects[0].capture.text).toBe("New evidence");
        await inbox.locator("[data-i=archive]").click();
        await expect(inbox.getByLabel("Capture status")).toHaveValue("archived");
        await inbox.getByText("Return to inbox").click();
        await expect(inbox.getByLabel("Capture status")).toHaveValue("inbox");
        await inbox.locator("[data-i=history]").click();
        await expect(inbox.locator("section pre").last()).toContainText("Check supporting evidence");
        const scope = {object: item.id, kind: "capture", pageSize: 10};
        let tip = (await client("get", {object: item.id})).revision;
        for (let i = 1; i <= 7; i++) {
            tip = (await client("capture", {object: item.id, revision: tip, capture: {text: `Private revision ${i}`}})).revision;
        }
        const firstPage = await client("history", scope);
        expect(firstPage).toMatchObject({revision: tip, total: 12, nextPage: 2});
        expect(firstPage.history).toHaveLength(10);
        await inbox.locator("[data-i=history]").press("Enter");
        const section = inbox.locator("section");
        await expect(section.locator("h3")).toBeFocused();
        await expect(section.locator("pre")).toHaveCount(10);
        await client("capture", {object: item.id, revision: tip, capture: {text: "Working draft"}});
        const secondArgs = {...scope, at: tip, page: firstPage.nextPage};
        const lastPage = await api("/api/knowledge/call", {notebook, action: "history", ...secondArgs});
        expect(lastPage.total).toBe(12);
        expect(lastPage.history.map(e => e.revision)).toEqual([competing.revision, initial.revision]);
        expect((await client("history", secondArgs)).history).toEqual(lastPage.history);
        await expect(client("history", {...scope, page: 2})).rejects.toThrow(/first page revision/);
        await section.getByRole("button", {name: "Next"}).press("Enter");
        await expect(section.locator("pre")).toHaveCount(2);
        await expect(section.locator("pre").first()).toHaveText("New evidence");
        await section.getByRole("button", {name: "Previous"}).click();
        await expect(section.locator("pre").first()).toHaveText("Private revision 7");
        const journal = fs.readFileSync(path.join(workspace, "data", notebook, "storage", "knowledge.json"));
        expect(journal.includes("Private interview question")).toBe(false);
        await api("/api/notebook/closeNotebook", {notebook});
        await expect(inbox).toHaveCount(0);
        await expect(client("history", secondArgs)).rejects.toThrow();
        await expect(client("get", {object: item.id})).rejects.toThrow();
        await api("/api/notebook/unlockAndOpenNotebook", {notebook, password});
        const restored = await client("query", {kind: "capture"});
        expect(restored.total).toBe(1);
        expect(restored.objects[0].id).toBe(item.id);
        expect(restored.objects[0].capture.state).toBe("inbox");
        expect(restored.objects[0].capture.origin).toBe(doc);
        await expect.poll(async () => (await client("query", {kind: "document", search: doc})).total).toBe(1);
        const preview = await client("preview_capture", {object: item.id, captureParent: doc});
        expect(preview.captureDocument.parentPath).toBe("/Interview");
        expect(preview.captureDocument.text).toBe("Working draft");
        const applied = await api("/api/knowledge/call", {notebook, action: "file_capture", object: item.id, captureParent: doc,
            revision: preview.revision, plan: preview.plan});
        expect(applied.objects[0].document).toBe(preview.captureDocument.id);
        const filename = path.join(workspace, "data", notebook, doc, `${preview.captureDocument.id}.sy`);
        expect(fs.readFileSync(filename).includes("Working draft")).toBe(false);
        await api("/api/notebook/closeNotebook", {notebook});
        await expect(client("preview_capture", {object: item.id})).rejects.toThrow();
        await api("/api/notebook/unlockAndOpenNotebook", {notebook, password});
        expect((await client("get", {object: item.id})).objects[0].capture.filedUnder).toBe(preview.captureDocument.id);
        await expect.poll(async () => (await client("query", {kind: "document", search: preview.captureDocument.id})).total).toBe(1);
        expect((await client("templates", {document: preview.captureDocument.id})).templateSource).toBe(preview.captureDocument.text);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Dashboard pins reports, filters peer widgets and keeps historical layouts separate from live data", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const database = await branchClient(page, {notebook}, "database");
        const client = await branchClient(page, {notebook}, "knowledge");
        const host = await createDoc(scribli, "Widget register", "Editorial plan");
        const blockID = await newNodeID(scribli);
        const {id} = await database("create", {name: "Widget data", blockID});
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${id}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const {keyID} = await database("key_add", {id, name: "Hours", type: "number"});
        const set = (itemID, content) => database("item_update", {id, itemID, keyID, value: JSON.stringify({type: "number", number: {content, isNotEmpty: true}})});
        const first = await database("item_add", {id, content: "Design", detached: true});
        const second = await database("item_add", {id, content: "Review", detached: true});
        await set(first.itemID, 3);
        await set(second.itemID, 7);
        const capture = "2025-03-12-101112-update";
        const dir = path.join(scribli.workspace, "history", capture, "storage", "av");
        fs.mkdirSync(dir, {recursive: true});
        const file = path.join(scribli.workspace, "data", "storage", "av", `${id}.json`);
        fs.writeFileSync(path.join(dir, `${id}.json`), fs.readFileSync(file));
        await set(second.itemID, 9);
        await openDoc(scribli, host, "Widget register");
        await visibleEditor(page).locator(`.av[data-av-id="${id}"] [data-type=av-more]`).click({force: true});
        await page.locator(".av__panel [data-type=database-catalog]").click();
        const explorer = page.locator(".database-catalog");
        await explorer.getByText("Charts and pivots", {exact: true}).click();
        await explorer.getByLabel("Measure", {exact: true}).selectOption(keyID);
        await explorer.getByLabel("Row field").selectOption(keyID);
        const chart = explorer.locator(".database-report__chart");
        const firstPoint = chart.getByRole("button", {name: /^3 .*Hours/});
        const secondPoint = chart.getByRole("button", {name: /^9 .*Hours/});
        await firstPoint.press("ArrowDown");
        await expect(secondPoint).toBeFocused();
        await page.keyboard.press("Control+Home");
        await expect(firstPoint).toBeFocused();
        await page.keyboard.press("Control+End");
        await expect(secondPoint).toBeFocused();
        await page.keyboard.press("ArrowUp");
        await expect(firstPoint).toBeFocused();
        const live = fs.readFileSync(file);
        await explorer.locator("summary").filter({hasText: "Saved checkpoints"}).click();
        await explorer.getByLabel("Checkpoint name").fill("Planning day");
        await explorer.getByText("Keep current database").click();
        await expect(explorer.getByText("Checkpoint saved", {exact: true})).toBeVisible();
        const reportNow = (await database("report", {id, report: {measure: keyID}})).report;
        const cp = reportNow.checkpoints[0];
        expect(cp).toMatchObject({name: "Planning day", records: 2, revision: reportNow.revision});
        expect(reportNow.checkpointBytes).toBeGreaterThan(cp.bytes);
        expect(reportNow.historyBytes).toBeGreaterThan(0);
        const retain = () => database("save_checkpoint", {id, checkpointName: cp.name, databaseRevision: cp.revision});
        expect((await retain()).checkpoint).toEqual(cp);
        expect(fs.readFileSync(file)).toEqual(live);
        const alias = (await api("/api/knowledge/call", {notebook, action: "save_database_checkpoint", object: `database:${id}`, checkpointName: "Second name", databaseRevision: cp.revision})).checkpoint;
        expect(alias.id).not.toBe(cp.id);
        expect(fs.readdirSync(path.join(scribli.workspace, "data", notebook, "storage", "database-checkpoints", id)).filter(s => s.endsWith(".data"))).toHaveLength(1);
        const checkpointDir = path.join(scribli.workspace, "data", notebook, "storage", "database-checkpoints", id);
        const payload = path.join(checkpointDir, `${cp.revision}.data`);
        const descriptors = [cp, alias].map(label => path.join(checkpointDir, `${label.id}.json`));
        const originals = descriptors.map(p => fs.readFileSync(p));
        fs.renameSync(payload, `${payload}.aside`);
        const missing = (await database("verify_checkpoints", {id})).checkpointAudit.missing;
        expect(missing).toMatchObject([{revision: cp.revision, source: "live", plan: expect.any(String)}]);
        expect(missing[0].labels.sort()).toEqual([cp.id, alias.id].sort());
        expect(fs.existsSync(payload)).toBe(false);
        const rebuild = {id, databaseRevision: cp.revision, plan: missing[0].plan};
        await expect(database("rebuild_checkpoint", {...rebuild, plan: "stale"})).rejects.toThrow(/verify again/);
        await explorer.getByText("Verify checkpoint files", {exact: true}).click();
        await expect(explorer.getByText("Saved names affected: 2")).toBeVisible();
        await expect(explorer.getByText("Exact match in the current database")).toBeVisible();
        await explorer.getByText("Rebuild missing checkpoint").press("Enter");
        await expect(explorer.getByText("Checkpoint rebuilt and verified")).toBeVisible();
        expect(fs.readFileSync(payload)).toEqual(live);
        expect(descriptors.map(p => fs.readFileSync(p))).toEqual(originals);
        await expect(database("rebuild_checkpoint", rebuild)).rejects.toThrow(/verify again/);
        const oldBytes = fs.readFileSync(path.join(dir, `${id}.json`));
        const revision = require("node:crypto").createHash("sha256").update(oldBytes).digest("hex");
        const orphan = path.join(checkpointDir, `${revision}.data`);
        fs.writeFileSync(orphan, oldBytes);
        const audit = (await database("verify_checkpoints", {id})).checkpointAudit;
        expect(audit).toMatchObject({verified: 2, recoverable: 1, damaged: 0, sharedBytes: cp.bytes});
        expect((await api("/api/knowledge/call", {notebook, action: "verify_database_checkpoints", object: `database:${id}`})).checkpointAudit).toEqual(audit);
        const plan = audit.copies.find(c => c.revision === revision).plan;
        const recover = () => database("recover_checkpoint", {id, databaseRevision: revision, checkpointName: "Old hours", plan});
        const corrupted = Buffer.from(oldBytes);
        corrupted[0] ^= 1;
        fs.writeFileSync(orphan, corrupted);
        await expect(recover()).rejects.toThrow(/unavailable/);
        await explorer.getByText("Verify checkpoint files", {exact: true}).press("Enter");
        await expect(explorer.getByText(/Damaged or unreadable copies: 1/)).toBeVisible();
        expect(fs.readFileSync(orphan)).toEqual(corrupted);
        fs.writeFileSync(orphan, oldBytes);
        await explorer.getByText("Verify checkpoint files", {exact: true}).click();
        await explorer.getByLabel("Recovered checkpoint name").fill("Old hours");
        await explorer.getByText("Name this copy", {exact: true}).click();
        await expect(explorer.getByRole("button", {name: /^Old hours \//})).toBeVisible();
        await expect(recover()).rejects.toThrow(/already named/);
        const recovered = (await database("report", {id, report: {measure: keyID}})).report.checkpoints.find(c => c.name === "Old hours");
        expect((await database("report", {id, report: {measure: keyID, capture: recovered.id}})).report.total.sum).toBe(10);
        expect(fs.readFileSync(file)).toEqual(live);
        expect(fs.readFileSync(orphan)).toEqual(oldBytes);
        fs.renameSync(orphan, `${orphan}.aside`);
        const verifyMissing = async () => (await api("/api/knowledge/call", {notebook, action: "verify_database_checkpoints", object: `database:${id}`})).checkpointAudit.missing[0];
        const historical = await verifyMissing();
        expect(historical).toMatchObject({source: "history", capture, revision});
        const sourceFile = path.join(dir, `${id}.json`);
        fs.writeFileSync(sourceFile, corrupted);
        expect((await verifyMissing()).plan).toBeUndefined();
        const rebuildHistory = () => database("rebuild_checkpoint", {id, plan: historical.plan, databaseRevision: revision});
        await expect(rebuildHistory()).rejects.toThrow(/verify again/);
        fs.writeFileSync(sourceFile, oldBytes);
        expect((await rebuildHistory()).checkpoint.id).toBe(recovered.id);
        expect(fs.readFileSync(orphan)).toEqual(oldBytes);
        expect(fs.readFileSync(file)).toEqual(live);
        const retention = (await database("preview_retire_checkpoint", {id, checkpointID: alias.id})).retention;
        expect(retention.remaining).toBe(1);
        const aliasLine = explorer.getByRole("button", {name: /^Second name \//}).locator("..");
        await aliasLine.getByText("Review removal").click();
        await expect(aliasLine).toContainText("Other names keep the saved data");
        await aliasLine.getByText("Move to local history").click();
        await expect(explorer.getByText("Checkpoint moved to local history")).toBeVisible();
        await expect(database("retire_checkpoint", {id, checkpointID: alias.id, plan: retention.plan})).rejects.toThrow();
        expect((await database("report", {id, report: {capture: cp.id}})).report.revision).toBe(cp.revision);
        expect(fs.readFileSync(file)).toEqual(live);
        await explorer.getByLabel("Widget name").fill("Breakdown");
        await explorer.getByText("Pin to dashboard").click();
        await expect(explorer.getByText("Pinned to notebook dashboard")).toBeVisible();
        const pinned = await client("workspace");
        const breakdown = pinned.workspace.widgets[0];
        expect(breakdown.report.row).toBe(keyID);
        const total = {name: "Hours", object: `database:${id}`, style: "metric", metric: "sum", report: {measure: keyID}};
        const saved = await client("save_workspace", {revision: pinned.revision, workspace: {...pinned.workspace, widgets: [breakdown, total]}});
        const results = await client("dashboard");
        expect(results.widgets[1].report.total.sum).toBe(12);
        const report = results.widgets[0].report;
        const filter = {filterWidget: breakdown.id, revision: report.revision, cell: report.cells.find(c => c.row.value === 3).id};
        const read = dashboard => api("/api/knowledge/call", {notebook, action: "dashboard", dashboard});
        expect((await read(filter)).widgets[1].report.total.sum).toBe(3);
        expect((await client("dashboard", {at: saved.revision})).widgets.every(w => w.unavailable)).toBe(true);
        expect((await client("dashboard", {at: saved.revision, dashboard: {capture}})).widgets[1].report.total.sum).toBe(10);
        await explorer.getByText("Notebook workspace", {exact: true}).click();
        const workspace = page.locator(".notebook-workspace");
        const output = workspace.locator("[data-widget] output").nth(1);
        await expect(output).toHaveText("12");
        await workspace.locator(`[data-cell="${filter.cell}"]`).click();
        await expect(output).toHaveText("3");
        await workspace.getByLabel("Report version").selectOption(capture);
        await expect(output).toHaveText("10");
        await workspace.getByText("Customize workspace", {exact: true}).click();
        const controls = workspace.locator(`[data-arrange="${breakdown.id}"]`);
        await controls.getByLabel("Full width").check();
        await controls.getByLabel("Widget height").press("ArrowRight");
        await workspace.getByLabel("Destination", {exact: true}).selectOption(host);
        await workspace.getByText("Add document widget").click();
        await workspace.getByText("Save workspace", {exact: true}).click();
        await expect(workspace.locator("[data-widget] pre")).toContainText("Editorial plan");
        const latest = await client("workspace");
        expect(latest.workspace.widgets[0]).toMatchObject({wide: true, height: 270, id: breakdown.id});
        expect(latest.workspace.widgets[2].object).toBe(host);
        await set(second.itemID, 12);
        await expect(retain()).rejects.toThrow(/changed/);
        expect((await read({capture: cp.id})).widgets[1].report.total.sum).toBe(12);
        await expect(client("dashboard", {dashboard: filter})).rejects.toThrow(/changed/);
        expect((await read({})).widgets[1].report.total.sum).toBe(15);
        expect((await read({capture})).widgets[1].report.total.sum).toBe(10);
        await expect(output).toHaveText("15");
        await workspace.getByLabel("Workspace versions").selectOption(saved.revision);
        await workspace.getByText("View saved dashboard").click();
        await expect(workspace.locator("[data-widget] output")).toHaveCount(0);
        await expect(workspace.getByLabel("Report version").locator(`option[value="${cp.id}"]`)).toContainText("Planning day");
        await workspace.getByLabel("Report version").selectOption(cp.id);
        await expect(output).toHaveText("12");
        await workspace.getByLabel("Report version").selectOption(capture);
        await expect(output).toHaveText("10");
        await set(first.itemID, 5);
        await expect.poll(async () => (await read({})).widgets[1].report.total.sum).toBe(17);
        await expect(output).toHaveText("10");
        await workspace.getByText("Return to current dashboard").click();
        await expect(output).toHaveText("17");
        const otherBlock = await newNodeID(scribli);
        const other = (await database("create", {name: "Parallel work", blockID: otherBlock})).id;
        await insertBlock(scribli, `<div class="av" data-node-id="${otherBlock}" data-av-id="${other}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        const addOther = content => database("item_add", {id: other, detached: true, content});
        await addOther("First parallel task");
        const state = await client("workspace");
        const count = {name: "Parallel count", object: `database:${other}`, style: "metric", metric: "count", report: {}};
        await client("save_workspace", {revision: state.revision, workspace: {...state.workspace, widgets: [...state.workspace.widgets, count]}});
        const checkpointName = "Publication review";
        const preview = await client("preview_dashboard", {checkpointName});
        expect(preview.dashboardCopy).toMatchObject({databases: 2, widgets: 4});
        await addOther("Second parallel task");
        await expect(client("save_dashboard", {checkpointName, plan: preview.plan})).rejects.toThrow(/changed/);
        expect((await client("dashboard_copies")).dashboardCopies || []).toHaveLength(0);
        await workspace.getByLabel("Dashboard checkpoint name").fill(checkpointName);
        await workspace.getByText("Preview dashboard checkpoint", {exact: true}).click();
        await expect(workspace.locator("[data-widget] output").last()).toHaveText("2");
        await workspace.getByText("Save dashboard checkpoint", {exact: true}).click();
        const copies = workspace.getByLabel("Dashboard checkpoints", {exact: true});
        await expect(copies).toBeVisible();
        const copy = await copies.inputValue();
        expect(copy).toMatch(/^[a-f0-9]{64}$/);
        await set(first.itemID, 9);
        await addOther("Third parallel task");
        await expect(output).toHaveText("17");
        const frozen = await read({copy});
        expect(frozen.widgets[1].report.total.sum).toBe(17);
        expect(frozen.widgets[2].excerpt).toContain("Editorial plan");
        expect(frozen.widgets[3].report.total.count).toBe(2);
        expect((await client("dashboard", {dashboard: {copy}})).widgets).toEqual(frozen.widgets);
        await expect(client("dashboard", {dashboard: {copy, from: "2025-01-01"}})).rejects.toThrow(/fixed/);
        await copies.selectOption("");
        await expect(output).toHaveText("21");
        await expect(workspace.locator("[data-widget] output").last()).toHaveText("3");
        await copies.selectOption(copy);
        await expect(output).toHaveText("17");
        await expect(workspace.locator("[data-widget] output").last()).toHaveText("2");
        const dashboardFile = path.join(scribli.workspace, "data", notebook, "storage", "dashboard-checkpoints", `${copy}.dashboard`);
        const originalDashboard = fs.readFileSync(dashboardFile);
        const damage = Buffer.from(originalDashboard);
        damage[damage.length - 1] ^= 1;
        fs.writeFileSync(dashboardFile, damage);
        expect((await client("dashboard_copies")).dashboardCopies[0].verified).toBeUndefined();
        expect(await client("dashboard_copies", {verifyCopies: true})).toMatchObject({damagedCopies: 1, damagedCopyIDs: [copy]});
        await workspace.getByText("Verify saved dashboards").press("Enter");
        await expect(workspace.getByText(new RegExp(`Damaged or unreadable copies: 1 / ${copy.slice(0, 12)}`))).toBeVisible();
        expect(fs.readFileSync(dashboardFile)).toEqual(damage);
        fs.writeFileSync(dashboardFile, originalDashboard);
        const verified = await api("/api/knowledge/call", {notebook, action: "dashboard_copies", verifyCopies: true});
        expect(verified.dashboardCopies).toMatchObject([{id: copy, verified: true, databases: 2, widgets: 4}]);
        await workspace.getByText("Verify saved dashboards").click();
        await expect(workspace.getByText(/Damaged or unreadable copies: 0/)).toBeVisible();
        await expect(output).toHaveText("17");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Notebook tasks complete and reopen original checklist items without replacing nested tasks", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const client = await branchClient(page, {notebook}, "knowledge");
        const document = await createDoc(scribli, "Checklist desk", "- [ ] Review **chapter**\n  - [ ] Keep nested task\n- [x] Already finished\n\nUnrelated paragraph");
        await createDoc(scribli, "Another list", "- [ ] Review appendix");
        await openDoc(scribli, document, "Checklist desk");
        const read = async () => (await client("tasks", {document})).tasks || [];
        await expect.poll(async () => (await read()).length).toBe(3);
        const tasks = await read();
        const parent = tasks.find(t => t.title.includes("Review"));
        const child = tasks.find(t => t.title.includes("nested"));
        expect(parent.title).not.toContain("nested");
        expect((await client("tasks", {taskState: "open", search: "Review"})).total).toBe(2);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Notebook workspace", {exact: true}).last().click();
        const workspace = page.locator(".notebook-workspace");
        await workspace.getByText("Notebook tasks", {exact: true}).click();
        const row = workspace.locator(`[data-task-id="${parent.id}"]`);
        await row.getByText("Complete in source").click();
        await expect(row).toHaveCount(0);
        const updated = (await api("/api/knowledge/call", {notebook, action: "tasks", taskState: "done", document})).tasks;
        expect(updated).toHaveLength(2);
        const done = updated.find(t => t.id === parent.id);
        expect(done.state).toBe("done");
        expect((await read()).find(t => t.id === child.id).state).toBe("open");
        const content = (await getBlockKramdown(scribli, document)).kramdown;
        expect(content).toMatch(/\[[xX]\] Review \*\*chapter\*\*/);
        expect(content).toContain("Unrelated paragraph");
        await expect(client("set_task", {object: parent.id, revision: parent.revision, taskState: "open"})).rejects.toThrow(/changed/);
        await client("set_task", {object: parent.id, revision: done.revision, taskState: "open"});
        await workspace.getByLabel("Task status").selectOption("done");
        await workspace.getByLabel("Task status").selectOption("open");
        await expect(row).toContainText("Review");
        expect((await read()).map(t => t.id)).toEqual(tasks.map(t => t.id));
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Notebook health detects restored files between pages and searches all findings", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const client = await branchClient(page, {notebook}, "knowledge");
        const title = `Health ${Date.now()}`;
        const links = Array.from({length: 103}, (_, i) => `[Evidence ${i}](assets/field-archive-${i}.txt)`);
        const id = await createDoc(scribli, title, [...links, links[102]].join("\n\n"));
        await openDoc(scribli, id, title);
        const dir = path.join(scribli.workspace, "data", notebook);
        const file = path.join(dir, fs.readdirSync(dir, {recursive: true}).find(name => path.basename(name) === `${id}.sy`));
        const before = fs.readFileSync(file);
        const first = await client("health", {kind: "resource"});
        const {scan, nextPage, issues} = first.health;
        expect(first.health.total).toBe(103);
        expect(nextPage).toBe(2);
        const second = await api("/api/knowledge/call", {notebook, action: "health", kind: "resource", page: nextPage, healthScan: scan});
        expect(second.health.scan).toBe(scan);
        expect(second.health.issues).toHaveLength(3);
        expect(new Set([...issues, ...second.health.issues].map(item => item.target)).size).toBe(103);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Notebook workspace", {exact: true}).last().click();
        const workspace = page.locator(".notebook-workspace");
        const report = workspace.locator("[data-health]");
        await workspace.getByText("Check notebook").click();
        await report.getByText("Unavailable resources (103)").click();
        await expect(report.locator("[data-issue]")).toHaveCount(100);
        await report.getByText("Next", {exact: true}).click();
        await expect(report.locator("[data-issue]")).toHaveCount(3);
        const search = report.getByLabel("Find by resource name or ID");
        await search.fill("FIELD-ARCHIVE-102");
        await search.press("Enter");
        await expect(report.locator("[data-issue]")).toHaveCount(1);
        await expect(report.locator("[data-issue]")).toHaveText(/field-archive-102.txt \(2 locations\)/);
        await report.locator("[data-issue]").click();
        const matches = await client("health", {healthScan: scan, search: "FIELD-ARCHIVE-102"});
        const ref = await client("get", {object: matches.health.issues[0].target});
        const anchors = ref.objects[0].anchors;
        expect(anchors).toHaveLength(2);
        await expect(report.locator("[data-anchors] button")).toHaveText(anchors.map(a => `${a.document} / ${a.block}`));
        const restored = path.join(scribli.workspace, "data", "assets", "field-archive-102.txt");
        fs.writeFileSync(restored, "Recovered locally", {flag: "wx"});
        await expect(client("health", {kind: "resource", page: 2, healthScan: scan})).rejects.toThrow(/findings changed/);
        await search.press("Enter");
        await expect(workspace.getByRole("status").first()).toContainText("findings changed");
        await report.getByText("Refresh", {exact: true}).click();
        await expect(report).toContainText("No matching findings");
        const updated = await client("health", {kind: "resource"});
        expect(updated.revision).toBe(first.revision);
        expect(updated.health.total).toBe(102);
        expect(updated.health.scan).not.toBe(scan);
        expect(fs.readFileSync(file)).toEqual(before);
        expect(fs.readFileSync(restored, "utf8")).toBe("Recovered locally");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Removed notebook recovery verifies the preview, restores original IDs and refuses collisions", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api, workspace} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = await newNodeID(scribli);
        const doc = await newNodeID(scribli);
        const block = await newNodeID(scribli);
        const root = path.join(workspace, "history", "2026-12-14-090000-delete", notebook);
        const dest = path.join(workspace, "data", notebook);
        fs.mkdirSync(path.join(root, ".scribli"), {recursive: true});
        fs.mkdirSync(path.join(root, "assets"));
        fs.writeFileSync(path.join(root, ".scribli", "conf.json"), JSON.stringify({name: "Recovered field notes", closed: true}));
        const bytes = JSON.stringify({ID: doc, Type: "NodeDocument", Spec: "1", Properties: {id: doc, title: "Fieldwork"},
            Children: [{ID: block, Type: "NodeParagraph", Properties: {id: block}, Children: [{Type: "NodeText", Data: "Recovery evidence"}]}]});
        fs.writeFileSync(path.join(root, `${doc}.sy`), bytes);
        const asset = path.join(root, "assets", "reading.txt");
        fs.writeFileSync(asset, "First");
        const client = await branchClient(page, {}, "notebook");
        const list = await client("removed");
        const historyPath = list.histories.flatMap(h => h.items).find(i => i.title === "Recovered field notes").path;
        const http = await api("/api/history/previewNotebookRestore", {historyPath});
        expect(http).toMatchObject({notebook, files: 3, documents: 1, verified: false, occupied: false});
        expect((await client("preview_restore", {historyPath})).recovery).toEqual(http);
        fs.writeFileSync(asset, "Later");
        await expect(client("restore", {historyPath, plan: http.plan})).rejects.toThrow(/changed/);
        expect(fs.existsSync(dest)).toBe(false);
        await page.keyboard.press("Alt+h");
        await page.locator('.item[data-type="notebook"]').click();
        const item = page.locator('#historyContainer li[data-type="notebook"]').filter({hasText: "Recovered field notes"});
        await item.getByRole("button", {name: "Review notebook recovery"}).press("Enter");
        await expect(page.locator(".b3-dialog").filter({has: page.locator("#confirmDialogConfirmBtn")})).toContainText("No removal digest");
        await page.locator("#confirmDialogConfirmBtn").click();
        await expect.poll(() => fs.existsSync(path.join(dest, `${doc}.sy`))).toBe(true);
        expect(fs.readFileSync(path.join(dest, `${doc}.sy`), "utf8")).toBe(bytes);
        expect(fs.readFileSync(path.join(dest, "assets", "reading.txt"), "utf8")).toBe("Later");
        expect(fs.readFileSync(path.join(root, `${doc}.sy`), "utf8")).toBe(bytes);
        await expect.poll(async () => {
            try { return (await api("/api/history/previewNotebookRestore", {historyPath})).occupied; } catch { return false; }
        }).toBe(true);
        const fresh = await branchClient(page, {}, "notebook");
        await expect(fresh("restore", {historyPath, plan: http.plan})).rejects.toThrow(/already exists/);
        expect(fs.readFileSync(path.join(dest, `${doc}.sy`), "utf8")).toBe(bytes);
        expect((await api("/api/notebook/lsNotebooks")).notebooks.find(n => n.id === notebook).closed).toBe(true);
        const review = item.getByRole("button", {name: "Review notebook recovery"});
        await review.click();
        const occupied = page.locator(".b3-dialog").filter({hasText: "Recovery will not merge or overwrite files."}).last();
        await expect(occupied.locator("#confirmDialogConfirmBtn")).toHaveCount(0);
        await occupied.getByRole("button", {name: "Close", exact: true}).click();
        await expect(review).toBeFocused();
        await api("/api/notebook/openNotebook", {notebook});
        await expect.poll(async () => {
            try { return (await api("/api/block/getBlockKramdown", {id: block})).kramdown; } catch { return ""; }
        }).toContain("Recovery evidence");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Notebook templates create reviewed independent documents and reject stale or repeated creation", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible();
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const source = await createDoc(scribli, "Meeting outline", "Participants **here**\n\n- [ ] Review findings");
        await openDoc(scribli, source, "Meeting outline");
        const client = await branchClient(page, {notebook}, "knowledge");
        const dir = path.join(scribli.workspace, "data", notebook);
        const file = id => path.join(dir, `${id}.sy`);
        const sourcePath = path.join(dir, fs.readdirSync(dir, {recursive: true}).find(f => path.basename(f) === `${source}.sy`));
        const original = fs.readFileSync(sourcePath);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Notebook workspace", {exact: true}).last().click();
        await page.locator("[data-w=templates]").click();
        const ui = page.locator(".notebook-templates");
        await ui.locator("[data-source]").click();
        const body = ui.locator("textarea");
        await expect(body).toHaveValue(/Participants \*\*here\*\*/);
        await body.fill(`# {{title}}\n\n{{date}}\n\n${await body.inputValue()}`);
        await ui.getByLabel("Template name").fill("Minutes");
        await ui.locator("[data-default]").check();
        await ui.locator("[data-save]").click();
        await expect(ui.locator("select").first()).not.toHaveValue("");
        const templateID = await ui.locator("select").first().inputValue();
        const input = {templateID, templateTitle: "First meeting"};
        const preview = await client("preview_template", input);
        const document = preview.templateDocument.id;
        const apply = {...input, document, revision: preview.revision, plan: preview.plan};
        expect(fs.existsSync(file(document))).toBe(false);
        expect(preview.templateDocument.markdown).toMatch(/# First meeting\s+\d{4}-\d\d-\d\d/);
        await api("/api/knowledge/call", {notebook, action: "create_from_template", ...apply});
        const first = fs.readFileSync(file(document));
        await expect(client("create_from_template", apply)).rejects.toThrow(/already exists/);
        await ui.getByLabel("New document title").fill("Second meeting");
        await ui.locator("[data-preview]").click();
        await expect(ui.locator("pre")).toContainText("Second meeting");
        await ui.getByLabel("Create under the current document").check();
        await expect(ui.locator("[data-create]")).toBeDisabled();
        await ui.locator("[data-preview]").click();
        await expect(ui.locator("pre")).toContainText("/Meeting outline/Second meeting");
        const template = (await client("templates")).templates.find(t => t.id === templateID);
        expect(template.default).toBe(true);
        const newer = await client("save_template", {revision: preview.revision, template: {...template, markdown: template.markdown + "\n\nFollow up"}});
        await ui.locator("[data-create]").click();
        await expect(ui.getByRole("status")).toContainText("changed");
        await ui.locator("[data-refresh]").click();
        await expect(body).toHaveValue(/Follow up/);
        await ui.locator("[data-preview]").click();
        await expect(ui.locator("pre")).toContainText("Follow up");
        await expect(ui.locator("pre")).toContainText("/Meeting outline/Second meeting");
        await ui.locator("[data-create]").click();
        await expect(visibleEditor(page)).toContainText("Second meeting");
        await expect(visibleEditor(page)).toContainText("Review findings");
        const ids = await visibleEditor(page).locator("[data-node-id]").evaluateAll(nodes => nodes.map(n => n.dataset.nodeId));
        expect(ids.length).toBeGreaterThan(2);
        for (const id of ids) expect(first.includes(id) || original.includes(id)).toBe(false);
        expect(fs.readFileSync(sourcePath)).toEqual(original);
        expect(fs.readFileSync(file(document))).toEqual(first);
        const nested = sourcePath.slice(0, -3);
        expect(fs.readdirSync(nested).filter(f => f.endsWith(".sy"))).toHaveLength(1);
        const folder = await createDoc(scribli, "Temporary agenda", "Items");
        const underFolder = {...input, templateParent: folder};
        const pending = await client("preview_template", underFolder);
        await api("/api/filetree/moveDocsByID", {fromIDs: [folder], toID: source});
        await expect.poll(async () => (await client("preview_template", underFolder)).templateDocument.parentPath).toContain("/Meeting outline/Temporary agenda");
        await expect(client("create_from_template", {...underFolder, document: pending.templateDocument.id,
            plan: pending.plan, revision: pending.revision})).rejects.toThrow(/changed/);
        expect(fs.readdirSync(dir, {recursive: true}).some(f => path.basename(f) === `${pending.templateDocument.id}.sy`)).toBe(false);
        await client("save_template", {revision: newer.revision, template: {...template, archived: true, default: false}});
        await expect(client("preview_template", input)).rejects.toThrow(/active/);
        expect((await client("templates", {at: preview.revision})).templates.find(t => t.id === templateID)).toEqual(template);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Encrypted notebook templates keep source and copies private across lock and reopen", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false, encrypted: "Template QA"});
    const {page, api, workspace} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const {notebook, password} = scribli;
        const outside = (await api("/api/notebook/lsNotebooks")).notebooks.find(box => !box.closed && !box.encrypted && box.id !== notebook);
        const other = await api("/api/filetree/createDocWithMd", {notebook: outside.id, path: "/Outside outline", markdown: "Public notes"});
        const client = await branchClient(page, {notebook}, "knowledge");
        await expect(client("templates", {document: other})).rejects.toThrow();
        const revision = (await client("templates")).revision;
        const template = {name: "Session", markdown: "Confidential interview: {{title}}"};
        const saved = await client("save_template", {revision, template});
        const args = {templateID: saved.templates[0].id, templateTitle: "Research diary"};
        await expect(client("preview_template", {...args, templateParent: other})).rejects.toThrow();
        const preview = await api("/api/knowledge/call", {action: "preview_template", notebook, ...args});
        const document = preview.templateDocument.id;
        const create = {...args, revision: preview.revision, plan: preview.plan, document};
        await expect(client("create_from_template", {...create, templateTitle: "Different"})).rejects.toThrow(/changed/);
        await client("create_from_template", create);
        const dir = path.join(workspace, "data", notebook);
        const child = {...args, templateTitle: "Session notes", templateParent: document};
        const stale = await client("preview_template", child);
        expect(stale.templateDocument).toMatchObject({parentID: document, parentPath: "/Research diary"});
        await api("/api/filetree/renameDocByID", {id: document, title: "Research log"});
        const old = {...child, revision: stale.revision, document: stale.templateDocument.id, plan: stale.plan};
        await expect(client("create_from_template", old)).rejects.toThrow(/changed/);
        expect(fs.existsSync(path.join(dir, document, `${old.document}.sy`))).toBe(false);
        const fresh = await client("preview_template", child);
        expect(fresh.templateDocument.parentPath).toBe("/Research log");
        const childID = fresh.templateDocument.id;
        const reviewed = {...child, document: childID, revision: fresh.revision, plan: fresh.plan};
        await expect(client("create_from_template", {...reviewed, templateParent: ""})).rejects.toThrow(/changed/);
        await api("/api/knowledge/call", {action: "create_from_template", notebook, ...reviewed});
        await openDoc(scribli, childID, "Session notes");
        const target = await visibleEditor(page).locator("[data-type=NodeParagraph]").first().getAttribute("data-node-id");
        await openDoc(scribli, document, "Research log");
        const unchanged = await visibleEditor(page).locator("[data-type=NodeParagraph]").first().getAttribute("data-node-id");
        const place = async embedMode => {
            const request = {document, target, embedMode};
            const {revision, plan} = await client("preview_embed", request);
            return (await client("apply_embed", {...request, revision, plan})).embed.id;
        };
        const live = await place("live");
        const pinned = await place("pinned");
        const branch = await api("/api/history/createBranch", {document, notebook, name: "Private review"});
        const layout = await client("save_editor_layout", {object: document, revision: (await client("workspace")).revision,
            editorLayout: {font: "serif"}});
        const panels = await client("collection", {revision: layout.revision, collection: {name: "Sessions", query: {kind: "document", search: "Session"}}});
        const desk = {home: "dashboard", shortcuts: [`branch:${document}:${branch.branch}`], panels: [panels.collections[0].id]};
        await client("save_workspace", {revision: panels.revision, workspace: desk});
        await api("/api/notebook/renameNotebook", {notebook, name: "Private sources"});
        for (const name of [`${document}.sy`, `${document}/${childID}.sy`, "storage/knowledge.json"]) {
            expect(fs.readFileSync(path.join(dir, name)).includes("Confidential interview")).toBe(false);
        }
        await api("/api/notebook/closeNotebook", {notebook});
        await expect(client("templates")).rejects.toThrow();
        await expect(client("embed", {document, object: pinned})).rejects.toThrow();
        await expect(client("workspace")).rejects.toThrow();
        await api("/api/notebook/unlockAndOpenNotebook", {notebook, password});
        await expect.poll(async () => (await client("query", {kind: "document", search: document})).total).toBe(1);
        const reopened = await client("templates", {document});
        expect(reopened.templateSource).toContain("Confidential interview: Research diary");
        expect((await client("templates", {document: childID})).templateSource).toContain("Confidential interview: Session notes");
        expect(reopened.templates[0].markdown).toBe(template.markdown);
        expect((await client("home")).workspace).toMatchObject(desk);
        expect((await client("editor_layout", {object: document})).editorLayout.effective.font).toBe("serif");
        await openDoc(scribli, document, "Research log");
        await expect(visibleEditor(page).locator(`[data-node-id="${unchanged}"]`)).toContainText("Confidential interview");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Notebook workspace", {exact: true}).last().click();
        const panel = page.locator(".notebook-workspace");
        await expect(panel.locator("main")).toContainText("Sessions");
        await panel.locator("nav").getByText("Private review").click();
        await expect(page.locator(".history__branches select").first()).toHaveValue(branch.branch);
        await page.keyboard.press("Escape");
        await updateBlock(scribli, target, "Edited interview");
        const passage = async object => (await client("embed", {document, object})).embed;
        await expect.poll(async () => (await passage(live)).markdown).toBe("Edited interview");
        expect((await passage(pinned)).markdown).toContain("Confidential interview: Session notes");
        await expect.poll(async () => (await client("health")).health.checked.passages).toBe(2);
        expect((await client("templates", {document: childID})).templateSource).toContain("Edited interview");
        expect(fs.readFileSync(path.join(dir, document, `${childID}.sy`)).includes("Edited interview")).toBe(false);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Writing layouts inherit by setting, respect full width and leave native documents unchanged", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible();
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const client = await branchClient(page, {notebook}, "knowledge");
        const object = await createDoc(scribli, "Column proof", "Original **passage**");
        await openDoc(scribli, object, "Column proof");
        const dir = path.join(scribli.workspace, "data", notebook);
        const file = path.join(dir, fs.readdirSync(dir, {recursive: true}).find(f => path.basename(f) === `${object}.sy`));
        const before = fs.readFileSync(file);
        const menu = async label => {
            await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
            await page.getByText(label, {exact: true}).last().click();
        };
        await menu("Notebook workspace");
        await page.locator(".notebook-workspace [data-w=writing]").click();
        const dialog = page.locator(".b3-dialog").filter({has: page.locator(".writing-layout")});
        await dialog.getByLabel("Text column").selectOption("narrow");
        await dialog.getByLabel("Body typeface").selectOption("serif");
        await dialog.getByLabel("Line spacing").selectOption("double");
        await dialog.locator("[data-save]").click();
        await expect(dialog).toHaveCount(0);
        await page.keyboard.press("Escape");
        const current = await client("editor_layout", {object});
        expect(current.editorLayout.effective).toEqual({width: "narrow", font: "serif", spacing: "double"});
        const paragraph = visibleEditor(page).locator(".p > [contenteditable]").first();
        await expect(paragraph).toHaveCSS("font-family", /Georgia/);
        await expect.poll(() => paragraph.evaluate(el => parseFloat(getComputedStyle(el).lineHeight) / parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(2);
        const measure = () => visibleEditor(page).evaluate(el => el.clientWidth - parseFloat(el.style.paddingLeft) - parseFloat(el.style.paddingRight));
        await expect.poll(measure).toBeLessThanOrEqual(560);
        await menu("Document writing layout");
        await dialog.getByLabel("Body typeface").selectOption("mono");
        const next = await client("save_editor_layout", {revision: current.revision, editorLayout: {width: "narrow", font: "sans", spacing: "relaxed"}});
        await dialog.locator("[data-save]").click();
        await expect(dialog.getByRole("status")).toContainText("changed");
        await dialog.locator("[data-refresh]").click();
        await expect(dialog.getByLabel("Body typeface")).toHaveValue("");
        await dialog.getByLabel("Body typeface").selectOption("mono");
        await dialog.locator("[data-save]").click();
        await expect(dialog).toHaveCount(0);
        await expect(paragraph).toHaveCSS("font-family", /Consolas/);
        const read = await api("/api/knowledge/call", {action: "editor_layout", notebook, object});
        expect(read.editorLayout.effective).toEqual({width: "narrow", font: "mono", spacing: "relaxed"});
        expect((await client("editor_layout", {object, at: next.revision})).editorLayout.effective.font).toBe("sans");
        expect(fs.readFileSync(file)).toEqual(before);
        const sibling = await createDoc(scribli, "Sibling proof", "Inherited paragraph");
        await openDoc(scribli, sibling, "Sibling proof");
        await expect(paragraph).toHaveCSS("font-family", /Segoe UI/);
        await expect.poll(measure).toBeLessThanOrEqual(560);
        await openDoc(scribli, object, "Column proof");
        await expect(paragraph).toHaveCSS("font-family", /Consolas/);
        await api("/api/attr/setBlockAttrs", {id: object, attrs: {"custom-sy-fullwidth": "true"}});
        await expect(visibleEditor(page)).toHaveAttribute("custom-sy-fullwidth", "true");
        await expect.poll(measure).toBeGreaterThan(560);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Notebook workspace opens the selected home, collection panels and private branch shortcuts", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const client = await branchClient(page, {notebook}, "knowledge");
        const title = `Manuscript ${Date.now()}`;
        const document = await createDoc(scribli, title, `# ${title}`);
        const other = await createDoc(scribli, `${title} second`, "Workspace destination\n\n[Source](assets/missing-workspace-file.txt)");
        const branch = await api("/api/history/createBranch", {document, notebook, name: "Editorial changes"});
        const initial = await client("workspace");
        expect(initial.workspace.home).toBe("");
        const collection = await client("collection", {revision: initial.revision, collection: {name: "Manuscripts", query: {kind: "document", search: title}}});
        const panel = collection.collections[0].id;
        await openDoc(scribli, document, title);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Notebook workspace", {exact: true}).last().click();
        const workspace = page.locator(".notebook-workspace");
        const kind = workspace.getByLabel("Destination type");
        await kind.selectOption("branch");
        await workspace.locator("[data-w=pin]").click();
        await kind.selectOption("collection");
        await workspace.getByText("Add panel", {exact: true}).click();
        await workspace.getByLabel("Notebook home").selectOption("dashboard");
        await workspace.getByPlaceholder("Version name (optional)").fill("Editorial desk");
        await workspace.getByLabel("Workspace accent").selectOption("teal");
        await workspace.getByLabel("Compact panels").check();
        await workspace.getByText("Save workspace", {exact: true}).click();
        await expect(workspace.locator("main")).toContainText("Objects: 2");
        const result = await client("workspace");
        expect(result.workspace.shortcuts).toEqual([`branch:${document}:${branch.branch}`]);
        expect(result.workspace.panels).toEqual([panel]);
        const http = await api("/api/knowledge/call", {notebook, action: "home"});
        expect(http.workspace.home).toBe("dashboard");
        await workspace.getByText("Check notebook").click();
        await expect(workspace.locator("[data-issue=resource]")).toHaveCount(1);
        const health = await client("health", {kind: "resource"});
        expect(health.health.total).toBe(1);
        expect(health.health.incomplete).toEqual([]);
        expect(health.revision).toBe(result.revision);
        expect((await api("/api/knowledge/call", {notebook, action: "health", kind: "resource"})).health.issues).toEqual(health.health.issues);
        await workspace.locator("nav").getByText("Editorial changes").click();
        await expect(page.locator(".history__branches select").first()).toHaveValue(branch.branch);
        await page.keyboard.press("Escape");
        const row = page.locator(`.sy__file ul[data-url="${notebook}"] > li[data-type=navigation-root]:visible .b3-list-item__text`).first();
        await row.click();
        await expect(workspace.locator("main")).toContainText("Objects: 2");
        await workspace.locator("main").getByText("Manuscripts", {exact: true}).click();
        await expect(page.locator(".knowledge__list button")).toHaveCount(2);
        await page.keyboard.press("Escape");
        await client("save_workspace", {revision: result.revision, workspace: {...result.workspace, home: other}});
        await row.click();
        await expect(visibleEditor(page)).toContainText("Workspace destination");
        await expect(client("save_workspace", {revision: result.revision, workspace: result.workspace})).rejects.toThrow(/refresh/);
        expect((await client("workspace", {at: result.revision})).workspace.home).toBe("dashboard");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Notebook workspace", {exact: true}).last().click();
        await workspace.getByText("Customize workspace").click();
        await workspace.getByLabel("Workspace versions").selectOption(result.revision);
        await workspace.getByText("Preview version", {exact: true}).click();
        await expect(workspace.locator("[data-preview]")).toContainText("Editorial desk");
        await workspace.getByText("Load into editor").click();
        await expect(workspace.getByLabel("Notebook home")).toHaveValue("dashboard");
        expect((await client("home")).workspace.home).toBe(other);
        await workspace.getByText("Save workspace", {exact: true}).click();
        await expect(workspace.locator(':scope > [role="status"]')).toHaveText("Workspace saved");
        const restored = await client("workspace");
        expect(restored.history).toHaveLength(3);
        expect(restored.workspace.home).toBe("dashboard");
        expect(restored.workspace.accent).toBe("teal");
        expect(restored.workspace.compact).toBe(true);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Knowledge resources share identity across documents and navigate to cards and assets", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api, workspace} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const client = await branchClient(page, {notebook}, "knowledge");
        const board = (await api("/api/canvas/call", {action: "create", title: "Shared board"})).structuredContent;
        const asset = `assets/brief-${await newNodeID(scribli)}.txt`;
        fs.writeFileSync(path.join(workspace, "data", asset), "Project notes");
        const title = `Project ${Date.now()}`;
        const body = `Project prompt\n\n[Notes](${asset})\n\n\`\`\`scribli-canvas\n${board.id}\n\`\`\``;
        const first = await createDoc(scribli, title, body);
        await createDoc(scribli, `${title} shared`, body);
        await openDoc(scribli, first, title);
        const block = await visibleEditor(page).locator("[data-type=NodeParagraph]").filter({hasText: "Project prompt"}).first().getAttribute("data-node-id");
        await api("/api/riff/addRiffCards", {deckID: "20230218211946-2kw8jgx", blockIDs: [block]});
        const cards = await client("query", {kind: "card", document: first});
        expect(cards.total).toBe(1);
        expect(cards.objects[0].parent).toBe(block);
        const boards = await client("query", {kind: "canvas"});
        expect(boards.total).toBe(1);
        const object = boards.objects[0].id;
        expect(boards.objects[0].anchors).toHaveLength(2);
        expect(boards.objects[0].nativeID).toBe(board.id);
        const assets = await client("query", {kind: "asset"});
        const target = assets.objects.find(item => item.nativeID === asset);
        expect(target.anchors).toHaveLength(2);
        const defined = await client("define", {revision: boards.revision, field: {name: "Brief", type: "relation"}});
        const linked = await client("link", {revision: defined.revision, object, field: defined.fields[0], target: target.id});
        expect(linked.objects[0].links[0].to).toBe(target.id);
        const result = await api("/api/knowledge/call", {notebook, action: "query", query: {kind: "asset", document: first,
            filters: [{field: defined.fields[0].id, op: "incoming", value: object}]}});
        expect(result.total).toBe(1);
        expect(result.objects[0].anchors).toHaveLength(1);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Properties and relationships", {exact: true}).last().click();
        const panel = page.locator(".knowledge");
        await panel.getByLabel("Object scope").selectOption("canvas");
        await panel.getByText("Shared board", {exact: false}).first().click();
        await expect(panel.locator(".knowledge__anchors").getByText("Source block", {exact: false})).toHaveCount(2);
        await panel.locator(".knowledge__links button").first().click();
        await expect(panel.locator("strong").first()).toContainText(path.basename(asset));
        await panel.getByLabel("Object scope").selectOption("card");
        await panel.locator(`[data-object="${cards.objects[0].id}"]`).click();
        await expect(panel.locator(".knowledge__anchors")).toContainText(block);
        await panel.locator(".knowledge__anchors button").first().click();
        await expect(panel.locator("strong").first()).toContainText("Project prompt");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Knowledge automations preview, reject stale runs, undo and trigger across clients", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const title = `Automation ${Date.now()}`;
        const first = await createDoc(scribli, title, `# ${title}`);
        const second = await createDoc(scribli, `${title} two`, "Second project");
        const client = await branchClient(page, {notebook}, "knowledge");
        let data = await client("get");
        const write = async (action, args) => {
            data = await client(action, {revision: data.revision, ...args});
        };
        await write("define", {field: {name: "Owner", type: "text"}});
        await write("define", {field: {name: "Stage", type: "text"}});
        const [owner, stage] = data.fields;
        await write("set", {object: first, field: owner, value: "Original"});
        await write("collection", {collection: {name: "My projects", query: {kind: "document", search: title}}});
        const collectionID = data.collections[0].id;
        await openDoc(scribli, first, title);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Properties and relationships", {exact: true}).last().click();
        const panel = page.locator(".knowledge");
        const rules = panel.locator(".knowledge__automation");
        await rules.locator("summary").click();
        await rules.getByPlaceholder("Rule name").fill("Assign reviewer");
        await rules.getByLabel("Target collection").selectOption(collectionID);
        await rules.getByLabel("Set field", {exact: true}).selectOption(owner.id);
        await rules.getByLabel("New explicit value").fill("Reviewer");
        await rules.getByText("Save rule").click();
        await rules.getByText("Preview collection run").click();
        await expect(rules.locator("li")).toHaveCount(2);
        await expect(rules.locator("ol")).toContainText("Original");
        data = await client("get", {object: first});
        expect(data.objects[0].properties[owner.id]).toBe("Original");
        await write("set", {object: second, field: stage, value: "Review"});
        await rules.getByText("Run (2)", {exact: true}).click();
        await expect(panel.locator("main > [role=status]")).toContainText("refresh");
        expect((await client("runs")).runs || []).toHaveLength(0);
        await panel.locator("[data-op=refresh]").click();
        await rules.getByText("Preview collection run").click();
        await rules.getByText("Run (2)", {exact: true}).click();
        await expect(panel.getByLabel("Owner", {exact: true})).toHaveValue("Reviewer");
        const runs = await client("runs");
        expect(runs.runs[0].changes).toHaveLength(2);
        expect(runs.runs[0].source).toBe("local-ui");
        await rules.getByText("Run history").click();
        await rules.locator(".knowledge__runs summary").first().click();
        await rules.getByText("Preview undo").click();
        await rules.getByText("Undo (2)", {exact: true}).click();
        await expect(panel.getByLabel("Owner", {exact: true})).toHaveValue("Original");
        data = await client("get", {object: second});
        expect(data.objects[0].properties[owner.id]).toBeUndefined();
        await write("rule", {rule: {name: "Auto assign", trigger: "change", watch: stage.id, collectionID, field: owner.id, value: "Editor"}});
        const proposal = {operation: "set", object: second, field: stage, value: "Accepted", revision: data.revision};
        const proposed = await client("preview_change", proposal);
        expect(proposed.impact.rules).toHaveLength(1);
        expect(proposed.impact.values).toEqual(expect.arrayContaining([
            expect.objectContaining({field: owner.id, before: {value: null}, after: {value: "Editor", origin: second}}),
            expect.objectContaining({field: stage.id, after: {value: "Accepted", origin: second}}),
        ]));
        expect((await client("get", {object: second})).revision).toBe(data.revision);
        const http = await api("/api/knowledge/call", {notebook, action: "preview_change", ...proposal});
        expect(http.impact).toEqual(proposed.impact);
        await expect(client("apply_change", {...proposal, plan: http.plan})).rejects.toThrow(/no longer matches/);
        await expect(client("apply_change", {...proposal, value: "Other", plan: proposed.plan})).rejects.toThrow(/no longer matches/);
        const change = await api("/api/knowledge/call", {notebook, action: "apply_change", ...proposal, plan: http.plan});
        expect(change.impact).toEqual(proposed.impact);
        expect(change.runs[0].trigger).toBe("change");
        const trail = await client("provenance", {object: second, field: {id: owner.id}});
        expect(trail.provenance).toHaveLength(3);
        expect(trail.provenance[0]).toMatchObject({source: "http", field: stage.id, after: {value: "Editor"},
            runs: [{id: change.runs[0].id, trigger: "change"}]});
        expect(trail.provenance[1].runs[0].undoOf).toBe(runs.runs[0].id);
        expect((await client("get", {object: second})).objects[0].properties[owner.id]).toBe("Editor");
        expect((await client("get", {object: first})).objects[0].properties[owner.id]).toBe("Original");
        await panel.locator("[data-op=refresh]").click();
        await rules.locator(".knowledge__rule select").first().selectOption("");
        await rules.getByPlaceholder("Rule name").fill("Morning review");
        await rules.getByLabel("Target collection").selectOption(collectionID);
        await rules.getByLabel("Trigger", {exact: true}).selectOption("schedule");
        await rules.getByLabel("First run (local time)").fill("2039-04-02T09:00");
        await rules.getByLabel(/Repeat every/).fill("1440");
        await rules.getByLabel("Set field", {exact: true}).selectOption(owner.id);
        await rules.getByLabel("New explicit value").fill("Scheduled");
        await rules.getByText("Save paused schedule").click();
        await rules.getByText("Preview schedule", {exact: true}).click();
        await expect(rules.locator("li")).toHaveCount(2);
        const paused = await client("get");
        const draft = paused.rules.find(r => r.name === "Morning review");
        expect(draft.disabled).toBe(true);
        await expect(client("rule", {revision: paused.revision, rule: {...draft, disabled: false}})).rejects.toThrow(/preview/);
        await rules.getByText("Activate schedule (2)").click();
        await expect(rules.getByText("Pause and save schedule")).toBeVisible();
        const active = await api("/api/knowledge/call", {action: "get", notebook});
        expect(active.rules.find(r => r.id === draft.id)).toMatchObject({disabled: false, everyMinutes: 1440});
        expect((await client("runs", {ruleID: draft.id})).runs || []).toHaveLength(0);
        await rules.getByText("Pause and save schedule").click();
        await expect.poll(async () => (await client("get")).rules.find(r => r.id === draft.id).disabled).toBe(true);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Hybrid collections isolate local overrides and restore the latest live source", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const title = `Forecast ${Date.now()}`;
        const object = await createDoc(scribli, title, "Source stays independent");
        const client = await branchClient(page, {notebook}, "knowledge");
        const defined = await client("define", {revision: (await client("get")).revision, field: {name: "Estimate", type: "number"}});
        const field = defined.fields[0];
        const source = await client("set", {revision: defined.revision, object, field, value: 12});
        const baseline = await client("collection", {revision: source.revision, collection: {name: "Baseline",
            query: {kind: "document", search: title, measure: field.id}, localFields: [field.id]}});
        const other = baseline.collections[0].id;
        await openDoc(scribli, object, title);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Properties and relationships", {exact: true}).last().click();
        const panel = page.locator(".knowledge");
        const builder = panel.locator(".knowledge__query");
        await panel.getByLabel("Object scope").selectOption("document");
        await builder.getByText("Filters and totals").click();
        await builder.getByLabel("Measure").selectOption(field.id);
        await builder.getByLabel("Order by").selectOption(field.id);
        await builder.getByLabel("Collection-only overrides", {exact: true}).selectOption(field.id);
        await builder.getByPlaceholder("Collection name").fill("Scenario");
        await builder.getByText("Save collection").click();
        const local = panel.locator("[data-local-values]");
        await expect(local.locator("input")).toHaveValue("12");
        await local.locator("input").fill("0");
        await local.getByText("Save override").click();
        await expect(local.getByText("Use source value")).toBeVisible();
        const saved = await client("get");
        const collection = saved.collections.find(c => c.name === "Scenario");
        const collectionID = collection.id;
        const query = () => api("/api/knowledge/call", {notebook, action: "query", collectionID});
        const result = await query();
        expect(result.summary.sum).toBe(0);
        expect(result.objects.find(o => o.id === object).origins[field.id]).toBe(`collection:${collectionID}`);
        expect((await client("query", {collectionID: other})).summary.sum).toBe(12);
        await expect(client("set_local", {revision: baseline.revision, object, field, collectionID, value: 2})).rejects.toThrow(/changed/);
        const hidden = await client("collection", {revision: saved.revision, collection: {...collection, query: {...collection.query, search: "no match here"}}});
        expect((await query()).total).toBe(0);
        await expect(client("set_local", {revision: hidden.revision, object, field, collectionID, value: 2})).rejects.toThrow(/no longer matches/);
        const restored = await client("collection", {revision: hidden.revision, collection});
        const updated = await client("set", {revision: restored.revision, object, field, value: 36});
        expect((await query()).summary.sum).toBe(0);
        expect((await client("query", {collectionID: other})).summary.sum).toBe(36);
        await panel.locator("[data-op=refresh]").click();
        await expect(panel.locator(".knowledge__fields").getByLabel("Estimate")).toHaveValue("36");
        await local.getByText("Use source value").click();
        await expect(local.locator("input")).toHaveValue("36");
        expect((await query()).summary.sum).toBe(36);
        expect((await client("query", {collectionID, at: updated.revision})).summary.sum).toBe(0);
        const history = await client("history", {object, collectionID});
        expect(history.history.filter(e => e.collectionID === collectionID).map(e => e.action)).toEqual(["clear_local", "set_local"]);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Knowledge collections share live totals, drill-down and historical filters across clients", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const title = `Budget ${Date.now()}`;
        const first = await createDoc(scribli, title, `# ${title}`);
        const second = await createDoc(scribli, `${title} second`, "Next project");
        const client = await branchClient(page, {notebook}, "knowledge");
        let state = await client("get");
        const write = async (action, args) => {
            state = await client(action, {revision: state.revision, ...args});
        };
        await write("define", {field: {name: "Cost", type: "number"}});
        await write("define", {field: {name: "Stage", type: "text"}});
        const [cost, stage] = state.fields;
        for (const [object, amount, phase] of [[first, 10, "Plan"], [second, 25, "Build"]]) {
            await write("set", {object, field: cost, value: amount});
            await write("set", {object, field: stage, value: phase});
        }
        await openDoc(scribli, first, title);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Properties and relationships", {exact: true}).last().click();
        const panel = page.locator(".knowledge");
        const builder = panel.locator(".knowledge__query");
        await panel.getByLabel("Object scope").selectOption("document");
        await builder.getByText("Filters and totals").click();
        await builder.getByText("Add condition").click();
        await builder.getByLabel("Condition field").selectOption(cost.id);
        await builder.getByLabel("Comparison").selectOption("gte");
        await builder.getByLabel("Filter value").fill("10");
        await builder.getByLabel("Order by").selectOption(cost.id);
        await builder.getByLabel("Descending").check();
        await builder.getByLabel("Group by").selectOption(stage.id);
        await builder.getByLabel("Measure").selectOption(cost.id);
        await builder.getByPlaceholder("Collection name").fill("Project costs");
        await builder.getByText("Save collection").click();
        const summary = builder.locator(".knowledge__summary");
        await expect(summary).toContainText("Sum: 35");
        await expect(panel.locator(".knowledge__list button").first()).toHaveAttribute("data-object", second);
        const saved = await client("get");
        const collectionID = saved.collections[0].id;
        const query = {action: "query", notebook, collectionID};
        const result = await api("/api/knowledge/call", query);
        expect(result.summary.average).toBe(17.5);
        expect(result.objects.map(o => o.id)).toEqual([second, first]);
        await summary.getByRole("button").filter({hasText: "Build"}).click();
        await expect(panel.locator(".knowledge__list button")).toHaveCount(1);
        await summary.getByText("Show all groups").click();
        await expect(panel.locator(".knowledge__list button")).toHaveCount(2);
        await client("set", {object: second, revision: saved.revision, field: cost, value: 4});
        await panel.locator("[data-op=refresh]").click();
        await expect(panel.locator(".knowledge__list button")).toHaveCount(1);
        expect((await client("query", {collectionID})).summary.sum).toBe(10);
        expect((await client("query", {collectionID, at: saved.revision})).summary.sum).toBe(35);
        await panel.locator("[data-op=history]").click();
        await panel.locator(".knowledge__history button").filter({hasText: "Project costs"}).click();
        await expect(summary).toContainText("Sum: 35");
        await expect(builder.getByText("Save collection")).toBeDisabled();
        await summary.getByRole("button").filter({hasText: "Build"}).click();
        await panel.locator(`[data-object="${second}"]`).click();
        await expect(panel.getByLabel("Cost", {exact: true})).toHaveValue("25");
        await expect(panel.getByLabel("Cost", {exact: true})).toBeDisabled();
        await panel.locator("[data-op=refresh]").click();
        await expect(summary).toContainText("Sum: 10");
        await expect(panel.getByLabel("Cost", {exact: true})).toHaveValue("4");
        await builder.getByText("Archive", {exact: true}).click();
        await expect(builder.getByRole("button", {name: "Restore"})).toBeVisible();
        await builder.getByRole("button", {name: "Restore"}).click();
        await expect(builder.getByRole("button", {name: "Archive"})).toBeVisible();
        expect((await client("get")).collections[0].archived).toBe(false);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Knowledge type preview and assignment preserve explicit values and historical defaults", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const title = `Research ${Date.now()}`;
        const id = await createDoc(scribli, title, `# ${title}\n\nResearch material`);
        await openDoc(scribli, id, title);
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const context = {notebook, object: id};
        const client = await branchClient(page, context, "knowledge");
        const initial = await client("get");
        const fields = await client("define", {revision: initial.revision, field: {name: "Priority", type: "number"}});
        const field = fields.fields[0];
        const base = await client("schema", {revision: fields.revision, schema: {name: "Note", layout: "grid", role: "Evidence",
            fields: [{field: field.id, default: 5}]}});
        const parent = base.schemas[0].id;
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Properties and relationships", {exact: true}).last().click();
        const panel = page.locator(".knowledge");
        const types = panel.locator(".knowledge__types");
        await types.getByText("Create type").click();
        await types.getByPlaceholder("Type name").fill("Source");
        await types.getByLabel("Parent type (optional)").selectOption(parent);
        await types.getByLabel("Default value", {exact: true}).check();
        await types.getByLabel("Priority Default value").fill("0");
        await types.getByText("Save type").click();
        await types.getByLabel("Object type").selectOption({label: "Source"});
        await types.getByText("Preview assignment").click();
        const input = panel.getByLabel("Priority", {exact: true});
        await expect(input).toHaveValue("0");
        await expect(input).toBeDisabled();
        await expect(types).toContainText("Evidence");
        expect((await client("get")).objects[0].typeID).toBeUndefined();
        await types.getByText("Apply", {exact: true}).click();
        await expect(input).toBeEnabled();
        const applied = await client("query", {typeID: parent});
        expect(applied.objects.map(o => o.id)).toEqual([id]);
        expect(applied.objects[0].layout).toBe("grid");
        await input.fill("7");
        await panel.getByRole("button", {name: "Save", exact: true}).click();
        await expect(panel.getByText("Clear", {exact: true})).toBeVisible();
        await types.getByLabel("Object type").selectOption("");
        await types.getByText("Preview assignment").click();
        await expect(input).toHaveValue("7");
        await types.getByText("Apply", {exact: true}).click();
        await expect(input).toBeEnabled();
        const now = await api("/api/knowledge/call", {...context, action: "get"});
        expect(now.objects[0].typeID).toBeUndefined();
        expect(now.objects[0].properties[field.id]).toBe(7);
        expect((await client("get", {at: applied.revision})).objects[0].properties[field.id]).toBe(0);
        await panel.getByPlaceholder("Property name").fill("Weighted priority");
        await panel.getByLabel("New column type").selectOption("number");
        await panel.getByLabel("Computed field").check();
        await panel.getByLabel("Insert field reference").selectOption({label: "Priority"});
        const formula = panel.getByLabel("Formula expression");
        await expect(formula).toHaveValue(`field("${field.id}")`);
        await formula.fill(`${await formula.inputValue()} * 3`);
        await expect(panel.locator(".knowledge__formula [role=status]")).toHaveText("21");
        expect((await client("get")).fields).toHaveLength(1);
        await panel.getByText("Add field", {exact: true}).click();
        await expect(panel.getByLabel("Weighted priority")).toHaveValue("21");
        await expect(panel.getByLabel("Weighted priority")).toBeDisabled();
        const computed = await client("get");
        const calc = computed.fields.find(item => item.name === "Weighted priority");
        expect(computed.objects[0].properties[calc.id]).toBe(21);
        await panel.getByLabel("Review property and link changes before saving").check();
        const review = panel.locator(".knowledge__impact");
        const priority = panel.getByLabel("Priority", {exact: true});
        await priority.fill("0");
        await panel.locator(".knowledge__fields").getByRole("button", {name: "Save", exact: true}).click();
        await expect(review).toContainText("Weighted priority: 21 (formula) → 0 (formula)");
        expect((await client("get")).revision).toBe(computed.revision);
        const update = await client("set", {revision: computed.revision, field, value: 4});
        expect(update.objects[0].properties[calc.id]).toBe(12);
        await review.getByText("Apply", {exact: true}).click();
        await expect(panel.locator("main > [role=status]")).toContainText("refresh");
        await panel.locator("[data-op=refresh]").click();
        await expect(panel.getByLabel("Weighted priority")).toHaveValue("12");
        await priority.fill("0");
        await panel.locator(".knowledge__fields").getByRole("button", {name: "Save", exact: true}).click();
        await expect(review).toContainText("Weighted priority: 12 (formula) → 0 (formula)");
        await review.getByText("Apply", {exact: true}).click();
        await expect(panel.getByLabel("Weighted priority")).toHaveValue("0");
        expect((await client("get")).objects[0].properties[calc.id]).toBe(0);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Anki collection prompts reveal hints and compare typed answers without rating", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false});
    const {api, page, artifactDir} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        const {DatabaseSync} = require("node:sqlite");
        const db = new DatabaseSync(path.join(artifactDir, "collection.anki2"));
        db.exec(`CREATE TABLE col(crt,decks,models);
            INSERT INTO col VALUES(1704067200,'{"1":{"name":"Places"}}','{"9":{"name":"Places","flds":[{"name":"City","ord":0},{"name":"Hint","ord":1}],"tmpls":[{"ord":0,"name":"Typing","qfmt":"Capital of Ireland? {{hint:Hint}} {{type:City}}","afmt":"{{FrontSide}}<br>{{type:City}}"}]}}');
            CREATE TABLE cards(id,did,ord,queue,due,ivl,reps,lapses,nid);
            INSERT INTO cards VALUES(1,1,0,0,1,0,0,0,2);
            CREATE TABLE notes(id,mid,flds,tags);INSERT INTO notes VALUES(2,9,'<b>Dublin</b>'||char(31)||'River Liffey','places')`);
        db.close();
        const localPath = path.join(artifactDir, "places.colpkg");
        await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", "Compress-Archive -LiteralPath collection.anki2 -DestinationPath places.zip"], {cwd: artifactDir});
        fs.renameSync(path.join(artifactDir, "places.zip"), localPath);
        const {taskID} = await api("/api/import/startObsidianVaultAnalysis", {localPath});
        const task = () => api("/api/import/getObsidianVaultTask", {taskID});
        await expect.poll(async () => (await task()).state).toBe("ready");
        expect((await task()).analysis).toMatchObject({studyTyped: 1, studyHints: 1});
        await api("/api/import/startObsidianVaultImport", {taskID, notebookName: "Study collection"});
        await expect.poll(async () => (await task()).state).toBe("completed");
        const deck = (await api("/api/riff/getRiffDecks")).find(d => d.name === "Places");
        const study = await branchClient(page, {deckID: deck.id}, "study");
        const initial = await study("cards");
        const attrs = await api("/api/attr/getBlockAttrs", {id: initial.cards[0].blockID});
        expect(JSON.parse(Buffer.from(attrs["custom-study-prompt"], "base64").toString())).toEqual({answer: "Dublin", hints: ["River Liffey"]});
        const rpc = await mcpSession(page);
        const readPrompt = async () => (await rpc("tools/call", {name: "attr", arguments: {action: "get", id: initial.cards[0].blockID}})).content[0].text;
        await expect.poll(readPrompt).toContain(attrs["custom-study-prompt"]);
        await page.keyboard.press("Escape");
        await page.locator("#barWorkspace").click();
        await page.locator(".b3-menu__item[data-id=riffCard]:visible").hover();
        await page.locator(".b3-menu__item[data-id=spaceRepetition]:visible").click();
        await page.locator('[data-key="dialog-opencard"] [data-type=filter]').click();
        await page.locator(".b3-menu__item:visible").getByText("Places", {exact: true}).click();
        const prompt = page.locator(".card__prompt:visible");
        const input = prompt.getByLabel("Type your answer");
        await expect(input).toBeVisible();
        const cardID = initial.cards[0].id;
        const read = () => study("prompt", {cardID});
        const original = await read();
        expect(original.prompt).toEqual({answer: "Dublin", hints: ["River Liffey"]});
        const stale = {action: "clear_prompt", cardID, deckID: deck.id, promptRevision: original.promptRevision};
        await api("/api/attr/setBlockAttrs", {id: initial.cards[0].blockID, attrs: {"custom-study-test": "preserve"}});
        await expect(api("/api/riff/study", stale)).rejects.toThrow(/source changed/);
        const fresh = await read();
        await expect(study("set_prompt", {cardID, promptRevision: fresh.promptRevision, prompt: {hints: [" "]}})).rejects.toThrow(/hints must/);
        await page.getByText("Edit answer and hints", {exact: true}).click();
        const editor = page.locator("[data-study-editor]");
        const expected = editor.getByLabel("Expected answer");
        await expect(expected).toHaveValue("Dublin");
        const changed = await study("set_prompt", {cardID, promptRevision: fresh.promptRevision, prompt: {answer: "Baile \u00c1tha Cliath"}});
        await expected.fill("Old draft");
        await page.locator('[data-prompt="save"]').click();
        await expect(editor.getByRole("status")).toContainText("source changed");
        await expect(expected).toHaveValue("Old draft");
        await page.locator('[data-prompt="reload"]').click();
        await expect(expected).toHaveValue(changed.prompt.answer);
        await expected.fill("Dublin");
        await editor.locator("textarea").fill("River Liffey\nLeinster");
        await page.locator('[data-prompt="save"]').click();
        await expect(editor).toHaveCount(0);
        const saved = await read();
        expect(saved.prompt).toEqual({answer: "Dublin", hints: ["River Liffey", "Leinster"]});
        await expect(prompt.locator("details")).toHaveCount(2);
        const cleared = await api("/api/riff/study", {action: "clear_prompt", cardID, deckID: deck.id, promptRevision: saved.promptRevision});
        expect((await read()).prompt).toEqual({});
        await expect(study("set_prompt", {cardID, promptRevision: saved.promptRevision, prompt: original.prompt})).rejects.toThrow(/source changed/);
        await study("set_prompt", {cardID, promptRevision: cleared.promptRevision, prompt: original.prompt});
        await page.locator('[data-key="dialog-opencard"] [data-type=filter]').click();
        await page.locator(".b3-menu__item:visible").getByText("Places", {exact: true}).click();
        await expect(prompt.locator("details")).toHaveCount(1);
        await expect(prompt.locator("details")).not.toHaveAttribute("open");
        await prompt.getByText("Show hint").click();
        await expect(prompt.locator("details")).toHaveAttribute("open");
        await input.pressSequentially("j 3 Cork");
        await input.press("Enter");
        await expect(prompt.getByRole("status")).toHaveText("Expected answer: Dublin");
        expect((await study("cards")).revision).toBe(initial.revision);
        await page.locator('[data-key="dialog-opencard"] [data-type=filter]').click();
        await page.locator(".b3-menu__item:visible").getByText("Places", {exact: true}).click();
        await expect(input).toHaveValue("");
        await input.fill("Dublin");
        await input.press("Enter");
        await expect(prompt.getByRole("status")).toHaveText("Answer matches");
        const rated = page.waitForResponse(response => response.url().endsWith("/api/riff/reviewRiffCard"));
        await page.locator('.card__action:visible button[data-type="3"]').click();
        expect((await (await rated).json()).code).toBe(0);
        await expect(input).toHaveCount(0);
        expect((await study("history")).reviews).toHaveLength(1);
        expect((await read()).prompt).toEqual(original.prompt);
        expect((await api("/api/attr/getBlockAttrs", {id: initial.cards[0].blockID}))["custom-study-test"]).toBe("preserve");
        await page.keyboard.press("Escape");
        await page.locator("#barWorkspace").click();
        await page.locator('#commonMenu [data-id="dataMigration"]:visible').click();
        const trigger = page.locator('[data-type="migration-history"]:visible');
        await trigger.click();
        const history = page.locator("[data-import-history]");
        const preview = history.getByRole("button", {name: "Review study checkpoint"});
        await preview.click();
        await expect(history.locator("[data-review]")).toContainText("Later reviews removed from these cards: 1");
        await history.getByRole("button", {name: "Cancel"}).press("Escape");
        await expect(preview).toBeFocused();
        expect((await study("history")).reviews).toHaveLength(1);
        await preview.click();
        await history.getByRole("button", {name: "Apply", exact: true}).click();
        await expect(history).toHaveCount(0);
        expect((await study("history")).reviews).toHaveLength(0);
        expect((await read()).prompt).toEqual(original.prompt);
        await trigger.click();
        await preview.click();
        await expect(history.locator("[data-review]")).toContainText("already match the import checkpoint");
        await expect(history.getByRole("button", {name: "Apply"})).toHaveCount(0);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Flashcard back-step corrects one rating and rejects a competing MCP review", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const doc = await createDoc(scribli, "Review conflicts", "First fact\n\nSecond fact");
        await openDoc(scribli, doc, "Review conflicts");
        const blockIDs = [await blockIDByText(page, "First fact"), await blockIDByText(page, "Second fact")];
        const {id: deckID} = await api("/api/riff/createRiffDeck", {name: "Concurrent"});
        await api("/api/riff/addRiffCards", {deckID, blockIDs});
        const client = await branchClient(page, {deckID}, "study");
        const initial = (await client("cards")).cards;
        expect(initial).toHaveLength(2);
        await page.locator("#barWorkspace").click();
        await page.locator(".b3-menu__item[data-id=riffCard]:visible").hover();
        await page.locator(".b3-menu__item[data-id=spaceRepetition]:visible").click();
        await page.locator('[data-key="dialog-opencard"] [data-type=filter]').click();
        await page.locator(".b3-menu__item:visible").getByText("Concurrent", {exact: true}).click();
        const action = type => page.locator(`.card__action:visible button[data-type="${type}"]`);
        const answer = async rating => {
            await expect(action(rating)).toBeVisible();
            const response = page.waitForResponse(r => r.url().endsWith("/api/riff/reviewRiffCard"));
            await action(rating).click();
            const result = await response;
            return {request: result.request().postDataJSON(), reply: await result.json()};
        };
        const first = await answer(3);
        expect(first.reply.code).toBe(0);
        expect(first.request.scheduleRevision).toBe(initial.find(c => c.id === first.request.cardID).scheduleRevision);
        await expect(action(-2)).toBeEnabled();
        await action(-2).click();
        await expect(action(-2)).toBeDisabled();
        const correction = await answer(2);
        expect(correction.request).toMatchObject({cardID: first.request.cardID, correction: true, scheduleRevision: first.reply.data.scheduleRevision});
        expect(correction.reply.code).toBe(0);
        await expect(action(-2)).toBeEnabled();
        const other = initial.find(c => c.id !== first.request.cardID);
        await client("review", {cardID: other.id, scheduleRevision: other.scheduleRevision, rating: 4});
        const before = await client("cards");
        const rejected = await answer(1);
        expect(rejected.reply.code).not.toBe(0);
        expect(rejected.reply.msg).toContain("study card changed");
        expect(await client("cards")).toEqual(before);
        expect(before.cards.find(c => c.id === first.request.cardID)).toMatchObject({reps: 1, reviews: 2});
        expect(before.cards.find(c => c.id === other.id)).toMatchObject({reps: 1, reviews: 1});
        await expect(action(-2)).toBeEnabled();
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Study history preserves FSRS schedules and rejects a stale review page", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const title = "Study examples";
        const id = await createDoc(scribli, title, "Study source paragraph");
        const dataDir = path.join(scribli.workspace, "data");
        const filename = fs.readdirSync(dataDir, {recursive: true}).find(file => path.basename(file) === `${id}.sy`);
        const readSource = () => fs.readFileSync(path.join(dataDir, filename));
        await openDoc(scribli, id, title);
        const blockID = await blockIDByText(page, "Study source paragraph");
        const {id: deckID} = await api("/api/riff/createRiffDeck", {name: "Research notes"});
        const password = randomBytes(32).toString("hex");
        await api("/api/notebook/enableEncryptedNotebooks", {password});
        const notebook = (await api("/api/notebook/createEncryptedNotebook", {name: "Study isolation", password})).notebook.id;
        const privateID = await api("/api/filetree/createDocWithMd", {notebook, path: "/Private study", markdown: "Not a shared card"});
        await expect.poll(() => checkBlockExists(scribli, privateID)).toBeTruthy();
        const source = readSource();
        const inventory = () => api("/api/riff/study", {action: "inventory"});
        const before = await inventory();
        const denied = await page.evaluate(async args => (await fetch("/api/riff/addRiffCards", {method: "POST",
            body: JSON.stringify(args)})).json(), {deckID, blockIDs: [blockID, privateID]});
        expect(denied.code).not.toBe(0);
        expect((await inventory()).revision).toBe(before.revision);
        expect(readSource().equals(source)).toBe(true);
        await api("/api/riff/addRiffCards", {deckID, blockIDs: [blockID]});
        expect(readSource().includes(deckID)).toBe(true);
        const client = await branchClient(page, {deckID}, "study");
        const cards = await client("cards");
        expect(cards.cards).toMatchObject([{blockID, reps: 0, reviews: 0}]);
        expect(cards.cards[0].document).toBe(id);
        expect(cards.cards[0].notebook).not.toBe(notebook);
        expect((await client("cards", {sourceID: notebook})).total).toBe(0);
        expect((await client("cards", {sourceID: privateID})).total).toBe(0);
        expect((await client("cards", {sourceID: blockID})).cards).toEqual(cards.cards);
        const cardID = cards.cards[0].id;
        await page.locator("#barWorkspace").click();
        await page.locator(".b3-menu__item[data-id=config]:visible").click();
        await page.locator(".config__side li[data-name=flashcard]").click();
        await page.getByRole("button", {name: "Study history"}).click();
        const panel = page.locator(".study-history");
        const history = panel.getByRole("button", {name: `Reviews: ${cardID}`});
        await expect(history).toHaveText("0");
        await panel.getByText("Same document", {exact: true}).click();
        await expect(panel.locator("[role=status]").first()).toContainText(id);
        const filter = panel.getByLabel("Notebook, document or block ID or link");
        await filter.fill(`scribli://blocks/${privateID}?focus=1`);
        await filter.press("Enter");
        await expect(panel.locator("[role=status]").first()).toContainText(privateID);
        await expect(history).toHaveCount(0);
        await panel.getByText("All sources", {exact: true}).click();
        await expect(history).toHaveText("0");
        const backups = panel.locator("details");
        await backups.locator("summary").click();
        await backups.getByLabel("Study backup name").fill("First session");
        await backups.getByText("Save study backup").click();
        await expect(backups.getByRole("status")).toContainText("Saved study backup: First session");
        const baseline = (await client("backups")).backups[0];
        expect(baseline.revision).toBe(cards.revision);
        const due = await api("/api/riff/getRiffDueCards", {deckID});
        const scheduleRevision = cards.cards[0].scheduleRevision;
        expect(scheduleRevision).toMatch(/^[0-9a-f]{64}$/);
        expect(due.cards[0].scheduleRevision).toBe(scheduleRevision);
        const applied = await api("/api/riff/reviewRiffCard", {deckID, cardID, rating: 3, scheduleRevision, reviewedCards: due.cards});
        await expect(client("review", {cardID, rating: 2, scheduleRevision})).rejects.toThrow(/study card changed/);
        expect((await client("cards")).cards[0].scheduleRevision).toBe(applied.scheduleRevision);
        await history.press("Enter");
        await expect(panel.locator("[role=alert]")).toContainText("study data changed");
        await expect(client("history", {revision: cards.revision})).rejects.toThrow(/study data changed/);
        await panel.getByText("Refresh", {exact: true}).click();
        await expect(panel.locator("table")).toContainText("Good");
        const saved = await api("/api/riff/study", {action: "history", deckID, cardID});
        expect(saved.reviews).toMatchObject([{rating: 3, cardID, blockID, deckID}]);
        expect(await client("history", {cardID})).toMatchObject(saved);
        await panel.getByLabel("Study view").selectOption("cards");
        await expect(history).toHaveText("1");
        await history.press("Enter");
        await expect(panel.locator("table")).toContainText("Good");
        const after = await client("cards");
        expect(after.revision).toBe(saved.revision);
        expect(after.cards[0]).toMatchObject({id: cardID, blockID, reps: 1, reviews: 1});
        await backups.getByText("Preview study restore").press("Enter");
        await expect(backups.getByRole("status")).toContainText("Reviews: 1 → 0");
        await expect(backups.getByRole("status")).toContainText("Reviews removed from live history: 1");
        expect((await inventory()).revision).toBe(after.revision);
        await backups.getByText("Restore all study files").click();
        await expect(backups.getByRole("status")).toContainText("Previous files saved");
        expect((await client("cards")).revision).toBe(cards.revision);
        const previous = (await client("backups")).backups.find(b => b.revision === after.revision);
        const restore = {backupID: previous.id, revision: cards.revision};
        const preview = await client("preview_restore", restore);
        expect(preview.changedSchedules).toBe(1);
        expect(preview.reviewDiff).toEqual({liveOnly: 0, backupOnly: 1, changed: 0, unchanged: 0});
        const restored = await api("/api/riff/study", {action: "restore", ...restore, plan: preview.plan});
        expect(restored.revision).toBe(after.revision);
        expect((await client("history")).reviews).toEqual(saved.reviews);
        await expect(client("restore", {...restore, plan: preview.plan})).rejects.toThrow(/study data changed/);
        const resetArgs = {cardID, revision: restored.revision};
        const resetPreview = await client("preview_reset", resetArgs);
        const original = readSource();
        await panel.getByText("Refresh", {exact: true}).click();
        await panel.getByLabel("Study view").selectOption("cards");
        const reset = panel.getByRole("button", {name: "Reset schedule"});
        const studyConfirm = page.locator('.b3-dialog--open[data-key="dialog-confirm"]:not([inert]) #confirmDialogConfirmBtn');
        await reset.press("Enter");
        await expect(page.getByText(/Start this card again as new/)).toBeVisible();
        expect((await inventory()).revision).toBe(restored.revision);
        await studyConfirm.click();
        await expect(reset).toBeDisabled();
        await expect(history).toHaveText("1");
        expect((await client("cards")).cards[0]).toMatchObject({id: cardID, reps: 0, reviews: 1, state: 0});
        expect((await client("history")).reviews).toEqual(saved.reviews);
        expect(readSource().equals(original)).toBe(true);
        await expect(client("reset", {...resetArgs, plan: resetPreview.plan})).rejects.toThrow(/study data changed/);
        expect((await client("backups")).backups[0].revision).toBe(restored.revision);
        const pauseCard = panel.getByRole("button", {name: "Pause card"});
        await pauseCard.press("Enter");
        await studyConfirm.click();
        const resumeCard = panel.getByRole("button", {name: "Resume card"});
        await expect(resumeCard).toBeVisible();
        expect((await client("cards")).cards[0].pausedUntil).toBe(-1);
        await resumeCard.press("Enter");
        await studyConfirm.click();
        await expect(pauseCard).toBeVisible();
        expect((await client("history")).reviews).toEqual(saved.reviews);
        await panel.getByLabel("Study view").selectOption("activity");
        const activity = panel.locator("[data-activity]");
        await expect(activity).toContainText("Reviews: 1");
        await activity.getByLabel("Days in each direction").selectOption("7");
        await expect(panel.locator("table tr")).toHaveCount(8);
        const initial = await client("activity", {days: 7});
        expect(initial.activity.history[0]).toMatchObject({reviews: 1, good: 1});
        await expect(studyConfirm).toHaveCount(0);
        await expect(activity.getByText("Disable study index")).not.toBeVisible();
        await activity.getByText("Build study index").click();
        await expect(page.getByText(/Back up all decks and build/)).toBeVisible();
        expect((await client("activity")).index.version).toBe(1);
        await studyConfirm.click();
        await expect(activity).toContainText("Local study index is current");
        const indexed = await api("/api/riff/study", {action: "activity", deckID, days: 7});
        expect(indexed.activity).toEqual(initial.activity);
        expect((await client("activity", {sourceID: id, days: 7})).activity).toEqual(initial.activity);
        expect((await client("activity", {sourceID: notebook, days: 7})).activity.reviews).toBe(0);
        expect(indexed.revision).toBe(initial.revision);
        expect(indexed.index.backupID).toBe((await client("backups")).backups[0].id);
        const fresh = (await api("/api/riff/study", {action: "cards", deckID, cardID})).cards[0];
        const answer = {cardID, rating: 2, scheduleRevision: fresh.scheduleRevision};
        const rated = await client("review", answer);
        expect(rated.changedSchedules).toBe(1);
        await expect(api("/api/riff/study", {action: "review", deckID, ...answer})).rejects.toThrow(/study card changed/);
        expect((await client("cards")).cards[0].scheduleRevision).toBe(rated.scheduleRevision);
        await panel.getByText("Refresh", {exact: true}).click();
        await expect(activity).toContainText("Showing live data");
        await expect(activity).toContainText("Reviews: 2");
        const updated = await client("activity");
        expect(updated.activity.history[0]).toMatchObject({good: 1, hard: 1});
        await activity.getByText("Refresh study index").click();
        await expect(activity).toContainText("Local study index is current");
        const rollback = await client("preview_rollback", {revision: updated.revision});
        await api("/api/riff/study", {action: "rollback_migration", revision: updated.revision, plan: rollback.plan});
        await panel.getByText("Refresh", {exact: true}).click();
        await expect(activity).toContainText("Reading native study files");
        expect((await client("history")).revision).toBe(updated.revision);
        const combined = await client("backup", {name: "Two reviews", revision: updated.revision});
        const goBack = {backupID: previous.id, revision: updated.revision};
        const backPlan = await client("preview_restore", goBack);
        await client("restore", {...goBack, plan: backPlan.plan});
        const mergeArgs = {backupID: combined.backup.id, revision: after.revision, schedules: "live"};
        const mergePreview = await client("preview_merge", mergeArgs);
        expect(mergePreview).toMatchObject({mergedReviews: 2, reviewDiff: {backupOnly: 1, unchanged: 1}});
        await expect(api("/api/riff/study", {action: "merge", ...mergeArgs, schedules: "backup", plan: mergePreview.plan})).rejects.toThrow(/preview/);
        await panel.getByText("Refresh", {exact: true}).click();
        await expect(activity).toContainText("Reviews: 1");
        await backups.locator("summary").click();
        await backups.locator("summary").click();
        await backups.getByLabel("Local study backups").selectOption(combined.backup.id);
        const choice = backups.getByLabel("Choose schedules for merged history");
        await choice.selectOption("live");
        await backups.getByText("Preview history merge").click();
        await expect(backups.getByRole("status")).toContainText("Reviews: 1 → 2");
        await choice.selectOption("backup");
        await expect(backups.getByText("Merge review histories")).toBeHidden();
        await backups.getByText("Preview history merge").click();
        await backups.getByText("Merge review histories").click();
        await expect(backups.getByRole("status")).toContainText("Previous files saved");
        expect((await client("cards")).cards[0]).toMatchObject({reviews: 2, scheduleRevision: rated.scheduleRevision});
        expect((await client("history")).reviews.map(r => r.rating).sort()).toEqual([2, 3]);
        expect(readSource().equals(original)).toBe(true);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Recovery inspection reports locked notebook metadata consistently without changing it", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api, workspace} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const password = randomBytes(32).toString("hex");
        await api("/api/notebook/enableEncryptedNotebooks", {password});
        const notebook = (await api("/api/notebook/createEncryptedNotebook", {name: "Recovery QA", password})).notebook.id;
        await api("/api/notebook/closeNotebook", {notebook});
        const backup = path.join(workspace, "data", notebook, ".scribli", "notebook-crypt-backup.json");
        const original = fs.readFileSync(backup);
        const client = await branchClient(page, {}, "notebook");
        const status = () => api("/api/notebook/getEncryptedNotebookStatus", {});
        const locked = await status();
        expect(locked).toMatchObject({enabled: true, scanComplete: true, count: 1, backupStatus: "consistent",
            boxes: [{id: notebook, unlocked: false, matched: true}]});
        expect(await client("recovery_status")).toMatchObject(locked);
        expect(JSON.stringify(locked)).not.toMatch(/wrappedDEK|masterSalt|kekVerifier|wrapNonce/i);
        await page.locator("#barWorkspace").click();
        await page.locator(".b3-menu__item[data-id=config]:visible").click();
        await page.locator(".config__side li[data-name=access]").click();
        const panel = page.locator("#notebookRecovery");
        await expect(panel).toContainText("Recovery QA (Locked): Metadata matches");
        expect(fs.readFileSync(backup).equals(original)).toBe(true);
        const broken = Buffer.from("{");
        fs.writeFileSync(backup, broken);
        try {
            await panel.getByText("Check recovery files").press("Enter");
            await expect(panel).toContainText("Notebook key backup: Invalid");
            const damaged = await status();
            expect(damaged.boxes[0]).toMatchObject({matched: false, backup: "invalid", unlocked: false});
            expect(await client("recovery_status")).toMatchObject(damaged);
            expect(fs.readFileSync(backup).equals(broken)).toBe(true);
        } finally {
            fs.writeFileSync(backup, original);
        }
        await panel.getByText("Check recovery files").click();
        await expect(panel).toContainText("Recovery QA (Locked): Metadata matches");
        const replacement = randomBytes(32).toString("hex");
        await api("/api/notebook/changeMasterPassword", {oldPassword: password, newPassword: replacement});
        expect((await client("recovery_status")).boxes[0]).toMatchObject({matched: true, unlocked: false});
        await api("/api/notebook/unlockAndOpenNotebook", {notebook, password: replacement});
        expect((await status()).boxes[0].unlocked).toBe(true);
    } finally {
        await scribli.close();
    }
});

test("Local OpenAI connector scopes search and fetch to desktop consent and revokes on lock", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false});
    const {page, api, port} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const other = await createDoc(scribli, "Research outside scope", "Not shared");
        const password = randomBytes(32).toString("hex");
        await api("/api/notebook/enableEncryptedNotebooks", {password});
        const notebook = (await api("/api/notebook/createEncryptedNotebook", {name: "Connector QA", password})).notebook.id;
        const sibling = await api("/api/filetree/createDocWithMd", {notebook, path: "/Confidential sibling", markdown: "Sibling material"});
        await page.evaluate(root => window.openFileByURL(`scribli://blocks/${root}?focus=1`), sibling);
        await expect(visibleEditor(page)).toContainText("Sibling material");
        const target = await visibleEditor(page).locator("[data-type=NodeParagraph]").first().getAttribute("data-node-id");
        const id = await api("/api/filetree/createDocWithMd", {notebook, path: "/Hidden parent/Research inside scope", markdown: "Source passage\n\npassword: samplevalue"});
        const knowledge = await branchClient(page, {notebook}, "knowledge");
        await expect.poll(() => checkBlockExists(scribli, id)).toBeTruthy();
        for (const embedMode of ["live", "pinned"]) {
            const args = {document: id, target, embedMode};
            const preview = await knowledge("preview_embed", args);
            await knowledge("apply_embed", {...args, revision: preview.revision, plan: preview.plan});
        }
        await page.evaluate(root => window.openFileByURL(`scribli://blocks/${root}?focus=1`), id);
        await expect(visibleEditor(page)).toContainText("Source passage");
        const rpc = async (token, method, params = {}) => {
            const response = await fetch(`http://127.0.0.1:${port}/mcp/openai`, {method: "POST",
                headers: {"Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}`},
                body: JSON.stringify({jsonrpc: "2.0", id: 1, method, params})});
            if (!response.ok) return {status: response.status};
            const message = await response.json();
            expect(message.error).toBeUndefined();
            return message.result;
        };
        expect((await rpc("inactive", "tools/list")).status).toBe(401);
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Properties and relationships", {exact: true}).last().click();
        const panel = page.locator("[data-connector]");
        await panel.locator("summary").click();
        await expect(panel).toContainText("Not connected");
        await expect(panel).toContainText("Connector QA");
        await panel.getByText("Allow entire notebook for one hour").click();
        await page.locator("#cancelDialogConfirmBtn").click();
        await expect(panel.getByText("Copy connection token")).toBeHidden();
        const grant = async (single = false, full = false) => {
            await expect(page.locator("#confirmDialogConfirmBtn")).toHaveCount(0);
            const action = full ? "openai_grant_full" : single ? "openai_grant_document" : "openai_grant";
            await panel.getByText(full ? "Allow full MCP for one hour" : single ? "Allow this document for one hour" : "Allow entire notebook for one hour").click();
            const [granted] = await Promise.all([
                page.waitForResponse(r => r.url().endsWith("/api/knowledge/desktop") && r.request().postDataJSON().action === action),
                page.locator("#confirmDialogConfirmBtn").click(),
            ]);
            await expect(panel.getByText("Copy connection token")).toBeVisible();
            return (await granted.json()).data.connectorToken;
        };
        const checkClient = async (token, scope) => {
            if (!process.env.SCRIBLI_TEST_CONNECTOR_CLIENT) return;
            await new Promise((resolve, reject) => {
                const client = execFile(process.env.SCRIBLI_TEST_CONNECTOR_CLIENT, [], {windowsHide: true, timeout: 15000},
                    error => error ? reject(error) : resolve());
                client.stdin.on("error", reject);
                client.stdin.end(JSON.stringify({port: Number(port), token, scope, id}));
            });
        };
        const token = await grant();
        await checkClient(token, "notebook");
        const initialized = await rpc(token, "initialize", {protocolVersion: "2025-11-25", capabilities: {}, clientInfo: {name: "Local QA", version: "1"}});
        expect(initialized.serverInfo.name).toBe("Scribli");
        expect((await rpc(token, "tools/list")).tools.map(t => t.name).sort()).toEqual(["fetch", "search"]);
        const call = (name, args) => rpc(token, "tools/call", {name, arguments: args});
        const search = await call("search", {query: "Research"});
        expect(search.isError).not.toBe(true);
        expect(search.structuredContent.results.map(doc => doc.id)).toEqual([id]);
        const fetched = await call("fetch", {id});
        const verifySource = (reply, scope) => {
            const {text, metadata} = reply.structuredContent;
            expect(metadata).toEqual({scope, format: "markdown", textSHA256: createHash("sha256").update(text).digest("hex")});
            expect(JSON.parse(reply.content[0].text)).toEqual(reply.structuredContent);
        };
        verifySource(fetched, "notebook");
        expect(fetched.structuredContent.text).toContain("Source passage");
        expect(fetched.structuredContent.text.match(/Sibling material/g)).toHaveLength(2);
        expect(fetched.structuredContent.text).not.toContain("samplevalue");
        expect((await call("fetch", {id: other})).isError).toBe(true);
        const single = await grant(true);
        await checkClient(single, "document");
        await expect(panel).toContainText(`One document: ${id}`);
        expect((await call("fetch", {id})).status).toBe(401);
        const scoped = (name, args) => rpc(single, "tools/call", {name, arguments: args});
        for (const query of ["Confidential", "Hidden parent"]) {
            expect((await scoped("search", {query})).structuredContent.results).toEqual([]);
        }
        expect((await scoped("search", {query: "Research"})).structuredContent.results).toEqual([
            {id, title: "Research inside scope", url: `scribli://blocks/${id}`},
        ]);
        expect((await scoped("fetch", {id: sibling})).isError).toBe(true);
        const narrow = await scoped("fetch", {id});
        verifySource(narrow, "document");
        expect(narrow.structuredContent.metadata.textSHA256).not.toBe(fetched.structuredContent.metadata.textSHA256);
        expect(narrow.structuredContent.text).toContain("Source passage");
        expect(JSON.stringify(narrow)).not.toMatch(/Sibling material|Hidden parent|samplevalue|custom-scribli-pin/);
        await panel.locator("summary").click();
        await panel.locator("summary").click();
        await expect(panel).toContainText(`One document: ${id}`);
        await panel.getByText("Revoke connection").click();
        await expect(panel).toContainText("Not connected");
        expect((await scoped("fetch", {id})).status).toBe(401);
        const full = await grant(false, true);
        await expect(panel).toContainText("Full MCP - entire workspace");
        await checkClient(full, "full");
        const standard = await mcpSession(page);
        const connected = await mcpSession(page, full, port);
        const catalog = async client => {
            const tools = [];
            let cursor;
            do {
                const result = await client("tools/list", {cursor});
                tools.push(...result.tools);
                cursor = result.nextCursor;
            } while (cursor);
            return tools.sort((a, b) => a.name.localeCompare(b.name));
        };
        const expectedTools = await catalog(standard);
        expect(await catalog(connected)).toEqual(expectedTools);
        if (process.env.SCRIBLI_TEST_CODEX) {
            const codex = await codexConnector(scribli.artifactDir, port, full);
            try {
                expect(codex.names).toEqual(expectedTools.map(tool => tool.name).sort());
                const db = await codex.call("database", {action: "create", notebook, name: "Connector views"});
                const tab = await codex.call("database", {action: "view_add", id: db.id, layout: "timeline"});
                const rendered = await standard("tools/call", {name: "database", arguments: {action: "render", id: db.id, viewID: tab.viewID}});
                expect(rendered.structuredContent).toMatchObject({layout: "timeline", projection: {kind: "timeline"}});
                const draft = await codex.call("document", {action: "create", notebook, path: "/Codex draft", markdown: "Original"});
                await expect.poll(() => checkBlockExists(scribli, draft.id)).toBeTruthy();
                await codex.call("document", {action: "update", id: draft.id, markdown: "Codex revision"});
                await expect.poll(async () => (await codex.call("document", {action: "get", id: draft.id})).markdown).toContain("Codex revision");
            } finally {
                codex.close();
            }
        }
        const docCall = async (client, args) => (await client("tools/call", {name: "document", arguments: args})).structuredContent;
        const created = await docCall(connected, {action: "create", notebook, path: "/Connector draft", markdown: "First draft"});
        await expect.poll(() => checkBlockExists(scribli, created.id)).toBeTruthy();
        await docCall(connected, {action: "update", id: created.id, markdown: "Edited through full MCP"});
        await expect.poll(async () => (await docCall(standard, {action: "get", id: created.id})).markdown).toContain("Edited through full MCP");
        const limited = await grant(true);
        if (process.env.SCRIBLI_TEST_CODEX) {
            const codex = await codexConnector(scribli.artifactDir, port, limited);
            try {
                expect(codex.names).toEqual(["fetch", "search"]);
                const results = await codex.call("search", {query: "Research"});
                expect(results.results.map(doc => doc.id)).toEqual([id]);
                const source = await codex.call("fetch", {id});
                expect(source.metadata.textSHA256).toBe(createHash("sha256").update(source.text).digest("hex"));
                await panel.getByText("Revoke connection").click();
                await expect(panel).toContainText("Not connected");
                await expect(codex.call("fetch", {id})).rejects.toThrow(/failed|tool error/);
            } finally {
                codex.close();
            }
        }
        expect((await rpc(full, "tools/list")).status).toBe(401);
        if (!process.env.SCRIBLI_TEST_CODEX) expect((await rpc(limited, "tools/list")).tools).toHaveLength(2);
        const replacement = await grant(false, true);
        expect((await rpc(limited, "tools/list")).status).toBe(401);
        await api("/api/notebook/closeNotebook", {notebook});
        await api("/api/notebook/unlockAndOpenNotebook", {notebook, password});
        expect((await rpc(replacement, "tools/list")).status).toBe(401);
    } finally {
        await scribli.close();
    }
});

test("Knowledge properties inherit across clients, reject stale writes and survive notebook lock", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false, encrypted: "Knowledge QA"});
    const {page, api, workspace} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const {notebook, password} = scribli;
        const id = await api("/api/filetree/createDocWithMd", {notebook, path: "/Research", markdown: "Evidence paragraph"});
        await page.evaluate(root => window.openFileByURL(`scribli://blocks/${root}?focus=1`), id);
        await expect(visibleEditor(page)).toContainText("Evidence paragraph");
        const child = await visibleEditor(page).locator("[data-type=NodeParagraph]").first().getAttribute("data-node-id");
        const client = await branchClient(page, {notebook}, "knowledge");
        const route = "/api/knowledge/call";
        const first = await client("get");
        const schema = await client("define", {revision: first.revision, field: {name: "Reviewed by", type: "text", inherit: true}});
        const field = schema.fields[0];
        const base = await client("set", {revision: schema.revision, field, value: "Notebook default"});
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Properties and relationships", {exact: true}).last().click();
        const panel = page.locator(".knowledge");
        await expect(panel.getByLabel("Reviewed by")).toHaveValue("Notebook default");
        await panel.getByLabel("Reviewed by").fill("Document editor");
        await panel.getByRole("button", {name: "Save", exact: true}).click();
        await expect(panel.getByRole("button", {name: "Clear", exact: true})).toBeVisible();
        const inherited = await api(route, {action: "get", notebook, object: child});
        expect(inherited.objects[0].origins[field.id]).toBe(id);
        expect(inherited.objects[0].properties[field.id]).toBe("Document editor");
        const trace = {object: child, field: {id: field.id}, pageSize: 1};
        const newest = await client("provenance", trace);
        expect(newest).toMatchObject({total: 2, nextPage: 2, revision: inherited.revision});
        expect(newest.provenance[0]).toMatchObject({source: "local-ui", before: {origin: notebook, value: "Notebook default"},
            after: {origin: id, value: "Document editor"}});
        expect((await api(route, {action: "provenance", notebook, ...trace})).provenance).toEqual(newest.provenance);
        const denied = args => page.evaluate(async args => (await fetch("/api/knowledge/call", {method: "POST",
            headers: {"Content-Type": "application/json"}, body: JSON.stringify(args)})).json(), args);
        expect((await denied({action: "set", notebook, revision: base.revision, field, value: "Stale"})).code).not.toBe(0);
        await panel.getByPlaceholder("Property name").fill("Cites");
        await panel.getByLabel("New column type").selectOption("relation");
        await panel.getByText("Add field", {exact: true}).click();
        await panel.getByLabel("Cites").fill(child);
        await panel.getByRole("button", {name: "Link", exact: true}).click();
        await expect(panel.locator(".knowledge__links")).toContainText(child);
        const result = await client("query", {kind: "block", field, value: "Document editor"});
        expect(result.objects.filter(o => o.id === child)).toHaveLength(1);
        const found = result.objects.find(o => o.id === child);
        expect(found.links[0].from).toBe(id);
        const edge = found.links[0];
        await panel.getByText("Link properties", {exact: true}).click();
        await expect(panel.locator("strong").first()).toContainText(edge.id);
        await panel.getByLabel("Reviewed by").fill("Citation reviewer");
        await panel.getByRole("button", {name: "Save", exact: true}).click();
        await expect(panel.getByRole("button", {name: "Clear", exact: true})).toBeVisible();
        const citation = await client("query", {query: {kind: "relationship", relation: edge.field, from: id, to: child}});
        expect(citation.total).toBe(1);
        expect(citation.objects[0].properties[field.id]).toBe("Citation reviewer");
        expect(citation.objects[0].origins[field.id]).toBe(edge.id);
        expect((await api(route, {notebook, action: "get", object: id})).objects[0].properties[field.id]).toBe("Document editor");
        await panel.locator(".knowledge__anchors").getByText(`Target object: ${child}`, {exact: true}).click();
        await panel.getByLabel("Object scope").selectOption("relationship");
        await panel.getByText("Use selection as target").click();
        await panel.getByLabel("Relationship field").selectOption(edge.field);
        await expect(panel.locator(".knowledge__list button")).toHaveCount(1);
        await panel.locator(`button[data-object="${edge.id}"]`).click();
        await expect(panel.getByLabel("Reviewed by")).toHaveValue("Citation reviewer");
        await panel.getByLabel("Object scope").selectOption("current");
        const events = await client("history", {object: child});
        const older = await client("provenance", {...trace, at: newest.revision, page: newest.nextPage});
        expect(older.provenance).toHaveLength(1);
        expect(older.provenance[0]).toMatchObject({source: "mcp", revision: base.revision, before: {value: null}, after: {value: "Notebook default"}});
        await expect(client("provenance", {...trace, page: 2})).rejects.toThrow(/first page revision/);
        const links = await client("provenance", {object: child, field: {id: edge.field}});
        expect(links.provenance[0].link).toEqual(edge);
        expect(events.history.map(e => e.source)).toEqual(expect.arrayContaining(["local-ui", "mcp"]));
        expect((await client("get", {object: child, at: base.revision})).objects[0].properties[field.id]).toBe("Notebook default");
        await panel.locator(`button[data-object="${child}"]`).click();
        await expect(panel.locator(".knowledge__links")).toContainText(id);
        await panel.getByRole("button", {name: /^Value history\s*: Reviewed by$/}).press("Enter");
        await expect(panel.locator(".knowledge__history h3")).toBeFocused();
        await expect(panel.locator(".knowledge__history button")).toHaveCount(2);
        await panel.locator(".knowledge__history button").filter({hasText: "mcp"}).press("Enter");
        await expect(panel.getByLabel("Reviewed by", {exact: true})).toHaveValue("Notebook default");
        await panel.locator("[data-op=refresh]").click();
        await panel.locator("[data-op=history]").click();
        await panel.locator(".knowledge__history button").filter({hasText: "Notebook default"}).click();
        await expect(panel.getByLabel("Reviewed by")).toBeDisabled();
        await expect(panel.getByLabel("Reviewed by")).toHaveValue("Notebook default");
        await panel.locator("[data-op=refresh]").click();
        const access = panel.locator(".knowledge__access");
        await access.locator("summary").click();
        await access.getByLabel("HTTP").selectOption("off");
        await access.getByLabel("MCP").selectOption("read");
        const saveAccess = async () => {
            const response = page.waitForResponse(r => r.url().endsWith("/api/knowledge/desktop") && r.request().postDataJSON().action === "access");
            await access.getByText("Save access").click();
            expect((await (await response).json()).code).toBe(0);
        };
        await saveAccess();
        expect((await denied({action: "get", notebook, object: child, at: base.revision})).code).not.toBe(0);
        const restricted = await client("get", {object: child});
        expect(restricted.access.mcp).toBe("read");
        const privateDoc = await api("/api/filetree/createDocWithMd", {notebook, path: "/Private checklist", markdown: "- [ ] Confidential review"});
        const privateTasks = () => client("tasks", {document: privateDoc});
        await expect.poll(async () => (await privateTasks()).total).toBe(1);
        const task = (await privateTasks()).tasks[0];
        const embedArgs = {document: privateDoc, target: child, embedMode: "pinned"};
        const embedPreview = await client("preview_embed", embedArgs);
        const embedWrite = {...embedArgs, plan: embedPreview.plan, revision: embedPreview.revision};
        await expect(client("apply_embed", embedWrite)).rejects.toThrow(/access denied/);
        const finish = {object: task.id, revision: task.revision, taskState: "done"};
        await expect(client("set_task", finish)).rejects.toThrow(/access denied/);
        await expect(client("set", {object: child, field, value: "Blocked", revision: restricted.revision})).rejects.toThrow(/access denied/);
        await access.getByLabel("HTTP").selectOption("manage");
        await access.getByLabel("MCP").selectOption("manage");
        await saveAccess();
        expect((await api(route, {action: "get", notebook, object: child})).objects[0].properties[field.id]).toBe("Document editor");
        const journal = fs.readFileSync(path.join(workspace, "data", notebook, "storage", "knowledge.json"));
        expect(journal.includes("Citation reviewer")).toBe(false);
        expect(journal.includes("Document editor")).toBe(false);
        const privatePin = (await client("apply_embed", embedWrite)).embed;
        expect(privatePin.markdown).toBe(embedPreview.embed.liveMarkdown);
        const privateRead = () => client("embed", {document: privateDoc, object: privatePin.id});
        expect(fs.readFileSync(path.join(workspace, "data", notebook, `${privateDoc}.sy`)).includes("custom-scribli-pin")).toBe(false);
        const completed = await api(route, {action: "set_task", notebook, ...finish});
        expect(completed.tasks[0].state).toBe("done");
        expect(fs.readFileSync(path.join(workspace, "data", notebook, `${privateDoc}.sy`)).includes("Confidential review")).toBe(false);
        const hybrid = await client("collection", {revision: (await client("get")).revision,
            collection: {name: "Private reviewers", localFields: [field.id], query: {kind: "document"}}});
        const collectionID = hybrid.collections[0].id;
        await client("set_local", {object: id, field, collectionID, revision: hybrid.revision, value: "Private override"});
        const computed = await client("define", {revision: (await client("get")).revision, field: {name: "Review score", type: "number",
            formula: `length(field("${field.id}")) + count("${edge.field}")`}});
        const score = computed.fields.find(f => f.name === "Review score");
        const explain = {object: id, field: {id: score.id}, explain: true, at: computed.revision};
        const calculation = (await client("provenance", explain)).calculation;
        expect(calculation).toMatchObject([
            {field: score.id, state: {value: "Document editor".length + 1}, inputs: [field.id, edge.field]},
            {name: "Reviewed by", state: {value: "Document editor", origin: id}},
            {name: "Cites", state: {value: 1, origin: id}},
        ]);
        expect((await api(route, {action: "provenance", notebook, ...explain})).calculation).toEqual(calculation);
        expect((await client("provenance", {...explain, collectionID})).calculation[1].state).toEqual({
            value: "Private override", origin: `collection:${collectionID}`,
        });
        const secret = await api(route, {action: "set_local", notebook, object: id, field, collectionID, revision: computed.revision, value: "password: samplevalue"});
        const redacted = await client("provenance", {...explain, collectionID, at: secret.revision});
        expect(redacted.calculation[1].state.value).not.toContain("samplevalue");
        await client("set_local", {object: id, field, collectionID, revision: secret.revision, value: "Private override"});
        await panel.locator("[data-op=document]").click();
        await panel.getByRole("button", {name: /^Value history\s*: Review score$/}).press("Enter");
        const history = panel.locator(".knowledge__history");
        await expect(history.locator("h3")).toBeFocused();
        await history.getByText("Explain calculation", {exact: true}).first().press("Enter");
        await expect(history.locator("h4")).toBeFocused();
        await expect(history.locator("h4")).toContainText(computed.revision);
        await expect(history).toContainText("Inputs used: Reviewed by, Cites");
        await expect(history).toContainText("Cites: 1");
        await client("save_editor_layout", {object: id, revision: (await client("editor_layout", {object: id})).revision, editorLayout: {font: "serif"}});
        expect(fs.readFileSync(path.join(workspace, "data", notebook, "storage", "knowledge.json")).includes("save_editor_layout")).toBe(false);
        expect(fs.readFileSync(path.join(workspace, "data", notebook, "storage", "knowledge.json")).includes("Private override")).toBe(false);
        await api("/api/notebook/closeNotebook", {notebook});
        await expect(panel).toHaveCount(0);
        await expect(privateTasks()).rejects.toThrow();
        await expect(privateRead()).rejects.toThrow();
        await expect(client("provenance", explain)).rejects.toThrow();
        await expect(client("editor_layout", {object: id})).rejects.toThrow();
        await expect(client("get", {object: id, collectionID})).rejects.toThrow();
        expect((await denied({action: "get", notebook, object: child})).code).not.toBe(0);
        await api("/api/notebook/unlockAndOpenNotebook", {notebook, password});
        // Mount queues a background index; wait for the object, not just the notebook.
        await expect.poll(async () => (await client("query", {search: child})).total).toBe(1);
        await expect.poll(async () => (await privateTasks()).tasks?.[0]?.state).toBe("done");
        expect((await privateRead()).embed.markdown).toBe(privatePin.markdown);
        expect((await client("editor_layout", {object: id})).editorLayout.effective.font).toBe("serif");
        expect((await client("get", {object: id, collectionID})).objects[0].properties[field.id]).toBe("Private override");
        expect((await client("get", {object: edge.id})).objects[0].properties[field.id]).toBe("Citation reviewer");
        expect((await client("get", {object: child})).objects[0].properties[field.id]).toBe("Document editor");
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Document branches recover encrypted checkpoints without overwriting drafts", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false, encrypted: "Encrypted branch QA"});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible();
        await page.keyboard.press("Escape");
        const {notebook} = scribli;
        const id = await api("/api/filetree/createDocWithMd", {notebook, path: "/Checkpoint QA", markdown: "Original checkpoint text"});
        const context = {document: id, notebook};
        const draft = await api("/api/history/createBranch", {...context, name: "First draft"});
        const annotated = await api("/api/history/discussBranch", {...context, branch: draft.branch, revision: draft.revision,
            block: draft.blocks[0].id, discussion: {operation: "comment", quote: "Original", start: 0, hash: draft.blocks[0].currentSignature, text: "Private annotation"}});
        await api("/api/history/saveBranch", {...context, branch: draft.branch, revision: annotated.revision,
            edits: [{id: draft.blocks[0].id, text: "Unpublished text"}]});
        await page.evaluate(root => window.openFileByURL(`scribli://blocks/${root}?focus=1`), id);
        await expect(visibleEditor(page)).toContainText("Original checkpoint text");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Document branches", {exact: true}).last().click();
        const review = page.locator(".history__branches");
        await review.getByText("Save checkpoint", {exact: true}).click();
        await page.locator("#confirmDialogConfirmBtn").click();
        await expect(review.getByRole("status")).toContainText("Checkpoint saved");
        const client = await branchClient(page, context);
        const {checkpoints} = await client("checkpoints");
        expect(checkpoints).toHaveLength(1);
        const copy = await client("recover", {checkpoint: checkpoints[0].id, name: "MCP copy"});
        expect(copy.blocks[0].proposed).toBe("Unpublished text");
        expect(copy.blocks[0].threads[0].messages[0].text).toBe("Private annotation");
        expect(copy.blocks[0].current).toBe("Original checkpoint text");
        expect(copy.activity.at(-1).source).toBe("mcp");
        await review.getByText("Checkpoints", {exact: true}).click();
        const recover = page.locator(".b3-dialog").filter({hasText: "Recover as new branch"}).last();
        await recover.getByPlaceholder("New branch name").fill("Recovered");
        await recover.getByRole("button", {name: "Recover as new branch"}).click();
        await expect(recover).toHaveCount(0);
        const result = await api("/api/history/listBranches", context);
        expect(Object.values(result.branches).sort()).toEqual(["First draft", "MCP copy", "Recovered"]);
        await expect(review.locator("textarea").first()).toHaveValue("Unpublished text");
        await api("/api/notebook/closeNotebook", {notebook});
        await expect(review).toHaveCount(0);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Document branches keep private Canvas originals and copies inside the notebook", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false, encrypted: "Private Canvas QA"});
    const {page, api, workspace} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible();
        await page.keyboard.press("Escape");
        const {notebook, password} = scribli;
        const canvas = await branchClient(page, {notebook}, "canvas");
        const original = await canvas("create", {title: "Private original",
            canvas: {nodes: [{id: "n1", type: "text", text: "Private card", x: 0, y: 0, width: 250, height: 120}], edges: []}});
        const styled = await canvas("style", {id: original.id, revision: original.revision, style: {node: "n1", shape: "round"}});
        const id = await api("/api/filetree/createDocWithMd", {notebook, path: "/Private canvas", markdown:
            `Private intro\n\n\`\`\`scribli-canvas\n${original.id}\n\`\`\``});
        const context = {document: id, notebook};
        const {branch, revision, blocks} = await api("/api/history/createBranch", {...context, name: "Private fork"});
        const block = blocks.find(item => item.resources?.[0].kind === "canvas");
        const resource = block.resources[0];
        const client = await branchClient(page, context);
        const read = await client("resource", {branch, revision, block: block.id, resource});
        const draft = JSON.parse(read.current);
        expect(draft.nodes[0].scribli.shape).toBe("round");
        draft.nodes[0].text = "Private revision";
        await client("save", {branch, revision, edits: [{id: block.id, action: "resource",
            resource: {...resource, hash: read.hash, content: Buffer.from(JSON.stringify(draft)).toString("base64")}}]});
        await page.evaluate(root => window.openFileByURL(`scribli://blocks/${root}?focus=1`), id);
        await expect(visibleCanvas(page)).toContainText("Private card");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Document branches", {exact: true}).last().click();
        const review = page.locator(".history__branches");
        await review.locator("section[data-state=pending] input").check();
        await review.getByText("Accept selected (1)").click();
        const response = page.waitForResponse(r => r.url().endsWith("/approveBranch"));
        await page.locator("#confirmDialogConfirmBtn").click();
        const result = await (await response).json();
        expect(result.code, result.msg).toBe(0);
        const fork = result.data.blocks.find(row => row.id === block.id).resources[0].source;
        expect(fork).not.toBe(original.id);
        const firstPage = await canvas("list", {pageSize: 1});
        expect(firstPage).toMatchObject({total: 2, count: 1, nextPage: 2});
        const continuation = {page: 2, pageSize: 1, scan: firstPage.scan};
        const secondPage = (await api("/api/canvas/call", {action: "list", notebook, ...continuation})).structuredContent;
        expect([firstPage.items[0].id, secondPage.items[0].id].sort()).toEqual([original.id, fork].sort());
        const shared = (await api("/api/canvas/call", {action: "list", search: original.id})).structuredContent;
        expect(shared.total).toBe(0);
        const privateQuery = {searchIn: "cards", search: "Private revision"};
        expect((await canvas("list", privateQuery)).items).toMatchObject([{id: fork, matchingCards: 1}]);
        expect((await api("/api/canvas/call", {action: "list", ...privateQuery})).structuredContent.total).toBe(0);
        expect((await canvas("get", {id: original.id})).canvas.nodes[0].text).toBe("Private card");
        expect((await canvas("get", {id: fork})).canvas.nodes[0].text).toBe("Private revision");
        const knowledge = await branchClient(page, {notebook}, "knowledge");
        const privateBoards = await knowledge("query", {kind: "canvas"});
        expect(privateBoards.objects.map(item => item.nativeID)).toEqual([fork]);
        await expect(knowledge("get", {object: `canvas:${original.id}`})).rejects.toThrow();
        for (const key of [original.id, fork]) {
            const file = `storage/canvas/${key}.canvas`;
            expect(fs.existsSync(path.join(workspace, "data", file))).toBe(false);
            expect(fs.readFileSync(path.join(workspace, "data", notebook, file)).includes("Private")).toBe(false);
        }
        await api("/api/notebook/closeNotebook", {notebook});
        await expect(review).toHaveCount(0);
        const denied = await page.evaluate(async args => (await fetch("/api/canvas/call", {method: "POST",
            body: JSON.stringify(args)})).json(), {notebook, action: "get", id: fork});
        expect(denied.code).not.toBe(0);
        await expect(canvas("style", {id: original.id, revision: styled.revision, style: {node: "n1", shape: "ellipse"}})).rejects.toThrow();
        await expect(canvas("list", continuation)).rejects.toThrow();
        await expect(canvas("list", privateQuery)).rejects.toThrow();
        await expect(knowledge("query", {kind: "canvas"})).rejects.toThrow();
        await api("/api/notebook/unlockAndOpenNotebook", {notebook, password});
        expect((await canvas("get", {id: fork})).canvas.nodes[0].text).toBe("Private revision");
        await expect.poll(async () => (await knowledge("query", {kind: "canvas"})).total).toBe(1);
        const db = await branchClient(page, {notebook}, "database");
        const host = await api("/api/filetree/createDocWithMd", {notebook, path: "/Private register", markdown: "Private register"});
        const blockID = await newNodeID(scribli);
        const {id: databaseID} = await db("create", {name: "Private ledger", blockID});
        const dbFile = path.join(workspace, "data", notebook, "storage", "av", `${databaseID}.json`);
        const protectedBytes = fs.readFileSync(dbFile);
        expect(protectedBytes.includes("Private ledger")).toBe(false);
        expect(fs.existsSync(path.join(workspace, "data", "storage", "av", `${databaseID}.json`))).toBe(false);
        await expect(db("create", {id: databaseID, name: "Collision"})).rejects.toThrow();
        expect(fs.readFileSync(dbFile)).toEqual(protectedBytes);
        const httpID = await newNodeID(scribli);
        const httpCreated = await api("/api/knowledge/call", {action: "create_database", notebook, object: `database:${httpID}`, databaseName: "Private HTTP"});
        expect(httpCreated.database.id).toBe(httpID);
        expect(fs.readFileSync(path.join(workspace, "data", notebook, "storage", "av", `${httpID}.json`)).includes("Private HTTP")).toBe(false);
        await insertBlock(scribli, `<div class="av" data-node-id="${blockID}" data-av-id="${databaseID}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: host});
        await expect.poll(async () => (await db("search", {keyword: "Private ledger"})).items).toMatchObject([
            {id: databaseID, unavailable: false, anchors: [{block: blockID, document: host}]},
        ]);
        await page.evaluate(root => window.openFileByURL(`scribli://blocks/${root}?focus=1`), id);
        const surface = visibleCanvas(page);
        await expect(surface).toContainText("Private revision");
        await surface.locator("[data-type=canvas-add-database]").click();
        const picker = page.locator("[data-key=canvas-reference-picker] .b3-dialog__content:visible").last();
        await picker.locator("[data-type=reference-search]").fill("Private ledger");
        await picker.getByText("Private ledger", {exact: true}).click();
        await expect(surface.locator(`[data-database-id="${databaseID}"][data-ref-id="${blockID}"]`)).toHaveCount(1);
        expect((await knowledge("health", {kind: "canvasTarget"})).health.issues).toEqual([]);
        const lookup = {searchIn: "cards", search: databaseID};
        expect((await canvas("list", lookup)).items).toMatchObject([{id: fork, matchingCards: 1}]);
        expect((await api("/api/canvas/call", {action: "list", ...lookup})).structuredContent.total).toBe(0);
        expect(fs.readFileSync(path.join(workspace, "data", notebook, "storage", "canvas", `${fork}.canvas`)).includes(databaseID)).toBe(false);
        const privateItem = (await db("item_add", {id: databaseID, content: "Hidden balance", detached: true})).itemID;
        const privateView = await db("view_add", {id: databaseID, layout: "dashboard", name: "Confidential summary"});
        const privateRender = () => db("render", {id: databaseID, viewID: privateView.viewID});
        expect((await privateRender()).layout).toBe("dashboard");
        expect(fs.readFileSync(dbFile).includes("Confidential summary")).toBe(false);
        const privateRef = `record:${databaseID}:${privateItem}`;
        await surface.locator("[data-type=canvas-add-record]").click();
        await picker.locator("[data-type=reference-search]").fill("Hidden balance");
        await picker.getByText("Hidden balance", {exact: true}).click();
        await expect(surface.locator(`[data-ref-id="${privateRef}"]`)).toHaveCount(1);
        const privateBoard = await canvas("get", {id: fork});
        expect(privateBoard.canvas.nodes.at(-1).scribli).toMatchObject({notebook, refID: privateRef});
        expect(fs.readFileSync(path.join(workspace, "data", notebook, "storage", "canvas", `${fork}.canvas`)).includes("Hidden balance")).toBe(false);
        expect((await api("/api/canvas/call", {action: "list", searchIn: "cards", search: privateRef})).structuredContent.total).toBe(0);
        const privateContext = await surface.evaluate(el => el.closest("[data-subtype=scribli-canvas]").dataset.nodeId);
        const records = {id: fork, contextBlock: privateContext, search: "Private ledger"};
        expect((await canvas("records", records)).items).toMatchObject([{id: privateRef, database: "Private ledger"}]);
        await api("/api/notebook/closeNotebook", {notebook});
        await expect(canvas("records", records)).rejects.toThrow();
        await expect(canvas("delete", {id: fork, revision: privateBoard.revision})).rejects.toThrow();
        await expect(canvas("link_record", {id: fork, revision: privateBoard.revision, contextBlock: privateContext, refID: privateRef})).rejects.toThrow();
        const deniedID = await newNodeID(scribli);
        await expect(db("create", {id: deniedID, name: "Closed ledger"})).rejects.toThrow();
        await expect(db("search", {keyword: "Private ledger"})).rejects.toThrow();
        await expect(privateRender()).rejects.toThrow();
        for (const scope of ["", notebook]) {
            expect(fs.existsSync(path.join(workspace, "data", scope, "storage", "av", `${deniedID}.json`))).toBe(false);
        }
        await api("/api/notebook/unlockAndOpenNotebook", {notebook, password});
        await expect.poll(async () => (await db("search", {keyword: "Private ledger"})).count).toBe(1);
        expect((await privateRender()).rows.map(r => r.id)).toContain(privateItem);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Document branches fork a Canvas, database and attachment without changing shared originals", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api, workspace} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const canvas = (await api("/api/canvas/call", {action: "create", title: "Original canvas"})).structuredContent;
        const asset = `assets/notes-${await newNodeID(scribli)}.txt`;
        const second = `assets/research-${await newNodeID(scribli)}.txt`;
        fs.writeFileSync(path.join(workspace, "data", asset), "Original attachment");
        fs.writeFileSync(path.join(workspace, "data", second), "Original research");
        const id = await createDoc(scribli, `Resources ${Date.now()}`,
            `Resource intro\n\n[Notes](${asset}) and [Research](${second})\n\n\`\`\`scribli-canvas\n${canvas.id}\n\`\`\``);
        const database = await newNodeID(scribli);
        const dbBlock = await newNodeID(scribli);
        await createAttributeView(scribli, database, dbBlock);
        await insertBlock(scribli, `<div class="av" data-node-id="${dbBlock}" data-av-id="${database}" data-type="NodeAttributeView" data-av-type="table"></div>`, {parentID: id});
        const notebook = scribli.notebook || (await api("/api/notebook/lsNotebooks")).notebooks[0].id;
        const context = {document: id, notebook};
        const {branch, revision, blocks} = await api("/api/history/createBranch", {...context, name: "Forks"});
        const client = await branchClient(page, context);
        const edits = [];
        for (const kind of ["asset", "database", "canvas"]) {
            const block = blocks.find(item => item.resources?.[0].kind === kind);
            expect(block, `missing ${kind}: ${blocks.map(item => item.kind).join(", ")}`).toBeTruthy();
            const resource = block.resources[0];
            const read = await client("resource", {branch, revision, block: block.id, resource});
            const {content} = (await api("/api/history/getBranchResource", {...context, branch, revision, block: block.id, resource})).resource;
            const value = kind === "asset" ? null : JSON.parse(Buffer.from(content, "base64").toString());
            if (kind === "database") value.name = "Forked database";
            if (kind === "canvas") value.scribli.title = "Forked canvas";
            const proposed = Buffer.from(value ? JSON.stringify(value) : "Forked attachment").toString("base64");
            edits.push({id: block.id, action: "resource", resource: {...resource, content: proposed, hash: read.hash}});
        }
        const secondRef = {kind: "asset", source: second};
        const research = await client("resource", {branch, revision, block: edits[0].id, resource: secondRef});
        edits.push({id: edits[0].id, action: "resource", resource: {...secondRef, hash: research.hash,
            content: Buffer.from("Forked research").toString("base64")}});
        const saved = await client("save", {branch, revision, edits});
        expect(saved.blocks.find(row => row.id === edits[0].id).forks).toHaveLength(2);
        fs.writeFileSync(path.join(workspace, "data", second), "Newer research");
        const conflicted = await client("get", {branch});
        expect(conflicted.blocks.find(row => row.id === edits[0].id).state).toBe("conflict");
        fs.writeFileSync(path.join(workspace, "data", second), "Original research");
        expect(saved.blocks.filter(row => row.state === "pending")).toHaveLength(3);
        await page.evaluate(root => window.openFileByURL(`scribli://blocks/${root}?focus=1`), id);
        await expect(visibleEditor(page)).toContainText("Resource intro");
        await page.locator(".layout__wnd--active .protyle-title__icon:visible").first().click({force: true});
        await page.getByText("Document branches", {exact: true}).last().click();
        const review = page.locator(".history__branches");
        await expect(review.locator("section[data-state=pending]")).toHaveCount(3);
        await review.locator("[data-fork=canvas]").click();
        const resourceDialog = page.locator(".b3-dialog").filter({hasText: "Save an independent version"}).last();
        await expect(resourceDialog.locator("textarea").last()).toHaveValue(/Forked canvas/);
        const board = resourceDialog.locator("[data-canvas-draft]");
        await board.locator("[data-type=canvas-add-text]").click();
        await page.locator("[data-type=canvas-prompt-input]:visible").last().fill("Draft only");
        await page.locator("[data-type=canvas-prompt-confirm]:visible").last().click();
        await board.locator("[data-type=canvas-inline-text-editor]").fill("Visual revision");
        await resourceDialog.getByText("Compare source").click();
        await expect(resourceDialog.locator("textarea").last()).toHaveValue(/Visual revision/);
        await resourceDialog.getByText("Visual editor").click();
        await expect(board.locator("[data-type=canvas-inline-text-editor]")).toHaveValue("Visual revision");
        await resourceDialog.getByRole("button", {name: "Save proposals"}).click();
        await expect(resourceDialog).toHaveCount(0);
        expect((await getCanvas(scribli, canvas.id)).nodes).toHaveLength(0);
        await review.locator("[data-fork=database]").click();
        await resourceDialog.getByRole("button", {name: "Add entry"}).click();
        const grid = resourceDialog.locator(".history__branch-grid");
        await grid.locator("tbody input").first().fill("Unpublished record");
        await resourceDialog.getByLabel("New column type").selectOption("number");
        await resourceDialog.getByRole("button", {name: "Add column"}).click();
        await grid.locator("thead input").last().fill("Estimate");
        await grid.locator("input[type=number]").fill("42");
        await resourceDialog.getByRole("button", {name: "Undo", exact: true}).click();
        await expect(grid.locator("input[type=number]")).toHaveValue("");
        await resourceDialog.getByRole("button", {name: "Redo", exact: true}).click();
        await expect(grid.locator("input[type=number]")).toHaveValue("42");
        await grid.getByPlaceholder("New option").fill("In review");
        await grid.getByRole("button", {name: "Add option"}).click();
        await grid.locator("select").selectOption("In review");
        await resourceDialog.getByLabel("New column type").selectOption("date");
        await resourceDialog.getByRole("button", {name: "Add column"}).click();
        await grid.locator("input[type=date]").first().fill("2027-03-05");
        await grid.getByLabel("End date").fill("2027-03-07");
        await resourceDialog.getByRole("button", {name: "Save proposals"}).click();
        await expect(resourceDialog).toHaveCount(0);
        expect(fs.readFileSync(path.join(workspace, "data/storage/av", `${database}.json`), "utf8")).not.toContain("Unpublished record");
        for (const box of await review.locator("section[data-state=pending] input").all()) await box.check();
        await review.getByText("Accept selected (3)").click();
        const response = page.waitForResponse(r => r.url().endsWith("/approveBranch"));
        await page.locator("#confirmDialogConfirmBtn").click();
        const applied = await (await response).json();
        expect(applied.code, applied.msg).toBe(0);
        for (const edit of edits) {
            const row = applied.data.blocks.find(item => item.id === edit.id);
            expect(row.state, edit.resource.kind).toBe("applied");
            const ref = row.resources[edit.resource.source === second ? 1 : 0];
            expect(ref.source).not.toBe(edit.resource.source);
            const read = await client("resource", {branch, revision: applied.data.revision, block: row.id, resource: ref});
            expect(read.current).toContain("Forked");
            if (edit.resource.kind === "canvas") expect(JSON.parse(read.current).nodes[0].text).toBe("Visual revision");
            if (edit.resource.kind === "database") {
                const db = JSON.parse(read.current);
                const primary = db.keyValues.find(field => field.key.type === "block").values[0];
                const estimate = db.keyValues.find(field => field.key.name === "Estimate").values[0];
                expect(primary.block.content).toBe("Unpublished record");
                expect(estimate.blockID).toBe(primary.blockID);
                expect(estimate.number.content).toBe(42);
                expect(db.keyValues.find(field => field.key.type === "select").values[0].mSelect[0].content).toBe("In review");
                const range = db.keyValues.find(field => field.key.type === "date").values[0].date;
                expect(range.hasEndDate).toBe(true);
                expect(range.content2).toBeGreaterThan(range.content);
                const rendered = await api("/api/av/renderAttributeView", {id: ref.source, blockID: row.id, page: 1, pageSize: 10});
                expect(JSON.stringify(rendered)).toContain("Unpublished record");
            }
            if (edit.resource.kind === "asset") expect(read.current).toBe(Buffer.from(edit.resource.content, "base64").toString());
        }
        expect(fs.readFileSync(path.join(workspace, "data", asset), "utf8")).toBe("Original attachment");
        expect(fs.readFileSync(path.join(workspace, "data", second), "utf8")).toBe("Original research");
        expect((await getCanvas(scribli, canvas.id)).scribli.title).toBe("Original canvas");
        expect(JSON.parse(fs.readFileSync(path.join(workspace, "data/storage/av", `${database}.json`), "utf8")).name).not.toBe("Forked database");
        const knowledge = await branchClient(page, {notebook}, "knowledge");
        const databaseObjects = await knowledge("query", {kind: "database", document: id});
        expect(databaseObjects.objects[0].title).toBe("Forked database");
        const parent = databaseObjects.objects[0].id;
        const property = await knowledge("define", {revision: databaseObjects.revision, field: {name: "Team", type: "text", inherit: true}});
        await knowledge("set", {object: parent, field: property.fields[0], revision: property.revision, value: "Research"});
        const records = await knowledge("query", {kind: "record", document: id});
        const record = records.objects.find(item => item.title === "Unpublished record");
        expect(record.parent).toBe(parent);
        expect(record.properties[property.fields[0].id]).toBe("Research");
        expect(record.origins[property.fields[0].id]).toBe(parent);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Obsidian Canvas imports native links, attachments, graph geometry and reviewed recovery", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false});
    const {api, page, artifactDir} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        const vault = path.join(artifactDir, "Studio");
        fs.mkdirSync(path.join(vault, ".obsidian"), {recursive: true});
        fs.writeFileSync(path.join(vault, "Notes.md"), "# Context\n\n[[Plan.canvas]]");
        fs.writeFileSync(path.join(vault, "brief.txt"), "Brief");
        const graph = {nodes: [
            {id: "doc", type: "file", file: "Notes.md", x: -90, y: 0, width: 270, height: 140},
            {id: "asset", type: "file", file: "brief.txt", x: 300, y: 20, width: 200, height: 130},
            {id: "heading", type: "file", file: "Notes.md", subpath: "#Context", x: 50, y: 190, width: 200, height: 140},
            {id: "frame", type: "group", label: "References", x: -130, y: -65, width: 500, height: 450},
            {id: "pen", type: "text", text: "Sketch", x: 440, y: 220, width: 250, height: 170, scribli: {kind: "ink",
                ink: {width: 100, height: 60, strokes: [{id: "s1", color: "#172433", width: 5, opacity: 1,
                    points: [10, 10, 30, 30, 70, 30], pressure: [0.1, 0.5, 1]}]}}},
        ], edges: [{id: "edge", fromNode: "doc", toNode: "asset", label: "See brief", toEnd: "arrow"}]};
        fs.writeFileSync(path.join(vault, "Plan.canvas"), JSON.stringify(graph));
        const {taskID} = await api("/api/import/startObsidianVaultAnalysis", {localPath: vault});
        const task = async () => api("/api/import/getObsidianVaultTask", {taskID});
        await expect.poll(async () => (await task()).state).toBe("ready");
        expect((await task()).analysis.canvasBoards).toBe(1);
        await api("/api/import/startObsidianVaultImport", {taskID, notebookName: "Studio"});
        await expect.poll(async () => (await task()).state).toBe("completed");
        const {notebookID} = (await task()).result;
        const root = path.join(scribli.workspace, "data", notebookID);
        const [id] = Object.keys(JSON.parse(fs.readFileSync(path.join(root, ".scribli", "import.json"))).layouts);
        const board = await getCanvas(scribli, id);
        const docs = fs.readdirSync(root, {recursive: true}).filter(f => f.endsWith(".sy"))
            .map(f => JSON.parse(fs.readFileSync(path.join(root, f), "utf8")));
        const note = docs.find(d => d.Properties.title === "Notes");
        const plan = docs.find(d => d.Properties.title === "Plan.canvas");
        expect(JSON.stringify(note)).toContain(plan.ID);
        expect(JSON.stringify(plan)).toContain(id);
        expect(board.nodes[0]).toMatchObject({x: -90, id: "doc", scribli: {kind: "document", refID: note.ID}});
        expect(board.nodes[2].scribli).toMatchObject({kind: "block", refID: note.Children.find(c => c.Type === "NodeHeading").ID});
        expect(fs.readFileSync(path.join(scribli.workspace, "data", board.nodes[1].file), "utf8")).toBe("Brief");
        expect(board.edges).toEqual(graph.edges);
        await api("/api/import/archiveNotebookImport", {notebook: notebookID});
        await openDoc(scribli, plan.ID, "Plan.canvas");
        const surface = visibleCanvas(page);
        const paths = surface.locator(".canvas-ink-sheet path");
        await expect(paths).toHaveCount(2);
        expect(Number(await paths.last().getAttribute("stroke-width"))).toBeGreaterThan(Number(await paths.first().getAttribute("stroke-width")));
        const handle = surface.locator('[data-kind="group"] .scribli-canvas__drag-handle');
        await handle.hover();
        const box = await handle.boundingBox();
        await page.mouse.down();
        await page.mouse.move(box.x + 70, box.y + 45, {steps: 6});
        await page.mouse.up();
        await expect.poll(async () => (await getCanvas(scribli, id)).nodes[3].x).not.toBe(-130);
        const moved = (await getCanvas(scribli, id)).nodes;
        for (const i of [0, 2]) {
            expect(moved[i].x - board.nodes[i].x).toBeCloseTo(moved[3].x + 130);
            expect(moved[i].y - board.nodes[i].y).toBeCloseTo(moved[3].y + 65);
        }
        expect(moved[1]).toEqual(board.nodes[1]);
        expect(moved[4]).toEqual(graph.nodes[4]);
        await expect(api("/api/import/archiveNotebookImport", {notebook: notebookID})).rejects.toThrow(/Canvas changed/);
        await surface.locator("[data-type=canvas-undo]").click();
        await expect.poll(async () => (await getCanvas(scribli, id)).nodes).toEqual(board.nodes);
        const single = await api("/api/import/startObsidianVaultAnalysis", {localPath: path.join(vault, "Plan.canvas")});
        const preview = () => api("/api/import/getObsidianVaultTask", single);
        await expect.poll(async () => (await preview()).state).toBe("ready");
        expect((await preview()).analysis).toMatchObject({canvasBoards: 1, importableAssetCount: 1});
        expect((await preview()).analysis.warnings.join(" ")).toContain("3 unresolved Canvas file references");
        await api("/api/import/cancelObsidianVaultTask", {taskID: single.taskID});
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Canvas handwriting supports drawing, moving, erasing, undo and stale edit refusal", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const client = await branchClient(page, {}, "canvas");
        const {id} = await client("create", {title: "Drawing"});
        const doc = await createDoc(scribli, "Ink test", `\`\`\`scribli-canvas\n${id}\n\`\`\``);
        await openDoc(scribli, doc, "Ink test");
        const board = visibleCanvas(page);
        const dialog = page.locator(".canvas-ink");
        const apply = () => page.locator(".canvas-ink + .b3-dialog__action").getByText("Apply").click();
        const drag = async (x, y, dx, dy) => {
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(x + dx, y + dy, {steps: 8});
            await page.mouse.up();
        };
        await board.locator(".scribli-canvas__toolbar [data-type=canvas-ink]").click();
        await expect(dialog).toBeVisible();
        await dialog.locator(".canvas-ink-paper").hover();
        const box = await dialog.locator("svg.canvas-ink-sheet").boundingBox();
        await drag(box.x + box.width / 2, box.y + box.height / 2, 100, 0);
        await apply();
        await expect(dialog).toHaveCount(0);
        const card = board.locator("[data-kind=ink]");
        await expect(card.locator("polyline")).toHaveCount(1);
        const before = (await getCanvas(scribli, id)).nodes[0].scribli.ink;
        await card.locator("[data-type=canvas-ink]").click();
        await dialog.locator(".canvas-ink-paper").hover();
        const line = await dialog.locator("polyline").boundingBox();
        await drag(line.x + line.width / 2, line.y + line.height / 2, 0, 35);
        await dialog.locator("[data-ink=remove]").click();
        await expect(dialog.locator("polyline")).toHaveCount(0);
        await dialog.locator("[data-ink=undo]").click();
        await dialog.locator("input[type=color]").evaluate(input => {
            input.value = "#007744";
            input.dispatchEvent(new Event("change", {bubbles: true}));
        });
        await apply();
        await expect(dialog).toHaveCount(0);
        await expect(card.locator("polyline")).toHaveAttribute("stroke", "#007744");
        const moved = (await client("get", {id})).canvas.nodes[0].scribli.ink.strokes[0];
        expect(moved.id).toBe(before.strokes[0].id);
        expect(moved.points[1]).toBeGreaterThan(before.strokes[0].points[1]);
        await board.locator("[data-type=canvas-undo]").click();
        await expect.poll(async () => (await getCanvas(scribli, id)).nodes[0].scribli.ink).toEqual(before);
        await card.locator("[data-type=canvas-ink]").click();
        await dialog.getByLabel("Ink tool").selectOption("draw");
        const pen = await page.context().newCDPSession(page);
        for (const [type, force] of [["mousePressed", 0.1], ["mouseMoved", 0.4], ["mouseMoved", 0.9], ["mouseReleased", 0]]) {
            await pen.send("Input.dispatchMouseEvent", {type, pointerType: "pen", x: box.x + box.width / 2 + force * 80,
                y: box.y + box.height / 2 + 45, button: "left", buttons: force ? 1 : 0, force, clickCount: 1});
        }
        await pen.detach();
        await expect.poll(() => dialog.locator("g[data-stroke] path").count()).toBeGreaterThan(1);
        await apply();
        await expect(dialog).toHaveCount(0);
        const samples = (await getCanvas(scribli, id)).nodes[0].scribli.ink.strokes[1].pressure;
        expect(samples[0]).toBeCloseTo(0.1);
        expect(samples.at(-1)).toBeCloseTo(0.9);
        await card.locator("[data-type=canvas-ink]").click();
        await dialog.getByLabel("Ink tool").selectOption("draw");
        await drag(box.x + box.width / 2, box.y + box.height / 2, 40, 40);
        await client("add_node", {id, node: {type: "text", text: "New note"}});
        await apply();
        await expect(dialog.locator("[role=alert]")).toContainText("changed");
        expect((await getCanvas(scribli, id)).nodes).toHaveLength(2);
        await page.locator(".canvas-ink + .b3-dialog__action").getByText("Cancel").click();
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Canvas shapes and directional connectors preserve identities and reject competing edits", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {share: true, workspaceArg: false});
    const {page, api} = scribli;
    try {
        await expect(visibleEditor(page)).toBeVisible({timeout: 45000});
        await page.keyboard.press("Escape");
        const client = await branchClient(page, {}, "canvas");
        const {id} = await client("create", {title: "Flow", canvas: {nodes: [
            {id: "draft", type: "text", text: "Draft", x: 0, y: 0, width: 200, height: 130, scribli: {future: "retain"}},
            {id: "review", type: "text", text: "Review", x: 420, y: 0, width: 200, height: 130},
        ], edges: []}});
        const added = await client("add_edge", {id, edge: {fromNode: "draft", toNode: "review", future: 17}});
        expect(added.edge.id).toBeTruthy();
        const get = async () => (await api("/api/canvas/call", {action: "get", id})).structuredContent;
        const title = "Flow diagram";
        const doc = await createDoc(scribli, title, `\`\`\`scribli-canvas\n${id}\n\`\`\``);
        await openDoc(scribli, doc, title);
        const board = visibleCanvas(page);
        const edit = async value => {
            await expect(page.locator(".canvas-style")).toHaveCount(0);
            await board.locator("[data-type=canvas-style]").click();
            await page.getByLabel("Card or connector", {exact: true}).selectOption(value);
        };
        const apply = () => page.locator(".canvas-style + .b3-dialog__action").getByText("Apply").click();
        await edit("n0");
        await page.getByLabel("Card shape").selectOption("diamond");
        await apply();
        await expect(board.locator(".scribli-canvas__node--diamond")).toHaveCount(1);
        expect((await get()).canvas.nodes[0].scribli).toMatchObject({future: "retain", shape: "diamond"});
        await edit("e0");
        await page.getByLabel("Connector label").fill("Needs <approval>");
        await page.getByLabel("End marker").selectOption("arrow");
        await page.getByLabel("Line style").selectOption("dashed");
        await page.getByLabel("Line thickness").selectOption("4");
        await apply();
        await expect(board.locator(".scribli-canvas__edges text")).toHaveText("Needs <approval>");
        await expect(board.locator(".scribli-canvas__edges polygon")).toHaveCount(1);
        const reviewed = await client("get", {id});
        expect(reviewed.canvas.edges[0]).toMatchObject({id: added.edge.id, future: 17, toEnd: "arrow", scribli: {stroke: "dashed", width: 4}});
        await board.locator("[data-type=canvas-undo]").click();
        await expect(board.locator(".scribli-canvas__edges text")).toHaveCount(0);
        const undone = await get();
        expect(undone.canvas.edges[0]).toEqual(added.edge);
        await edit("e0");
        await page.getByLabel("Connector label").fill("Stale");
        const changed = await client("style", {id, revision: undone.revision, style: {edge: added.edge.id, label: "Approved", stroke: "dotted"}});
        await apply();
        await expect(page.locator(".canvas-style [role=alert]")).toContainText("changed");
        await page.locator(".canvas-style + .b3-dialog__action").getByText("Cancel").click();
        await board.locator("[data-type=canvas-undo]").click();
        await expect(board.locator("[role=alert]")).toContainText("changed");
        expect((await get()).revision).toBe(changed.revision);
        const initial = await get();
        await expect(client("update", {id, revision: initial.revision, canvas: {...initial.canvas, nodes: []}})).rejects.toThrow(/endpoint/);
        await expect(client("update", {id, revision: initial.revision, canvas: {...initial.canvas, edges: [...initial.canvas.edges, ...initial.canvas.edges]}})).rejects.toThrow(/duplicate/);
        for (let i = 0; i < 26; i++) {
            await client("create", {title: `Outline ${String(i).padStart(2, "0")}`});
        }
        const query = {search: "OUTLINE", pageSize: 25};
        const first = await client("list", query);
        expect(first).toMatchObject({total: 26, count: 25, nextPage: 2});
        const continuation = {...query, scan: first.scan, page: 2};
        await expect(client("list", {...continuation, searchIn: "all"})).rejects.toThrow(/library changed/);
        const last = (await api("/api/canvas/call", {action: "list", ...continuation})).structuredContent;
        expect(new Set([...first.items, ...last.items].map(b => b.id)).size).toBe(26);
        await board.locator("[data-type=canvas-library]").click();
        const library = board.locator('[data-panel="library"]');
        const input = library.getByLabel("Find a board by title or ID");
        await input.fill("outline");
        await input.press("Enter");
        await expect(library.getByRole("status")).toHaveText("1-25 / 26");
        await library.getByText("Next", {exact: true}).click();
        await expect(library.locator("[data-type=canvas-open-library]")).toHaveCount(1);
        await expect(library).toContainText(last.items[0].title);
        await client("add_node", {id: last.items[0].id, node: {type: "text", text: "New card"}});
        await expect(client("list", continuation)).rejects.toThrow(/library changed/);
        await library.getByText("Previous", {exact: true}).click();
        await expect(library.getByRole("status")).toContainText("library changed");
        await input.fill(id);
        await input.press("Enter");
        await expect(library.locator("[data-type=canvas-open-library]")).toHaveText(/Flow/);
        const scope = library.getByLabel("Search in Canvas");
        await scope.selectOption("connectors");
        const terms = library.getByLabel("Find text, labels or linked IDs");
        await terms.fill("approved");
        await terms.press("Enter");
        await expect(library).toContainText("Matching connectors: 1");
        await scope.selectOption("cards");
        await expect(library.getByRole("status")).toContainText("No canvases found");
        await terms.fill("New card");
        await terms.press("Enter");
        await expect(library).toContainText("Matching cards: 1");
        await expect(library).toContainText(last.items[0].title);
        await board.locator("[data-type=canvas-import-file]").setInputFiles({name: "broken.canvas", mimeType: "application/json",
            buffer: Buffer.from('{"nodes":{},"edges":[]}')});
        await expect(board.getByRole("alert")).toContainText("Cannot import");
        expect(await get()).toEqual(initial);
    } finally {
        await scribli.close({preserveArtifacts: true});
    }
});

test("Scribli Electron audit covers document creation and Canvas card workflows", async ({browserName: _browserName}, testInfo) => {
    void _browserName;
    const scribli = await launchScribli(testInfo, {workspaceArg: false});
    let preserveArtifacts = false;
    try {
        await expect(scribli.page).toHaveTitle(/Scribli/);
        await expect(visibleEditor(scribli.page)).toBeVisible();
        const instances = await scribli.api("/api/sync/getSyncInfo");
        expect(instances.inkwell).toBeTruthy();
        expect(instances.inkwell).toBe(instances.kernel);
        expect(instances.inkwells).toEqual(instances.kernels);
        const config = JSON.parse(fs.readFileSync(path.join(scribli.workspace, "conf", "conf.json"), "utf8"));
        expect(config.system.kernelVersion).toBe(await scribli.api("/api/system/version"));

        const smokeTitle = `Smoke ${Date.now()}`;
        const smokeDocID = await createDoc(scribli, smokeTitle, `# ${smokeTitle}\n\nA normal text block for Electron smoke testing.\n`);
        await openDoc(scribli, smokeDocID, smokeTitle);
        await expect(visibleEditor(scribli.page)).toContainText("A normal text block");
        const savedText = `Saved text block ${Date.now()}`;
        const smokeTextID = await blockIDByText(scribli.page, "A normal text block");
        expect(smokeTextID, "expected smoke text block id").toBeTruthy();
        await updateBlock(scribli, smokeTextID, savedText);
        await openDoc(scribli, smokeDocID, smokeTitle);
        await expect(visibleEditor(scribli.page)).toContainText(savedText);

        const uiTypedText = `UI-created file text ${Date.now()}`;
        await clickFileTreeRootNew(scribli.page);
        await scribli.page.waitForFunction((previousID) => {
            const row = document.querySelector(".sy__file li.b3-list-item--focus[data-node-id][data-type='navigation-file']");
            return Boolean(row && row.getAttribute("data-node-id") !== previousID);
        }, smokeDocID);
        const uiDocID = await focusedTreeDocID(scribli.page);
        expect(uiDocID, "expected file-tree plus button to create and focus a document").toBeTruthy();
        expect(uiDocID).not.toBe(smokeDocID);
        await typeIntoActiveDoc(scribli.page, uiTypedText);
        await expect.poll(async () => (await getBlockKramdown(scribli, uiDocID)).kramdown).toContain(uiTypedText);

        const uiDeleteText = `UI delete candidate ${Date.now()}`;
        await clickFileTreeRootNew(scribli.page);
        await scribli.page.waitForFunction((previousID) => {
            const row = document.querySelector(".sy__file li.b3-list-item--focus[data-node-id][data-type='navigation-file']");
            return Boolean(row && row.getAttribute("data-node-id") !== previousID);
        }, uiDocID);
        const uiDeleteDocID = await focusedTreeDocID(scribli.page);
        expect(uiDeleteDocID, "expected second file-tree plus click to create and focus a document").toBeTruthy();
        expect(uiDeleteDocID).not.toBe(uiDocID);
        await typeIntoActiveDoc(scribli.page, uiDeleteText);
        await expect.poll(async () => (await getBlockKramdown(scribli, uiDeleteDocID)).kramdown).toContain(uiDeleteText);

        await treeDocRow(scribli.page, uiDocID).click();
        await expect(visibleEditor(scribli.page)).toContainText(uiTypedText);
        await treeDocRow(scribli.page, uiDeleteDocID).click();
        await expect(visibleEditor(scribli.page)).toContainText(uiDeleteText);
        const uiDeleteRow = treeDocRow(scribli.page, uiDeleteDocID);
        await uiDeleteRow.hover();
        await uiDeleteRow.locator("[data-type='more-file']").click({force: true});
        await scribli.page.locator(".b3-menu__item[data-id='delete']:visible").click();
        await scribli.page.locator("#confirmDialogConfirmBtn").click();
        await expect.poll(async () => checkBlockExists(scribli, uiDeleteDocID)).toBeFalsy();
        await expect(treeDocRow(scribli.page, uiDeleteDocID)).toHaveCount(0);

        const deleteTitle = `Delete Lifecycle ${Date.now()}`;
        const deleteDocID = await createDoc(scribli, deleteTitle, `# ${deleteTitle}\n\nThis document should be removed by the Electron audit.\n`);
        expect(await checkBlockExists(scribli, deleteDocID)).toBeTruthy();
        await removeDocByID(scribli, deleteDocID);
        expect(await checkBlockExists(scribli, deleteDocID)).toBeFalsy();

        const created = await scribli.api("/api/canvas/call", {
            action: "create",
            title: "Electron Canvas Audit",
            canvas: {
                scribli: {title: "Electron Canvas Audit"},
                nodes: [{id: "audit-source", type: "text", text: "Audit source", x: 0, y: 0, width: 260, height: 140}],
                edges: [],
            },
        });
        const canvasID = created.structuredContent.id;
        const title = `Canvas Audit ${Date.now()}`;
        const topMarker = `Top text marker ${Date.now()}`;
        const bottomMarker = `Bottom text marker ${Date.now()}`;
        const htmlMarker = `HTML block marker ${Date.now()}`;
        const docID = await createDoc(scribli, title, `# ${title}\n\n${topMarker}\n\n\`\`\`scribli-canvas\n${canvasID}\n\`\`\`\n\n${bottomMarker}\n`);
        await openDoc(scribli, docID, title);

        const topTextID = await blockIDByText(scribli.page, topMarker);
        const bottomTextID = await blockIDByText(scribli.page, bottomMarker);
        expect(topTextID, "expected top text block id").toBeTruthy();
        expect(bottomTextID, "expected bottom text block id").toBeTruthy();

        const topDatabaseID = await newNodeID(scribli);
        const topDatabaseBlockID = await newNodeID(scribli);
        const bottomDatabaseID = await newNodeID(scribli);
        const bottomDatabaseBlockID = await newNodeID(scribli);
        const htmlBlockID = await newNodeID(scribli);
        await createAttributeView(scribli, topDatabaseID, topDatabaseBlockID);
        await createAttributeView(scribli, bottomDatabaseID, bottomDatabaseBlockID);
        await insertBlock(scribli, `<div class="av" data-node-id="${topDatabaseBlockID}" data-av-id="${topDatabaseID}" data-type="NodeAttributeView" data-av-type="table"></div>`, {nextID: topTextID});
        await insertBlock(scribli, `<div data-node-id="${htmlBlockID}" data-type="NodeHTMLBlock" class="render-node" data-subtype="block"><div><protyle-html data-content="${htmlAttr(`<section data-qa="mixed-html">${htmlMarker}</section>`)}"></protyle-html><span style="position: absolute"></span></div><div class="protyle-attr" contenteditable="false"></div></div>`, {previousID: topTextID});
        await insertBlock(scribli, `<div class="av" data-node-id="${bottomDatabaseBlockID}" data-av-id="${bottomDatabaseID}" data-type="NodeAttributeView" data-av-type="table"></div>`, {previousID: bottomTextID});
        await openDoc(scribli, docID, title);

        const canvas = visibleCanvas(scribli.page);
        await expect(scribli.page.locator(`.layout__wnd--active .av[data-av-id="${topDatabaseID}"]:visible`)).toBeVisible();
        await expect(scribli.page.locator(`.layout__wnd--active .av[data-av-id="${bottomDatabaseID}"]:visible`)).toBeVisible();
        await expect(scribli.page.locator(`.layout__wnd--active [data-node-id="${htmlBlockID}"][data-type="NodeHTMLBlock"]:visible`)).toBeVisible();
        await expect(canvas.locator(".scribli-canvas__toolbar")).toBeVisible();
        await expect(canvas.locator(".scribli-canvas__node")).toHaveCount(1);
        await expect(scribli.page.locator(".layout__wnd--active .render-node[data-subtype='scribli-canvas'] > .protyle-icons").last()).toBeHidden();

        const mixedLayout = await scribli.page.evaluate(({bottomDatabaseBlockID, bottomTextID, htmlBlockID, topDatabaseBlockID, topTextID}) => {
            const blockTop = (selector) => {
                const element = document.querySelector(selector);
                return element ? element.getBoundingClientRect().top : null;
            };
            const canvasBlock = document.querySelector(".layout__wnd--active .scribli-canvas")?.closest("[data-node-id][data-type]");
            return {
                bottomDatabase: blockTop(`[data-node-id="${bottomDatabaseBlockID}"]`),
                bottomText: blockTop(`[data-node-id="${bottomTextID}"]`),
                canvas: canvasBlock ? canvasBlock.getBoundingClientRect().top : null,
                html: blockTop(`[data-node-id="${htmlBlockID}"]`),
                topDatabase: blockTop(`[data-node-id="${topDatabaseBlockID}"]`),
                topText: blockTop(`[data-node-id="${topTextID}"]`),
            };
        }, {bottomDatabaseBlockID, bottomTextID, htmlBlockID, topDatabaseBlockID, topTextID});
        expect(mixedLayout.topDatabase).toBeLessThan(mixedLayout.topText);
        expect(mixedLayout.topText).toBeLessThan(mixedLayout.html);
        expect(mixedLayout.html).toBeLessThan(mixedLayout.canvas);
        expect(mixedLayout.canvas).toBeLessThan(mixedLayout.bottomText);
        expect(mixedLayout.bottomText).toBeLessThan(mixedLayout.bottomDatabase);

        const layout = await canvas.evaluate((surface) => {
            const toolbar = surface.querySelector(".scribli-canvas__toolbar").getBoundingClientRect();
            const node = surface.querySelector(".scribli-canvas__node").getBoundingClientRect();
            const buttons = Array.from(surface.querySelectorAll(".scribli-canvas__node-button")).map((button) => {
                const rect = button.getBoundingClientRect();
                return {type: button.dataset.type, height: rect.height, left: rect.left, top: rect.top, width: rect.width};
            });
            return {buttons, node: {left: node.left, right: node.right, top: node.top}, toolbar: {bottom: toolbar.bottom, left: toolbar.left, right: toolbar.right, top: toolbar.top}};
        });
        expect(layout.buttons.map(button => button.type)).toEqual(["canvas-node-color", "canvas-node-duplicate", "canvas-node-delete"]);
        for (const button of layout.buttons) {
            expect(button.width).toBeGreaterThanOrEqual(20);
            expect(button.height).toBeGreaterThanOrEqual(20);
            expect(button.left).toBeGreaterThanOrEqual(layout.node.left);
            expect(button.left + button.width).toBeLessThanOrEqual(layout.node.right + 1);
        }
        expect(layout.toolbar.bottom).toBeLessThan(layout.node.top);

        await canvas.locator("[data-type='canvas-node-duplicate']").first().click();
        await expect(canvas.locator(".scribli-canvas__node")).toHaveCount(2);
        await expect.poll(async () => (await getCanvas(scribli, canvasID)).nodes.length).toBe(2);

        await canvas.locator("[data-type='canvas-node-delete']").first().click();
        await expect(canvas.locator(".scribli-canvas__node")).toHaveCount(1);
        await expect.poll(async () => (await getCanvas(scribli, canvasID)).nodes.length).toBe(1);

        const editedText = `Edited source ${Date.now()}`;
        const addedText = `Added source ${Date.now()}`;
        const inlineEditor = canvas.locator("[data-type='canvas-inline-text-editor']").first();
        const editBox = await inlineEditor.boundingBox();
        expect(editBox).toBeTruthy();
        await scribli.page.mouse.move(editBox.x + editBox.width / 2, editBox.y + editBox.height / 2);
        await scribli.page.mouse.down();
        await scribli.page.mouse.up();
        await expect(inlineEditor).toBeVisible();
        await scribli.page.waitForTimeout(500);
        await expect(inlineEditor).toBeVisible();
        await expect.poll(async () => inlineEditor.evaluate((element) => document.activeElement === element)).toBe(true);
        await scribli.page.keyboard.press("Control+A");
        await scribli.page.keyboard.type(editedText);
        await expect(inlineEditor).toHaveValue(editedText);
        await canvas.locator("[data-type='canvas-add-text']").click();
        await scribli.page.locator("[data-type='canvas-prompt-input']:visible").last().fill(addedText);
        await scribli.page.locator("[data-type='canvas-prompt-confirm']:visible").last().click();
        await expect.poll(async () => {
            const texts = (await getCanvas(scribli, canvasID)).nodes.map((node) => node.text || "").sort();
            return texts.join("|");
        }).toBe([addedText, editedText].sort().join("|"));

        const picker = scribli.page.locator("[data-key='canvas-reference-picker'] .b3-dialog__content:visible").last();
        const chooseDocument = async (id) => {
            await picker.locator("[data-type='reference-search']").fill(id);
            const row = picker.locator("[data-type='reference-results'] [role=button]").first();
            const label = await row.locator(".b3-list-item__text").innerText();
            await row.click();
            await expect(picker).toHaveCount(0);
            return label;
        };
        await visibleCanvas(scribli.page).locator("[data-type='canvas-add-document']").click();
        await chooseDocument(smokeDocID);
        let documentNode = visibleCanvas(scribli.page).locator(`.scribli-canvas__node[data-ref-id="${smokeDocID}"]`);
        await expect(documentNode).toBeVisible();
        const editInfoButton = documentNode.locator("[data-type='canvas-node-edit-info']");
        await expect(editInfoButton).toBeVisible();
        await editInfoButton.click();
        const editedDocumentLabel = await chooseDocument(uiDocID);
        documentNode = visibleCanvas(scribli.page).locator(`.scribli-canvas__node[data-ref-id="${uiDocID}"]`);
        await expect(documentNode).toBeVisible();
        await expect(documentNode).toContainText(editedDocumentLabel);
        const openButton = documentNode.locator("[data-type='canvas-open-node']");
        await expect(openButton).toBeVisible();
        const openButtonBox = await openButton.boundingBox();
        expect(openButtonBox).toBeTruthy();
        const openButtonHit = await scribli.page.evaluate(({x, y}) => {
            const element = document.elementFromPoint(x, y);
            return {
                className: element?.getAttribute("class") || "",
                dataType: element?.getAttribute("data-type") || "",
                tagName: element?.tagName || "",
                closestButtonType: element?.closest("button")?.getAttribute("data-type") || "",
            };
        }, {x: openButtonBox.x + openButtonBox.width / 2, y: openButtonBox.y + openButtonBox.height / 2});
        expect(openButtonHit.closestButtonType, `open button hit target: ${JSON.stringify(openButtonHit)}`).toBe("canvas-open-node");
        await openButton.click();
        await expect(visibleEditor(scribli.page)).toContainText(uiTypedText);
        await openDoc(scribli, docID, title);

        const notebooksData = await scribli.api("/api/notebook/lsNotebooks");
        const notebookID = notebooksData.notebooks?.[0]?.id;
        expect(notebookID, "expected a notebook for raw asset path coverage").toBeTruthy();
        const rawAssetName = `canvas-raw-open-${Date.now()}.svg`;
        const rawAssetPath = path.join(scribli.workspace, "data", notebookID, "assets", rawAssetName);
        fs.mkdirSync(path.dirname(rawAssetPath), {recursive: true});
        fs.writeFileSync(rawAssetPath, "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"360\" height=\"180\"><rect width=\"360\" height=\"180\" fill=\"#1d4ed8\"/><text x=\"36\" y=\"102\" font-size=\"34\" fill=\"#fff\">Raw Asset</text></svg>");
        const rawAssetLabel = `Raw asset card ${Date.now()}`;
        await scribli.api("/api/canvas/call", {action: "add_scribli_node", id: canvasID, kind: "asset",
            assetPath: rawAssetPath, label: rawAssetLabel, x: 360, y: 420});
        await visibleCanvas(scribli.page).locator("[data-type='canvas-add-asset']").click();
        await picker.locator("[data-type='asset-file']").setInputFiles(rawAssetPath);
        await expect(visibleCanvas(scribli.page).locator(".scribli-canvas__node[data-asset-path^='assets/']").filter({hasText: rawAssetName})).toBeVisible();
        const rawAssetNode = visibleCanvas(scribli.page).locator(".scribli-canvas__node[data-kind='asset']").filter({hasText: rawAssetLabel});
        await expect(rawAssetNode).toBeVisible();
        await expect(rawAssetNode.locator("img")).toBeVisible();
        await rawAssetNode.locator("[data-type='canvas-open-node']").click();
        await expect.poll(async () => scribli.page.evaluate((rawAssetName) => {
            return Array.from(document.querySelectorAll(".asset img")).some((image) =>
                image.currentSrc.includes(rawAssetName) &&
                image.currentSrc.startsWith("file:///") &&
                image.complete &&
                image.naturalWidth > 0 &&
                image.naturalHeight > 0
            );
        }, rawAssetName)).toBeTruthy();
        await openDoc(scribli, docID, title);

        const draggedNode = visibleCanvas(scribli.page).locator(".scribli-canvas__node").first();
        const draggedNodeID = await draggedNode.getAttribute("data-node-id");
        const beforeMove = await getCanvas(scribli, canvasID);
        const beforeDraggedNode = beforeMove.nodes.find((item) => item.id === draggedNodeID);
        expect(beforeDraggedNode).toBeTruthy();
        const handle = draggedNode.locator(".scribli-canvas__drag-handle");
        await handle.scrollIntoViewIfNeeded();
        await handle.hover();
        const dragBox = await handle.boundingBox();
        expect(dragBox).toBeTruthy();
        const dragTarget = await scribli.page.evaluate(({x, y}) => {
            const element = document.elementFromPoint(x, y);
            return {
                className: element?.getAttribute("class") || "",
                dataType: element?.getAttribute("data-type") || "",
                isHandle: Boolean(element?.closest(".scribli-canvas__drag-handle")),
                tagName: element?.tagName || "",
            };
        }, {x: dragBox.x + 4, y: dragBox.y + 4});
        expect(dragTarget.isHandle, `drag hit target: ${JSON.stringify(dragTarget)}`).toBeTruthy();
        await scribli.page.mouse.down();
        await scribli.page.mouse.move(dragBox.x + 90, dragBox.y + 70, {steps: 8});
        await scribli.page.mouse.up();
        try {
            await expect.poll(async () => {
                const node = (await getCanvas(scribli, canvasID)).nodes.find((item) => item.id === draggedNodeID);
                return Boolean(node && (node.x !== beforeDraggedNode.x || node.y !== beforeDraggedNode.y));
            }).toBeTruthy();
        } catch (error) {
            const afterDraggedNode = (await getCanvas(scribli, canvasID)).nodes.find((item) => item.id === draggedNodeID);
            const dragDiagnostics = await draggedNode.evaluate((node) => {
                const rect = node.getBoundingClientRect();
                return {left: rect.left, top: rect.top, styleLeft: node.style.left, styleTop: node.style.top};
            });
            error.message = `${error.message}\nDrag diagnostics: ${JSON.stringify({afterDraggedNode, beforeDraggedNode, dragDiagnostics, draggedNodeID}, undefined, 2)}`;
            throw error;
        }

        const screenshotPath = path.join(scribli.artifactDir, "canvas-audit.png");
        await canvas.screenshot({path: screenshotPath});

        await openDoc(scribli, smokeDocID, smokeTitle);
        await expect(visibleEditor(scribli.page)).toContainText(savedText);
    } catch (error) {
        preserveArtifacts = true;
        throw error;
    } finally {
        await scribli.close({preserveArtifacts});
    }
});
