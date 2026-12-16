import {Constants} from "../constants";
import type {App} from "../index";
import {Custom} from "../layout/dock/Custom";
import type {Tab} from "../layout/Tab";
import {saveLayout} from "../layout/util";
import {openBranches} from "../history/branches";
import {openKnowledge} from "../knowledge";
import {Book, ManuscriptPanel, manuscriptPayload, notifyManuscriptSave, openManuscripts, Result} from "../manuscripts";
import {Protyle} from "../protyle";
import {hasClosestBlock} from "../protyle/util/hasClosest";
import {focusByOffset, focusByRange, getSelectionOffset} from "../protyle/util/selection";
import {waitForEditorSave} from "../protyle/util/transactionQueue";
import {fetchSyncPost} from "../util/fetch";
import {isBrowser} from "../util/functions";
import {prepareWindowClose} from "../window/closeWin";
import {flattenOutline, outlineKey, outlineNodes, renderOutline} from "./manuscriptOutline";
import {openPlanner, PlannerMode} from "./manuscriptPlanner";

interface WriterTab {
    notebookId: string;
    manuscriptID: string;
}

type Part = Book["sections"][number];
type Entry = "book" | "chapter" | "scene" | "folder" | "edit";

export const newManuscriptModel = (app: App, tab: Tab, data: WriterTab) => {
    const lang = window.scribli.languages;
    const box = data.notebookId;
    const root = document.createElement("div");
    root.className = "writer";
    root.innerHTML = `<div class="writer__bar">
        <button data-act="outline" aria-label="${lang.writerOutline}" title="${lang.writerOutline}"><svg><use xlink:href="#iconList"></use></svg></button>
        <strong></strong>
        <button data-act="write" aria-current="page">${lang.writerWrite}</button>
        <button data-act="notes" disabled>${lang.writerNotes}</button>
        <button data-act="overview" disabled>${lang.writerOverview}</button>
        <button data-act="review">${lang.configGroupReview}</button>
        <button data-act="publish">${lang.publish}</button>
        <button data-act="focus" title="${lang.writingFocus}" aria-label="${lang.writingFocus}" aria-pressed="false"><svg><use xlink:href="#iconFocus"></use></svg></button>
        <button data-act="refresh" aria-label="${lang.refresh}" title="${lang.refresh}"><svg><use xlink:href="#iconRefresh"></use></svg></button>
    </div>
    <div class="writer__body">
        <nav aria-label="${lang.writerOutline}">
            <b>${lang.writerOutline}</b><div class="writer__parts"></div>
            <div class="writer__tools">
                <button data-act="chapter">+ ${lang.writerNewChapter}</button>
                <button data-act="scene">+ ${lang.writerNewScene}</button>
                <button data-act="folder">+ ${lang.writerNewFolder}</button>
                <button data-act="add">+ ${lang.writerAddExisting}</button>
                <button data-act="research">${lang.writerResearch}</button>
                <button data-act="history">${lang.history}</button>
                <button data-act="settings">${lang.writerSettings}</button>
            </div>
        </nav>
        <div class="writer__page">
            <button data-act="heading" title="${lang.writerRename}"></button>
            <div class="writer__sheet"></div>
            <form hidden>
                <h2></h2><p></p>
                <label><span></span><input required maxlength="120" class="b3-text-field"></label>
                <label>${lang.writerFolder}<input maxlength="120" class="b3-text-field"></label>
                <div><button type="submit"></button><button type="button" data-act="cancel">${lang.cancel}</button></div>
            </form>
        </div>
    </div>
    <div class="writer__status"><span role="status"></span><button data-act="retry" hidden>${lang.retry}</button><small></small></div>`;
    const action = (key: string) => root.querySelector<HTMLButtonElement>(`[data-act="${key}"]`);
    const outline = root.querySelector<HTMLElement>(".writer__parts");
    const sheet = root.querySelector<HTMLElement>(".writer__sheet");
    const heading = action("heading");
    const form = root.querySelector("form");
    const [name, folder] = Array.from(form.querySelectorAll("input"));
    const submit = form.querySelector("button");
    const status = root.querySelector<HTMLElement>("[role=status]");
    const counts = root.querySelector("small");
    const retry = action("retry");
    const caption = root.querySelector("strong");
    const bar = root.querySelector<HTMLElement>(".writer__bar");
    const compact = () => root.clientWidth < 660;
    const storageKey = () => `writer:${window.scribli.config.system.workspaceDir}:${box}:${data.manuscriptID}`;
    let book: Book;
    let active: Part;
    let editor: Protyle;
    let custom: Custom;
    let entry: Entry;
    let allowed = false;
    let closed = false;
    let timer: number;
    let saveTimer: number;
    let pending: {object: string; title: string; created: boolean};
    let cursor: {section?: string; block?: string; offset?: number} = {};
    const writable = () => allowed && !window.scribli.config.readonly && !book?.archived;
    const remember = () => {
        if (!data.manuscriptID || !active) return;
        const selection = window.getSelection();
        if (editor && selection?.rangeCount && selection.isCollapsed &&
            editor.protyle.wysiwyg?.element.contains(selection.anchorNode)) {
            const block = hasClosestBlock(selection.anchorNode);
            if (block) {
                cursor = {section: active.id, block: block.getAttribute("data-node-id"),
                    offset: getSelectionOffset(block, undefined, selection.getRangeAt(0)).start};
            }
        }
        try { localStorage.setItem(storageKey(), JSON.stringify(cursor)); } catch { /* Storage unavailable. */ }
    };
    const selectionChanged = () => {
        if (editor && sheet.contains(window.getSelection()?.anchorNode)) remember();
    };
    const dispose = () => {
        wordObserver.disconnect();
        window.clearTimeout(saveTimer);
        window.clearTimeout(timer);
        editor?.destroy();
        editor = undefined;
        custom.editors = [];
        sheet.replaceChildren();
    };
    const call = async (path: string, body: object) => {
        if (closed) throw new Error(lang.branchUnavailable);
        const res = await fetchSyncPost(path, body, undefined, true);
        if (closed || res?.code !== 0 || !res.data) throw new Error(res?.msg || lang.branchUnavailable);
        return res.data;
    };
    const knowledge = (args: object): Promise<Result> => call(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop",
        {notebook: box, ...args});
    const read = async () => {
        const result = await knowledge({action: "manuscripts", manuscriptID: data.manuscriptID});
        allowed = !isBrowser() || result.access.http === "manage";
        if (data.manuscriptID && result.draft?.id !== data.manuscriptID) throw new Error(lang.branchUnavailable);
        return result;
    };
    const run = async (work: () => Promise<void>) => {
        if (closed || root.inert) return;
        remember();
        root.inert = true;
        status.textContent = lang.loading;
        retry.hidden = true;
        try {
            if (editor && !await prepareWindowClose([editor.protyle])) throw new Error(lang.windowSaveFailed);
            status.textContent = "";
            await work();
        } catch (error) {
            status.textContent = pending ? lang.writerAttach : error.message;
            retry.hidden = false;
            retry.onclick = () => run(form.hidden && !pending && work === saveEntry ? load : work);
        } finally {
            root.inert = false;
            if (!closed && !form.hidden && !name.disabled && root.getClientRects().length) name.focus();
        }
    };
    const count = (words = active?.words || 0) => {
        const total = book.sections.reduce((sum, part) => sum + (part.exclude || (part.missing && !part.pinned) ? 0 :
            part.object === active?.object && !part.pinned ? words : part.words || 0), 0);
        counts.textContent = `${active?.scene ? lang.writerScene : lang.writerChapter}: ${words}${active?.goal ? ` / ${active.goal}` : ""} · ${lang.writingBook}: ${total}${book.goal ? ` / ${book.goal}` : ""} ${lang.mdWords}`;
    };
    const liveCount = () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
            if (!editor) return;
            const text = editor.protyle.wysiwyg.element.innerText;
            count(text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}](?:['’\p{M}]*(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}])*/gu)?.length || 0);
        }, 180);
    };
    const wordObserver = new MutationObserver(liveCount);
    const saving = () => {
        const current = editor;
        if (!current || !retry.hidden) return;
        status.textContent = lang.writerSaving;
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(async () => {
            const id = saveTimer;
            const p = current.protyle;
            if (closed || current !== editor || root.inert) return;
            try {
                p.wysiwyg.flushPendingInput();
                await waitForEditorSave(p);
                if (!closed && current === editor && id === saveTimer && retry.hidden && !root.inert) status.textContent = lang.writerSaved;
            } catch {
                if (current === editor && retry.hidden && !root.inert) status.textContent = lang.windowSaveFailed;
            }
        }, 600);
    };
    const label = (part: Part, index: number) => part.heading || `${part.scene ? lang.writerScene : lang.writerChapter} ${index + 1}`;
    const setOutline = (show: boolean) => {
        root.classList.toggle("writer--open", show);
        action("outline").setAttribute("aria-expanded", String(show));
    };
    const prompt = (kind: Entry) => {
        if (!writable() || pending) return;
        entry = kind;
        setOutline(!compact());
        form.hidden = false;
        form.querySelector("h2").textContent = {book: lang.writingNew, chapter: active ? lang.writerNewChapter : lang.writerEmpty, scene: lang.writerNewScene,
            folder: lang.writerNewFolder, edit: lang.writerRename}[kind];
        form.querySelector("p").textContent = kind === "book" ? lang.writerIntro : kind === "folder" ? lang.writerFolderHelp : lang.writerFolderHint;
        form.querySelector("span").textContent = kind === "book" ? lang.writingTitle : kind === "folder" ? lang.writerFolder : lang.writerSectionTitle;
        name.value = kind === "edit" ? active.heading : kind === "chapter" && !active ? lang.writerFirst : "";
        name.required = kind !== "edit";
        folder.parentElement.hidden = kind === "book" || kind === "folder";
        folder.value = kind === "folder" ? "" : active?.folder || "";
        submit.textContent = kind === "edit" ? lang.save : kind === "folder" ? lang.writerNewFolder : lang.writerBegin;
        action("cancel").hidden = kind === "book";
        bar.hidden = true;
        name.focus();
    };
    const planner = (mode: PlannerMode, section?: string) => {
        if (!form.hidden || pending) return;
        void run(async () => {
            const result = await read();
            openPlanner(result, mode, section, writable() && !result.draft.archived, async (draft, revision) => {
                if (!writable() || closed) throw new Error(lang.writerReadOnly);
                const saved = await knowledge({action: "save_manuscript", revision, manuscript: manuscriptPayload(draft)});
                if (!saved.draft || saved.draft.id !== data.manuscriptID) throw new Error(lang.writerChanged);
                notifyManuscriptSave(box);
                return saved;
            }, (id, review) => {
                if (closed) return;
                void run(async () => {
                    await show((await read()).draft, id || active?.id);
                    if (review) panel("review", id);
                });
            }, box);
        });
    };
    const panel = (kind: ManuscriptPanel, section = active?.id, refresh = false) => {
        let redirect = false;
        openManuscripts(box, "", data.manuscriptID, {section, panel: kind,
            notes: id => {
                redirect = true;
                planner("notes", id);
            },
            review: id => {
                redirect = true;
                panel("review", id, true);
            },
            refresh, onSaved: () => { if (!closed && !redirect) void run(load); }});
    };
    action("notes").onclick = () => planner("notes", active?.id);
    action("overview").onclick = () => planner("overview", active?.id);
    const show = async (next: Book, selected?: string) => {
        const index = Math.max(0, next.sections?.findIndex(p => p.id === selected) ?? 0);
        const part = next.sections?.[index];
        const preview = part && (part.pinned || part.missing || part.object.startsWith("capture:"));
        const info = part && !preview ? await call("/api/block/getBlockInfo", {id: part.object}) : undefined;
        if (info && info.box !== box) throw new Error(lang.branchUnavailable);
        dispose();
        book = next;
        book.sections ||= [];
        active = part;
        if (cursor.section !== part?.id) cursor = {section: part?.id};
        remember();
        form.hidden = true;
        bar.hidden = false;
        heading.hidden = !part;
        heading.disabled = !writable();
        caption.textContent = caption.title = book.title;
        tab.updateTitle(book.title);
        for (const key of ["chapter", "scene", "folder", "add"]) action(key).hidden = !writable();
        for (const key of ["review", "publish", "research", "notes", "overview", "settings", "history", "add"]) action(key).disabled = false;
        renderOutline(outline, book, active, writable(), label, id => {
            if (form.hidden && !pending) void run(async () => show((await read()).draft, id));
        }, plan => {
            const before = outlineKey(next);
            void run(async () => {
                const result = await read();
                const fresh = result.draft;
                if (!writable() || fresh.archived) throw new Error(lang.writerReadOnly);
                if (outlineKey(fresh) === outlineKey(plan)) {
                    notifyManuscriptSave(box);
                    return show(fresh, active?.id);
                }
                if (outlineKey(fresh) !== before) throw new Error(lang.writerChanged);
                const byID = new Map((fresh.sections || []).map(p => [p.id, p]));
                fresh.sections = plan.sections.map(p => ({...byID.get(p.id), folder: p.folder}));
                fresh.emptyFolders = plan.emptyFolders;
                const saved = await knowledge({action: "save_manuscript", revision: result.revision, manuscript: manuscriptPayload(fresh)});
                notifyManuscriptSave(box);
                await show(saved.draft, active?.id);
                if (compact()) setOutline(true);
            });
        }, (kind, id) => {
            const part = book.sections.find(p => p.id === id);
            if (!part || pending || !form.hidden) return;
            if (kind === "notes" || kind === "settings") planner(kind, id);
            else void run(async () => {
                if (kind === "history") panel("history", id);
                else if (kind === "knowledge") openKnowledge(box, box, part.object);
                else {
                    const result = await knowledge({action: "get", object: part.object});
                    openBranches(result.objects[0].document || part.object, box);
                }
            });
        });
        setOutline(!compact());
        count();
        if (!part) {
            if (writable()) {
                const create = document.createElement("button");
                create.className = "b3-button writer__empty";
                create.textContent = lang.writerEmpty;
                create.onclick = () => prompt("chapter");
                sheet.append(create);
            }
            else status.textContent = lang.writerReadOnly;
            return;
        }
        heading.textContent = part.heading || info?.rootTitle || label(part, index);
        if (preview || !writable()) {
            const text = document.createElement("pre");
            text.textContent = part.markdown || lang.branchUnavailable;
            sheet.append(text);
            status.textContent = part.missing ? lang.branchUnavailable : preview ? lang.writerSnapshot : lang.writerReadOnly;
            return;
        }
        const host = document.createElement("div");
        sheet.append(host);
        editor = new Protyle(app, host, {
            notebookId: box, blockId: part.object, rootId: info.rootID, action: [Constants.CB_GET_ALL],
            render: {scroll: true, breadcrumb: true, gutter: true}, typewriterMode: true,
            after(instance) {
                if (closed || instance !== editor) return;
                const p = instance.protyle;
                wordObserver.observe(p.wysiwyg.element, {characterData: true, childList: true, subtree: true});
                if (!writable()) instance.disable();
                if (!host.getClientRects().length || !tab.headElement.classList.contains("item--focus") || !form.hidden ||
                    document.activeElement?.closest(".b3-dialog")) return;
                const target = cursor.block && p.wysiwyg.element.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(cursor.block)}"]`);
                const block = target || p.wysiwyg.element.querySelector<HTMLElement>("[data-node-id]");
                if (block && !p.disabled) {
                    const offset = target ? Math.min(cursor.offset || 0, block.textContent.length) : 0;
                    const range = focusByOffset(block, offset, offset);
                    if (range) p.toolbar.range = range;
                    block.scrollIntoView({block: "nearest"});
                }
            },
        });
        custom.editors = [editor];
        editor.protyle.wysiwyg.element.addEventListener("input", saving, true);
    };
    const load = async () => {
        const result = await read();
        if (result.draft) await show(result.draft, cursor.section);
        else if (writable()) prompt("book");
        else status.textContent = lang.writerReadOnly;
    };
    // Keep the same native document ID through lost create/save acknowledgements.
    const saveEntry = async () => {
        const result = await read();
        if (!writable() || result.draft?.archived) throw new Error(lang.writerReadOnly);
        const next: Book = result.draft || {title: name.value.trim(), archived: false, goal: 0, sections: []};
        next.sections ||= [];
        const current = next.sections.find(p => p.id === active?.id);
        if (entry === "folder") {
            const value = name.value.trim();
            if (outlineNodes(next).some(n => n.name === value)) throw new Error(lang.writerFolderExists);
            (next.emptyFolders ||= []).push({name: value, index: next.sections.length});
        } else if (entry === "edit") {
            if (!current || current.heading !== active.heading || current.folder !== active.folder) throw new Error(lang.writerChanged);
            current.heading = name.value.trim();
            if (folder.value.trim() !== (current.folder || "")) {
                const nodes = outlineNodes(next);
                const source = nodes.find(n => n.children?.some(child => child.part === current))?.children || nodes;
                const [moved] = source.splice(source.findIndex(n => n.part === current), 1);
                const target = folder.value.trim();
                const found = nodes.find(n => n.name === target);
                if (!target) nodes.push(moved);
                else if (found) found.children.push(moved);
                else nodes.push({name: target, children: [moved]});
                Object.assign(next, flattenOutline(nodes));
            }
        } else {
            const title = entry === "book" ? lang.writerFirst : name.value.trim();
            if (pending) {
                if (!data.manuscriptID) {
                    for (const candidate of result.manuscripts || []) {
                        if (candidate.title !== next.title) continue;
                        const found = await knowledge({action: "manuscripts", manuscriptID: candidate.id});
                        if (found.draft?.sections?.some(p => p.object === pending.object)) {
                            return finish(found.draft, pending.object);
                        }
                    }
                }
                if (next.sections.some(p => p.object === pending.object)) return finish(next, pending.object);
                if (!pending.created) {
                    const check = await fetchSyncPost("/api/block/getBlockInfo", {id: pending.object}, undefined, true);
                    if (check?.code === 0 && check.data?.box === box) pending.created = true;
                    else if (check?.code !== -1) throw new Error(lang.branchUnavailable);
                }
            } else {
                pending = {object: Lute.NewNodeID(), title, created: false};
                name.disabled = folder.disabled = submit.disabled = true;
            }
            if (!pending.created) {
                await call("/api/filetree/createDoc", {notebook: box, path: `/${pending.object}.sy`, title: pending.title, md: ""});
                pending.created = true;
            }
            const nodes = outlineNodes(next);
            const target = folder.value.trim();
            const found = nodes.find(n => n.name === target);
            const added = {part: {object: pending.object, heading: title, scene: entry === "scene", goal: 0,
                stage: "draft", notes: "", citation: "", pinned: false, exclude: false}};
            if (target && !found) nodes.push({name: target, children: [added]});
            else {
                const list = found?.children || nodes;
                const index = current && entry === "scene" ? list.findIndex(n => n.part === current) : -1;
                list.splice(index < 0 ? list.length : index + 1, 0, added);
            }
            Object.assign(next, flattenOutline(nodes));
            const saved = await knowledge({action: "save_manuscript", revision: result.revision, manuscript: manuscriptPayload(next)});
            return finish(saved.draft, pending.object);
        }
        const saved = await knowledge({action: "save_manuscript", revision: result.revision, manuscript: manuscriptPayload(next)});
        notifyManuscriptSave(box);
        await show(saved.draft, current?.id);
        if (entry === "folder") setOutline(true);
    };
    const finish = async (draft: Book, object: string) => {
        data.manuscriptID = draft.id;
        pending = undefined;
        name.disabled = folder.disabled = submit.disabled = false;
        form.hidden = true;
        bar.hidden = false;
        notifyManuscriptSave(box);
        tab.updateTitle(draft.title);
        saveLayout();
        await show(draft, draft.sections.find(p => p.object === object)?.id);
    };
    form.onsubmit = event => {
        event.preventDefault();
        if ((name.required && !name.value.trim()) || (folder.required && !folder.value.trim())) return;
        void run(saveEntry);
    };
    action("cancel").onclick = () => {
        pending = undefined;
        name.disabled = folder.disabled = submit.disabled = false;
        form.hidden = true;
        bar.hidden = false;
        retry.hidden = true;
        status.textContent = "";
        setOutline(!active || !compact());
    };
    form.onkeydown = event => {
        if (event.key === "Escape" && !action("cancel").hidden) {
            event.stopPropagation();
            action("cancel").click();
        }
    };
    action("outline").onclick = () => setOutline(!root.classList.contains("writer--open"));
    action("write").onclick = () => {
        if (!form.hidden) name.focus();
        else if (editor?.protyle.toolbar.range) focusByRange(editor.protyle.toolbar.range);
        else if (!active) prompt("chapter");
    };
    heading.onclick = () => prompt("edit");
    for (const key of ["chapter", "scene", "folder"] as const) action(key).onclick = () => prompt(key);
    action("refresh").onclick = () => { if (!pending) void run(load); };
    action("focus").onclick = () => {
        const focused = root.classList.toggle("writer--focus");
        action("focus").setAttribute("aria-pressed", String(focused));
        action("focus").title = focused ? lang.writerExitFocus : lang.writingFocus;
        action("focus").setAttribute("aria-label", action("focus").title);
        if (editor?.protyle.toolbar.range) focusByRange(editor.protyle.toolbar.range);
    };
    for (const key of ["review", "publish", "research", "settings", "history", "add"] as const) {
        action(key).disabled = true;
        action(key).onclick = () => {
            if (!form.hidden || pending) return;
            void run(async () => panel(key));
        };
    }
    const close = (event: CustomEvent<string>) => {
        if (event.detail === box) tab.parent.removeTab(tab.id);
    };
    const settingsChanged = (event: CustomEvent<{box: string; id: string}>) => {
        if (event.detail.box === box && event.detail.id === data.manuscriptID && form.hidden && !pending) void run(load);
    };
    return new Custom({
        app, tab, type: "scribli-manuscript", data,
        init(model) {
            custom = model;
            tab.headElement.classList.remove("item--unupdate");
            tab.panelElement.append(root);
            heading.hidden = true;
            document.addEventListener("selectionchange", selectionChanged);
            window.addEventListener("scribli:closeNotebook", close);
            window.addEventListener("scribli:manuscriptSettings", settingsChanged);
            try { cursor = JSON.parse(localStorage.getItem(storageKey())) || {}; } catch { cursor = {}; }
            void run(load);
        },
        resize() { editor?.resize(); },
        destroy() {
            closed = true;
            document.removeEventListener("selectionchange", selectionChanged);
            window.removeEventListener("scribli:closeNotebook", close);
            window.removeEventListener("scribli:manuscriptSettings", settingsChanged);
            dispose();
        },
    });
};
