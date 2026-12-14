import {Dialog} from "./dialog";
import {openKnowledge} from "./knowledge";
import {fetchSyncPost} from "./util/fetch";
import {isBrowser} from "./util/functions";
import {getNotebookName} from "./util/pathName";

interface Capture {
    title: string;
    text: string;
    state: string;
    filedUnder?: string;
    origin?: string;
    created: string;
    source: string;
}

interface Entry {
    id: string;
    title: string;
    capture?: Capture;
}

interface Response {
    nextPage?: number;
    captureDocument?: {id: string; title: string; text: string; resume: boolean; parentPath?: string};
    plan?: string;
    revision: string;
    access: {http: string};
    objects: Entry[];
    total: number;
    history?: Array<{revision: string; time: string; source: string; capture?: Capture}>;
}

export const openNotebookInbox = (box: string, origin = "") => {
    const lang = window.scribli.languages;
    let closed = false;
    let revision = "";
    let page = 1;
    let selected: Entry;
    let dirty = false;
    let editable = false;
    let canCreate = false;
    const close = (event: CustomEvent<string>) => { if (event.detail === box) dialog.destroy(); };
    const dialog = new Dialog({
        title: lang.captureInbox, width: "min(900px, 96vw)", height: "min(680px, 90vh)",
        content: `<div class="notebook-inbox">
            <aside>
                <strong></strong>
                <button class="b3-button" data-i="new">${lang.captureNew}</button>
                <select class="b3-select" aria-label="${lang.captureView}">
                    <option value="inbox">${lang.inbox}</option>
                    <option value="filed">${lang.captureFiled}</option>
                    <option value="archived">${lang.captureArchived}</option>
                </select>
                <input class="b3-text-field" type="search" placeholder="${lang.captureSearch}">
                <div data-list></div>
                <div class="block__icons">
                    <button class="b3-button b3-button--text" data-i="previous">${lang.previous}</button>
                    <button class="b3-button b3-button--text" data-i="next">${lang.next}</button>
                </div>
            </aside>
            <main>
                <div role="status" class="ft__error"></div>
                <input class="b3-text-field fn__block" maxlength="160" placeholder="${lang.captureTitle}">
                <textarea class="b3-text-field fn__block" maxlength="65536" placeholder="${lang.captureBody}"></textarea>
                <div data-origin></div>
                <div class="notebook-inbox__actions">
                    <button class="b3-button" data-i="save">${lang.captureSave}</button>
                    <button class="b3-button b3-button--text" data-i="reset">${lang.cancel}</button>
                    <button class="b3-button b3-button--text" data-i="archive">${lang.branchArchive}</button>
                    <button class="b3-button b3-button--text" data-i="restore">${lang.captureRestore}</button>
                    <button class="b3-button b3-button--text" data-i="properties">${lang.knowledge}</button>
                    <button class="b3-button b3-button--text" data-i="history">${lang.history}</button>
                    <button class="b3-button b3-button--text" data-i="compare">${lang.captureCompare}</button>
                    <button class="b3-button b3-button--outline" data-i="preview">${lang.capturePreviewDocument}</button>
                    <button class="b3-button b3-button--text" data-i="open">${lang.captureOpenDocument}</button>
                </div>
                <div data-filing>
                    <input type="search" class="b3-text-field" placeholder="${lang.captureFindDoc}">
                    <button class="b3-button b3-button--text" data-i="find">${lang.search}</button>
                    <select class="b3-select" aria-label="${lang.captureDocument}"></select>
                    <button class="b3-button b3-button--outline" data-i="file">${lang.captureFile}</button>
                    <button class="b3-button b3-button--outline" data-i="child">${lang.capturePreviewChild}</button>
                </div>
                <section></section>
            </main>
        </div>`,
        destroyCallback: () => {
            closed = true;
            window.removeEventListener("scribli:closeNotebook", close);
            root.replaceChildren();
        },
    });
    window.addEventListener("scribli:closeNotebook", close);
    const root = dialog.element.querySelector<HTMLElement>(".notebook-inbox");
    root.querySelector("strong").textContent = getNotebookName(box);
    const op = (key: string) => root.querySelector<HTMLButtonElement>(`[data-i="${key}"]`);
    const status = root.querySelector("[role=status]");
    const [search, title, find] = Array.from(root.querySelectorAll("input"));
    const text = root.querySelector("textarea");
    const [view, destination] = Array.from(root.querySelectorAll("select"));
    const list = root.querySelector("[data-list]");
    const source = root.querySelector("[data-origin]");
    const history = root.querySelector("section");
    const run = async (work: () => Promise<void>) => {
        if (closed || root.inert) return;
        root.inert = true;
        status.textContent = "";
        try { await work(); } catch (error) {
            if (!closed) status.textContent = error.message;
        } finally { root.inert = false; }
    };
    const request = async (action: string, args: object): Promise<Response> => {
        const response = await fetchSyncPost(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop", {action, notebook: box, ...args});
        if (closed || response.code || !response.data) throw new Error(response.msg || lang.branchUnavailable);
        return response.data;
    };
    const button = (label: string, click: () => void) => {
        const b = document.createElement("button");
        b.className = "b3-button b3-button--text";
        b.textContent = label;
        b.onclick = click;
        return b;
    };
    const update = () => {
        title.readOnly = text.readOnly = !editable;
        op("save").disabled = !editable || !text.value.trim();
        op("new").disabled = !editable || dirty;
        op("archive").hidden = !editable || !selected || selected.capture.state === "archived";
        op("restore").hidden = !editable || !selected || selected.capture.state === "inbox";
        op("history").hidden = op("properties").hidden = !selected;
        op("reset").hidden = !dirty;
        op("properties").disabled = dirty;
        op("preview").hidden = selected?.capture.state !== "inbox";
        op("preview").disabled = dirty;
        op("child").hidden = op("preview").hidden;
        op("child").disabled = dirty || !destination.value;
        op("open").hidden = !selected?.capture.filedUnder;
        op("open").disabled = dirty;
        root.querySelector<HTMLElement>("[data-filing]").hidden = !editable;
        op("file").disabled = !destination.value || !text.value.trim();
        for (const b of Array.from(list.querySelectorAll("button"))) {
            b.disabled = dirty;
            b.setAttribute("aria-current", String(b.dataset.id === selected?.id));
        }
    };
    const edit = (item?: Entry) => {
        selected = item;
        dirty = false;
        title.value = item?.title || "";
        text.value = item?.capture.text || "";
        history.replaceChildren();
        source.replaceChildren();
        if (item) source.append(`${new Date(item.capture.created).toLocaleString()} · ${item.capture.source}`);
        const original = item ? item.capture.origin : origin;
        for (const [label, id] of [[lang.captureSource, original], [lang.captureDocument, item?.capture.filedUnder]]) {
            if (id) source.append(button(`${label}: ${id}`, () => {
                if (!dirty) openKnowledge(box, box, id);
            }));
        }
        status.textContent = "";
        update();
    };
    const browse = async () => {
        const data = await request("query", {page, query: {kind: "capture", captureState: view.value, search: search.value}});
        if (!revision) revision = data.revision;
        editable = !window.scribli.config.readonly && (!isBrowser() || ["edit", "manage"].includes(data.access.http));
        canCreate = editable && (!isBrowser() || data.access.http === "manage");
        list.replaceChildren(...data.objects.map(item => {
            const entry = button(item.title, () => {
                if (dirty) return;
                revision = data.revision;
                edit(item);
            });
            entry.dataset.id = item.id;
            return entry;
        }));
        if (!data.total) list.textContent = lang.emptyContent;
        op("previous").disabled = page === 1;
        op("next").disabled = page * 100 >= data.total;
        update();
    };
    const documents = async () => {
        const data = await request("query", {kind: "document", search: find.value});
        history.querySelector("[data-capture-preview]")?.remove();
        destination.replaceChildren(new Option(lang.captureDocument, ""), ...data.objects.filter(o => o.id !== box)
            .map(o => new Option(`${o.title} · ${o.id.slice(-7)}`, o.id)));
        if (data.objects.some(o => o.id === origin)) destination.value = origin;
        update();
    };
    const save = (state = selected?.capture.state || "inbox", filedUnder = selected?.capture.filedUnder) => run(async () => {
        if (!editable || !text.value.trim()) return;
        const capture = {title: title.value, text: text.value, origin: selected ? selected.capture.origin : origin,
            state, filedUnder: state === "inbox" ? "" : filedUnder};
        const data = await request("capture", {object: selected?.id, revision, capture});
        revision = data.revision;
        view.value = state;
        search.value = "";
        page = 1;
        edit(data.objects[0]);
        await browse();
    });
    title.oninput = text.oninput = () => {
        dirty = true;
        history.querySelector("[data-capture-preview]")?.remove();
        update();
    };
    text.onkeydown = event => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void save();
        }
    };
    op("new").onclick = () => { edit(); text.focus(); };
    op("reset").onclick = () => { edit(selected); };
    op("save").onclick = () => save();
    op("archive").onclick = () => save("archived");
    op("restore").onclick = () => save("inbox");
    op("file").onclick = () => save("filed", destination.value);
    op("open").onclick = () => {
        const id = selected.capture.filedUnder;
        dialog.destroy();
        window.openFileByURL(`scribli://blocks/${id}?focus=1`);
    };
    const previewDocument = (captureParent?: string) => run(async () => {
        const object = selected.id;
        history.replaceChildren();
        const preview = await request("preview_capture", {object, revision, captureParent});
        const doc = preview.captureDocument;
        const panel = document.createElement("div");
        panel.dataset.capturePreview = doc.id;
        const heading = document.createElement("strong");
        heading.textContent = `${doc.parentPath || ""}/${doc.title}`;
        const note = document.createElement("div");
        note.textContent = doc.resume ? lang.captureResumeNote : captureParent ? lang.captureChildNote : lang.captureCreateNote;
        const body = document.createElement("pre");
        body.textContent = doc.text;
        panel.append(heading, note, body);
        if (canCreate) {
            const apply = button(doc.resume ? lang.captureResume : lang.captureCreate, () => run(async () => {
                if (dirty || selected?.id !== object) return;
                const data = await request("file_capture", {object, revision: preview.revision, plan: preview.plan, captureParent});
                revision = data.revision;
                view.value = "filed";
                page = 1;
                search.value = "";
                edit(data.objects[0]);
                await browse();
                await documents();
                op("open").focus();
            }));
            apply.className = "b3-button";
            panel.append(apply);
        }
        history.replaceChildren(panel);
        panel.scrollIntoView({block: "nearest"});
    });
    op("preview").onclick = () => previewDocument();
    op("child").onclick = () => previewDocument(destination.value);
    op("find").onclick = () => run(documents);
    find.onkeydown = e => { if (e.key === "Enter") void run(documents); };
    destination.onchange = () => {
        history.querySelector("[data-capture-preview]")?.remove();
        update();
    };
    op("previous").onclick = () => { page--; void run(browse); };
    op("next").onclick = () => { page++; void run(browse); };
    const refresh = () => { page = 1; void run(browse); };
    view.onchange = refresh;
    search.onkeydown = e => { if (e.key === "Enter") refresh(); };
    op("properties").onclick = () => openKnowledge(box, box, selected.id);
    op("compare").onclick = () => run(async () => {
        const data = await request("get", {object: selected?.id});
        history.replaceChildren();
        if (!selected) {
            revision = data.revision;
            await browse();
            status.textContent = lang.captureRefreshed;
            return;
        }
        const latest = data.objects[0];
        const comparison = document.createElement("pre");
        comparison.textContent = `${latest.title}\n${latest.capture.text}\n${latest.capture.state} ${latest.capture.filedUnder || ""}`;
        history.append(comparison, button(lang.captureReload, () => {
            revision = data.revision;
            edit(latest);
        }));
        if (editable) history.append(button(lang.captureKeep, () => {
            revision = data.revision;
            selected = latest;
            dirty = true;
            history.replaceChildren();
            status.textContent = lang.captureRefreshed;
            update();
        }));
    });
    const showHistory = (number: number, at = "") => run(async () => {
        const data = await request("history", {object: selected.id, kind: "capture", page: number, pageSize: 10, at});
        const heading = document.createElement("h3");
        heading.tabIndex = -1;
        heading.textContent = `${lang.history} (${data.total})`;
        history.replaceChildren(heading);
        for (const event of data.history || []) {
            if (!event.capture) continue;
            const row = document.createElement("details");
            const summary = document.createElement("summary");
            summary.textContent = `${new Date(event.time).toLocaleString()} · ${event.source} · ${event.capture.title}`;
            const body = document.createElement("pre");
            body.textContent = event.capture.text;
            row.append(summary, body);
            if (editable) row.append(button(lang.captureUse, () => {
                if (dirty) return;
                title.value = event.capture.title;
                text.value = event.capture.text;
                dirty = true;
                update();
            }));
            history.append(row);
        }
        if (number > 1) history.append(button(lang.previous, () => showHistory(number - 1, data.revision)));
        if (data.nextPage) history.append(button(lang.next, () => showHistory(data.nextPage, data.revision)));
        window.requestAnimationFrame(() => heading.focus());
    });
    op("history").onclick = () => showHistory(1);
    void run(async () => {
        await browse();
        edit();
        if (editable) await documents();
    }).then(() => { if (!closed && editable) text.focus(); });
};
