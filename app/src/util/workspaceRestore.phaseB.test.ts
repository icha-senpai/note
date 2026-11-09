import * as assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {ModuleKind, ScriptTarget, transpileModule} from "typescript";

const deferred = <T>() => {
    let resolve: (value: T) => void;
    const promise = new Promise<T>(res => { resolve = res; });
    return {promise, resolve};
};

const until = async (condition: () => boolean) => {
    for (let i = 0; i < 100 && !condition(); i++) {
        await new Promise<void>(resolve => setImmediate(resolve));
    }
    assert.ok(condition(), "condition did not become true");
};

const fixture = () => {
    const events = new Map<string, (event: any) => void>();
    const elements: any[] = [];
    const node = (tag = "div"): any => {
        const listeners = new Map<string, () => void>();
        const item: any = {
            tag, style: {}, children: [], listeners, textContent: "", value: "",
            append: (...children: any[]) => item.children.push(...children),
            replaceChildren: (...children: any[]) => { item.children = children; },
            addEventListener: (name: string, handler: () => void) => listeners.set(name, handler),
            focus: (): void => undefined, remove: (): void => undefined, contains: () => false,
        };
        elements.push(item);
        return item;
    };
    const doc: any = {
        onmouseup: null, onmousemove: null,
        addEventListener: (name: string, callback: (event: any) => void) => events.set(name, callback),
        body: {append: (): void => undefined},
        createElement: (tag: string) => node(tag),
    };
    const sent: any[] = [];
    const ws: any = {readyState: 1, send: (message: string) => sent.push(JSON.parse(message))};
    const editors: any[] = [];
    const pending: any[] = [];
    const order: string[] = [];
    let flushPDF = async (): Promise<void> => undefined;
    let drainRequests = async (): Promise<void> => undefined;
    let request: () => Promise<any> = async () => ({json: async () => ({data: {workspaceEpoch: "e1"}})});
    let annotationDrafts: Array<{path: string, data: string}> = [];
    let copied = "";
    let mismatch: () => void;
    let reloads = 0;
    class Dialog {
        body = node();
        element = {...node(), querySelector: () => this.body};
        destroy() { order.push("unfreeze"); }
    }
    const exports: any = {};
    const source = readFileSync("src/util/workspaceRestore.ts", "utf8");
    const js = transpileModule(source, {compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2020}}).outputText;
    runInNewContext(js, {
        exports,
        require: (name: string) => {
            switch (name) {
                case "./fetch": return {requestFailureSequence: () => 0, drainPendingRequests: () => drainRequests()};
                case "../protyle/util/transactionQueue": return {
                    getPendingTransactionEditors: () => pending,
                    waitForPendingTransactions: async (editor: any) => { await editor.drain?.(); },
                    assertNoTransactionFailure: (): void => undefined,
                };
                case "../layout/getAll": return {getAllEditor: () => editors.map(protyle => ({protyle}))};
                case "../protyle/ui/hideElements": return {hideElements: () => order.push("hide")};
                case "../asset/anno": return {flushAnnotationSaves: () => flushPDF(), getAnnotationDrafts: () => annotationDrafts};
                case "../protyle/util/compatibility": return {writeText: (value: string) => { copied = value; }};
                case "./workspaceEpoch": return {
                    workspaceEpoch: () => "e1",
                    waitForWorkspaceEpoch: async () => "e1",
                    workspaceRequest: () => request(),
                    onWorkspaceEpochMismatch: (callback: () => void) => { mismatch = callback; },
                };
                case "../dialog": return {Dialog};
                default: throw new Error(name);
            }
        },
        document: doc,
        window: {scribli: {config: {readonly: true}, menus: {}, dialogs: [], blockPanels: [], layout: {}, languages: {
            _kernel: {344: "busy"}, workspaceCopyDrafts: "Copy open drafts",
            workspaceStateChanged: "changed", workspaceConnectionLost: "disconnected",
        }},
            location: {reload: () => reloads++}},
        sessionStorage: {setItem: (): void => undefined},
        WebSocket: {OPEN: 1},
        fetch: () => request(),
        Promise, WeakSet, Set, Node: class {},
    });
    return {
        exports, doc, ws, sent, editors, pending, order, events, elements,
        setPDF: (fn: () => Promise<void>) => { flushPDF = fn; },
        setDrain: (fn: () => Promise<void>) => { drainRequests = fn; },
        setRequest: (fn: () => Promise<any>) => { request = fn; },
        setAnnotations: (items: Array<{path: string, data: string}>) => { annotationDrafts = items; },
        copied: () => copied,
        mismatch: () => mismatch(),
        reloads: () => reloads,
    };
};

test("prepare waits for editor, title, PDF, requests and actual frontend tool promises", async () => {
    const f = fixture();
    const body = deferred<void>(), title = deferred<void>(), pdf = deferred<void>(), network = deferred<void>(), tool = deferred<void>();
    const editor = {
        element: {ownerDocument: f.doc},
        disabled: true,
        wysiwyg: {flushPendingInput: () => f.order.push("body")},
        title: {flushPendingRename: () => { f.order.push("title"); return title.promise; }},
        drain: () => body.promise,
    };
    f.editors.push(editor);
    f.setPDF(() => { f.order.push("pdf"); return pdf.promise; });
    f.setDrain(() => { f.order.push("network"); return network.promise; });
    f.exports.trackFrontendTool(tool.promise);
    f.exports.workspaceRestoreMessage({token: "one", phase: "preparing", workspaceEpoch: "e1"}, f.ws);
    await until(() => f.order.includes("title"));
    assert.deepEqual(f.order.slice(0, 3), ["hide", "body", "title"]);
    assert.equal(f.exports.workspaceRestoreFrozen(), true);
    title.resolve();
    tool.resolve();
    await Promise.resolve();
    assert.equal(f.sent.length, 0);
    body.resolve();
    await until(() => f.order.includes("pdf"));
    assert.equal(f.sent.length, 0);
    pdf.resolve();
    await until(() => f.order.includes("network"));
    assert.equal(f.sent.length, 0);
    network.resolve();
    await until(() => f.sent.length === 1);
    assert.equal(f.sent[0].param.ok, true);
    f.exports.workspaceRestoreMessage({token: "one", phase: "finished", reload: false, workspaceEpoch: "e1"}, f.ws);
    assert.equal(f.exports.workspaceRestoreFrozen(), false);
    assert.equal(editor.disabled, true);
});

test("composition and active document drag veto without freezing", async () => {
    for (const mode of ["composition", "drag"]) {
        const f = fixture();
        f.editors.push({element: {ownerDocument: f.doc}});
        if (mode === "composition") {
            f.events.get("compositionstart")({});
        } else {
            f.doc.onmouseup = (): void => undefined;
        }
        f.exports.workspaceRestoreMessage({token: mode, phase: "preparing", workspaceEpoch: "e1"}, f.ws);
        await until(() => f.sent.length === 1);
        assert.equal(f.sent[0].param.ok, false);
        assert.equal(f.exports.workspaceRestoreFrozen(), false);
    }
});

test("stale status replies cannot unfreeze, and an unknown epoch retains drafts", async () => {
    const f = fixture();
    const stale = deferred<any>();
    f.setRequest(() => stale.promise);
    f.exports.workspaceRestoreOpen(f.ws);
    f.exports.workspaceRestoreMessage({token: "current", phase: "applying", workspaceEpoch: "e1"}, f.ws);
    f.exports.workspaceRestoreMessage({token: "current", phase: "preparing", workspaceEpoch: "e1"}, f.ws);
    assert.equal(f.sent.length, 0);
    stale.resolve({json: async () => ({data: {}})});
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(f.reloads(), 0);
    assert.equal(f.exports.workspaceRestoreFrozen(), true);
    f.setRequest(async () => ({json: async () => ({data: {workspaceEpoch: "e2"}})}));
    f.exports.workspaceRestoreOpen(f.ws);
    await until(() => f.elements.some(element => element.tag === "textarea"));
    assert.equal(f.reloads(), 0);
    assert.equal(f.exports.workspaceRestoreFrozen(), true);
});

test("disconnect captures notes and all PDF drafts synchronously and exposes copy", async () => {
    const f = fixture();
    const body = {innerHTML: "<p>original</p>", textContent: "original"};
    f.editors.push({element: {ownerDocument: f.doc}, notebookId: "book", path: "/note.sy",
        block: {rootID: "root"}, title: {editElement: {textContent: "Title"}},
        wysiwyg: {element: body}, lute: {BlockDOM2Md: (html: string) => "MD:" + html}});
    f.setAnnotations([{path: "same.pdf.sya", data: "{\"a\":1}"}, {path: "same.pdf.sya", data: "{\"b\":2}"}]);
    f.exports.workspaceRestoreDisconnected();
    body.innerHTML = "<p>replaced</p>";
    f.setRequest(async () => ({json: async () => ({data: {workspaceEpoch: "e2", token: "t2", phase: "finished", reload: true}})}));
    f.exports.workspaceRestoreOpen(f.ws);
    await until(() => f.elements.some(element => element.tag === "textarea"));
    const area = f.elements.filter(element => element.tag === "textarea").at(-1);
    assert.match(area.value, /MD:<p>original<\/p>/);
    assert.match(area.value, /"a":1/);
    assert.match(area.value, /"b":2/);
    const copy = f.elements.filter(element => element.tag === "button" && element.textContent === "Copy open drafts").at(-1);
    copy.listeners.get("click")();
    assert.equal(f.copied(), area.value);
    assert.equal(f.reloads(), 0);
    assert.equal(f.exports.workspaceRestoreFrozen(), true);
});

test("same-epoch reconnect drains edits before releasing the frozen window", async () => {
    const f = fixture();
    const body = deferred<void>();
    f.editors.push({element: {ownerDocument: f.doc}, block: {rootID: "r"},
        title: {editElement: {textContent: "title"}, flushPendingRename: async () => { f.order.push("title"); }},
        wysiwyg: {element: {innerHTML: "draft", textContent: "draft"}, flushPendingInput: () => f.order.push("body")},
        drain: () => body.promise});
    f.exports.workspaceRestoreDisconnected();
    let ready = false;
    f.exports.workspaceRestoreOpen(f.ws, () => {
        assert.equal(f.exports.workspaceRestoreFrozen(), true, "reconnect reload must run before unfreezing");
        ready = true;
    });
    await until(() => f.order.includes("title"));
    assert.equal(ready, false);
    assert.equal(f.exports.workspaceRestoreFrozen(), true);
    body.resolve();
    await until(() => ready);
    assert.equal(f.exports.workspaceRestoreFrozen(), false);
    assert.ok(f.order.indexOf("body") < f.order.indexOf("unfreeze"));
});

test("missed prepare never automatically discards, while a fresh current epoch ignores old finish", async () => {
    const f = fixture();
    f.exports.workspaceRestoreMessage({token: "old", phase: "finished", reload: true, workspaceEpoch: "e1"}, f.ws);
    assert.equal(f.reloads(), 0);
    assert.equal(f.exports.workspaceRestoreFrozen(), false);
    f.exports.workspaceRestoreMessage({token: "missed", phase: "applying", workspaceEpoch: "e1"}, f.ws);
    f.exports.workspaceRestoreMessage({token: "missed", phase: "finished", reload: true, workspaceEpoch: "e2"}, f.ws);
    await until(() => f.elements.some(element => element.tag === "textarea"));
    assert.equal(f.reloads(), 0);
    assert.equal(f.exports.workspaceRestoreFrozen(), true);
});

test("a stale window vetoes new prepares without rebuilding its draft controls", async () => {
    const f = fixture();
    f.exports.workspaceRestoreDisconnected();
    f.mismatch();
    await until(() => f.elements.some(element => element.tag === "textarea"));
    const count = f.elements.length;
    f.mismatch();
    f.exports.workspaceRestoreDisconnected();
    f.exports.workspaceRestoreMessage({token: "new", phase: "preparing", workspaceEpoch: "e2"}, f.ws);
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].param.ok, false);
    assert.equal(f.elements.length, count);
    assert.equal(f.reloads(), 0);
});

test("only a successfully prepared token reloads on a changed completion", async () => {
    const f = fixture();
    f.exports.workspaceRestoreMessage({token: "prepared", phase: "preparing", workspaceEpoch: "e1"}, f.ws);
    await until(() => f.sent.length === 1);
    assert.equal(f.sent[0].param.ok, true);
    f.exports.workspaceRestoreMessage({token: "prepared", phase: "finished", workspaceEpoch: "e2", reload: true}, f.ws);
    assert.equal(f.reloads(), 1);
});
