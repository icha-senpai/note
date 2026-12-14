import {genEmptyElement} from "../block/util";
import {Dialog} from "../dialog";
import {confirmDialog} from "../dialog/confirmDialog";
import {Protyle} from "../protyle";
import type {BranchRow} from "./branches";

interface ManuscriptChange {
    id?: string;
    clientID?: string;
    action: "update" | "insert" | "delete" | "reset";
    target?: string;
    after?: string;
    text?: string;
    format?: string;
}

interface Manuscript {
    root: string;
    rows: BranchRow[];
    save: (changes: ManuscriptChange[]) => Promise<boolean>;
}

export const openBranchManuscript = (notebook: string, root: string, rows: BranchRow[], save: Manuscript["save"]) =>
    openBranchEditor(notebook, "", false, "", undefined, {root, rows, save});

// Project pending placements without mutating the original baseline order.
const manuscriptRows = ({root, rows}: Manuscript) => {
    const children = new Map<string, BranchRow[]>();
    const placed = new Set<string>();
    const result: Array<{row: BranchRow; depth: number}> = [];
    for (const row of rows) {
        if (row.action === "delete") continue;
        const parent = (row.action === "insert" || row.action === "move") ? row.target || root : row.parent || root;
        if (!children.has(parent)) children.set(parent, []);
        const list = children.get(parent);
        if (row.action === "insert" || row.action === "move") {
            const index = row.after ? list.findIndex(item => item.id === row.after) : -1;
            if (!row.after || index !== -1) list.splice(index + 1, 0, row);
            else list.push(row);
        } else list.push(row);
    }
    for (const list of children.values()) {
        for (const row of list.slice()) {
            if (!row.after || !["insert", "move"].includes(row.action)) continue;
            if (!list.some(item => item.id === row.after)) continue;
            list.splice(list.indexOf(row), 1);
            list.splice(list.findIndex(item => item.id === row.after) + 1, 0, row);
        }
    }
    const visit = (parent: string, depth: number) => {
        for (const row of children.get(parent) || []) {
            if (placed.has(row.id)) continue;
            placed.add(row.id);
            result.push({row, depth});
            visit(row.id, depth + 1);
        }
    };
    visit(root, 0);
    return result;
};

// Keep the editable DOM separate from live block IDs and the document undo log.
export const openBranchEditor = (notebook: string, source: string, markdown: boolean, kind: string,
                                 apply: (value: string) => void, manuscript?: Manuscript) => {
    const lang = window.scribli.languages;
    let closed = false;
    const clear = () => {
        if (closed) return;
        closed = true;
        window.removeEventListener("scribli:closeNotebook", lock);
        window.removeEventListener("keydown", escape, true);
        editor.destroy();
        host.replaceChildren();
    };
    const lock = (event: CustomEvent<string>) => {
        if (event.detail === notebook && !closed) {
            clear();
            dialog.destroy();
        }
    };
    const cancel = () => {
        if (serialize() === original) dialog.destroy();
        else confirmDialog(lang.documentBranches, lang.branchDiscard, () => dialog.destroy());
    };
    const escape = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || window.scribli.dialogs.at(-1) !== dialog) return;
        event.stopImmediatePropagation();
        event.preventDefault();
        cancel();
    };
    const dialog = new Dialog({
        title: `${lang.documentBranches} / ${manuscript ? lang.branchManuscript : lang.wysiwyg}`,
        width: "min(920px, 92vw)", height: "72vh", disableClose: true,
        content: `<div class="history__branch-editor fn__flex-column">
            ${manuscript ? `<div class="ft__on-surface">${lang.branchManuscriptHelp}</div>` : ""}
            <div class="fn__flex-1"></div>
            <div class="b3-dialog__action">
                <span role="status" class="ft__error fn__flex-1"></span>
                <button class="b3-button b3-button--cancel">${lang.cancel}</button>
                <button class="b3-button">${manuscript ? lang.branchSave : lang.apply}</button>
            </div>
        </div>`,
        destroyCallback: clear,
    });
    const host = dialog.element.querySelector<HTMLElement>(".history__branch-editor > .fn__flex-1");
    const editor = new Protyle(window.scribli.ws.app, host, {
        lite: true, blockId: "", notebookId: notebook,
        render: {title: false, background: false, breadcrumb: false, scroll: false, gutter: false},
    });
    const {wysiwyg, lute} = editor.protyle;
    const body = wysiwyg.element;
    body.replaceChildren();
    const makeBlock = (source: string, markdown: boolean, kind: string) => {
        if (markdown && source) {
            const template = document.createElement("template");
            template.innerHTML = window.DOMPurify.sanitize(lute.Md2BlockDOM(source), {
                ADD_ATTR: ["contenteditable", "spellcheck"], FORBID_TAGS: ["iframe", "object", "embed", "style"],
            });
            template.content.querySelectorAll<HTMLElement>("[data-node-id]").forEach(block => block.dataset.nodeId = Lute.NewNodeID());
            if (template.content.childElementCount === 1) return template.content.firstElementChild as HTMLElement;
        }
        const paragraph = genEmptyElement(false, false);
        paragraph.firstElementChild.textContent = source;
        if (kind.startsWith("NodeHeading:")) {
            paragraph.className = "h" + kind.split(":")[1];
            paragraph.dataset.subtype = paragraph.className;
            paragraph.dataset.type = "NodeHeading";
        }
        return paragraph;
    };
    const known = new Map<string, {row: BranchRow; initial: string; protectedBlock: boolean}>();
    const read = (block: Element) => lute.BlockDOM2StdMd(block.outerHTML).trim();
    if (manuscript) {
        for (const {row, depth} of manuscriptRows(manuscript)) {
            const protectedBlock = row.baseFormat === "native" || row.action === "move" || row.action === "resource" ||
                ["conflict", "unavailable", "applied"].includes(row.state);
            const block = makeBlock(row.proposed, row.format === "markdown" && !protectedBlock, row.kind);
            if (protectedBlock) {
                block.firstElementChild.setAttribute("contenteditable", "false");
                block.dataset.branchProtected = "true";
                if (row.baseFormat === "native") block.firstElementChild.textContent = row.kind.split(":")[0];
            }
            if (depth) block.style.marginInlineStart = `${Math.min(depth, 10) * 18}px`;
            body.append(block);
            known.set(block.dataset.nodeId, {row, initial: read(block), protectedBlock});
        }
    } else {
        body.append(makeBlock(source, markdown, kind));
    }
    const serialize = () => lute.BlockDOM2StdMd(body.innerHTML).trim();
    const original = serialize();
    const [cancelButton, applyButton] = Array.from(dialog.element.querySelectorAll<HTMLButtonElement>(".b3-dialog__action button"));
    cancelButton.onclick = cancel;
    const collect = () => {
        const changes: ManuscriptChange[] = [];
        const seen = new Set<string>();
        const order = Array.from(known.keys());
        let cursor = -1;
        let after = "";
        let target = manuscript.root;
        for (const block of Array.from(body.children)) {
            const id = block.getAttribute("data-node-id");
            const entry = known.get(id);
            const text = read(block);
            if (!entry) {
                if (!text) throw new Error(lang.branchEmptyBlock);
                const clientID = `draft:${changes.length}`;
                changes.push({action: "insert", clientID, text, format: "markdown", after, target});
                after = clientID;
                continue;
            }
            const {row, initial, protectedBlock} = entry;
            cursor = order.indexOf(id, cursor + 1);
            if (cursor < 0 || seen.has(id)) throw new Error(lang.branchProtected);
            seen.add(id);
            target = row.target || row.parent || manuscript.root;
            after = row.id;
            if (text === initial) continue;
            if (protectedBlock) throw new Error(lang.branchProtected);
            changes.push({id: row.id, action: "update", text, format: text ? "markdown" : "text", after: row.after, target: row.target});
        }
        for (const [id, {row, protectedBlock}] of known) {
            if (seen.has(id)) continue;
            if (protectedBlock) throw new Error(lang.branchProtected);
            changes.push({id: row.id, action: row.action === "insert" ? "reset" : "delete"});
        }
        return changes;
    };
    applyButton.onclick = async () => {
        if (closed) return;
        if (manuscript) {
            dialog.element.inert = true;
            try {
                const changes = collect();
                if ((!changes.length || await manuscript.save(changes)) && !closed) dialog.destroy();
            } catch (error) {
                dialog.element.querySelector("[role=status]").textContent = error.message;
            } finally {
                dialog.element.inert = false;
            }
            return;
        }
        const value = serialize();
        if (body.children.length > 1 || !value) {
            dialog.element.querySelector("[role=status]").textContent = lang.branchSingleBlock;
            return;
        }
        if (value !== original) apply(value);
        dialog.destroy();
    };
    window.addEventListener("scribli:closeNotebook", lock);
    window.addEventListener("keydown", escape, true);
    body.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
};
