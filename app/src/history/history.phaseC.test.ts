import * as assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {ModuleKind, ScriptTarget, transpileModule} from "typescript";
import {escapeAttr, escapeHtml} from "../util/escape";

class Classes {
    values = new Set<string>();
    add(name: string) { this.values.add(name); }
    remove(name: string) { this.values.delete(name); }
    contains(name: string) { return this.values.has(name); }
    toggle(name: string, force?: boolean) {
        const on = force === undefined ? !this.values.has(name) : force;
        if (on) { this.add(name); } else { this.remove(name); }
        return on;
    }
}

class FakeElement {
    attributes: Record<string, string> = {};
    listeners: Record<string, Array<(event: any) => void>> = {};
    classList = new Classes();
    parentElement: any;
    nextElementSibling: any;
    lastElementChild: any;
    isConnected = true;
    innerHTML = "";
    textContent = "";
    value = "";
    validity = {badInput: false};
    validationMessage = "";
    reported = 0;
    nodes: Record<string, FakeElement> = {};
    get disabled() { return this.attributes.disabled === "disabled"; }
    set disabled(value: boolean) {
        if (value) { this.setAttribute("disabled", "disabled"); } else { this.removeAttribute("disabled"); }
    }
    setAttribute(key: string, value: string) { this.attributes[key] = value; }
    getAttribute(key: string) { return this.attributes[key] ?? null; }
    removeAttribute(key: string) { delete this.attributes[key]; }
    querySelector(key: string) { return this.nodes[key]; }
    setCustomValidity(message: string) { this.validationMessage = message; }
    checkValidity() { return !this.validity.badInput && !this.validationMessage; }
    reportValidity() { this.reported++; return this.checkValidity(); }
    addEventListener(name: string, handler: (event: any) => void) {
        (this.listeners[name] ||= []).push(handler);
    }
    emit(name: string, event: any = {}) {
        for (const listener of this.listeners[name] || []) { listener(event); }
    }
}

type Request = {
    url: string;
    data: any;
    complete: (data: any) => void;
    fail: () => void;
};

const fixture = () => {
    const requests: Request[] = [];
    const panel = new FakeElement();
    const select = new FakeElement();
    const search = new FakeElement();
    const searchButton = new FakeElement();
    const start = new FakeElement();
    const end = new FakeElement();
    const previous = new FakeElement();
    const next = new FakeElement();
    const page = new FakeElement();
    const count = new FakeElement();
    const compare = new FakeElement();
    const clear = new FakeElement();
    const refresh = new FakeElement();
    const list = new FakeElement();
    select.value = "getRepoSnapshots";
    search.parentElement = new FakeElement();
    search.nextElementSibling = searchButton;
    panel.lastElementChild = list;
    panel.nodes = {
        ".b3-select": select,
        '[data-type="repoSearch"]': search,
        '[data-type="repoStartDate"]': start,
        '[data-type="repoEndDate"]': end,
        '[data-type="previous"]': previous,
        '[data-type="next"]': next,
        'button[data-type="jumpRepoPage"]': page,
        '[data-type="repoCount"]': count,
        ".b3-button[data-type='compare']": compare,
        '[data-type="repoClear"]': clear,
        '[data-type="repoRefresh"]': refresh,
    };
    const exports: any = {};
    const source = readFileSync("src/history/history.ts", "utf8") +
        "\nexport const phaseCTest = {renderRepo, renderRepoItem, renderRepoSearchResult, bindRepoFilters, refreshRepo};";
    const js = transpileModule(source, {compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2020}}).outputText;
    runInNewContext(js, {
        exports,
        require: (name: string) => {
            switch (name) {
                case "../util/fetch":
                    return {fetchPostStrict: (url: string, data: any, callback: (response: any) => void) =>
                        new Promise<void>((resolve, reject) => requests.push({
                            url, data,
                            complete: result => { callback({code: 0, data: result}); resolve(); },
                            fail: () => reject(new Error("request failed")),
                        }))};
                case "../util/escape": return {escapeAttr, escapeHtml};
                case "../util/functions": return {isMobile: () => false};
                case "dayjs": return () => ({format: () => "2026-01-01"});
                default: return {};
            }
        },
        window: {scribli: {languages: {
            _kernel: {349: "Invalid dates"},
            snapshotHistoryLoadFailed: "Unable to load snapshot history.",
            snapshotCount: "${x} snapshots",
            pageCountAndSnapshotCount: "Total ${x} pages, ${y} snapshots",
            pageCountAndSnapshotFileCount: "Total ${x} pages, ${y} files",
            emptyContent: "Empty",
            fileCount: "Files",
            rollback: "Rollback",
            remove: "Remove",
            tagSnapshot: "Tag",
            cardPreview: "Preview",
            saveAs: "Save",
        }}},
        console,
    });
    return {api: exports.phaseCTest, requests, panel, select, search, searchButton, start, end, previous, next, page, count, compare, clear, refresh, list};
};

const settle = async () => { await new Promise<void>(resolve => setImmediate(resolve)); };
const snapshot = (memo: string) => ({
    id: "abcdef123456", memo, hCreated: "2026-01-01", count: 1, hSize: "1 KB",
    systemID: "id", systemName: "device", systemOS: "windows", tag: "", typesCount: [{type: ".sy", count: 1}],
});

test("latest snapshot query wins; paging, refresh, failure and clamping remain usable", async () => {
    const f = fixture();
    f.start.value = "2026-01-01";
    f.end.value = "2026-12-31";
    const older = f.api.renderRepo(f.panel, 1);
    f.start.value = "2026-02-01";
    const newer = f.api.renderRepo(f.panel, 1);
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[1].data.startDate, "2026-02-01");
    assert.equal(f.requests[1].data.endDate, "2026-12-31");
    assert.equal(f.page.disabled, true);
    f.requests[1].complete({snapshots: [snapshot("new")], pageCount: 2, totalCount: 33});
    await newer;
    assert.match(f.list.innerHTML, /new/);
    assert.equal(f.count.textContent, "Total 2 pages, 33 snapshots");
    assert.equal(f.next.disabled, false);
    f.requests[0].complete({snapshots: [snapshot("obsolete")], pageCount: 9, totalCount: 999});
    await older;
    assert.doesNotMatch(f.list.innerHTML, /obsolete/);
    assert.equal(f.count.textContent, "Total 2 pages, 33 snapshots");
    assert.equal(f.next.disabled, false);

    f.compare.setAttribute("data-ids", JSON.stringify([{id: "a"}, {id: "b"}]));
    f.compare.removeAttribute("disabled");
    const failed = f.api.renderRepo(f.panel, 2);
    assert.equal(f.page.disabled, true);
    assert.equal(f.compare.getAttribute("data-ids") !== null, true);
    f.requests[2].fail();
    await failed;
    assert.match(f.list.innerHTML, /Unable to load/);
    assert.equal(f.previous.disabled, false);
    assert.equal(f.page.disabled, false);
    assert.equal(f.select.disabled, false);
    assert.equal(f.search.disabled, false);
    f.api.refreshRepo(f.panel);
    assert.equal(f.requests[3].data.page, 2);
    assert.equal(f.requests[3].data.startDate, "2026-02-01");
    f.requests[3].complete({snapshots: [], pageCount: 1, totalCount: 1});
    await settle();
    assert.equal(f.requests[4].data.page, 1);
    assert.equal(f.compare.getAttribute("data-ids") !== null, true);
    f.requests[4].complete({snapshots: [snapshot("clamped")], pageCount: 1, totalCount: 1});
    await settle();
    assert.equal(f.panel.getAttribute("data-page"), "1");
    assert.match(f.list.innerHTML, /clamped/);
});

test("an older completion cannot reenable paging while the current request is pending", async () => {
    const f = fixture();
    const older = f.api.renderRepo(f.panel, 1);
    f.start.value = "2026-03-01";
    const newer = f.api.renderRepo(f.panel, 1);
    f.requests[0].complete({snapshots: [snapshot("obsolete")], pageCount: 3, totalCount: 70});
    await older;
    assert.match(f.list.innerHTML, /fn__loading/);
    assert.equal(f.page.disabled, true);
    assert.equal(f.next.disabled, true);
    f.requests[1].complete({snapshots: [], pageCount: 0, totalCount: 0});
    await newer;
    assert.equal(f.count.textContent, "Total 0 pages, 0 snapshots");
});

test("failed retries after criteria changes do not revive a previous page count", async () => {
    const f = fixture();
    const first = f.api.renderRepo(f.panel, 1);
    f.requests[0].complete({snapshots: [], pageCount: 3, totalCount: 65});
    await first;
    assert.equal(f.page.disabled, false);
    f.start.value = "2026-03-01";
    const changed = f.api.renderRepo(f.panel, 1);
    f.requests[1].fail();
    await changed;
    assert.equal(f.page.disabled, true);
    const retry = f.api.renderRepo(f.panel, 1);
    f.requests[2].fail();
    await retry;
    assert.equal(f.page.disabled, true);
    assert.equal(f.next.disabled, true);
});

test("date changes reset page and comparison, refresh preserves both", async () => {
    const f = fixture();
    f.api.bindRepoFilters(f.panel);
    f.panel.setAttribute("data-page", "3");
    f.compare.setAttribute("data-ids", JSON.stringify([{id: "a"}, {id: "b"}]));
    f.start.value = "2026-03-01";
    f.start.emit("change");
    assert.equal(f.requests[0].data.page, 1);
    assert.equal(f.compare.getAttribute("data-ids"), null);
    f.requests[0].complete({snapshots: [], pageCount: 3, totalCount: 65});
    await settle();
    const paging = f.api.renderRepo(f.panel, 2);
    f.requests[1].complete({snapshots: [], pageCount: 3, totalCount: 65});
    await paging;
    f.compare.setAttribute("data-ids", JSON.stringify([{id: "a"}, {id: "b"}]));
    f.refresh.emit("click");
    assert.equal(f.requests[2].data.page, 2);
    assert.equal(f.requests[2].data.startDate, "2026-03-01");
    assert.notEqual(f.compare.getAttribute("data-ids"), null);
    f.requests[2].complete({snapshots: [], pageCount: 3, totalCount: 65});
    await settle();
});

test("date, search, mode and clear controls reset criteria; invalid native dates never fetch", async () => {
    const f = fixture();
    f.api.bindRepoFilters(f.panel);
    f.start.value = "2026-03-01";
    f.end.value = "2026-03-31";
    f.search.value = "o'brien";
    f.compare.setAttribute("data-ids", JSON.stringify([{id: "a"}, {id: "b"}]));
    f.searchButton.emit("click");
    assert.equal(f.requests[0].url, "/api/repo/searchRepoFile");
    assert.equal(f.requests[0].data.keyword, "o'brien");
    assert.equal(f.requests[0].data.page, 1);
    assert.equal(f.requests[0].data.startDate, "2026-03-01");
    assert.equal(f.requests[0].data.endDate, "2026-03-31");
    assert.equal(f.compare.getAttribute("data-ids"), null);
    f.requests[0].complete({files: [], pageCount: 0, totalCount: 0});
    await settle();
    assert.equal(f.count.textContent, "Total 0 pages, 0 files");

    let prevented = false;
    f.search.emit("keydown", {key: "Enter", isComposing: false, preventDefault: () => { prevented = true; }});
    assert.equal(prevented, true);
    f.requests[1].complete({files: [], pageCount: 0, totalCount: 0});
    await settle();
    f.select.value = "getRepoTagSnapshots";
    f.compare.setAttribute("data-ids", "[]");
    f.select.emit("change");
    assert.equal(f.search.value, "");
    assert.equal(f.compare.getAttribute("data-ids"), null);
    assert.equal(f.requests[2].url, "/api/repo/getRepoTagSnapshots");
    assert.equal(f.requests[2].data.startDate, "2026-03-01");
    assert.equal(f.requests[2].data.endDate, "2026-03-31");
    f.requests[2].complete({snapshots: [], totalCount: 0});
    await settle();
    assert.equal(f.count.textContent, "0 snapshots");
    assert.equal(f.next.classList.contains("fn__none"), true);

    f.start.validity.badInput = true;
    f.start.value = "";
    f.start.emit("change");
    assert.equal(f.requests.length, 3);
    assert.equal(f.start.reported, 1);
    assert.match(f.list.innerHTML, /Invalid dates/);
    assert.equal(f.compare.disabled, true);
    assert.equal(f.page.disabled, true);
    f.start.validity.badInput = false;
    f.start.value = "2026-04-01";
    f.start.emit("change");
    assert.equal(f.requests.length, 3);
    assert.equal(f.end.reported, 1);
    f.clear.emit("click");
    assert.equal(f.start.value, "");
    assert.equal(f.end.value, "");
    assert.equal(f.search.value, "");
    assert.equal(f.requests[3].data.startDate, "");
    assert.equal(f.requests[3].data.endDate, "");
    f.requests[3].complete({snapshots: [], totalCount: 0});
    await settle();
});

test("snapshot and search renderers escape hostile text and attributes", () => {
    const f = fixture();
    const hostile = "\"><img src=x onerror=alert(1)>";
    const item = {...snapshot(hostile), id: hostile, hCreated: hostile, hSize: hostile, systemOS: hostile, systemName: hostile, tag: hostile,
        typesCount: [{type: hostile, count: hostile}]};
    f.api.renderRepoItem({data: {snapshots: [item]}}, f.panel, "getRepoTagSnapshots");
    assert.doesNotMatch(f.list.innerHTML, /<img/);
    assert.match(f.list.innerHTML, /&lt;img/);
    assert.match(f.list.innerHTML, /data-id="&quot;&gt;|data-id="&quot;>/);
    assert.doesNotMatch(f.list.innerHTML, /data-tag="" onerror/);
    f.api.renderRepoSearchResult({data: {files: [{
        fileID: hostile, indexID: hostile, title: hostile, hPath: hostile, hSize: hostile, updated: 0,
    }]}}, f.panel);
    assert.doesNotMatch(f.list.innerHTML, /<img/);
    assert.match(f.list.innerHTML, /data-snapshot="&quot;>/);
});
