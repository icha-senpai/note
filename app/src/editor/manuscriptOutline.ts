import {confirmDialog} from "../dialog/confirmDialog";
import type {Book} from "../manuscripts";
import {escapeHtml} from "../util/escape";
import {manuscriptMenu} from "./manuscriptMenu";

type Part = Book["sections"][number];
type Node = {name?: string; children?: Node[]; part?: Part};

export const outlineKey = (book: Pick<Book, "sections" | "emptyFolders">) => JSON.stringify([
    (book.emptyFolders || []).map(f => [f.name, f.index]),
    (book.sections || []).map(p => [p.id, p.folder || "", p.heading, p.scene, p.pinned, p.exclude])]);

// Keep the publication order flat. A folder is one consecutive run, not a
// lookup by name: older manuscripts may reuse a label in different places.
export const outlineNodes = (book: Book) => {
    const roots: Node[] = [];
    const empty = new Map<number, Node[]>();
    for (const f of book.emptyFolders || []) {
        const index = Math.min(f.index, book.sections.length);
        if (!empty.has(index)) empty.set(index, []);
        empty.get(index).push({name: f.name, children: []});
    }
    book.sections.forEach((part, i) => {
        roots.push(...empty.get(i) || []);
        if (!part.folder) roots.push({part});
        else {
            if (roots.at(-1)?.name !== part.folder) roots.push({name: part.folder, children: []});
            roots.at(-1).children.push({part});
        }
    });
    roots.push(...empty.get(book.sections.length) || []);
    return roots;
};

export const flattenOutline = (roots: Node[]) => {
    const sections: Part[] = [];
    const emptyFolders: Book["emptyFolders"] = [];
    for (const node of roots) {
        if (node.part) sections.push({...node.part, folder: ""});
        else if (!node.children.length) emptyFolders.push({index: sections.length, name: node.name});
        else node.children.forEach(child => sections.push({...child.part, folder: node.name}));
    }
    return {sections, emptyFolders};
};

export const renderOutline = (outline: HTMLElement, book: Book, active: Part, writable: boolean,
    label: (part: Part, index: number) => string, open: (id: string) => void,
    commit: (plan: ReturnType<typeof flattenOutline>) => void,
    tools: (mode: "settings" | "notes" | "history" | "branches" | "knowledge", id: string) => void) => {
    const lang = window.scribli.languages;
    const roots = outlineNodes(book);
    const folders = roots.filter(node => node.children);
    const collapsed = new Set(Array.from(outline.querySelectorAll<HTMLDetailsElement>("details:not([open])"), el => el.dataset.name));
    outline.replaceChildren();
    let dragging: Node;
    let marked: HTMLElement;
    const clear = () => {
        if (marked) delete marked.dataset.drop;
        marked = undefined;
    };
    const parent = (node: Node) => folders.find(folder => folder.children.includes(node))?.children || roots;
    const apply = (node: Node, destination?: Node[], index = destination?.length) => {
        const from = parent(node);
        const position = from.indexOf(node);
        if (position < 0 || (node.children && destination && destination !== roots)) return;
        // Build the proposed order separately so a rejected save leaves every
        // drag target and menu bound to the last acknowledged order.
        const copy = new Map<Node[], Node[]>([roots, ...folders.map(f => f.children)].map(list => [list, list.slice()]));
        copy.get(from).splice(position, 1);
        if (destination) {
            copy.get(destination).splice(index - Number(from === destination && position < index), 0, node);
        } else if (node.children) {
            copy.get(roots).splice(position, 0, ...node.children);
        }
        const plan = flattenOutline(copy.get(roots).map(n => n.children ? {...n, children: copy.get(n.children)} : n));
        if (outlineKey(plan) !== outlineKey(book)) commit(plan);
    };
    const dropTarget = (el: HTMLElement, target?: Node) => {
        const place = (event: DragEvent) => {
            if (!dragging || target === dragging || (dragging.children && target && parent(target) !== roots)) return;
            if (!target) return "root";
            const rect = el.getBoundingClientRect();
            const y = (event.clientY - rect.top) / rect.height;
            if (el.classList.contains("writer__folder-empty")) return dragging.children ? undefined : "inside";
            if (target.children && !dragging.children && y > .22 && y < .78) return "inside";
            return y < .5 ? "before" : "after";
        };
        el.ondragover = event => {
            const where = place(event);
            if (!where) return;
            event.preventDefault();
            event.stopPropagation();
            event.dataTransfer.dropEffect = "move";
            clear();
            marked = el;
            el.dataset.drop = where;
        };
        el.ondragleave = event => { if (!el.contains(event.relatedTarget as Element)) clear(); };
        el.ondrop = event => {
            const where = place(event);
            if (!where) return;
            event.stopPropagation();
            event.preventDefault();
            clear();
            if (!target) apply(dragging, roots);
            else if (where === "inside") apply(dragging, target.children);
            else {
                const list = parent(target);
                apply(dragging, list, list.indexOf(target) + Number(where === "after"));
            }
            dragging = undefined;
        };
    };
    const row = (node: Node, host: HTMLElement) => {
        const title = node.name || label(node.part, book.sections.indexOf(node.part));
        const line = document.createElement(node.children ? "summary" : "div");
        line.className = "writer__line";
        host.append(line);
        if (node.children) {
            const text = document.createElement("span");
            text.textContent = title;
            line.append(text);
        } else {
            const button = document.createElement("button");
            button.textContent = title;
            button.classList.toggle("writer__scene", !!node.part.scene);
            button.setAttribute("aria-current", String(node.part === active));
            button.onclick = () => open(node.part.id);
            line.append(button);
        }
        line.title = title;
        if (!writable && node.children) return;
        line.draggable = writable;
        line.ondragstart = event => {
            dragging = node;
            event.stopPropagation();
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("application/x-scribli-outline", "move");
        };
        line.ondragend = () => { clear(); dragging = undefined; };
        dropTarget(line, node);
        line.append(manuscriptMenu(title, (add, separate) => {
            const part = node.part;
            if (part) {
                add("settings", lang.writerReviewOptions, "iconSettings", () => tools("settings", part.id));
                add("notes", lang.writerNotes, "iconEdit", () => tools("notes", part.id));
                add("history", lang.history, "iconHistory", () => tools("history", part.id));
                if (!part.missing && !part.object.startsWith("capture:")) {
                    add("original", lang.writerOpenSource, "iconOpen", () => window.openFileByURL(`scribli://blocks/${part.object}?focus=1`));
                    add("branches", lang.documentBranches, "iconFile", () => tools("branches", part.id));
                }
                add("knowledge", lang.knowledge, "iconDatabase", () => tools("knowledge", part.id));
                if (!writable) return;
                separate();
            }
            const list = parent(node);
            const i = list.indexOf(node);
            if (i > 0) add("up", lang.moveUp, "iconUp", () => apply(node, list, i - 1));
            if (i < list.length - 1) add("down", lang.moveDown, "iconDown", () => apply(node, list, i + 2));
            if (part) {
                if (list !== roots) add("out", lang.writerMoveOut, "iconLeft", () => apply(node, roots, roots.findIndex(n => n.children === list) + 1));
                folders.forEach((folder, index) => {
                    if (folder.children !== list) add(`into-${index}`, `${lang.writerMoveInto} ${folder.name}`, "iconFolder", () => apply(node, folder.children));
                });
            }
            add("remove", node.children ? lang.writerUngroup : lang.writerRemove, "iconTrashcan", () => {
                const text = node.children ? lang.writerConfirmFolder : lang.writerConfirmPart;
                const dialog = confirmDialog(node.children ? lang.writerUngroup : lang.writerRemove,
                    escapeHtml(text.replace("${name}", () => title)), () => apply(node));
                dialog.element.querySelector<HTMLButtonElement>("#cancelDialogConfirmBtn").focus();
            });
        }));
    };
    for (const node of roots) {
        if (!node.children) row(node, outline);
        else {
            const group = document.createElement("details");
            group.dataset.name = node.name;
            group.open = !collapsed.has(node.name) || node.children.some(n => n.part === active);
            row(node, group);
            node.children.forEach(child => row(child, group));
            if (!node.children.length && writable) {
                const empty = document.createElement("div");
                empty.className = "writer__folder-empty";
                empty.textContent = lang.writerFolderEmpty;
                dropTarget(empty, node);
                group.append(empty);
            }
            outline.append(group);
        }
    }
    if (writable && folders.length) {
        const top = document.createElement("div");
        top.className = "writer__drop";
        top.textContent = lang.writerDropOut;
        dropTarget(top);
        outline.append(top);
    }
};
