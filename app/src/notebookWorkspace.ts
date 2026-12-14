import {Dialog} from "./dialog";
import {openEditorLayout} from "./editorLayout";
import {openNotebookTemplates} from "./notebookTemplates";
import type {Widget} from "./databaseReport";
import {openBranches} from "./history/branches";
import {openKnowledge} from "./knowledge";
import {openNotebookInbox} from "./notebookInbox";
import {fetchSyncPost} from "./util/fetch";
import {isBrowser} from "./util/functions";
import {getNotebookName} from "./util/pathName";
import {arrangeWidgets, showDashboard, type DashboardData} from "./workspaceDashboard";

interface Destination {
    anchors?: Array<{document: string; block: string}>;
    id: string;
    kind: string;
    title: string;
    document?: string;
    block?: string;
    unavailable?: boolean;
}

interface WorkspaceData extends DashboardData {
    tasks?: Array<{id: string; document: string; title: string; path: string; state: string; marker: string; revision: string}>;
    health?: {
        scan: string;
        nextPage?: number;
        checked: Record<string, number>;
        counts: Record<string, number>;
        incomplete: string[];
        issues: Array<{kind: string; object: string; target?: string; label?: string; locations?: number}>;
        total: number;
    };
    revision: string;
    workspace: {widgets?: Widget[]; home: string; layout: string; shortcuts: string[]; panels: string[]; name?: string; accent?: string; compact?: boolean; paused?: boolean};
    history?: Array<{time: string; revision: string; source: string; workspace: WorkspaceData["workspace"]}>;
    collections: {id: string; name: string; archived: boolean}[];
    destinations?: Destination[];
    objects: Destination[];
    total: number;
    access: {http: string};
    summary?: {sum: number; average: number; values: number};
}

const request = async (notebook: string, action: string, args: object = {}): Promise<WorkspaceData> => {
    const result = await fetchSyncPost(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop", {notebook, action, ...args});
    if (result.code || !result.data) throw new Error(result.msg || window.scribli.languages.branchUnavailable);
    return result.data;
};

const openTarget = (box: string, item: Destination) => {
    if (item.kind === "collection") openKnowledge(box, box, box, item.id.split(":")[1]);
    else if (item.kind === "branch") openBranches(item.document, box, item.id.split(":")[2]);
    else if (item.kind === "document" || item.kind === "block" || item.kind === "canvas" || item.kind === "database") {
        window.openFileByURL(`scribli://blocks/${item.block || item.id}?focus=1`);
    } else openKnowledge(box, item.document || box, item.id);
};

export const openNotebookHome = async (box: string, fallback: () => void) => {
    let closed = false;
    const close = (event: CustomEvent<string>) => { if (event.detail === box) closed = true; };
    window.addEventListener("scribli:closeNotebook", close);
    try {
        const data = await request(box, "home");
        if (closed) return;
        if (data.workspace.paused || !data.workspace.home) return fallback();
        const destination = data.destinations?.[0];
        if (!destination || destination.unavailable) openNotebookWorkspace(box);
        else openTarget(box, destination);
    } catch {
        if (!closed) fallback();
    } finally {
        window.removeEventListener("scribli:closeNotebook", close);
    }
};

export const openNotebookWorkspace = (box: string, documentID = "") => {
    const lang = window.scribli.languages;
    let closed = false;
    let data: WorkspaceData;
    const close = (event: CustomEvent<string>) => { if (event.detail === box) dialog.destroy(); };
    const dialog = new Dialog({
        title: lang.notebookWorkspace,
        width: "min(980px, 96vw)", height: "min(720px, 88vh)",
        content: `<div class="notebook-workspace">
            <div class="block__icons"><strong class="fn__flex-1"></strong>
                <button data-w="home" class="b3-button b3-button--text">${lang.workspaceHome}</button>
                <button data-w="inbox" class="b3-button b3-button--text">${lang.captureInbox}</button>
                <button data-w="writing" class="b3-button b3-button--text">${lang.notebookWriting}</button>
                <button data-w="templates" class="b3-button b3-button--text">${lang.notebookTemplates}</button>
                <button data-w="tasks" class="b3-button b3-button--text">${lang.workspaceTasks}</button>
                <button data-w="health" class="b3-button b3-button--text">${lang.workspaceHealth}</button>
                <button data-w="refresh" class="b3-button b3-button--text">${lang.refresh}</button>
            </div>
            <div role="status" class="ft__error"></div>
            <nav></nav>
            <div data-health></div>
            <details><summary>${lang.workspaceCustomize}</summary>
                <div class="notebook-workspace__controls">
                    <select class="b3-select" aria-label="${lang.workspaceHome}"></select>
                    <select class="b3-select" aria-label="${lang.workspaceLayout}">
                        <option value="grid">${lang.workspaceGrid}</option><option value="list">${lang.workspaceList}</option>
                    </select>
                    <button class="b3-button" data-w="save">${lang.workspaceSave}</button>
                </div>
                <div class="notebook-workspace__controls">
                    <select class="b3-select" aria-label="${lang.workspaceKind}"></select>
                    <input class="b3-text-field" placeholder="${lang.knowledgeFind}">
                    <button class="b3-button b3-button--outline" data-w="find">${lang.search}</button>
                    <select class="b3-select" aria-label="${lang.workspaceDestination}"></select>
                    <button class="b3-button b3-button--outline" data-w="pin">${lang.pin}</button>
                    <button class="b3-button b3-button--outline" data-w="panel">${lang.workspacePanel}</button>
                    <button class="b3-button b3-button--outline" data-w="document">${lang.widgetDocument}</button>
                </div>
                <div data-order></div>
                <div class="notebook-workspace__controls">
                    <input class="b3-text-field" data-name placeholder="${lang.workspaceVersionName}" maxlength="100">
                    <select class="b3-select" data-accent aria-label="${lang.workspaceAccent}">
                        <option value="">${lang.workspaceTheme}</option>
                        <option value="teal">${lang.workspaceTeal}</option>
                        <option value="amber">${lang.workspaceAmber}</option>
                        <option value="blue">${lang.workspaceBlue}</option>
                        <option value="rose">${lang.workspaceRose}</option>
                    </select>
                    <label><input data-compact type="checkbox"> ${lang.workspaceCompact}</label>
                    <label><input data-paused type="checkbox"> ${lang.workspacePause}</label>
                </div>
                <div class="notebook-workspace__controls">
                    <select class="b3-select" data-versions aria-label="${lang.workspaceVersions}"></select>
                    <button class="b3-button b3-button--outline" data-w="preview">${lang.workspacePreview}</button>
                    <button class="b3-button b3-button--outline" data-w="historical">${lang.widgetHistorical}</button>
                    <button class="b3-button b3-button--outline" data-w="defaults">${lang.workspaceDefaults}</button>
                </div>
                <div data-preview></div>
            </details>
            <main></main>
        </div>`,
        destroyCallback: () => {
            closed = true;
            window.removeEventListener("scribli:closeNotebook", close);
        },
    });
    window.addEventListener("scribli:closeNotebook", close);
    const root = dialog.element.querySelector<HTMLElement>(".notebook-workspace");
    root.querySelector("strong").textContent = getNotebookName(box);
    const status = root.querySelector("[role=status]");
    const [home, layout, kind, picker] = Array.from(root.querySelectorAll("select"));
    const search = root.querySelector("input");
    const name = root.querySelector<HTMLInputElement>("[data-name]");
    const accent = root.querySelector<HTMLSelectElement>("[data-accent]");
    const compact = root.querySelector<HTMLInputElement>("[data-compact]");
    const paused = root.querySelector<HTMLInputElement>("[data-paused]");
    const versions = root.querySelector<HTMLSelectElement>("[data-versions]");
    const preview = root.querySelector("[data-preview]");
    const style = () => {
        root.dataset.accent = accent.value;
        root.classList.toggle("notebook-workspace--compact", compact.checked);
    };
    accent.onchange = compact.onchange = style;
    const nav = root.querySelector("nav");
    const main = root.querySelector("main");
    const order = root.querySelector("[data-order]");
    const health = root.querySelector("[data-health]");
    const op = (id: string) => root.querySelector<HTMLButtonElement>(`[data-w="${id}"]`);
    const targets = new Map<string, Destination>();
    const button = (text: string, click: () => void) => {
        const element = document.createElement("button");
        element.className = "b3-button b3-button--text";
        element.textContent = text;
        element.onclick = click;
        return element;
    };
    const run = async (work: () => Promise<void>) => {
        if (closed || root.inert) return;
        root.inert = true;
        status.textContent = "";
        try { await work(); } catch (error) { status.textContent = error.message; } finally { root.inert = false; }
    };
    const go = (target: Destination) => {
        if (!target || target.unavailable) return;
        dialog.destroy();
        openTarget(box, target);
    };
    const diagnose = (category = "", page = 1, healthScan = "", search = "") => run(async () => {
        const response = await request(box, "health", {kind: category, page, healthScan, search});
        if (closed) return;
        const report = response.health;
        const labels: Record<string, string> = {
            resource: lang.workspaceMissing, external: lang.workspaceExternal, isolated: lang.workspaceIsolated,
            formula: lang.collectionError, shortcut: lang.workspaceBroken, endpoint: lang.workspaceEndpoint,
            duplicate: lang.workspaceDuplicate,
            passage: lang.workspacePassage, pin: lang.workspacePin, canvasGraph: lang.workspaceCanvasGraph,
            canvasTarget: lang.workspaceCanvasTarget, canvasLink: lang.workspaceCanvasLink,
        };
        health.replaceChildren();
        health.scrollTop = 0;
        const summary = document.createElement("p");
        summary.textContent = `${lang.workspaceChecked}: ${Object.entries(report.checked).map(([key, count]) => `${key}: ${count}`).join(" · ")}`;
        health.append(summary);
        if (report.incomplete.length) health.append(`${lang.workspaceIncomplete}: ${report.incomplete.join(", ")}`);
        const categories = document.createElement("div");
        const filter = document.createElement("input");
        filter.type = "search";
        filter.className = "b3-text-field";
        filter.placeholder = lang.workspaceFindIssue;
        filter.setAttribute("aria-label", lang.workspaceFindIssue);
        filter.maxLength = 512;
        filter.value = search;
        const find = () => diagnose(category, 1, report.scan, filter.value);
        filter.onkeydown = event => {
            if (event.key === "Enter" && !event.isComposing) {
                event.preventDefault();
                find();
            }
        };
        categories.append(filter, button(lang.search, find), button(lang.refresh, () => diagnose(category, 1, "", filter.value)));
        const all = button(lang.workspaceAll, () => diagnose("", 1, report.scan, filter.value));
        all.setAttribute("aria-pressed", String(!category));
        categories.append(all);
        for (const [key, count] of Object.entries(report.counts)) {
            const choose = button(`${labels[key]} (${count})`, () => diagnose(key, 1, report.scan, filter.value));
            choose.setAttribute("aria-pressed", String(key === category));
            categories.append(choose);
        }
        categories.append(button(lang.close, () => health.replaceChildren()));
        health.append(categories);
        const range = document.createElement("p");
        range.setAttribute("aria-live", "polite");
        range.textContent = report.issues.length ? `${(page - 1) * 100 + 1}-${(page - 1) * 100 + report.issues.length} / ${report.total}` : lang.workspaceNoIssues;
        health.append(range);
        for (const issue of report.issues) {
            const location = issue.locations > 1 ? ` (${issue.locations} ${lang.workspaceLocations})` : "";
            const item = button(`${labels[issue.kind]} · ${issue.label || issue.target || ""}${location} · ${issue.object}`, () => {
                if (issue.kind === "shortcut") {
                    root.querySelector("details").open = true;
                    order.scrollIntoView({block: "nearest"});
                } else if (issue.kind === "resource" && issue.locations > 1) {
                    if (item.nextElementSibling?.hasAttribute("data-anchors")) {
                        item.nextElementSibling.remove();
                        item.setAttribute("aria-expanded", "false");
                        return;
                    }
                    void run(async () => {
                        const result = await request(box, "get", {object: issue.target});
                        if (closed) return;
                        const resource = result.objects[0];
                        if (!resource?.unavailable || !resource.anchors?.length) throw new Error(lang.workspaceRescan);
                        const links = document.createElement("div");
                        links.dataset.anchors = "";
                        for (const anchor of resource.anchors) {
                            links.append(button(`${anchor.document} / ${anchor.block}`, () => go({id: anchor.block, title: "", kind: "block"})));
                        }
                        item.after(links);
                        item.setAttribute("aria-expanded", "true");
                    });
                } else if (["resource", "external", "isolated", "duplicate", "passage", "pin", "canvasGraph", "canvasTarget", "canvasLink"].includes(issue.kind)) {
                    go({id: issue.object, title: "", kind: "block"});
                } else go({id: issue.object, title: "", kind: "metadata"});
            });
            item.dataset.issue = issue.kind;
            if (issue.locations > 1) item.setAttribute("aria-expanded", "false");
            health.append(item);
        }
        if (page > 1) health.append(button(lang.previous, () => diagnose(category, page - 1, report.scan, search)));
        if (report.nextPage) health.append(button(lang.next, () => diagnose(category, report.nextPage, report.scan, search)));
    });
    op("health").onclick = () => diagnose();
    op("tasks").onclick = () => {
        const controls = document.createElement("div");
        controls.className = "notebook-workspace__controls";
        const state = document.createElement("select");
        state.className = "b3-select";
        state.setAttribute("aria-label", lang.workspaceTaskState);
        state.append(new Option(lang.workspaceTaskOpen, "open"), new Option(lang.workspaceTaskDone, "done"),
            new Option(lang.workspaceTaskCustom, "custom"), new Option(lang.workspaceTaskAll, ""));
        const term = document.createElement("input");
        term.className = "b3-text-field";
        term.placeholder = lang.workspaceTaskSearch;
        const local = document.createElement("input");
        local.type = "checkbox";
        const label = document.createElement("label");
        label.append(local, ` ${lang.knowledgeThisDoc}`);
        label.hidden = !documentID || documentID === box;
        const results = document.createElement("div");
        results.style.maxHeight = "36vh";
        results.style.overflow = "auto";
        const show = async (page = 1) => {
            const response = await request(box, "tasks", {taskState: state.value, search: term.value.trim(), page,
                document: local.checked ? documentID : undefined});
            if (closed) return;
            results.replaceChildren();
            const count = document.createElement("strong");
            count.textContent = `${lang.workspaceTasks}: ${response.total}`;
            results.append(count);
            if (page > 1) results.append(button(lang.previous, () => run(() => show(page - 1))));
            if (page * 100 < response.total) results.append(button(lang.next, () => run(() => show(page + 1))));
            for (const task of response.tasks || []) {
                const row = document.createElement("div");
                row.dataset.taskId = task.id;
                const title = button(`[${task.marker}] ${task.title || task.id}`, () =>
                    go({kind: "block", id: task.id, title: task.title}));
                const path = document.createElement("small");
                path.textContent = task.path;
                row.append(title, path, button(lang.knowledge, () => openKnowledge(box, task.document, task.id)));
                if (task.state !== "custom" && !window.scribli.config.readonly && (!isBrowser() || response.access.http === "manage")) {
                    row.append(button(task.state === "done" ? lang.workspaceTaskReopen : lang.workspaceTaskComplete, () => run(async () => {
                        await request(box, "set_task", {object: task.id, revision: task.revision, taskState: task.state === "done" ? "open" : "done"});
                        await show(page);
                    })));
                }
                results.append(row);
            }
        };
        const findTasks = () => run(() => show());
        state.onchange = local.onchange = findTasks;
        term.onkeydown = event => { if (event.key === "Enter") void findTasks(); };
        controls.append(state, term, label, button(lang.search, findTasks), button(lang.cancel, () => health.replaceChildren()));
        health.replaceChildren(controls, results);
        void findTasks();
    };
    op("inbox").onclick = () => openNotebookInbox(box, documentID);
    op("templates").onclick = () => openNotebookTemplates(box, documentID, (before, after) => {
        if (data?.revision === before) data.revision = after;
    }, () => dialog.destroy());
    op("writing").onclick = () => openEditorLayout(box, box, (before, after) => {
        if (data?.revision === before) data.revision = after;
    });
    const label = (id: string) => {
        const item = targets.get(id);
        return `${item?.title || id}${item?.unavailable ? ` (${lang.branchUnavailable})` : ""}`;
    };
    const arrange = () => {
        const w = data.workspace;
        const selected = home.value;
        home.replaceChildren(new Option(lang.workspaceDefault, ""), new Option(lang.workspaceDashboard, "dashboard"));
        order.replaceChildren();
        const ids = new Set<string>();
        for (const list of [w.shortcuts, w.panels]) {
            list.forEach((key, i) => {
                const id = list === w.panels ? `collection:${key}` : key;
                ids.add(id);
                const row = document.createElement("div");
                row.className = "block__icons";
                const text = document.createElement("span");
                text.className = "fn__flex-1";
                text.textContent = `${list === w.panels ? lang.workspacePanels : lang.workspaceShortcuts} / ${label(id)}`;
                row.append(text);
                for (const delta of [-1, 1]) {
                    const move = button(delta < 0 ? lang.moveUp : lang.moveDown, () => {
                        [list[i], list[i + delta]] = [list[i + delta], list[i]];
                        arrange();
                    });
                    move.disabled = !list[i + delta];
                    row.append(move);
                }
                row.append(button(lang.remove, () => { list.splice(i, 1); arrange(); }));
                order.append(row);
            });
        }
        arrangeWidgets(order, w.widgets, arrange);
        if (w.home && w.home !== "dashboard" && !w.shortcuts.includes(w.home)) ids.add(w.home);
        for (const id of ids) home.add(new Option(label(id), id));
        home.value = ids.has(selected) || selected === "dashboard" ? selected : "";
    };
    const find = async () => {
        const term = search.value.trim().toLowerCase();
        let results: Destination[];
        if (kind.value === "collection") {
            results = data.collections.filter(c => !c.archived && c.name.toLowerCase().includes(term))
                .map(c => ({id: `collection:${c.id}`, kind: "collection", title: c.name}));
        } else if (kind.value === "branch") {
            const result = await fetchSyncPost("/api/history/listBranches", {notebook: box, document: documentID});
            if (result.code) throw new Error(result.msg);
            results = Object.entries<string>(result.data.branches).filter(([, title]) => title.toLowerCase().includes(term))
                .map(([id, title]) => ({id: `branch:${documentID}:${id}`, title, kind: "branch", document: documentID}));
        } else {
            results = (await request(box, "query", {kind: kind.value, search: term})).objects;
        }
        if (closed) return;
        picker.replaceChildren(...results.map(item => {
            targets.set(item.id, item);
            return new Option(`${item.title} · ${item.id.slice(-7)}`, item.id);
        }));
        if (results.some(item => item.id === documentID)) picker.value = documentID;
        op("pin").disabled = !results.length;
        op("panel").disabled = !results.length || kind.value !== "collection";
        op("document").disabled = !results.length || !["document", "block"].includes(kind.value);
    };
    const display = async (next: WorkspaceData) => {
        if (closed) return;
        data = next;
        health.replaceChildren();
        const w = data.workspace;
        w.shortcuts ||= [];
        w.panels ||= [];
        w.widgets ||= [];
        name.value = w.name || "";
        accent.value = w.accent || "";
        paused.checked = !!w.paused;
        compact.checked = !!w.compact;
        style();
        preview.replaceChildren();
        versions.replaceChildren(...(data.history || []).map(e => new Option(
            `${e.workspace.name || lang.workspaceVersion} · ${new Date(e.time).toLocaleString()} · ${e.source}`, e.revision)));
        op("preview").disabled = !versions.value;
        op("historical").disabled = !versions.value;
        targets.clear();
        for (const item of data.destinations || []) targets.set(item.id, item);
        nav.replaceChildren();
        for (const id of w.shortcuts) {
            const target = targets.get(id);
            const shortcut = button(label(id), () => go(target));
            shortcut.disabled = !target || target.unavailable;
            nav.append(shortcut);
        }
        layout.value = w.layout || "grid";
        main.dataset.layout = layout.value;
        main.replaceChildren();
        arrange();
        home.value = w.home;
        op("home").disabled = !w.home || w.home === "dashboard" || targets.get(w.home)?.unavailable;
        op("home").onclick = () => go(targets.get(w.home));
        root.querySelector("details").hidden = window.scribli.config.readonly || isBrowser() && data.access.http !== "manage";
        for (const id of w.panels) {
            const target = targets.get(`collection:${id}`);
            const section = document.createElement("section");
            const heading = button(label(`collection:${id}`), () => go(target));
            section.append(heading);
            main.append(section);
            if (target?.unavailable) continue;
            try {
                const result = await request(box, "query", {collectionID: id});
                if (closed) return;
                const totals = document.createElement("div");
                totals.textContent = `${lang.collectionCount}: ${result.total}`;
                if (result.summary?.values) totals.textContent += ` · ${lang.collectionSum}: ${result.summary.sum} · ${lang.collectionMean}: ${result.summary.average}`;
                section.append(totals);
                for (const item of result.objects.slice(0, 8)) section.append(button(item.title, () => go(item)));
            } catch (error) { section.append(error.message); }
        }
        await dashboard("", !!w.widgets.length);
        if (!w.widgets.length && !w.panels.length && !w.shortcuts.length) root.querySelector("details").open = true;
        if (!closed) await find();
    };
    const dashboard = (at: string, hasWidgets = true) => showDashboard(main, at, (action, args) => request(box, action, args),
        id => go({id, title: id, kind: "block"}), () => run(async () => display(data)),
        !window.scribli.config.readonly && (!isBrowser() || data.access.http === "manage"), hasWidgets);
    op("historical").onclick = () => run(async () => {
        main.replaceChildren();
        await dashboard(versions.value);
    });
    op("document").onclick = () => {
        const target = targets.get(picker.value);
        if (!target || !["document", "block"].includes(target.kind)) return;
        data.workspace.widgets.push({name: target.title || target.id, object: target.id});
        arrange();
    };
    for (const [id, title] of Object.entries({document: lang.knowledgeDocuments, block: lang.agentCatBlock, canvas: lang.canvas,
        database: lang.database, record: lang.knowledgeRecords, asset: lang.assets, card: lang.knowledgeCards,
        relationship: lang.knowledgeRelationships, capture: lang.captureInbox, collection: lang.collectionSaved})) kind.add(new Option(title, id));
    if (documentID && documentID !== box) kind.add(new Option(lang.documentBranches, "branch"));
    kind.onchange = () => { search.value = ""; void run(find); };
    op("find").onclick = () => run(find);
    search.onkeydown = event => { if (event.key === "Enter") void run(find); };
    op("pin").onclick = () => {
        if (!data.workspace.shortcuts.includes(picker.value)) data.workspace.shortcuts.push(picker.value);
        arrange();
    };
    op("panel").onclick = () => {
        const id = picker.value.split(":")[1];
        if (!data.workspace.panels.includes(id)) data.workspace.panels.push(id);
        arrange();
    };
    op("save").onclick = () => run(async () => {
        const workspace = {...data.workspace, home: home.value, layout: layout.value, name: name.value,
            accent: accent.value, compact: compact.checked, paused: paused.checked};
        await display(await request(box, "save_workspace", {revision: data.revision, workspace}));
        status.textContent = lang.workspaceSaved;
    });
    const inspect = (sample: WorkspaceData) => {
        const w = sample.workspace;
        const title = document.createElement("strong");
        const homeItem = sample.destinations?.find(item => item.id === w.home);
        title.textContent = [w.name, w.home === "dashboard" ? lang.workspaceDashboard : homeItem?.title || w.home || lang.workspaceDefault,
            w.layout === "list" ? lang.workspaceList : lang.workspaceGrid, w.accent, w.compact && lang.workspaceCompact,
            w.paused && lang.workspacePause].filter(Boolean).join(" · ");
        const list = document.createElement("ol");
        for (const widget of w.widgets || []) {
            const row = document.createElement("li");
            row.textContent = widget.name;
            list.append(row);
        }
        for (const item of sample.destinations || []) {
            const row = document.createElement("li");
            const panel = w.panels?.includes(item.id.replace(/^collection:/, ""));
            row.textContent = `${panel ? lang.workspacePanels : lang.workspaceShortcuts}: ${item.title || item.id}${item.unavailable ? ` (${lang.branchUnavailable})` : ""}`;
            list.append(row);
        }
        preview.replaceChildren(title, list, button(lang.workspaceLoad, () => run(async () => {
            await display({...data, workspace: structuredClone(w), destinations: sample.destinations});
            status.textContent = lang.workspaceUnsaved;
        })));
    };
    versions.onchange = () => preview.replaceChildren();
    op("preview").onclick = () => run(async () => {
        const sample = await request(box, "workspace", {at: versions.value});
        if (!closed) inspect(sample);
    });
    op("defaults").onclick = () => inspect({...data, workspace: {home: "", layout: "grid", panels: [], shortcuts: []}, destinations: []});
    const load = () => run(async () => display(await request(box, "workspace")));
    op("refresh").onclick = load;
    void load();
};
