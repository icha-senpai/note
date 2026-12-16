import {Dialog} from "../../dialog";
import {confirmDialog} from "../../dialog/confirmDialog";
import {showMessage} from "../../dialog/message";
import {manuscriptMenu} from "../../editor/manuscriptMenu";
import {openFile} from "../../editor/util";
import {manuscriptPayload, notifyManuscriptSave, openManuscripts} from "../../manuscripts";
import {fetchSyncPost} from "../../util/fetch";
import {isBrowser} from "../../util/functions";

interface Summary {
    id: string;
    title: string;
    archived: boolean;
    savedWords?: number;
}

const open = (notebookId: string, book?: Summary) => openFile({
        app: window.scribli.ws.app,
        custom: {id: "scribli-manuscript", title: book?.title || window.scribli.languages.writingNew, icon: "iconEdit",
            data: {notebookId, manuscriptID: book?.id || ""}},
});

export const chooseManuscript = (box: string, documentID = "") => {
    const lang = window.scribli.languages;
    const dialog = new Dialog({title: documentID ? lang.writerAddTo : lang.writingShelf, width: "480px",
        content: `<div class="b3-dialog__content manuscript-picker"><p>${documentID ? lang.writerAddChoice : lang.writerChoose}</p><div></div></div>`});
    const list = dialog.element.querySelector(".manuscript-picker div");
    const load = async () => {
        list.textContent = lang.loading;
        const item = (name: string, click: () => void) => {
            const b = document.createElement("button");
            b.className = "b3-button b3-button--text";
            b.textContent = name;
            b.onclick = click;
            list.append(b);
        };
        try {
            const response = await fetchSyncPost(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop",
                {action: "manuscripts", notebook: box}, undefined, true);
            if (response.code || !response.data) throw new Error();
            const choose = (book?: Summary) => {
                dialog.destroy();
                if (documentID) openManuscripts(box, documentID, book?.id || "", {panel: "add", onSaved: saved => {
                    window.dispatchEvent(new CustomEvent("scribli:manuscriptSettings", {detail: {box, id: saved.id}}));
                    void open(box, {id: saved.id, title: saved.title, archived: saved.archived});
                }});
                else void open(box, book);
            };
            list.replaceChildren();
            const writable = !window.scribli.config.readonly && (!isBrowser() || response.data.access?.http === "manage");
            if (writable) item(lang.writingNew, () => choose());
            for (const book of response.data.manuscripts || []) {
                if (documentID && (book.archived || !writable)) continue;
                item(book.archived ? `${lang.captureArchived}: ${book.title}` : book.title, () => choose(book));
            }
            if (!list.childElementCount) list.textContent = lang.writingShelfEmpty;
        } catch {
            list.textContent = lang.writingShelfError;
            item(lang.retry, load);
        }
    };
    void load();
};

export const manuscriptShelf = (tree: HTMLElement) => {
    const lang = window.scribli.languages;
    const shelf = document.createElement("details");
    shelf.className = "manuscript-shelf";
    shelf.innerHTML = `<summary><svg><use xlink:href="#iconRight"></use></svg>${lang.writingShelf}</summary>
        <button type="button" class="manuscript-shelf__refresh" aria-label="${lang.refresh}" title="${lang.refresh}"><svg><use xlink:href="#iconRefresh"></use></svg></button>
        <div class="manuscript-shelf__list"></div>`;
    const list = shelf.querySelector<HTMLElement>(".manuscript-shelf__list");
    tree.before(shelf);
    const button = (label: string, action: () => void) => {
        const item = document.createElement("button");
        item.type = "button";
        item.textContent = label;
        item.onclick = action;
        return item;
    };
    const load = async (box: INotebook, group: HTMLElement) => {
        const rows = document.createElement("div");
        rows.setAttribute("aria-busy", "true");
        rows.textContent = lang.loading;
        group.lastElementChild.replaceWith(rows);
        try {
            const response = await fetchSyncPost(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop",
                {action: "manuscripts", notebook: box.id}, undefined, true);
            if (!rows.isConnected) return;
            if (response.code || !response.data) throw new Error();
            const books: Summary[] = response.data.manuscripts || [];
            rows.replaceChildren();
            const writable = !window.scribli.config.readonly && (!isBrowser() || response.data.access?.http === "manage");
            if (writable) {
                const create = button(lang.writingNew, () => {
                    if (!window.scribli.config.readonly) void open(box.id);
                });
                create.className = "manuscript-shelf__new";
                create.setAttribute("aria-label", lang.writingShelfNew.replace("${notebook}", () => box.name));
                create.insertAdjacentHTML("afterbegin", "<svg><use xlink:href=\"#iconAdd\"></use></svg>");
                rows.append(create);
            }
            if (!books.length) rows.append(document.createTextNode(lang.writingShelfEmpty));
            for (const book of books) {
                const item = button("", () => open(box.id, book));
                const title = document.createElement("span");
                title.textContent = book.archived ? `${lang.captureArchived}: ${book.title}` : book.title;
                item.append(title);
                item.title = title.textContent;
                if (typeof book.savedWords === "number") {
                    const count = document.createElement("small");
                    const total = book.savedWords.toLocaleString();
                    count.textContent = book.savedWords === 1 ? lang.writingShelfSingle : `${total} ${lang.mdWords}`;
                    const words = book.savedWords === 1 ? lang.writingShelfOneWord :
                        lang.writingShelfWords.replace("${count}", total);
                    count.setAttribute("aria-label", words);
                    item.title += ` - ${words}`;
                    item.append(count);
                }
                const row = document.createElement("div");
                row.className = "manuscript-shelf__row";
                row.append(item, manuscriptMenu(book.title, add => {
                    const refreshBook = () => {
                        window.dispatchEvent(new CustomEvent("scribli:manuscriptSettings", {detail: {box: box.id, id: book.id}}));
                    };
                    const settings = () => openManuscripts(box.id, "", book.id, {panel: "settings", onSaved: refreshBook});
                    const archive = async () => {
                        if (!row.isConnected || row.inert || window.scribli.config.readonly) return;
                        row.inert = true;
                        try {
                            const url = isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop";
                            const current = await fetchSyncPost(url, {action: "manuscripts", notebook: box.id, manuscriptID: book.id}, undefined, true);
                            const draft = current?.data?.draft;
                            if (current?.code || draft?.id !== book.id || draft.archived !== book.archived) throw new Error(lang.writerChanged);
                            draft.sections ||= [];
                            const saved = await fetchSyncPost(url, {action: "save_manuscript", notebook: box.id,
                                revision: current.data.revision, manuscript: {...manuscriptPayload(draft), archived: !book.archived}}, undefined, true);
                            if (saved?.code !== 0 || saved.data?.draft?.id !== book.id) throw new Error(saved?.msg || lang.windowSaveFailed);
                            notifyManuscriptSave(box.id);
                            refreshBook();
                        } catch (e) {
                            showMessage(e.message || lang.windowSaveFailed, 6000, "error");
                        } finally {
                            row.inert = false;
                        }
                    };
                    add("open", lang.writerWrite, "iconEdit", () => { void open(box.id, book); });
                    add("settings", lang.writerSettings, "iconSettings", settings);
                    if (writable) add("archive", book.archived ? lang.restore : lang.branchArchive, book.archived ? "iconRestore" : "iconHistory", () => {
                        if (book.archived) void archive();
                        else confirmDialog(lang.branchArchive, lang.writerArchiveConfirm, archive);
                    });
                }));
                rows.append(row);
            }
        } catch {
            if (!rows.isConnected) return;
            rows.replaceChildren(lang.writingShelfError, button(lang.retry, () => load(box, group)));
        } finally {
            rows.removeAttribute("aria-busy");
        }
    };
    const refresh = () => {
        list.replaceChildren();
        if (!shelf.open) return;
        for (const box of window.scribli.notebooks) {
            if (box.closed) continue;
            const group = document.createElement("section");
            group.dataset.notebook = box.id;
            const heading = document.createElement("strong");
            heading.textContent = heading.title = box.name;
            group.append(heading, document.createElement("div"));
            list.append(group);
            void load(box, group);
        }
        if (!list.childElementCount) list.textContent = lang.writingShelfClosed;
    };
    shelf.ontoggle = refresh;
    shelf.querySelector("button").onclick = refresh;
    shelf.addEventListener("manuscripts-changed", (event: CustomEvent<string>) => {
        const group = list.querySelector<HTMLElement>(`section[data-notebook="${CSS.escape(event.detail)}"]`);
        const box = window.scribli.notebooks.find(item => item.id === event.detail && !item.closed);
        if (group && box && shelf.open) void load(box, group);
    });
    return refresh;
};
