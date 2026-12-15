import * as assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {ModuleKind, ScriptTarget, transpileModule} from "typescript";
import {escapeAttr, escapeHtml} from "../../util/escape";

class Classes {
    values = new Set<string>();
    add(value: string) { this.values.add(value); }
    remove(value: string) { this.values.delete(value); }
    contains(value: string) { return this.values.has(value); }
}

class Cell {
    style = {textAlign: ""};
    tagName: string;
    parentElement: Row;
    rowSpan = 1;
    colSpan = 1;
    classList = new Classes();
    attrs: Record<string, string> = {};
    innerHTML: string;
    isConnected = true;
    offsetLeft = 0;
    offsetWidth = 100;
    constructor(text: string, tag = "TD", rowSpan = 1, colSpan = 1, hidden = false) {
        this.tagName = tag;
        this.innerHTML = text;
        this.rowSpan = rowSpan;
        this.colSpan = colSpan;
        if (rowSpan !== 1) this.attrs.rowspan = String(rowSpan);
        if (colSpan !== 1) this.attrs.colspan = String(colSpan);
        if (hidden) this.classList.add("fn__none");
    }
    get previousElementSibling() {
        const i = this.parentElement.cells.indexOf(this);
        return i > 0 ? this.parentElement.cells[i - 1] : null;
    }
    get attributes() { return Object.entries(this.attrs).map(([name, value]) => ({name, value})); }
    getAttribute(name: string) { return this.attrs[name] ?? null; }
    setAttribute(name: string, value: string) { this.attrs[name] = value; }
    removeAttribute(name: string) { delete this.attrs[name]; }
    closest(name: string) { return name === "table" ? this.parentElement.parentElement.table : null; }
    getBoundingClientRect() { return {left: 100, right: 200}; }
    cloneNode() {
        const copy = new Cell(this.innerHTML, this.tagName, this.rowSpan, this.colSpan);
        copy.attrs = {...this.attrs};
        if (this.classList.contains("fn__none")) copy.classList.add("fn__none");
        return copy;
    }
    get outerHTML() {
        const attrs = {...this.attrs};
        if (this.classList.contains("fn__none")) attrs.class = "fn__none";
        const htmlAttrs = Object.entries(attrs).map(([key, value]) => ` ${key}="${escapeAttr(escapeHtml(value))}"`).join("");
        return `<${this.tagName.toLowerCase()}${htmlAttrs}>${this.innerHTML}</${this.tagName.toLowerCase()}>`;
    }
}

class Row {
    tagName = "TR";
    parentElement: Section;
    isConnected = true;
    style = {height: "", background: "", removeProperty: (name: string) => {
        if (name === "height") this.style.height = "";
    }};
    constructor(public cells: Cell[], public rowStyle = "") {
        cells.forEach(cell => { cell.parentElement = this; });
    }
    closest(name: string) { return name === "table" ? this.parentElement.table : null; }
    getAttribute(name: string) { return name === "style" ? this.rowStyle || null : null; }
    removeAttribute(name: string) { if (name === "style") this.rowStyle = ""; }
}

class Section {
    constructor(public table: Table, public tagName: string, public rows: Row[]) {
        rows.forEach(row => { row.parentElement = this; });
    }
}

class Table {
    sections: Section[] = [];
    extraRows: Row[] = [];
    rows: Row[] = [];
    append(tag: string, rows: Row[]) {
        const section = new Section(this, tag, rows);
        this.sections.push(section);
        this.rows.push(...rows);
        return section;
    }
    querySelectorAll(name: string) { return name === "tr" ? [...this.rows, ...this.extraRows] : []; }
}

class FakeButton {
    listeners: Array<() => void> = [];
    addEventListener(_type: string, callback: () => void) { this.listeners.push(callback); }
    click() { this.listeners.forEach(callback => callback()); }
}

class FakeInput {
    value = "";
    badInput = false;
    reported = 0;
    selected = false;
    checkValidity() {
        if (this.badInput) return false;
        if (this.value === "") return true;
        const value = Number(this.value);
        return Number.isInteger(value) && value >= 0 && value <= 10000;
    }
    reportValidity() { this.reported++; return this.checkValidity(); }
    select() { this.selected = true; }
}

class FakeDialog {
    static latest: FakeDialog;
    input = new FakeInput();
    buttons = [new FakeButton(), new FakeButton()];
    destroyed = false;
    element = {
        querySelector: () => this.input,
        querySelectorAll: () => this.buttons,
    };
    constructor(public options: any) { FakeDialog.latest = this; }
    bindInput() {}
    destroy() { this.destroyed = true; this.options.destroyCallback?.(); }
}

const fixture = () => {
    const transactions: Array<{before: string, after: string}> = [];
    const focused: any[] = [];
    const window = {scribli: {config: {readonly: false}, languages: {
        tableRowHeight: "Row height",
        tableRowHeightTip: "Height in pixels. Set 0 for automatic height.",
        cancel: "Cancel", confirm: "Confirm",
    }, menus: {menu: {remove() {}}}}};
    const exports: any = {};
    const source = readFileSync("src/protyle/util/table.ts", "utf8") + "\nexport const phaseDPrivate = {buildTableGrid};";
    const js = transpileModule(source, {compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2020}}).outputText;
    const document = {createElement: (name: string) => name === "wbr" ? {} : new Cell("", name.toUpperCase())};
    runInNewContext(js, {
        exports, window, document, console,
        require: (name: string) => {
            switch (name) {
                case "../wysiwyg/transaction":
                    return {updateTransaction: (_p: any, node: any, before: string) => transactions.push({before, after: node.outerHTML})};
                case "./selection":
                    return {focusByRange: (range: any) => focused.push(range), focusByWbr: (_node: any, range: any) => focused.push(range)};
                case "../../util/escape": return {escapeAttr, escapeHtml};
                case "../../util/functions": return {isMobile: () => false};
                case "../../dialog": return {Dialog: FakeDialog};
                default: return {};
            }
        },
    });
    return {api: exports, window, transactions, focused};
};

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));

test("paste extends the body below the last cell without growing columns", () => {
    const table = new Table();
    const anchor = new Cell("last");
    anchor.style.textAlign = "right";
    const body = table.append("TBODY", [new Row([new Cell("keep"), anchor])]);
    Object.assign(table, {tBodies: [body]});
    Object.assign(body, {insertRow() {
        const row = new Row([]);
        row.parentElement = body;
        table.rows.push(row);
        return {insertCell() {
            const cell = new Cell("");
            cell.parentElement = row;
            row.cells.push(cell);
            return cell;
        }};
    }});
    const targets = fixture().api.tablePasteTargets(table, anchor, anchor, 3);
    assert.deepEqual(plain(targets.map((target: any) => [target.row, target.col, target.cell.style.textAlign])),
        [[0, 0, "right"], [1, 0, "right"], [2, 0, "right"]]);
    assert.deepEqual(table.rows.map(row => row.cells.length), [2, 2, 2]);
    assert.equal(table.rows[0].cells[0].innerHTML, "keep");
});

test("row height changes only when editable and preserves other styles", () => {
    const f = fixture();
    const row = new Row([]);
    row.style.background = "red";
    const node = {
        isConnected: true, contains: (value: any) => value === row,
        get outerHTML() { return `<table height="${row.style.height}" background="${row.style.background}"></table>`; },
    };
    const root = {isConnected: true, contains: (value: any) => value === node || value === row};
    const protyle = {disabled: false, wysiwyg: {element: root}};
    const range = {startContainer: row, endContainer: row};
    assert.equal(f.api.setTableRowHeight(protyle, node, row, 72, range), true);
    assert.equal(row.style.height, "72px");
    assert.equal(row.style.background, "red");
    assert.deepEqual(f.transactions[0], {before: '<table height="" background="red"></table>', after: '<table height="72px" background="red"></table>'});
    assert.equal(f.api.setTableRowHeight(protyle, node, row, 72, range), false);
    for (const invalid of [-1, NaN, Infinity, 1.5, 10001]) {
        assert.equal(f.api.setTableRowHeight(protyle, node, row, invalid, range), false);
    }
    f.window.scribli.config.readonly = true;
    assert.equal(f.api.setTableRowHeight(protyle, node, row, 0, range), false);
    f.window.scribli.config.readonly = false;
    protyle.disabled = true;
    assert.equal(f.api.setTableRowHeight(protyle, node, row, 0, range), false);
    protyle.disabled = false;
    row.isConnected = false;
    assert.equal(f.api.setTableRowHeight(protyle, node, row, 0, range), false);
    row.isConnected = true;
    node.isConnected = false;
    assert.equal(f.api.setTableRowHeight(protyle, node, row, 0, range), false);
    node.isConnected = true;
    const detachedEditor = {disabled: false, wysiwyg: {element: {isConnected: true, contains: () => false}}};
    assert.equal(f.api.setTableRowHeight(detachedEditor, node, row, 0, range), false);
    assert.equal(f.api.setTableRowHeight(protyle, node, row, 0, range), true);
    assert.equal(row.style.height, "");
    assert.equal(row.style.background, "red");
    assert.equal(f.transactions.length, 2);
    assert.equal(f.focused.length, 2);
    assert.equal(f.api.setTableRowHeight(protyle, node, row, 0, range), false);
    assert.equal(f.api.setTableRowHeight(protyle, node, row, 73, {startContainer: {}, endContainer: {}}), true);
    assert.equal(f.focused.length, 2);
});

test("row-height dialog saves only on valid confirmation and captures the current HTML", () => {
    const f = fixture();
    const row = new Row([]);
    row.style.height = "71.6px";
    let otherContent = "before";
    const node = {
        isConnected: true, contains: (value: any) => value === row,
        get outerHTML() { return `<table height="${row.style.height}">${otherContent}</table>`; },
    };
    const root = {isConnected: true, contains: (value: any) => value === node || value === row};
    const protyle = {disabled: false, wysiwyg: {element: root}};
    const range = {startContainer: row, endContainer: row};
    f.api.openTableRowHeightDialog(protyle, node, row, range);
    let dialog = FakeDialog.latest;
    assert.equal(dialog.input.value, "72");
    assert.equal(dialog.input.selected, true);
    assert.match(dialog.options.content, /min="0" max="10000" step="1"/);
    dialog.input.value = "80";
    assert.equal(f.transactions.length, 0);
    dialog.buttons[0].click();
    assert.equal(dialog.destroyed, true);
    assert.equal(row.style.height, "71.6px");
    assert.equal(f.transactions.length, 0);
    f.api.openTableRowHeightDialog(protyle, node, row, range);
    dialog = FakeDialog.latest;
    dialog.input.value = "2.5";
    dialog.buttons[1].click();
    assert.equal(dialog.input.reported, 1);
    assert.equal(dialog.destroyed, false);
    assert.equal(f.transactions.length, 0);
    otherContent = "concurrent edit";
    dialog.input.value = "72";
    dialog.buttons[1].click();
    assert.equal(dialog.destroyed, true);
    assert.equal(row.style.height, "72px");
    assert.deepEqual(f.transactions[0], {before: '<table height="71.6px">concurrent edit</table>', after: '<table height="72px">concurrent edit</table>'});
    f.api.openTableRowHeightDialog(protyle, node, row, range);
    dialog = FakeDialog.latest;
    dialog.input.value = "";
    row.isConnected = false;
    dialog.buttons[1].click();
    assert.equal(row.style.height, "72px");
    assert.equal(f.transactions.length, 1);
    row.isConnected = true;
    f.api.openTableRowHeightDialog(protyle, node, row, range);
    dialog = FakeDialog.latest;
    dialog.buttons[1].click();
    assert.equal(f.transactions.length, 1);
    row.style.height = "3em";
    f.api.openTableRowHeightDialog(protyle, node, row, range);
    dialog = FakeDialog.latest;
    assert.equal(dialog.input.value, "");
    dialog.buttons[1].click();
    assert.equal(row.style.height, "");
    assert.equal(f.transactions.length, 2);
    const outsideRange = {startContainer: {}, endContainer: {}};
    const count = f.focused.length;
    f.api.openTableRowHeightDialog(protyle, node, row, outsideRange);
    FakeDialog.latest.buttons[0].click();
    assert.equal(f.focused.length, count);
});

test("sparse grid excludes nested rows and preserves merged coordinates and styles", () => {
    const f = fixture();
    const table = new Table();
    const a = new Cell("A", "TD", 2, 2);
    const b = new Cell("B");
    const c = new Cell("C");
    table.append("TBODY", [
        new Row([a, new Cell("", "TD", 1, 1, true), b], "height: 72px; color: red"),
        new Row([new Cell("", "TD", 1, 1, true), new Cell("", "TD", 1, 1, true), c]),
    ]);
    const nested = new Table();
    const inner = new Row([new Cell("inner")]);
    nested.append("TBODY", [inner]);
    table.extraRows.push(inner);
    const cells = f.api.getTableRangeCells(table);
    assert.deepEqual(plain(cells.map((item: any) => [item.cell.innerHTML, item.row, item.col])), [["A", 0, 0], ["B", 0, 2], ["C", 1, 2]]);
    const html = f.api.getTableRangeHTML(table, a, c);
    assert.match(html, /<tr style="height: 72px; color: red">/);
    assert.match(html, /rowspan="2" colspan="2"/);
    assert.equal((html.match(/class="fn__none"/g) || []).length, 3);
    assert.doesNotMatch(html, /inner/);
});

test("sparse grid handles ordinary rows, concurrent spans and row groups", () => {
    const f = fixture();
    const ordinary = new Table();
    ordinary.append("TBODY", [new Row([new Cell("a"), new Cell("b")]), new Row([new Cell("c"), new Cell("d")])]);
    assert.deepEqual(plain(f.api.getTableRangeCells(ordinary).map((c: any) => [c.row, c.col])), [[0, 0], [0, 1], [1, 0], [1, 1]]);

    const table = new Table();
    table.append("TBODY", [
        new Row([new Cell("A", "TD", 3), new Cell("B", "TD", 2), new Cell("C")]),
        new Row([new Cell("", "TD", 1, 1, true), new Cell("", "TD", 1, 1, true), new Cell("D")]),
        new Row([new Cell("", "TD", 1, 1, true), new Cell("E"), new Cell("F")]),
    ]);
    assert.deepEqual(plain(f.api.getTableRangeCells(table).map((c: any) => [c.cell.innerHTML, c.row, c.col])),
        [["A", 0, 0], ["B", 0, 1], ["C", 0, 2], ["D", 1, 2], ["E", 2, 1], ["F", 2, 2]]);

    const grouped = new Table();
    const zero = new Cell("zero", "TD", 0);
    grouped.append("TBODY", [new Row([zero, new Cell("first")]), new Row([new Cell("second")])]);
    grouped.append("TBODY", [new Row([new Cell("next")])]);
    assert.deepEqual(plain(f.api.getTableRangeCells(grouped).map((c: any) => [c.cell.innerHTML, c.row, c.col])),
        [["zero", 0, 0], ["first", 0, 1], ["second", 1, 1], ["next", 2, 0]]);
    const huge = new Cell("huge", "TD", 65534, 1000);
    huge.attrs.rowspan = "9999999999999";
    huge.attrs.colspan = "9999999999999";
    const extreme = new Table();
    extreme.append("TBODY", [new Row([huge]), new Row([])]);
    const infos = f.api.phaseDPrivate.buildTableGrid(extreme).cellInfos;
    assert.equal(infos[0].rowspan, 2);
    assert.equal(infos[0].colspan, 1000);
    assert.equal(infos.length, 1);
});

test("partial selection clips merges and escapes source row style", () => {
    const f = fixture();
    const table = new Table();
    const spanning = new Cell("A", "TD", 3, 2);
    const first = new Cell("B");
    const last = new Cell("C");
    table.append("TBODY", [
        new Row([spanning, new Cell("prior")]),
        new Row([first], 'height: 40px; --x: "a<&"'),
        new Row([new Cell("middle")]),
        new Row([new Cell("row-3"), last, new Cell("after")]),
    ]);
    const html = f.api.getTableRangeHTML(table, first, last);
    assert.match(html, /style="height: 40px; --x: &quot;a&lt;&amp;&quot;"/);
    assert.match(html, /<th rowspan="2">A<\/th>/);
    assert.doesNotMatch(html, /colspan="2"/);
    assert.match(html, />B</);
    assert.match(html, />C</);
});

test("alignment discovers columns in selected row before visiting earlier rows", () => {
    const f = fixture();
    const table = new Table();
    const rows = Array.from({length: 300}, (_, index) => new Row([
        new Cell(`${index}-0`), new Cell(`${index}-1`), new Cell(`${index}-2`),
    ]));
    rows[299].cells[1].classList.add("fn__none");
    table.append("TBODY", rows);
    const selected = rows[299];
    const first = selected.cells[0], last = selected.cells[2];
    const access: number[] = [];
    rows.forEach((row, index) => {
        const cells = row.cells;
        Object.defineProperty(row, "cells", {get: () => { access.push(index); return cells; }});
    });
    const node = {querySelector: () => table, outerHTML: "<table/>"};
    const range = {insertNode: (): void => {}};
    f.api.setTableAlign({}, [first, last], node, "center", range);
    assert.equal(access[0], 299);
    assert.equal(rows[0].cells[0].getAttribute("align"), "center");
    assert.equal(rows[0].cells[1].getAttribute("align"), null);
    assert.equal(rows[0].cells[2].getAttribute("align"), "center");
    assert.equal(f.transactions.length, 1);
    assert.equal(f.focused.length, 1);
    f.api.setTableAlign({}, [], node, "left", range);
    assert.equal(f.transactions.length, 1);
    const foreign = new Table();
    const other = new Cell("other");
    foreign.append("TBODY", [new Row([other])]);
    f.api.setTableAlign({}, [other], node, "left", range);
    assert.equal(f.transactions.length, 1);
});

test("alignment handles headers, hidden physical cells and irregular body rows", () => {
    const f = fixture();
    const table = new Table();
    const header = new Row([new Cell("h0", "TH"), new Cell("h1", "TH"), new Cell("h2", "TH")]);
    const body = new Row([new Cell("v0"), new Cell("", "TD", 1, 1, true), new Cell("v2")]);
    const irregular = new Row([new Cell("only")]);
    table.append("THEAD", [header]);
    table.append("TBODY", [body, irregular]);
    const node = {querySelector: () => table, outerHTML: "<table/>"};
    const range = {insertNode: (): void => {}};
    f.api.setTableAlign({}, [body.cells[1], body.cells[2]], node, "", range);
    assert.equal(header.cells[1].getAttribute("align"), "");
    assert.equal(header.cells[2].getAttribute("align"), "");
    assert.equal(body.cells[1].getAttribute("align"), "");
    assert.equal(irregular.cells[0].getAttribute("align"), null);
    assert.equal(f.transactions.length, 1);
    f.api.setTableAlign({}, [{parentElement: body.cells[0]}], node, "left", range);
    assert.equal(f.transactions.length, 1);
});

test("resize hover reads layout only near an edge and skips unchanged writes", () => {
    const f = fixture();
    let reads = 0, writes = 0;
    const attrs: Record<string, string> = {};
    const parentStyle = new Proxy({left: ""}, {set(target, key: string, value) {
        writes++;
        return Reflect.set(target, key, value);
    }});
    const resize = {
        parentElement: {style: parentStyle},
        getAttribute: (key: string) => attrs[key] ?? null,
        removeAttribute: (key: string) => { writes++; delete attrs[key]; },
        setAttribute: (key: string, value: string) => { writes++; attrs[key] = value; },
    };
    const colgroup = {get clientHeight() { reads++; return 300; }};
    const caption = {style: {captionSide: "top"}, get clientHeight() { reads++; return 20; }};
    const table = {
        offsetLeft: 40,
        getAttribute: () => "true",
        querySelector: (name: string) => name === "colgroup" ? colgroup : caption,
    };
    const block = {
        isConnected: true, style: {textAlign: "center"}, firstElementChild: {scrollLeft: 15},
        querySelector: (name: string) => name === "table" ? table : resize,
    };
    const previous: {previousElementSibling: null} = {previousElementSibling: null};
    const cell = {
        isConnected: true, previousElementSibling: previous, offsetLeft: 100, offsetWidth: 70, colSpan: 2,
        closest: () => table, getBoundingClientRect: () => ({left: 100, right: 200}),
    };
    f.api.updateTableResizeHandle(block, cell, 150);
    assert.equal(reads, 0);
    assert.equal(writes, 0);
    f.api.updateTableResizeHandle(block, cell, 199);
    assert.equal(reads, 2);
    assert.equal(parentStyle.left, "40px");
    assert.equal(attrs["data-col-index"], "2");
    assert.equal(attrs["data-left"], "167");
    assert.equal(attrs.style, "top:20px;height:300px;left: 152px;display:block");
    const initialWrites = writes;
    f.api.updateTableResizeHandle(block, cell, 199);
    assert.equal(writes, initialWrites);
    caption.style.captionSide = "bottom";
    block.style.textAlign = "right";
    f.api.updateTableResizeHandle(block, cell, 101);
    assert.equal(attrs["data-col-index"], "0");
    assert.equal(attrs["data-left"], "97");
    assert.equal(attrs.style, "top:0px;height:300px;left: 82px;display:block");
    const beforeLeaving = reads;
    f.api.updateTableResizeHandle(block, cell, 150);
    assert.equal(attrs.style, undefined);
    assert.equal(reads, beforeLeaving);
    f.window.scribli.config.readonly = true;
    const oldWrites = writes;
    f.api.updateTableResizeHandle(block, cell, 199);
    f.api.updateTableResizeHandle(null, null, 199);
    assert.equal(writes, oldWrites);
});
