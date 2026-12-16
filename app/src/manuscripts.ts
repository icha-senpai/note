import {Dialog} from "./dialog";
import {confirmDialog} from "./dialog/confirmDialog";
import {manuscriptReview, ReviewDraft, ReviewPosition, ReviewSection} from "./manuscriptReview";
import {fetchSyncPost} from "./util/fetch";
import {isBrowser} from "./util/functions";

export interface EditorialNote {
    id?: string;
    title: string;
    text: string;
    category: string;
    priority: string;
    done: boolean;
    quote?: string;
    start?: number;
}

interface Section extends ReviewSection {
    editorialNotes?: EditorialNote[];
    folder?: string;
    scene?: boolean;
    citations?: Array<{source: string; locator: string}>;
    id?: string;
    object: string;
    stage: string;
    heading: string;
    goal: number;
    citation: string;
    notes: string;
    exclude: boolean;
    pinned: boolean;
    hash?: string;
    liveHash?: string;
    markdown?: string;
    liveMarkdown?: string;
    missing?: boolean;
    changed?: boolean;
    words?: number;
}

export interface Book {
    editorialNotes?: EditorialNote[];
    emptyFolders?: Array<{name: string; index: number}>;
    sources?: Array<{id: string; title: string; author: string; date: string; identifier: string}>;
    imagesIncluded?: number;
    imagesOmitted?: number;
    layout?: {paper: string; font: string; size: number; margin: number; spacing: number; byline: string;
        contents: boolean; breaks: boolean; references: boolean};
    html?: string;
    warnings?: Array<{section: string; reason: string}>;
    id?: string;
    title: string;
    archived: boolean;
    goal: number;
    sections: Section[];
    markdown?: string;
    words?: number;
    complete?: boolean;
}

export interface Result {
    revision: string;
    manuscripts?: Book[];
    draft?: Book;
    objects: Array<{id: string; title: string; kind: string; document?: string}>;
    total: number;
    access: {http: string};
    history?: Array<{revision: string; time: string; source: string}>;
}

export const manuscriptPayload = (book: Book) => ({
    editorialNotes: book.editorialNotes || [],
    emptyFolders: book.emptyFolders || [],
    id: book.id, title: book.title, goal: book.goal, layout: book.layout, archived: book.archived, sources: book.sources,
    sections: book.sections.map(p => ({id: p.id, object: p.object, stage: p.stage, heading: p.heading, notes: p.notes,
        editorialNotes: p.editorialNotes || [], folder: p.folder, scene: p.scene, citation: p.citation, citations: p.citations, pinned: p.pinned, exclude: p.exclude,
        goal: p.goal, hash: !p.pinned && p.liveHash ? p.liveHash : p.hash})),
});

export const notifyManuscriptSave = (box: string) => {
    document.querySelectorAll(".manuscript-shelf").forEach(shelf =>
        shelf.dispatchEvent(new CustomEvent("manuscripts-changed", {detail: box})));
};

export type ManuscriptPanel = "publish" | "review" | "research" | "history" | "add" | "settings";

export const openManuscripts = (box: string, documentID: string, selection: string,
    mode: {panel: ManuscriptPanel; section?: string; refresh?: boolean; onSaved: (book: Book) => void; notes?: (id: string) => void; review?: (id: string) => void}) => {
    const lang = window.scribli.languages;
    const panelTitle = {publish: lang.publish, review: lang.configGroupReview, research: lang.writerResearch,
        history: lang.history, add: lang.writerAddExisting, settings: lang.writerSettings}[mode.panel];
    const publishing = mode.panel === "publish";
    const reviewing = mode.panel === "review";
    const history = mode.panel === "history";
    const adding = mode.panel === "add";
    const research = mode.panel === "research";
    const setup = mode.panel === "settings";
    let savedBook: Book;
    let closed = false;
    let revision = "";
    let dirty = false;
    let past = "";
    let writable = false;
    let book: Book;
    let page = 1;
    let loading = true;
    let saving = false;
    let changed = false;
    const drafts = new Map<string, ReviewDraft>();
    const close = (event: CustomEvent<string>) => { if (event.detail === box) dialog.destroy(); };
    const dialog = new Dialog({
        title: panelTitle,
        width: setup ? "min(540px, 96vw)" : "min(1200px, 96vw)", height: setup ? "auto" : "min(880px, 92vh)",
        beforeDismiss: () => {
            if (saving) return false;
            if (!dirty && !drafts.size) return true;
            const focused = document.activeElement as HTMLElement;
            const restore = () => { if (focused?.isConnected) focused.focus(); };
            const prompt = confirmDialog(panelTitle, lang.writingDiscardClose, () => dialog.destroy(), restore, false, restore);
            prompt.element.querySelector<HTMLButtonElement>("#cancelDialogConfirmBtn").focus();
            return false;
        },
        content: `<div class="writing-desk">
            <header>
                <button data-w="save">${lang.writingSave}</button>
                <button data-w="reload">${lang.refresh}</button>
                <button data-w="archive">${lang.branchArchive}</button>
                <button data-w="download">${lang.writingDownload}</button>
                <button data-w="split">${lang.writingSplit}</button>
                <button data-w="html">${lang.writingHTML}</button>
                <label><input type="checkbox" data-images> ${lang.writingImages}</label>
                <small data-image-summary aria-live="polite"></small>
                <button data-w="print">${lang.print}</button>
            </header>
            <div role="status" class="ft__error"></div>
            <aside>
                <input class="b3-text-field" aria-label="${lang.writingTitle}" placeholder="${lang.writingTitle}" maxlength="160">
                <label>${lang.writingGoal} <input class="b3-text-field" type="number" min="0"></label>
                <progress></progress><div data-progress></div>
                <div data-add>
                    <select class="b3-select" aria-label="${lang.writingKind}">
                        <option value="document">${lang.knowledgeDocuments}</option>
                        <option value="block">${lang.agentCatBlock}</option>
                        <option value="capture">${lang.captureInbox}</option>
                    </select>
                    <input class="b3-text-field" type="search" aria-label="${lang.knowledgeFind}" placeholder="${lang.knowledgeFind}">
                    <button data-w="find">${lang.search}</button>
                    <button data-w="prev">${lang.previous}</button><button data-w="next">${lang.next}</button>
                    <select class="b3-select" aria-label="${lang.writingSource}"></select>
                    <span data-results aria-live="polite"></span>
                    <button data-w="add">${lang.writingAdd}</button>
                </div>
                <nav></nav>
                <select class="b3-select" aria-label="${lang.writingVersions}"></select>
                <button data-w="preview">${lang.workspacePreview}</button>
                <button data-w="restore">${lang.writingRestore}</button>
                <details class="writing-layout">
                    <summary>${lang.writingLayout}</summary>
                    <fieldset>
                        <input class="b3-text-field" placeholder="${lang.writingByline}">
                        <label>${lang.writingPaper}<select class="b3-select"><option>A4</option><option>A5</option><option>Letter</option></select></label>
                        <label>${lang.writingFont}<select class="b3-select"><option value="serif">${lang.writingSerif}</option>
                            <option value="sans-serif">${lang.writingSans}</option><option value="monospace">${lang.writingMono}</option></select></label>
                        <label>${lang.writingSize}<input class="b3-text-field" type="number" min="8" max="24" required></label>
                        <label>${lang.writingMargin}<input class="b3-text-field" type="number" min="8" max="45" required></label>
                        <label>${lang.writingSpacing}<input class="b3-text-field" type="number" min="100" max="240" required></label>
                        <label><input type="checkbox"> ${lang.writingContents}</label>
                        <label><input type="checkbox"> ${lang.writingBreaks}</label>
                        <label><input type="checkbox"> ${lang.writingRefs}</label>
                    </fieldset>
                </details>
                <div data-warnings></div>
                <details class="writing-layout" data-library>
                    <summary>${lang.writingResearch}</summary>
                    <div></div>
                    <button data-w="source">${lang.writingCreateSource}</button>
                </details>
            </aside>
            <main></main>
            <iframe hidden sandbox="allow-same-origin allow-modals" title="${lang.writingSplit}"></iframe>
        </div>`,
        destroyCallback: () => {
            closed = true;
            window.removeEventListener("scribli:closeNotebook", close);
            root.replaceChildren();
            if (changed || mode.refresh) mode.onSaved(savedBook || book);
        },
    });
    window.addEventListener("scribli:closeNotebook", close);
    const root = dialog.element.querySelector<HTMLElement>(".writing-desk");
    const [kind, source, version] = Array.from(root.querySelectorAll("select"));
    const [title, goal, search] = Array.from(root.querySelectorAll<HTMLInputElement>("aside input"));
    const library = root.querySelector<HTMLElement>("[data-library] div");
    const status = root.querySelector("[role=status]");
    const main = root.querySelector("main");
    const nav = root.querySelector("nav");
    let frame = root.querySelector("iframe");
    let proof: Document;
    const images = root.querySelector<HTMLInputElement>("[data-images]");
    const imageSummary = root.querySelector("[data-image-summary]");
    const settings = root.querySelector("fieldset");
    const [paper, font] = Array.from(settings.querySelectorAll("select"));
    const [byline, size, margin, spacing, contents, breaks, references] = Array.from(settings.querySelectorAll("input"));
    const warnings = root.querySelector("[data-warnings]");
    const warningLabels: Record<string, string> = {missing: lang.writingMissing, changed: lang.writingChanged,
        unfinished: lang.writingUnfinished, discussion: lang.writingPending, media: lang.writingMedia};
    const actions = new Map(Array.from(root.querySelectorAll<HTMLButtonElement>("[data-w]"), b => [b.dataset.w, b]));
    const op = (key: string) => actions.get(key);
    const addSource = root.querySelector<HTMLElement>("[data-add]");
    const results = root.querySelector<HTMLElement>("[data-results]");
    const progress = root.querySelector("progress");
    const progressText = root.querySelector("[data-progress]");
    root.querySelectorAll("button").forEach(b => b.className = "b3-button b3-button--text");
    op("save").className = "b3-button";
    const positions = new Map<string, ReviewPosition>();
    let selectedSection = mode?.section;
    const proofNote = document.createElement("p");
    const guide = document.createElement("div");
    const text = (tag: string, value: string) => {
        const el = document.createElement(tag);
        el.textContent = value;
        return el;
    };
    {
        root.classList.add("desk-guide", `desk-guide--${mode.panel}`);
        const aside = root.querySelector("aside");
        const header = root.querySelector("header");
        const back = document.createElement("button");
        back.className = "b3-button b3-button--text";
        back.textContent = lang.writerBack;
        back.onclick = () => Dialog.dismissTop();
        guide.append(text("strong", ""), text("p", {publish: lang.writerPublishGuide, review: lang.writerReviewGuide,
            history: lang.writerHistoryGuide, research: lang.writerResearchGuide, add: lang.writerAddGuide, settings: lang.writerSettingsGuide}[mode.panel]));
        op("save").textContent = lang.writerSaveChanges;
        const sources = root.querySelector<HTMLDetailsElement>("[data-library]");
        const layout = root.querySelector<HTMLDetailsElement>(".writing-layout");
        const imageLabel = images.parentElement;
        const goalLabel = goal.parentElement;
        // Only mount controls for the current task. Detached controls cannot
        // receive keyboard shortcuts or appear in accessibility navigation.
        header.replaceChildren(guide, op("save"), back);
        aside.replaceChildren();
        header.insertBefore(op("reload"), back);
        if (history || adding) header.append(op("split"));
        if (history) op("save").hidden = true;
        if (publishing) {
            const exportOptions = document.createElement("div");
            exportOptions.className = "desk-guide__export";
            op("print").textContent = lang.writerPrint;
            exportOptions.append(text("h3", lang.writerExport), op("print"), text("p", lang.writerPrintHint),
                op("html"), text("p", lang.writerHTMLHint), op("download"), text("p", lang.writerMarkdownHint),
                imageLabel, text("p", lang.writerIncludeHint), imageSummary);
            aside.append(exportOptions, layout, text("h3", lang.writerChecklist), warnings, op("split"));
            proofNote.className = "desk-guide__notice";
            frame.title = lang.writerProof;
            root.append(proofNote);
            main.hidden = true;
        } else if (reviewing) {
            aside.append(text("h3", lang.writerOutline), nav);
        } else if (history) {
            aside.append(text("h3", lang.writingVersions), version, op("preview"), op("restore"), nav);
            op("reload").textContent = lang.writerCurrent;
        } else if (research) {
            sources.open = true;
            aside.append(sources);
        } else if (setup) {
            aside.append(text("label", lang.writingTitle), title, goalLabel, progress, progressText, op("archive"));
            main.hidden = true;
        } else if (adding) {
            if (!selection) aside.append(text("label", lang.writingTitle), title);
            aside.append(addSource, nav);
        }
    }
    const request = async (action: string, args: object = {}): Promise<Result> => {
        if (action === "save_manuscript" || action === "editorial") {
            if (window.scribli.config.readonly || !writable) throw new Error(lang.recordReadOnly);
            saving = true;
        }
        const response = await fetchSyncPost(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop",
            {action, notebook: box, ...args}, undefined, true);
        if ((action === "save_manuscript" || action === "editorial") && response?.code === 0 && response.data?.draft) {
            changed = true;
            savedBook = response.data.draft;
            notifyManuscriptSave(box);
        }
        if (closed || dialog.element.inert || response?.code || !response?.data) throw new Error(response?.msg || lang.branchUnavailable);
        return response.data;
    };
    const run = async (work: () => Promise<void>) => {
        if (closed || dialog.element.inert || root.inert) return;
        const focused = document.activeElement as HTMLElement;
        root.inert = true;
        root.setAttribute("aria-busy", "true");
        status.textContent = lang.loading;
        status.classList.remove("ft__error");
        try { await work(); } catch (error) {
            if (!closed) {
                status.classList.add("ft__error");
                status.textContent = error.message;
            }
        } finally {
            saving = false;
            if (status.textContent === lang.loading) status.textContent = dirty ? lang.writingUnsaved : "";
            root.inert = false;
            root.removeAttribute("aria-busy");
            if (!closed && !dialog.element.inert && root.contains(focused) && document.activeElement === document.body) focused.focus();
        }
    };
    const button = (name: string, click: () => void) => {
        const b = document.createElement("button");
        b.textContent = name;
        b.className = "b3-button b3-button--text";
        b.onclick = click;
        return b;
    };
    const sync = () => {
        const canEdit = writable && !past && (!book.archived || setup);
        const pending = dirty || drafts.size > 0;
        root.dataset.preventClose = String(pending);
        main.querySelectorAll<HTMLButtonElement>("[data-planner]").forEach(b => b.disabled = pending);
        guide.firstElementChild.textContent = book.title || lang.writingNew;
        if (publishing) {
            proofNote.textContent = dirty ? lang.writerLayoutHint : lang.writerNoProof;
            proofNote.hidden = !dirty && !!book.html;
            root.classList.toggle("writing-desk--split", !dirty && !!book.html);
            main.hidden = dirty || !root.classList.contains("desk-guide--compare");
            warnings.querySelectorAll("button").forEach(b => b.disabled = dirty);
        }
        title.readOnly = goal.readOnly = !canEdit;
        settings.disabled = !canEdit;
        op("save").disabled = !canEdit || !dirty || !title.value.trim() || !goal.checkValidity() ||
            [size, margin, spacing].some(el => !el.checkValidity());
        if (adding && !book.id && !book.sections.length) op("save").disabled = true;
        op("archive").disabled = !canEdit || !book.id || pending;
        op("archive").textContent = book.archived ? lang.restore : lang.branchArchive;
        op("preview").disabled = pending || !version.value;
        op("restore").hidden = !past || !writable;
        op("download").disabled = dirty || !book.complete || !book.markdown;
        op("html").disabled = dirty || !book.complete || !book.html;
        op("print").disabled = op("html").disabled || !proof;
        images.disabled = pending || !book.html;
        op("split").disabled = dirty || !book.html;
        if (dirty || !book.html) root.classList.remove("writing-desk--split");
        frame.hidden = !root.classList.contains("writing-desk--split");
        op("split").setAttribute("aria-pressed", String(!frame.hidden));
        if (publishing) op("split").setAttribute("aria-pressed", String(!main.hidden));
        addSource.hidden = !canEdit;
        main.querySelectorAll<HTMLButtonElement>("[data-review-conflict]").forEach(control => {
            control.disabled = drafts.has(control.closest("section").dataset.section);
        });
        const words = book.sections.reduce((n, p) => n + (p.exclude ? 0 : p.words || 0), 0);
        progress.hidden = !book.goal;
        progress.max = book.goal || 1;
        progress.value = words;
        progressText.textContent = `${lang.wordCount}: ${words}${book.goal ? ` / ${book.goal}` : ""}`;
    };
    const modified = () => {
        dirty = true;
        status.classList.remove("ft__error");
        status.textContent = lang.writingUnsaved;
        sync();
    };
    settings.oninput = () => {
        book.layout = {paper: paper.value, font: font.value, byline: byline.value, size: size.valueAsNumber,
            margin: margin.valueAsNumber, spacing: spacing.valueAsNumber, contents: contents.checked,
            breaks: breaks.checked, references: references.checked};
        modified();
    };
    const clearResults = () => {
        source.replaceChildren();
        source.disabled = op("add").disabled = op("prev").disabled = op("next").disabled = true;
        results.replaceChildren();
    };
    const find = async (requested = 1) => {
        clearResults();
        let result: Result;
        try {
            result = await request("query", {kind: kind.value, search: search.value, page: requested});
        } catch (error) {
            results.append(button(lang.retry, () => run(() => find(requested))));
            throw error;
        }
        page = requested;
        source.replaceChildren(...result.objects.map(o => new Option(`${o.title} · ${o.id.slice(-7)}`, o.id)));
        if (documentID && kind.value === "document" && !search.value && requested === 1) {
            if (!result.objects.some(o => o.id === documentID)) source.add(new Option(`${lang.knowledgeDocuments} · ${documentID}`, documentID));
            source.value = documentID;
        }
        source.disabled = op("add").disabled = !source.value;
        if (!source.value) results.textContent = lang.emptyContent;
        op("prev").disabled = page <= 1;
        op("next").disabled = page * 100 >= result.total;
        status.textContent = dirty ? lang.writingUnsaved : past ? lang.knowledgeHistorical : book.complete === false ? lang.writingIncomplete : "";
    };
    const render = () => {
        const expanded = new Set(Array.from(main.querySelectorAll<HTMLDetailsElement>("[data-citations][open]"),
            el => el.closest("section").dataset.section).filter(Boolean));
        main.replaceChildren();
        nav.replaceChildren();
        title.value = book.title;
        goal.value = String(book.goal);
        const readOnly = !writable || !!past || book.archived || history;
        library.replaceChildren();
        op("source").disabled = readOnly;
        const entries = new Map(book.sources.map(entry => [entry.id, entry]));
        const usage = new Map<string, number>();
        for (const part of book.sections) {
            for (const id of new Set(part.citations?.map(c => c.source))) usage.set(id, (usage.get(id) || 0) + 1);
        }
        const labels: Array<() => void> = [];
        for (const entry of book.sources) {
            const fields = document.createElement("fieldset");
            fields.disabled = readOnly;
            const uses = usage.get(entry.id) || 0;
            const summary = document.createElement("legend");
            summary.textContent = `${lang.writingCited}: ${uses}`;
            fields.append(summary);
            for (const [key, label] of [["title", lang.writingSourceTitle], ["author", lang.writingSourceAuthor],
                ["date", lang.writingSourceDate], ["identifier", lang.writingSourceID]] as const) {
                const input = document.createElement("input");
                input.className = "b3-text-field";
                input.placeholder = label;
                input.setAttribute("aria-label", label);
                input.value = entry[key] || "";
                input.oninput = () => {
                    entry[key] = input.value;
                    if (key === "title") {
                        main.querySelectorAll<HTMLOptionElement>("[data-citations] option").forEach(option => {
                            if (option.value === entry.id) option.text = entry.title || entry.id;
                        });
                    }
                    labels.forEach(update => update());
                    modified();
                };
                fields.append(input);
            }
            const remove = button(lang.writingRemoveSource, () => {
                book.sources = book.sources.filter(item => item.id !== entry.id);
                modified();
                render();
            });
            remove.disabled = uses > 0;
            fields.append(remove);
            library.append(fields);
        }
        if (reviewing && !book.sections.some(p => p.id === selectedSection)) selectedSection = book.sections[0]?.id;
        if (reviewing && !book.sections.length) main.append(text("p", lang.writerNoChapters));
        if (!setup) book.sections.forEach((part, i) => {
            if (publishing) {
                if (!part.exclude) {
                    const excerpt = document.createElement("section");
                    excerpt.append(text("h2", part.heading || `${lang.writerChapter} ${i + 1}`), text("pre", part.markdown || ""));
                    main.append(excerpt);
                }
                return;
            }
            const section = document.createElement("section");
            section.dataset.section = part.id || "";
            section.dataset.object = part.object;
            const chapter = part.heading || `${part.scene ? lang.writerScene : lang.writerChapter} ${i + 1}`;
            const jump = button(reviewing ? chapter : `${i + 1}. ${part.heading || part.object}`, () => {
                if (!reviewing) return section.scrollIntoView({block: "start"});
                selectedSection = part.id;
                main.querySelectorAll("section").forEach(el => el.hidden = el !== section);
                nav.querySelectorAll("button").forEach(el => el.setAttribute("aria-current", String(el === jump)));
                main.scrollTop = 0;
            });
            nav.append(jump);
            section.innerHTML = `<div class="writing-desk__row">
                <input class="b3-text-field" placeholder="${lang.writingHeading}" maxlength="160">
                <select class="b3-select" aria-label="${lang.writingStage}">
                    <option value="draft">${lang.writingDraft}</option><option value="review">${lang.writingReview}</option>
                    <option value="revised">${lang.writingRevised}</option><option value="final">${lang.writingFinal}</option>
                </select>
                <label>${lang.writingSectionGoal} <input class="b3-text-field" type="number" min="0"></label>
                <label><input type="checkbox"> ${lang.writingPin}</label>
                <label><input type="checkbox"> ${lang.writingExclude}</label>
            </div>
            <small></small>
            <pre></pre>
            <div class="writing-desk__notes">
                <textarea class="b3-text-field" placeholder="${lang.writingNotes}"></textarea>
                <textarea class="b3-text-field" placeholder="${lang.writingCitation}"></textarea>
            </div><footer></footer>`;
            const [heading, target, pin, exclude] = Array.from(section.querySelectorAll("input"));
            const stage = section.querySelector("select");
            const [notes, citation] = Array.from(section.querySelectorAll("textarea"));
            const footer = section.querySelector("footer");
            const readingTitle = document.createElement("h2");
            const readingCitation = document.createElement("blockquote");
            readingTitle.className = readingCitation.className = "writing-desk__reading";
            section.prepend(readingTitle);
            section.append(readingCitation);
            const label = section.querySelector("small");
            const updateLabel = () => {
                readingTitle.textContent = part.heading || chapter;
                readingCitation.textContent = [part.citation, ...(part.citations || []).map(c => {
                    const entry = entries.get(c.source);
                    return [entry?.author, entry?.title, entry?.date, entry?.identifier, c.locator].filter(Boolean).join(", ");
                })].filter(Boolean).join("\n");
                section.dataset.excluded = String(part.exclude);
                const state = part.missing ? lang.writingMissing : part.changed ? (reviewing && !part.pinned ? lang.writerLatest : lang.writingChanged) : "";
                label.textContent = `${reviewing ? "" : part.object + " · "}${lang.wordCount}: ${part.words ?? "-"}${part.goal ? ` / ${part.goal}` : ""}${state ? ` · ${state}` : ""}`;
            };
            heading.value = part.heading;
            target.value = String(part.goal);
            stage.value = part.stage;
            pin.checked = part.pinned;
            exclude.checked = part.exclude;
            notes.value = part.notes;
            citation.value = part.citation;
            labels.push(updateLabel);
            if (research && book.sources.length) {
                const refs = document.createElement("details");
                const summary = document.createElement("summary");
                summary.textContent = `${lang.writingCitations} (${part.citations?.length || 0})`;
                refs.append(summary);
                const picker = (value: string) => {
                    const select = document.createElement("select");
                    select.className = "b3-select";
                    select.setAttribute("aria-label", lang.writingChooseSource);
                    const chosen = entries.get(value) || book.sources[0];
                    select.add(new Option(chosen.title || chosen.id, chosen.id));
                    const populate = () => {
                        if (select.options.length === book.sources.length) return;
                        const selected = select.value;
                        select.replaceChildren(...book.sources.map(entry => new Option(entry.title || entry.id, entry.id)));
                        select.value = selected;
                    };
                    select.onfocus = select.onpointerdown = populate;
                    select.disabled = readOnly;
                    return select;
                };
                const redraw = () => {
                    modified();
                    render();
                    main.querySelectorAll<HTMLDetailsElement>("[data-citations]")[i].open = true;
                };
                refs.dataset.citations = "";
                refs.open = expanded.has(part.id);
                for (const cite of part.citations || []) {
                    const line = document.createElement("div");
                    line.className = "writing-desk__row";
                    const select = picker(cite.source);
                    const locator = document.createElement("input");
                    locator.className = "b3-text-field";
                    locator.placeholder = lang.writingLocator;
                    locator.setAttribute("aria-label", lang.writingLocator);
                    locator.value = cite.locator || "";
                    locator.disabled = readOnly;
                    locator.oninput = () => {
                        cite.locator = locator.value;
                        updateLabel();
                        modified();
                    };
                    select.onchange = () => {
                        cite.source = select.value;
                        redraw();
                    };
                    line.append(select, locator);
                    if (!readOnly) line.append(button(lang.writingUncite, () => {
                        part.citations = part.citations.filter(c => c !== cite);
                        redraw();
                    }));
                    refs.append(line);
                }
                if (!readOnly) {
                    const select = picker("");
                    refs.append(select, button(lang.writingCite, () => {
                        (part.citations ||= []).push({source: select.value, locator: ""});
                        redraw();
                    }));
                }
                footer.before(refs);
            }
            updateLabel();
            section.querySelector("pre").textContent = part.markdown ?? (part.missing ? lang.writingMissing : lang.writingLoad);
            if (research || history) {
                section.querySelector(".writing-desk__row").remove();
                section.querySelector(".writing-desk__notes").remove();
                readingTitle.className = "";
                readingTitle.textContent = chapter;
                label.remove();
                if (research) {
                    section.querySelector("pre").remove();
                    main.append(section);
                    return;
                }
            }
            for (const input of [heading, target, stage, pin, exclude, notes, citation]) {
                input.disabled = readOnly;
                input.oninput = () => {
                    part.heading = heading.value;
                    part.goal = target.valueAsNumber || 0;
                    part.pinned = pin.checked;
                    part.exclude = exclude.checked;
                    part.stage = stage.value;
                    part.notes = notes.value;
                    part.citation = citation.value;
                    jump.textContent = reviewing ? part.heading || chapter : `${i + 1}. ${part.heading || part.object}`;
                    updateLabel();
                    modified();
                };
            }
            if (part.liveHash && !adding) {
                const comparison = document.createElement("details");
                const summary = document.createElement("summary");
                summary.textContent = lang.writingCompare;
                const preview = document.createElement("pre");
                preview.textContent = part.liveMarkdown || "";
                comparison.append(summary, preview);
                if (!readOnly) {
                    const accept = button(lang.writingAccept, () => {
                        part.hash = part.liveHash;
                        part.markdown = part.liveMarkdown;
                        part.liveHash = undefined;
                        part.changed = false;
                        modified();
                        render();
                    });
                    accept.dataset.reviewConflict = "true";
                    comparison.append(accept);
                }
                section.append(comparison);
            }
            if (past && writable) footer.append(button(lang.writingSectionRestore, () => {
                confirmDialog(lang.writingSectionRestore, lang.writerRestorePart, () => {
                    void run(async () => display(await request("save_manuscript", {revision, manuscriptID: book.id,
                        restoreRevision: past, restoreSection: part.id})));
                });
            }));
            if (adding && !readOnly && !part.id) {
                for (const delta of [-1, 1]) {
                    const move = button(delta < 0 ? lang.moveUp : lang.moveDown, () => {
                        const list = book.sections;
                        [list[i], list[i + delta]] = [list[i + delta], list[i]];
                        modified();
                        render();
                        const moved = main.querySelectorAll<HTMLElement>("section")[i + delta];
                        moved.scrollIntoView({block: "nearest"});
                        moved.querySelector<HTMLElement>("input,select")?.focus({preventScroll: true});
                    });
                    move.disabled = !book.sections[i + delta] || !!book.sections[i + delta]?.folder;
                    footer.append(move);
                }
                const remove = button(lang.remove, () => {
                    book.sections.splice(i, 1);
                    modified();
                    render();
                });
                remove.dataset.reviewConflict = "true";
                footer.append(remove);
            }
            if (adding) {
                section.querySelector(".writing-desk__notes").remove();
                if (part.id) {
                    section.querySelector(".writing-desk__row").remove();
                    section.prepend(text("h2", chapter));
                }
            }
            if (reviewing && part.id) {
                const draft: ReviewDraft = drafts.get(part.id) || {hash: part.hash, start: 0, end: 0, replies: new Map()};
                const trackDraft = () => {
                    if (draft.edit !== undefined || draft.proposal || draft.replies.size) drafts.set(part.id, draft);
                    else drafts.delete(part.id);
                    status.classList.remove("ft__error");
                    status.textContent = drafts.size ? lang.writingReviewPending : dirty ? lang.writingUnsaved : "";
                    sync();
                };
                if (reviewing && !positions.has(part.id)) positions.set(part.id, {});
                const position = positions.get(part.id);
                const panel = manuscriptReview(part, readOnly, (change: {operation: string; id?: string}, clear) => {
                    if (dirty) {
                        status.textContent = lang.writingSaveFirst;
                        return;
                    }
                    if ((change.operation === "accept" && drafts.has(part.id)) ||
                        (change.operation !== "reply" && draft.replies.has(change.id))) {
                        status.textContent = lang.writingReviewPending;
                        return;
                    }
                    void run(async () => {
                        const result = await request("editorial", {revision, manuscriptID: book.id, editorial: {section: part.id, ...change}});
                        clear?.();
                        trackDraft();
                        if (position) {
                            const updated = result.draft.sections.find(p => p.id === part.id);
                            const thread = change.id ? updated?.threads?.find(t => t.id === change.id) : updated?.threads?.at(-1);
                            position.composing = false;
                            position.thread = thread?.state === "open" ? thread.id : undefined;
                            if (!change.id || change.operation === "reopen") {
                                position.filter = "open";
                                position.query = "";
                            }
                        }
                        display(result);
                        const reopened = main.querySelector<HTMLDetailsElement>(`section[data-section="${part.id}"] .writing-review`);
                        if (reopened) {
                            reopened.open = true;
                            if (!reviewing) reopened.scrollIntoView({block: "nearest"});
                        }
                    });
                }, draft, trackDraft, position);
                panel.open = reviewing || drafts.has(part.id);
                section.append(panel);
            }
            if (reviewing) {
                section.hidden = part.id !== selectedSection;
                jump.setAttribute("aria-current", String(!section.hidden));
                const discussion = section.querySelector<HTMLElement>(".writing-review");
                const options = document.createElement("details");
                const row = section.querySelector(".writing-desk__row");
                options.append(text("summary", lang.writerReviewOptions), text("p", lang.writerReviewPin), row, citation);
                heading.setAttribute("aria-label", lang.writingHeading);
                stage.before(text("span", lang.writingStage));
                const note = text("label", lang.writingNotes);
                note.append(notes);
                section.querySelector(".writing-desk__notes").remove();
                footer.hidden = true;
                section.querySelector("pre").hidden = !!discussion;
                section.prepend(text("h2", chapter), label);
                if (discussion) {
                    discussion.querySelector("summary").textContent = lang.writerReviewText;
                    label.after(discussion);
                }
                if (mode.notes) {
                    const planner = button(`${lang.writerNotes} (${(part.editorialNotes?.length || 0) + Number(!!part.notes)})`, () => {
                        if (dirty || drafts.size || saving) return;
                        dialog.destroy();
                        mode.notes(part.id);
                    });
                    planner.dataset.planner = "true";
                    section.append(planner);
                } else section.append(note, text("p", lang.writerReviewNote));
                section.append(options);
            }
            main.append(section);
        });
        sync();
    };
    const display = (data: Result, at = "") => {
        dirty = false;
        past = at;
        if (!past) {
            revision = data.revision;
            writable = !window.scribli.config.readonly && (!isBrowser() || data.access.http === "manage");
            version.replaceChildren(...(data.history || []).map(e => new Option(`${new Date(e.time).toLocaleString()} · ${e.source}`, e.revision)));
        }
        book = data.draft || {title: "", goal: 0, sections: [], archived: false};
        book.sections ||= [];
        book.sources ||= [];
        const layout = book.layout;
        byline.value = layout?.byline || "";
        paper.value = layout?.paper || "A4";
        font.value = layout?.font || "serif";
        size.value = String(layout?.size || 12);
        margin.value = String(layout?.margin || 20);
        spacing.value = String(layout?.spacing || 150);
        contents.checked = !!layout?.contents;
        breaks.checked = !!layout?.breaks;
        references.checked = !!layout?.references;
        images.checked = book.imagesIncluded !== undefined || book.imagesOmitted !== undefined;
        imageSummary.textContent = images.checked ? `${lang.writingEmbedded}: ${book.imagesIncluded || 0} / ${lang.writingOmitted}: ${book.imagesOmitted || 0}` : "";
        // A previous srcdoc can still report complete while the new proof is loading.
        proof = undefined;
        const next = frame.cloneNode(false) as HTMLIFrameElement;
        next.onload = () => {
            if (closed || next !== frame || next.contentDocument?.URL !== "about:srcdoc") return;
            proof = next.contentDocument;
            sync();
        };
        next.srcdoc = book.html || "";
        frame.replaceWith(next);
        frame = next;
        warnings.replaceChildren();
        for (const issue of book.warnings || []) {
            const index = book.sections.findIndex(p => p.id === issue.section);
            const part = book.sections[index];
            const name = `${part?.heading || `${lang.writerChapter} ${index + 1}`} · ${warningLabels[issue.reason] || issue.reason}`;
            if (mode.review && part) warnings.append(button(name, () => {
                if (dirty || saving) return;
                dialog.destroy();
                mode.review(part.id);
            }));
            else warnings.append(text("p", name));
        }
        if (!warnings.childElementCount) warnings.append(text("p", lang.writerChecklistClear));
        status.textContent = drafts.size ? lang.writingReviewPending : past ? lang.knowledgeHistorical : book.complete === false ? lang.writingIncomplete : "";
        render();
        if ((history || research) && mode.section) main.querySelector<HTMLElement>(`[data-section="${CSS.escape(mode.section)}"]`)?.scrollIntoView({block: "nearest"});
    };
    const load = (id = "", at = "") => run(async () => display(await request("manuscripts", {manuscriptID: id, at}), at));
    const save = (archive = book.archived) => run(async () => {
        display(await request("save_manuscript", {revision, manuscript: {...manuscriptPayload(book), archived: archive}}));
        if (adding) {
            status.textContent = lang.writerLinked;
            if (documentID && selection) dialog.destroy();
        }
    });
    title.oninput = () => { book.title = title.value; modified(); };
    op("source").onclick = () => {
        book.sources.push({id: Lute.NewNodeID(), title: "", author: "", date: "", identifier: ""});
        modified();
        render();
        library.lastElementChild.querySelector("input").focus();
    };
    goal.oninput = () => { book.goal = goal.valueAsNumber || 0; modified(); };
    kind.onchange = () => { search.value = ""; void run(find); };
    search.oninput = clearResults;
    op("find").onclick = () => run(find);
    op("prev").onclick = () => run(() => find(page - 1));
    op("next").onclick = () => run(() => find(page + 1));
    search.onkeydown = event => {
        if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            op("find").click();
        }
    };
    op("add").onclick = () => {
        if (!source.value || source.disabled || past || !writable) return;
        book.sections.push({object: source.value, heading: "", notes: "", citation: "", goal: 0, stage: "draft", exclude: false, pinned: false});
        modified();
        render();
        main.lastElementChild.scrollIntoView({block: "nearest"});
    };
    op("save").onclick = () => save();
    op("archive").onclick = () => {
        if (book.archived) void save(false);
        else confirmDialog(lang.branchArchive, lang.writerArchiveConfirm, () => { void save(true); });
    };
    op("reload").onclick = () => {
        if (loading) return initialize();
        if (dirty || drafts.size) confirmDialog(lang.refresh, lang.writingDiscard, () => run(async () => {
            const result = await request("manuscripts", {manuscriptID: book.id});
            drafts.clear();
            display(result);
        }),
            () => op("reload").focus(), false, () => op("reload").focus()).element.querySelector<HTMLButtonElement>("#cancelDialogConfirmBtn").focus();
        else void load(book.id);
    };
    op("preview").onclick = () => load(book.id, version.value);
    op("restore").onclick = () => {
        if (past && writable) confirmDialog(lang.writingRestore, lang.writerRestoreConfirm, () => {
            void run(async () => display(await request("save_manuscript", {revision, manuscriptID: book.id, restoreRevision: past})));
        });
    };
    op("split").onclick = () => {
        root.classList.toggle(publishing ? "desk-guide--compare" : "writing-desk--split");
        sync();
    };
    images.onchange = () => run(async () => {
        const includeImages = images.checked;
        try {
            const result = await request("manuscripts", {manuscriptID: book.id, at: past, includeImages});
            display(result, past);
            images.checked = includeImages;
            if (includeImages && !imageSummary.textContent) imageSummary.textContent = lang.writingNoImages;
        } catch (error) {
            images.checked = !includeImages;
            throw error;
        }
    });
    op("print").onclick = () => run(async () => {
        if (!book.html || dirty) return;
        if (frame.hidden) op("split").click();
        const doc = frame.contentDocument;
        if (!doc || doc !== proof || doc.readyState !== "complete" || doc.images.length !== (book.imagesIncluded || 0)) throw new Error(lang.writingProofLoading);
        await Promise.all(Array.from(doc.images, image => image.decode()));
        if (!closed && !dialog.element.inert && doc === frame.contentDocument) frame.contentWindow.print();
    });
    const download = (html: boolean) => confirmDialog(html ? lang.writingHTML : lang.writingDownload,
        html ? images.checked ? lang.writingIllustratedHTML : lang.writingPlainHTML : lang.writingPlain, () => {
        const body = html ? book.html : book.markdown;
        if (closed || dirty || !body) return;
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([body], {type: html ? "text/html;charset=utf-8" : "text/markdown;charset=utf-8"}));
        const filename = book.title.replace(/[\\/:*?"<>|]/g, "_").replace(/[. ]+$/, "")
            .replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?=\.|$)/i, "_$1");
        link.download = `${filename || "Manuscript"}.${html ? "html" : "md"}`;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }, () => op(html ? "html" : "download").focus(), false, () => op(html ? "html" : "download").focus());
    op("html").onclick = () => download(true);
    op("download").onclick = () => download(false);
    const initialize = async () => {
        await run(async () => {
            const controls = root.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>("button, input, select");
            controls.forEach(el => el.disabled = el !== op("reload"));
            const data = await request("manuscripts", selection ? {manuscriptID: selection} : {});
            if (selection && data.draft?.id !== selection) throw new Error(lang.branchUnavailable);
            controls.forEach(el => el.disabled = false);
            loading = false;
            display(data);
            if (adding) await find();
        });
        if (adding && !selection && !loading && !closed && writable) title.focus();
    };
    void initialize();
};
