import {checkpointLabel, type Checkpoint, type Report, type Stats, type Widget} from "./databaseReport";

interface DashboardCopy {
    id: string;
    name: string;
    created: string;
    databases: number;
    widgets: number;
    bytes: number;
    controls: {filterWidget?: string; cell?: string; from?: string; through?: string; capture?: string};
}

export interface DashboardData {
    dashboardCopy?: DashboardCopy;
    dashboardCopies?: DashboardCopy[];
    damagedCopies?: number;
    damagedCopyIDs?: string[];
    plan?: string;
    revision: string;
    workspace: {widgets?: Widget[]; layout?: string; compact?: boolean; accent?: string};
    widgets?: Array<{id: string; excerpt?: string; report?: Report; compare?: Report; captures?: string[]; unavailable?: boolean;
        checkpoints?: Checkpoint[]; comparisonUnavailable?: boolean; filtered?: boolean}>;
}

const add = <T extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: T, text = "") => {
    const el = document.createElement(tag);
    el.textContent = text;
    parent.append(el);
    return el;
};

const button = (parent: HTMLElement, text: string, run: () => void) => {
    const el = add(parent, "button", text);
    el.className = "b3-button b3-button--text";
    el.onclick = run;
    return el;
};

export const arrangeWidgets = <T extends Pick<Widget, "id" | "name" | "wide" | "height"> & {object?: string}>(
    parent: Element, widgets: T[], redraw: () => void, configure?: (row: HTMLElement, widget: T) => void) => {
    const lang = window.scribli.languages;
    for (const [index, widget] of widgets.entries()) {
        const row = document.createElement("div");
        parent.append(row);
        row.className = "notebook-workspace__controls";
        row.dataset.arrange = widget.id || widget.object;
        const title = add(row, "input");
        title.className = "b3-text-field";
        title.setAttribute("aria-label", lang.widgetName);
        title.value = widget.name;
        title.oninput = () => { widget.name = title.value; };
        configure?.(row, widget);
        const wide = add(add(row, "label", lang.widgetWide), "input");
        wide.type = "checkbox";
        wide.checked = !!widget.wide;
        wide.onchange = () => { widget.wide = wide.checked; };
        const height = add(row, "input");
        height.type = "range";
        height.min = "140";
        height.max = "800";
        height.step = "10";
        height.value = String(widget.height || 260);
        height.setAttribute("aria-label", lang.widgetHeight);
        const size = add(row, "small", `${height.value}px`);
        height.oninput = () => {
            widget.height = height.valueAsNumber;
            size.textContent = `${height.value}px`;
        };
        for (const delta of [-1, 1]) {
            button(row, delta < 0 ? lang.moveUp : lang.moveDown, () => {
                [widgets[index], widgets[index + delta]] = [widgets[index + delta], widget];
                redraw();
            }).disabled = !widgets[index + delta];
        }
        button(row, lang.remove, () => { widgets.splice(index, 1); redraw(); });
    }
};

export const showDashboard = async (main: HTMLElement, at: string, load: (action: string, args: object) => Promise<DashboardData>,
                                    open: (object: string) => void, reset: () => void, manage: boolean, hasWidgets: boolean) => {
    const lang = window.scribli.languages;
    const panels = Array.from(main.querySelectorAll<HTMLElement>(":scope > section:not([data-widget])"));
    const originalLayout = main.dataset.layout;
    const controls = add(main, "div");
    controls.className = "notebook-workspace__controls";
    controls.style.gridColumn = "1 / -1";
    const copies = add(controls, "select");
    copies.className = "b3-select";
    copies.setAttribute("aria-label", lang.dashboardCopies);
    copies.hidden = true;
    const live = add(controls, "div");
    live.className = "notebook-workspace__controls";
    const capture = add(live, "select");
    capture.className = "b3-select";
    capture.setAttribute("aria-label", lang.reportVersion);
    const date = (text: string) => {
        const el = add(add(live, "label", text), "input");
        el.type = "date";
        el.className = "b3-text-field";
        return el;
    };
    const from = date(lang.reportFrom);
    const through = date(lang.reportThrough);
    const message = add(controls, "small");
    message.setAttribute("aria-live", "polite");
    const editor = add(live, "div");
    const name = add(editor, "input");
    name.className = "b3-text-field";
    name.setAttribute("aria-label", lang.dashboardCopyName);
    name.placeholder = lang.dashboardCopyName;
    const preview = button(editor, lang.dashboardPreview, () => refresh("preview_dashboard"));
    const save = button(editor, lang.dashboardKeep, () => refresh("save_dashboard"));
    save.hidden = true;
    let plan = "";
    const audit = add(controls, "small");
    audit.setAttribute("role", "status");
    const verify = button(controls, lang.dashboardVerify, async () => {
        verify.disabled = true;
        audit.textContent = lang.loading;
        try {
            const result = await load("dashboard_copies", {verifyCopies: true});
            const damaged = result.damagedCopies || 0;
            audit.className = damaged ? "ft__error" : "";
            audit.textContent = [
                `${lang.reportVerifiedCopies}: ${result.dashboardCopies?.length || 0}`,
                `${lang.reportDamagedCopies}: ${damaged}`,
                ...(result.damagedCopyIDs || []).map(id => id.slice(0, 12)),
            ].join(" / ");
        } catch (error) {
            audit.textContent = error.message;
        } finally {
            verify.disabled = false;
        }
    });
    verify.hidden = true;
    const list = async (selected = "") => {
        const result = await load("dashboard_copies", {});
        copies.replaceChildren(new Option(lang.widgetLatest, ""));
        for (const cp of result.dashboardCopies || []) {
            copies.add(new Option(`${cp.name} / ${new Date(cp.created).toLocaleString()} / ${cp.bytes.toLocaleString()} B`, cp.id));
        }
        copies.value = selected;
        copies.hidden = copies.options.length < 2;
        verify.hidden = copies.hidden && !result.damagedCopies;
        audit.className = result.damagedCopies ? "ft__error" : "";
        audit.textContent = result.damagedCopies ? `${lang.reportCheckpointUnavailable}: ${result.damagedCopies}` : "";
    };
    const format = new Intl.NumberFormat(undefined, {maximumSignificantDigits: 10});
    const display = (n?: number) => n === undefined ? "--" : format.format(n);
    let filter: {filterWidget: string; cell: string; revision: string};
    let generation = 0;
    const captures = new Set<string>();
    const labels = new Map<string, string>();
    const sources = new Set<string>();
    let timer = 0;
    const refresh = async (action = "dashboard") => {
        const token = ++generation;
        const selected = capture.value;
        const copy = copies.value;
        const dashboard = copy ? {copy} : {...filter, capture: selected, from: from.value, through: through.value};
        const reviewed = plan;
        plan = "";
        name.disabled = true;
        save.hidden = true;
        preview.disabled = true;
        controls.removeAttribute("data-dashboard-live");
        message.textContent = "";
        try {
            const result = await load(action, action === "dashboard" ? {at, dashboard} : {dashboard, checkpointName: name.value, plan: reviewed});
            if (!controls.isConnected || token !== generation) return;
            if (action === "save_dashboard") {
                await list(result.dashboardCopy.id);
                if (!copies.value) throw new Error(lang.branchUnavailable);
                name.value = "";
            }
            if (!controls.isConnected || token !== generation) return;
            const frozen = result.dashboardCopy;
            for (const panel of panels) panel.hidden = !!frozen;
            main.dataset.layout = (frozen || at ? result.workspace.layout : originalLayout) || "grid";
            const reviewing = action === "preview_dashboard";
            plan = reviewing ? result.plan : "";
            save.hidden = !reviewing;
            live.hidden = !!frozen && !reviewing || !result.workspace.widgets?.length;
            if (frozen) {
                message.textContent = `${frozen.name} / ${lang.dashboardSources}: ${frozen.databases} / ${lang.dashboardWidgets}: ${frozen.widgets} / ${frozen.bytes.toLocaleString()} B`;
                if (frozen.controls.filterWidget) message.textContent += ` / ${lang.widgetFiltered}`;
                if (frozen.controls.from || frozen.controls.through) message.textContent += ` / ${frozen.controls.from || "..."} - ${frozen.controls.through || "..."}`;
            }
            main.querySelectorAll("[data-widget]").forEach(el => el.remove());
            const definitions = result.workspace.widgets || [];
            controls.hidden = !definitions.length && copies.hidden && verify.hidden;
            editor.hidden = !manage || !!at || !definitions.length;
            sources.clear();
            for (const item of definitions) {
                if (!item.report?.capture) sources.add(item.object);
            }
            from.parentElement.hidden = through.parentElement.hidden = !definitions.some(w => w.report?.dateField);
            for (const widget of definitions) {
                const data = result.widgets?.find(item => item.id === widget.id);
                data?.captures?.forEach(id => captures.add(id));
                for (const cp of data?.checkpoints || data?.report?.checkpoints || []) labels.set(cp.id, checkpointLabel(cp));
                const card = add(main, "section");
                card.dataset.widget = widget.id;
                card.style.height = `${widget.height || 260}px`;
                if (widget.wide) card.style.gridColumn = "1 / -1";
                const title = add(card, "strong", widget.name);
                if (!data || data.unavailable) {
                    add(card, "div", lang.branchUnavailable);
                    continue;
                }
                if (!data.report) {
                    if (!frozen) button(card, lang.knowledgeSource, () => open(widget.object));
                    add(card, "pre", data.excerpt || "");
                    continue;
                }
                const report = data.report;
                report.captures.forEach(id => captures.add(id));
                title.title = report.revision;
                const caption = [labels.get(report.capture) || report.capture || frozen?.name || lang.reportLive];
                if (data.filtered) caption.push(lang.widgetFiltered);
                if (data.comparisonUnavailable) caption.push(lang.branchUnavailable);
                if (data.compare) caption.push(labels.get(data.compare.capture) || data.compare.capture || frozen?.name || lang.reportLive);
                add(card, "small", caption.join(" / "));
                const metric = (stats?: Stats) => {
                    if (!stats || !stats.values && !["count", "values", "errors"].includes(widget.metric)) return undefined;
                    return stats[widget.metric];
                };
                const compare = (now: Stats, prior?: Stats) => {
                    const a = metric(now);
                    const b = metric(prior);
                    if (!data.compare) return display(a);
                    return `${display(a)} / ${display(b)} (${lang.reportChange}: ${display(a === undefined || b === undefined ? undefined : a - b)})`;
                };
                add(card, "output", compare(report.total, data.compare?.total));
                if (widget.style === "metric") continue;
                const previous = new Map(data.compare?.cells.map(c => [c.id, c.stats]));
                const max = report.cells.reduce((n, c) => Math.max(n, Math.abs(metric(c.stats) || 0)), 0);
                const dimension = (d: Report["cells"][number]["row"]) => d.error ? lang.collectionError : String(d.value ?? lang.collectionMissing);
                const point = (parent: HTMLElement, cell: Report["cells"][number], prefix: string) => {
                    const el = button(parent, prefix + compare(cell.stats, previous.get(cell.id)), () => {
                        filter = filter?.cell === cell.id && filter.filterWidget === widget.id ? undefined :
                            {filterWidget: widget.id, cell: cell.id, revision: report.revision};
                        void refresh();
                    });
                    el.dataset.cell = cell.id;
                    el.disabled = !!frozen;
                    const applied = frozen?.controls || filter;
                    el.setAttribute("aria-pressed", String(applied?.filterWidget === widget.id && applied.cell === cell.id));
                    if (widget.style === "bars" && max) {
                        const percent = Math.abs(metric(cell.stats) || 0) / max * 100;
                        el.style.backgroundImage = `linear-gradient(90deg,var(--b3-theme-primary-lightest) ${percent}%,transparent 0)`;
                    }
                };
                if (widget.style === "pivot") {
                    const columns = new Map(report.cells.map(c => [JSON.stringify(c.column), c.column]));
                    const rows = new Map<string, Map<string, Report["cells"][number]>>();
                    for (const cell of report.cells) {
                        const key = JSON.stringify(cell.row);
                        if (!rows.has(key)) rows.set(key, new Map());
                        rows.get(key).set(JSON.stringify(cell.column), cell);
                    }
                    if (rows.size * columns.size > 10000) {
                        add(card, "span", lang.reportTooWide);
                        continue;
                    }
                    const table = add(card, "table");
                    const header = add(table, "tr");
                    add(header, "th");
                    for (const d of columns.values()) add(header, "th", widget.report.column ? dimension(d) : lang.reportAll);
                    for (const [key, group] of rows) {
                        const tr = add(table, "tr");
                        add(tr, "th", widget.report.row ? dimension(JSON.parse(key)) : lang.reportAll);
                        for (const k of columns.keys()) {
                            const cell = group.get(k);
                            const td = add(tr, "td");
                            if (cell) point(td, cell, "");
                            else td.textContent = "--";
                        }
                    }
                } else {
                    for (const cell of report.cells) {
                        const label = [widget.report.row && dimension(cell.row), widget.report.column && dimension(cell.column)].filter(Boolean);
                        point(card, cell, `${label.join(" / ") || lang.reportAll}: `);
                    }
                }
            }
            capture.replaceChildren(new Option(lang.widgetSaved, ""), ...Array.from(captures).sort().reverse().map(id => new Option(labels.get(id) || id, id)));
            capture.value = selected;
            capture.hidden = !captures.size;
            controls.toggleAttribute("data-dashboard-live", !frozen && !selected && !at && sources.size > 0);
        } catch (error) {
            if (token === generation) {
                live.hidden = !!copies.value;
                for (const panel of panels) panel.hidden = !!copies.value;
                message.textContent = error.message;
                main.querySelectorAll("[data-widget]").forEach(el => el.remove());
            }
        } finally {
            if (token === generation) preview.disabled = name.disabled = false;
        }
    };
    controls.addEventListener("scribli:dashboardChange", (event: CustomEvent<string>) => {
        if (event.detail && !sources.has(`database:${event.detail}`)) return;
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
            if (controls.isConnected && !capture.value && !at && !copies.value && !plan && !preview.disabled) void refresh();
        }, 300);
    });
    name.oninput = () => {
        plan = "";
        save.hidden = true;
    };
    controls.onchange = event => {
        if (event.target === name) return;
        filter = undefined;
        void refresh();
    };
    button(live, lang.widgetReset, () => {
        capture.value = from.value = through.value = "";
        filter = undefined;
        void refresh();
    });
    if (at) button(controls, lang.widgetLatest, reset);
    if (!at) {
        try { await list(); } catch (error) { add(controls, "small", error.message).className = "ft__error"; }
        if (!hasWidgets && copies.hidden && !controls.querySelector(".ft__error")) {
            controls.remove();
            return;
        }
    }
    await refresh();
};
