import * as assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {ModuleKind, ScriptTarget, transpileModule} from "typescript";
import * as escape from "../../../util/escape";

const load = (name: string, extra: Record<string, unknown> = {}, globals: Record<string, unknown> = {}) => {
    let source = readFileSync(`src/protyle/render/av/${name}.ts`, "utf8");
    if (name === "col") {
        source = source.replace("const addAttrViewColAnimation =", "export const addAttrViewColAnimation =");
    }
    const exports: Record<string, (...args: any[]) => any> = {};
    const modules: Record<string, unknown> = {
        "../../../util/escape": escape,
        "../../../util/image": {getCompressURL: (url: string) => url},
        "./cell": {cellValueIsEmpty: () => false, renderCell: () => "<b>rich text</b>"},
        "./col": {getColIconByType: () => "iconText", getColNameByType: () => "Text"},
        "./cover": {getCardCoverImageHTML: () => ""},
        "./openMenuPanel": {openMenuPanel: () => {}},
        ...extra,
    };
    runInNewContext(transpileModule(source, {compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2022}}).outputText, {
        exports,
        require: (path: string) => modules[path] || {},
        window: {scribli: {languages: {empty: "Empty", edit: "Edit"}, menus: {menu: {remove: () => {}}}}},
        document: {querySelector: (): null => null},
        Lute: {EscapeHTMLStr: escape.escapeHtml},
        ...globals,
    });
    return exports;
};

test("drag fill records the detached primary key and host document for undo", () => {
    let forward: IOperation[];
    let reverse: IOperation[];
    const cell = load("cell", {
        "../../util/hasClosest": {hasClosestByClassName: () => ({dataset: {id: "row"}})},
        "../../util/selection": {focusBlock: () => {}},
        "../../wysiwyg/transaction": {transaction: (_editor: unknown, apply: IOperation[], undo: IOperation[]) => {
            forward = apply;
            reverse = undo;
        }},
        dayjs: () => ({format: () => "new-time"}),
    });
    const target = {
        dataset: {id: "target", colId: "key", detached: "true"},
        parentElement: {classList: {contains: () => true}},
        getAttribute: (name: string) => name === "data-dtype" ? "block" : "true",
        setAttribute: () => {},
        querySelector: () => ({textContent: "before", dataset: {}}),
    };
    const host = {
        dataset: {nodeId: "host", avId: "database"},
        querySelector: (): null => null,
        querySelectorAll: () => [target],
        getAttribute: () => "old-time",
    };
    cell.dragFillCellsValue({}, host, {source: [{type: "block", block: {content: "after", id: "source"}}]}, [], host);
    assert.equal(forward[0].data.block.content, "after");
    assert.equal(forward[0].data.block.id, undefined);
    assert.equal(reverse[0].data.block.content, "before");
    assert.equal(reverse[0].rowID, "row");
    assert.equal(reverse[1].id, "host");
    assert.equal(reverse[1].data, "old-time");
});

test("database attribute image URL cannot create attributes", () => {
    const html = load("blockAttr").genAVValueHTML({
        type: "mAsset",
        mAsset: [{type: "image", content: "image.png?x=1&y=2\" onerror=\"alert('x')"}],
    });
    assert.ok(!html.includes(" onerror=\""));
    assert.ok(html.includes("&amp;"));
});

test("column animation escapes name and metadata", () => {
    const inserted: string[] = [];
    const previous = {insertAdjacentHTML: (_where: string, html: string) => inserted.push(html)};
    const row = {classList: {contains: () => true}, querySelector: () => previous};
    const block = {
        getAttribute: () => "node",
        classList: {contains: () => true},
        querySelectorAll: () => [row],
    };
    load("col").addAttrViewColAnimation({
        blockElement: block, protyle: {}, previousID: "prev", type: "text",
        id: "col\" onmouseover=\"x", name: "<img src=x onerror=\"x\"> & title",
    });
    assert.equal(inserted.length, 1);
    assert.ok(!inserted[0].includes("<img"));
    assert.ok(!inserted[0].includes(" onmouseover=\""));
    assert.ok(inserted[0].includes("&lt;img"));
    assert.ok(inserted[0].includes("&amp; title"));
});

test("database attribute panel escapes names and identifiers", () => {
    const payload = "<img src=x onerror=\"x\"> & '";
    const table = {
        avID: "db\" onmouseover=\"x", avName: payload, blockIDs: [payload],
        keyValues: [{
            key: {id: "key\" onmouseover=\"x", type: "text", name: payload, desc: ""},
            values: [{keyID: "key", blockID: "row", id: "value", type: "text", text: {content: "Plain"}}],
        }],
    };
    let output = "";
    const element = {
        dataset: {}, innerHTML: "existing",
        querySelector: (): null => null,
        querySelectorAll: (): never[] => [],
        insertAdjacentHTML: (_where: string, html: string) => { output = html; },
    };
    const module = load("blockAttr", {
        "../../../util/fetch": {fetchPost: (url: string, _data: unknown, callback: (response: unknown) => void) => {
            if (url.endsWith("getAttributeViewKeys")) { callback({data: [table]}); }
        }},
    });
    module.renderAVAttribute(element, "node", {});
    assert.ok(output.includes("&lt;img"));
    assert.ok(!output.includes("<img"));
    assert.ok(!output.includes(" onmouseover=\""));
    assert.ok(output.includes("Plain"));
});

test("calendar escapes row IDs, field IDs and titles", () => {
    const payload = "x\" onmouseover=\"alert('x') & <img>";
    const body = {
        innerHTML: "",
        querySelector: () => ({addEventListener: () => {}}),
    };
    const element = {
        dataset: {}, firstElementChild: {outerHTML: ""},
        querySelector: (selector: string) => selector === ".av__calendar" ? body : null,
        setAttribute: () => {}, removeAttribute: () => {},
    };
    const module = load("calendar", {
        "./calendarDate": {
            calendarDays: (): string[] => [], localDateKey: () => "2026-01-01",
            calendarDateValue: () => ({isNotEmpty: false}),
        },
        "./render": {genTabHeaderHTML: () => ""},
        "./search": {bindAvSearch: () => {}},
        "./locate": {getAVLocateRequest: (): null => null, finishAVLocate: () => {}},
        "../../../constants": {Constants: {}},
    }, {
        window: {scribli: {config: {readonly: false, system: {workspaceDir: "test"}}, languages: {}}},
        localStorage: {getItem: (): null => null},
    });
    module.renderCalendar(element, {disabled: true, options: {}}, {
        id: "db", viewID: "view",
        view: {columns: [{id: payload, type: "date", name: payload}], rows: [{id: payload, cells: [{valueType: "block", value: {block: {content: payload}}}]}]},
    });
    assert.ok(body.innerHTML.includes("data-calendar-row=\"x&quot; onmouseover=&quot;"));
    assert.ok(body.innerHTML.includes("value=\"x&quot; onmouseover=&quot;"));
    assert.ok(!body.innerHTML.includes("<img>"));
    assert.ok(body.innerHTML.includes("&lt;img"));
});

test("table, gallery and kanban escape stored metadata without escaping rich content", () => {
    const getRowHTML = load("row").getRowHTML;
    const payload = "x\" onmouseover=\"alert('x') & y";
    const cell = {id: payload, valueType: "text", value: {type: "text"}};
    const field = {id: payload, type: "text", name: "<img> & name", desc: payload};
    for (const type of ["table", "gallery", "kanban"]) {
        const row = type === "table" ? {id: payload, cells: [cell]} : {id: payload, values: [cell], coverContent: ""};
        const data = type === "table" ? {columns: [field]} : {fields: [field], coverFrom: 0, displayFieldName: true};
        const html = getRowHTML({type, row, data, rowIndex: 0});
        assert.ok(!html.includes(" onmouseover=\""), type);
        assert.ok(!html.includes("<img>"), type);
        assert.ok(html.includes("<b>rich text</b>"), type);
    }
});
