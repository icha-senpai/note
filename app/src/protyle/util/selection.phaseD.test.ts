import * as assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {ModuleKind, ScriptTarget, transpileModule} from "typescript";

class FakeNode {
    parentNode: FakeElement | null = null;
    childNodes: FakeNode[] = [];
    nodeType: number;
    nodeName: string;
    constructor(type: number, name: string) { this.nodeType = type; this.nodeName = name; }
    get parentElement() { return this.parentNode; }
    get firstChild() { return this.childNodes[0] || null; }
    get nextSibling() {
        if (!this.parentNode) return null;
        const siblings = this.parentNode.childNodes;
        return siblings[siblings.indexOf(this) + 1] || null;
    }
    get textContent(): string { return this.childNodes.map(child => child.textContent).join(""); }
    append(this: FakeElement, ...children: FakeNode[]) {
        children.forEach(child => { child.parentNode = this; this.childNodes.push(child); });
    }
    contains(node: FakeNode): boolean { return node === this || this.childNodes.some(child => child.contains(node)); }
    isEqualNode(node: FakeNode) { return node === this; }
}

class FakeText extends FakeNode {
    constructor(public data: string) { super(3, "#text"); }
    get textContent() { return this.data; }
    cloneNode() { return new FakeText(this.data); }
    get outerHTML() { return this.data; }
}

class FakeElement extends FakeNode {
    attrs: Record<string, string> = {};
    tagName: string;
    constructor(tag: string, attrs: Record<string, string> = {}, children: FakeNode[] = []) {
        super(1, tag.toUpperCase());
        this.tagName = this.nodeName;
        this.attrs = {...attrs};
        this.append(...children);
    }
    get classList() { return {contains: (name: string) => (this.attrs.class || "").split(" ").includes(name)}; }
    get cells() {
        return this.childNodes.filter(child => child.nodeType === 1 &&
            ["TD", "TH"].includes(child.nodeName)) as FakeElement[];
    }
    get rows(): FakeElement[] {
        return this.childNodes.flatMap(child => {
            if (child.nodeType !== 1) return [];
            if (child.nodeName === "TR") return [child as FakeElement];
            if (["THEAD", "TBODY", "TFOOT"].includes(child.nodeName)) return (child as FakeElement).rows;
            return [];
        });
    }
    closest(selector: string): FakeElement | null {
        const tags = selector.split(",").map(tag => tag.trim().toUpperCase());
        return tags.includes(this.tagName) ? this : this.parentElement?.closest(selector) || null;
    }
    querySelector(selector: string): FakeElement | null {
        const tag = selector.toUpperCase();
        for (const child of this.childNodes) {
            if (child.nodeType !== 1) continue;
            if (child.nodeName === tag) return child as FakeElement;
            const descendant = (child as FakeElement).querySelector(selector);
            if (descendant) return descendant;
        }
        return null;
    }
    getAttribute(name: string) { return this.attrs[name] ?? null; }
    cloneNode(deep: boolean): FakeElement {
        return new FakeElement(this.tagName, this.attrs, deep ? this.childNodes.map(child =>
            child instanceof FakeText ? child.cloneNode() : (child as FakeElement).cloneNode(true)) : []);
    }
    get outerHTML(): string {
        const attrs = Object.entries(this.attrs).map(([key, value]) => ` ${key}="${value}"`).join("");
        const children = this.childNodes.map(child => (child as FakeElement | FakeText).outerHTML).join("");
        return `<${this.tagName.toLowerCase()}${attrs}>${children}</${this.tagName.toLowerCase()}>`;
    }
}

const rootOf = (node: FakeNode) => {
    let root = node;
    while (root.parentNode) root = root.parentNode;
    return root;
};

const position = (root: FakeNode, target: FakeNode, offset: number) => {
    let length = 0, found = false;
    const walk = (node: FakeNode) => {
        if (found) return;
        if (node === target) {
            length += node.nodeType === 3 ? offset :
                node.childNodes.slice(0, offset).reduce((sum, child) => sum + child.textContent.length, 0);
            found = true;
        } else if (node.nodeType === 3) {
            length += node.textContent.length;
        } else {
            node.childNodes.forEach(walk);
        }
    };
    walk(root);
    if (!found) throw new Error("range target not in root");
    return length;
};

class FakeRange {
    constructor(public startContainer: FakeNode, public startOffset: number,
                public endContainer: FakeNode, public endOffset: number) {}
    get commonAncestorContainer() {
        let current: FakeNode | null = this.startContainer;
        while (current && !current.contains(this.endContainer)) current = current.parentNode;
        return current;
    }
    cloneRange() { return new FakeRange(this.startContainer, this.startOffset, this.endContainer, this.endOffset); }
    collapse(toStart = false) {
        if (toStart) { this.endContainer = this.startContainer; this.endOffset = this.startOffset; }
        else { this.startContainer = this.endContainer; this.startOffset = this.endOffset; }
    }
    selectNodeContents(node: FakeNode) {
        this.startContainer = node;
        this.startOffset = 0;
        this.endContainer = node;
        this.endOffset = node.nodeType === 3 ? node.textContent.length : node.childNodes.length;
    }
    setStart(node: FakeNode, offset: number) {
        this.startContainer = node;
        this.startOffset = offset;
        if (rootOf(node) !== rootOf(this.endContainer)) {
            this.endContainer = node;
            this.endOffset = offset;
        }
    }
    setEnd(node: FakeNode, offset: number) { this.endContainer = node; this.endOffset = offset; }
    setStartAfter(node: FakeNode) {
        this.setStart(node.parentNode, node.parentNode.childNodes.indexOf(node) + 1);
    }
    cloneContents() { return {querySelectorAll: (): FakeElement[] => []}; }
    toString() {
        const root = rootOf(this.startContainer);
        if (root !== rootOf(this.endContainer)) return "";
        return root.textContent.slice(position(root, this.startContainer, this.startOffset),
            position(root, this.endContainer, this.endOffset));
    }
    insertNode(node: FakeNode) {
        const container = this.startContainer;
        if (container.nodeType === 3) {
            const text = container as FakeText, parent = text.parentNode;
            const index = parent.childNodes.indexOf(text);
            const left = new FakeText(text.data.slice(0, this.startOffset));
            const right = new FakeText(text.data.slice(this.startOffset));
            left.parentNode = parent;
            right.parentNode = parent;
            node.parentNode = parent;
            parent.childNodes.splice(index, 1, left, node, right);
        } else if (container.nodeType === 1) {
            node.parentNode = container as FakeElement;
            container.childNodes.splice(this.startOffset, 0, node);
        } else {
            throw new Error("cannot insert at document");
        }
    }
}

const element = (tag: string, text = "", attrs: Record<string, string> = {}) =>
    new FakeElement(tag, attrs, text ? [new FakeText(text)] : []);

const setup = () => {
    const documentNode = new FakeNode(9, "#document");
    let outsideEnd = false;
    const document = {
        createElement: (tag: string) => element(tag),
        createRange: () => {
            const range = new FakeRange(documentNode, 0, documentNode, 0);
            if (outsideEnd) {
                range.collapse = () => { range.endContainer = documentNode; range.endOffset = 0; };
            }
            return range;
        },
    };
    const exports: any = {};
    const source = readFileSync("src/protyle/util/selection.ts", "utf8");
    const js = transpileModule(source, {compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2020}}).outputText;
    runInNewContext(js, {
        exports, document, Node: {TEXT_NODE: 3, ELEMENT_NODE: 1}, console,
        require: (name: string) => {
            if (name === "../wysiwyg/getBlock") return {
                getContenteditableElement: (node: FakeElement) =>
                    node.classList.contains("table") ? node.querySelector("table") :
                        node.attrs["data-type"] === "NodeParagraph" ? node.firstChild : undefined,
            };
            if (name === "./hasClosest") return {
                hasClosestByTag: (node: FakeNode, tag: string) =>
                    (node.nodeType === 1 ? node as FakeElement : node.parentElement)?.closest(tag) || false,
            };
            return {};
        },
    });
    const header = new FakeElement("tr", {}, [element("th", "Header A"), element("th", "Header B"), element("th", "Header C")]);
    const a = element("td", "Merged A", {rowspan: "2", colspan: "2"});
    const b = element("td", "Cell B");
    const c = element("td", "Cell C");
    const d = element("td", "Cell D"), e = element("td", "Cell E"), f = element("td", "Cell F");
    const rows = [
        new FakeElement("tr", {style: "height: 88px;"}, [a, element("td", "", {class: "fn__none"}), b]),
        new FakeElement("tr", {}, [element("td", "", {class: "fn__none"}), element("td", "", {class: "fn__none"}), c]),
        new FakeElement("tr", {}, [d, e, f]),
    ];
    const table = new FakeElement("table", {}, [new FakeElement("thead", {}, [header]), new FakeElement("tbody", {}, rows)]);
    const node = new FakeElement("div", {class: "table", "data-node-id": "block"}, [table]);
    const protyle = {wysiwyg: {lastHTMLs: {} as Record<string, string>}};
    return {api: exports, documentNode, node, table, header, rows, a, b, c, d, e, f, protyle,
        setOutsideEnd: (value: boolean) => { outsideEnd = value; }};
};

const invoke = (f: ReturnType<typeof setup>, range: FakeRange) => {
    const before = f.node.outerHTML;
    const original = [range.startContainer, range.startOffset, range.endContainer, range.endOffset];
    f.api.setInsertWbrHTML(f.node, range, f.protyle);
    assert.equal(f.node.outerHTML, before);
    assert.deepEqual([range.startContainer, range.startOffset, range.endContainer, range.endOffset], original);
    return f.protyle.wysiwyg.lastHTMLs.block;
};

test("cross-cell range records the marker at the final body cell and preserves table styles", () => {
    const f = setup();
    const result = invoke(f, new FakeRange(f.a, 0, f.f, f.f.childNodes.length));
    assert.match(result, /<td>Cell F<wbr><\/wbr><\/td>/);
    assert.match(result, /style="height: 88px;"/);
    assert.match(result, /rowspan="2" colspan="2">Merged A<\/td>/);
    assert.equal((result.match(/<wbr>/g) || []).length, 1);
    assert.match(result, /<td>Cell D<\/td><td>Cell E<\/td>/);
});

test("header-to-body and same-cell ranges use their local end offsets", () => {
    const f = setup();
    let result = invoke(f, new FakeRange(f.header.cells[0].firstChild, 2, f.b.firstChild, 4));
    assert.match(result, /<td>Cell<wbr><\/wbr> B<\/td>/);
    result = invoke(f, new FakeRange(f.f.firstChild, 1, f.f.firstChild, 4));
    assert.match(result, /<td>Cell<wbr><\/wbr> F<\/td>/);
    result = invoke(f, new FakeRange(f.f.firstChild, 2, f.f.firstChild, 2));
    assert.match(result, /<td>Ce<wbr><\/wbr>ll F<\/td>/);
});

test("physical cells ignore other row children", () => {
    const f = setup();
    const extra = element("template");
    extra.parentNode = f.rows[2];
    f.rows[2].childNodes.splice(1, 0, extra);
    const result = invoke(f, new FakeRange(f.a.firstChild, 0, f.f.firstChild, 6));
    assert.match(result, /<td>Cell F<wbr><\/wbr><\/td>/);
});

test("fallback, missing rows and outside clone ranges never insert outside the clone", () => {
    const f = setup();
    const trailing = element("div", "Outside endpoint");
    f.node.append(trailing);
    let result = invoke(f, new FakeRange(f.a.firstChild, 0, trailing.firstChild, 15));
    assert.doesNotMatch(result, /<wbr>/);
    const row = f.rows[2], parent = row.parentNode;
    parent.childNodes.splice(parent.childNodes.indexOf(row), 1);
    result = invoke(f, new FakeRange(f.a.firstChild, 0, f.f.firstChild, 6));
    assert.doesNotMatch(result, /<wbr>/);
    const g = setup();
    g.setOutsideEnd(true);
    result = invoke(g, new FakeRange(g.a.firstChild, 0, g.f.firstChild, 6));
    assert.doesNotMatch(result, /<wbr>/);
    const missingClone = setup();
    const clone = missingClone.node.cloneNode.bind(missingClone.node);
    missingClone.node.cloneNode = deep => {
        const copy = clone(deep);
        copy.querySelector("table").rows[3].childNodes.pop();
        return copy;
    };
    result = invoke(missingClone, new FakeRange(missingClone.a.firstChild, 0, missingClone.f.firstChild, 6));
    assert.doesNotMatch(result, /<wbr>/);
});

test("nested end cell keeps the start-cell fallback", () => {
    const f = setup();
    const nestedCell = element("td", "Nested end");
    const nestedTable = new FakeElement("table", {}, [new FakeElement("tbody", {}, [new FakeElement("tr", {}, [nestedCell])])]);
    f.f.append(nestedTable);
    const result = invoke(f, new FakeRange(f.a.firstChild, 0, nestedCell.firstChild, 10));
    assert.doesNotMatch(result, /<wbr>/);
});

test("non-table snapshots retain existing behavior", () => {
    const f = setup();
    const text = element("span", "Paragraph");
    const paragraph = new FakeElement("div", {"data-type": "NodeParagraph", "data-node-id": "paragraph"}, [text]);
    const range = new FakeRange(text.firstChild, 0, text.firstChild, 4);
    const before = paragraph.outerHTML;
    f.api.setInsertWbrHTML(paragraph, range, f.protyle);
    assert.equal(paragraph.outerHTML, before);
    assert.match(f.protyle.wysiwyg.lastHTMLs.paragraph, /Para<wbr><\/wbr>graph/);
});
