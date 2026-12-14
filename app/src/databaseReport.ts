export interface Stats {
    count: number;
    sum: number;
    average: number;
    values: number;
    minimum: number;
    maximum: number;
    errors: number;
}

interface Dimension {
    value: string | boolean | number | null;
    error?: boolean;
}

interface Cell {
    id: string;
    row: Dimension;
    column: Dimension;
    stats: Stats;
}

export interface Checkpoint {
    id: string;
    name: string;
    created: string;
    records: number;
    fields: number;
    bytes: number;
}

export const checkpointLabel = (c: Checkpoint) => `${c.name} / ${new Date(c.created).toLocaleString()}`;

export interface Report {
    checkpoints?: Checkpoint[];
    historyBytes: number;
    checkpointBytes: number;
    unavailableCheckpoints: number;
    undated: number;
    revision: string;
    captures: string[];
    capture: string;
    cells: Cell[];
    total: Stats;
    records: Array<{itemID: string; title: string; value: unknown; error?: string}>;
    matches: number;
}

export interface Widget {
    id?: string;
    object: string;
    name: string;
    wide?: boolean;
    height?: number;
    metric?: keyof Stats;
    style?: string;
    report?: Record<string, string>;
    compare?: Record<string, string>;
}

export const databaseReport = (main: HTMLElement, fields: Array<{id: string; name: string; type: string}>,
                               request: (report: object) => Promise<Report>, active: () => boolean, open: (id: string) => void,
                               pin: (widget: Omit<Widget, "object">) => Promise<void>,
                               retain: (checkpointName: string, databaseRevision: string) => Promise<void>) => {
    const lang = window.scribli.languages;
    const add = <T extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: T, text = "") => {
        const el = document.createElement(tag);
        el.textContent = text;
        parent.append(el);
        return el;
    };
    const button = (parent: HTMLElement, title: string, action: () => void) => {
        const el = add(parent, "button", title);
        el.className = "b3-button b3-button--text";
        el.onclick = action;
        return el;
    };
    const storage = add(main, "details");
    const coverage = add(storage, "summary", lang.reportCheckpoints);
    const checkpointList = add(storage, "div");
    const editor = add(storage, "div");
    editor.hidden = window.scribli.config.readonly;
    const checkpointName = add(add(editor, "label", lang.reportCheckpointName), "input");
    checkpointName.className = "b3-text-field";
    const notice = add(storage, "div");
    notice.setAttribute("role", "status");
    const keep = button(editor, lang.reportRetain, () => undefined);
    keep.disabled = true;
    const controls = add(main, "div");
    controls.className = "database-report__controls";
    const pick = (name: string, choices: Record<string, string>) => {
        const select = add(add(controls, "label", name), "select");
        select.className = "b3-select fn__block";
        select.setAttribute("aria-label", name);
        for (const [key, label] of Object.entries(choices)) select.add(new Option(label, key));
        return select;
    };
    const options = (types: string[]) => Object.fromEntries(fields.filter(f => types.includes(f.type)).map(f => [f.id, f.name || f.id]));
    const axes = {"": lang.reportAll, ...options(["text", "number", "checkbox", "date", "select", "email", "phone", "url"])};
    const row = pick(lang.reportRow, axes);
    const column = pick(lang.reportColumn, axes);
    const period = pick(lang.reportPeriod, {day: lang.day, week: lang.week, month: lang.month, quarter: lang.reportQuarter, year: lang.year});
    const measure = pick(lang.collectionMeasure, {"": lang.databaseRecords, ...options(["number", "checkbox"])});
    const metric = pick(lang.reportMetric, {count: lang.databaseRecords, sum: lang.collectionSum, average: lang.collectionMean,
        minimum: lang.reportMin, maximum: lang.reportMax, values: lang.collectionValues, errors: lang.collectionError});
    const capture = pick(lang.reportVersion, {"": lang.reportLive});
    const comparison = pick(lang.reportCompare, {"": lang.reportOff});
    const style = pick(lang.reportStyle, {bars: lang.reportBars, pivot: lang.reportPivot, metric: lang.reportMetric});
    const dates = options(["date"]);
    const dateField = pick(lang.reportDateField, {"": lang.reportAll, ...dates});
    dateField.parentElement.hidden = !Object.keys(dates).length;
    const date = (text: string) => {
        const input = add(add(controls, "label", text), "input");
        input.type = "date";
        input.className = "b3-text-field fn__block";
        input.setAttribute("aria-label", text);
        return input;
    };
    const from = date(lang.reportFrom);
    const through = date(lang.reportThrough);
    const priorFrom = date(lang.reportPriorFrom);
    const priorThrough = date(lang.reportPriorThrough);
    const nameInput = add(add(controls, "label", lang.widgetName), "input");
    nameInput.className = "b3-text-field fn__block";
    nameInput.maxLength = 100;
    nameInput.setAttribute("aria-label", lang.widgetName);
    const save = button(controls, lang.widgetPin, () => {});
    save.hidden = window.scribli.config.readonly;
    const status = add(main, "small");
    status.setAttribute("role", "status");
    const output = add(main, "div");
    const detail = add(main, "section");
    detail.className = "database-report__detail";
    const format = new Intl.NumberFormat(undefined, {maximumSignificantDigits: 12});
    const number = (n?: number) => n === undefined ? "--" : format.format(n);
    const label = (d: Dimension) => d.error ? lang.collectionError : d.value === null ? lang.collectionMissing :
        typeof d.value === "boolean" ? (d.value ? lang.databaseBatchChecked : lang.databaseBatchUnchecked) : String(d.value) || '""';
    let version = 0;
    let selection = 0;
    const render = async () => {
        const token = ++version;
        keep.disabled = true;
        save.disabled = true;
        status.textContent = "";
        detail.replaceChildren();
        output.replaceChildren();
        period.disabled = !fields.some(f => f.type === "date" && [row.value, column.value].includes(f.id));
        for (const input of [from, through, priorFrom, priorThrough]) input.parentElement.hidden = !dateField.value;
        metric.disabled = !measure.value;
        if (metric.disabled) metric.value = "count";
        const params = {row: row.value, column: column.value, measure: measure.value, period: period.value,
            dateField: dateField.value, from: dateField.value && from.value, through: dateField.value && through.value};
        const compareDates = dateField.value && (priorFrom.value || priorThrough.value);
        const prior = compareDates ? {...params, from: priorFrom.value, through: priorThrough.value} : params;
        const titles = new Map<string, string>();
        const caption = (report: Report, bounds: typeof params) => [titles.get(report.capture) || report.capture || lang.reportLive,
            bounds.from || bounds.through ? `${bounds.from || "..."} - ${bounds.through || "..."}` : ""].filter(Boolean).join(" / ");
        const value = (stats?: Stats) => {
            if (!stats || !stats.values && !["count", "values", "errors"].includes(metric.value)) return undefined;
            return stats[metric.value as keyof Stats];
        };
        const drill = async (report: Report, bounds: typeof params, id: string, page = 1) => {
            const generation = ++selection;
            detail.replaceChildren();
            try {
                const data = await request({...bounds, capture: report.capture, revision: report.revision, drill: id, page});
                if (!active() || token !== version || selection !== generation) return;
                add(detail, "strong", `${caption(report, bounds)} / ${lang.databaseRecords}: ${data.matches}`);
                if (page > 1) button(detail, lang.previous, () => drill(report, bounds, id, page - 1));
                if (page * 100 < data.matches) button(detail, lang.next, () => drill(report, bounds, id, page + 1));
                for (const record of data.records) {
                    const line = add(detail, "div");
                    line.dataset.item = record.itemID;
                    const title = record.title || record.itemID;
                    if (report.capture) add(line, "span", title);
                    else button(line, title, () => open(record.itemID));
                    if (measure.value) add(line, "strong", record.error || String(record.value ?? "--"));
                    add(line, "small", record.itemID);
                }
            } catch (error) {
                if (active() && token === version && generation === selection) add(detail, "span", error.message);
            }
            if (active() && token === version && generation === selection) detail.scrollIntoView({block: "nearest"});
        };
        try {
            const data = await request({...params, capture: capture.value});
            if (!active() || token !== version) return;
            const checkpoints = data.checkpoints || [];
            const bytes = (size: number) => `${size.toLocaleString()} B`;
            coverage.textContent = `${lang.reportCheckpoints}: ${checkpoints.length} (${bytes(data.checkpointBytes)}) / ${lang.reportHistory}: ${data.captures.length - checkpoints.length} (${bytes(data.historyBytes)})`;
            checkpointList.replaceChildren();
            if (data.unavailableCheckpoints) add(checkpointList, "p", `${lang.reportCheckpointUnavailable}: ${data.unavailableCheckpoints}`).className = "ft__error";
            for (const cp of checkpoints) {
                const title = checkpointLabel(cp);
                titles.set(cp.id, title);
                const line = add(checkpointList, "div");
                button(line, title, () => {
                    capture.value = cp.id;
                    render();
                });
                add(line, "small", `${lang.databaseRecords}: ${cp.records} / ${lang.databaseFields}: ${cp.fields} / ${bytes(cp.bytes)}`);
            }
            keep.disabled = !!data.capture;
            keep.onclick = async () => {
                keep.disabled = true;
                notice.textContent = "";
                try {
                    await retain(checkpointName.value.trim(), data.revision);
                    if (!active()) return;
                    notice.textContent = lang.reportCheckpointSaved;
                    checkpointName.value = "";
                    await render();
                } catch (error) {
                    if (active() && token === version) {
                        notice.textContent = error.message;
                        keep.disabled = false;
                    }
                }
            };
            for (const select of [capture, comparison]) {
                const current = select.value;
                select.replaceChildren(select.options[0], ...data.captures.map(id => new Option(titles.get(id) || id, id)));
                if (current && !data.captures.includes(current)) select.add(new Option(current, current));
                select.value = current;
            }
            const compareCapture = comparison.value || data.capture;
            const past = comparison.value || compareDates ? await request({...prior, capture: compareCapture,
                revision: compareCapture === data.capture ? data.revision : undefined}) : undefined;
            if (!active() || token !== version) return;
            const current = new Map(data.cells.map(c => [c.id, c]));
            save.disabled = false;
            save.onclick = async () => {
                save.disabled = true;
                try {
                    await pin({name: nameInput.value.trim() || measure.selectedOptions[0].text, style: style.value,
                        metric: metric.value as keyof Stats, report: {...params, capture: data.capture},
                        compare: past ? {...prior, capture: past.capture} : undefined});
                    if (active() && version === token) status.textContent = lang.widgetPinned;
                } catch (error) {
                    if (active() && version === token) {
                        status.textContent = error.message;
                        save.disabled = false;
                    }
                }
            };
            const previous = new Map(past?.cells.map(c => [c.id, c]));
            const cells = [...data.cells, ...Array.from(previous.values()).filter(c => !current.has(c.id))];
            const maximum = cells.reduce((n, c) => Math.max(n, Math.abs(value(c.stats) ?? 0), Math.abs(value(previous.get(c.id)?.stats) ?? 0)), 0);
            const negative = cells.some(c => (value(c.stats) ?? 0) < 0 || (value(previous.get(c.id)?.stats) ?? 0) < 0);
            const show = (parent: HTMLElement, id: string, bars: boolean) => {
                const a = value(id === "total" ? data.total : current.get(id)?.stats);
                const b = value(id === "total" ? past?.total : previous.get(id)?.stats);
                const point = (report: Report, n?: number) => {
                    const bounds = report === data ? params : prior;
                    const el = button(parent, number(n), () => drill(report, bounds, id));
                    el.disabled = id !== "total" && !(report === data ? current : previous).has(id);
                    el.title = caption(report, bounds);
                    if (bars && n !== undefined && maximum) {
                        const start = negative ? 50 : 0;
                        const end = start + n / maximum * (100 - start);
                        const color = report === data ? "var(--b3-theme-primary-lightest)" : "var(--b3-theme-surface-lighter)";
                        el.style.backgroundImage = `linear-gradient(90deg, transparent ${Math.min(start, end)}%, ${color} 0 ${Math.max(start, end)}%, transparent 0)`;
                    }
                };
                point(data, a);
                if (past) {
                    point(past, b);
                    add(parent, "small", `${lang.reportChange}: ${number(a === undefined || b === undefined ? undefined : a - b)}`);
                }
            };
            add(output, "strong", `${metric.selectedOptions[0].text} / ${caption(data, params)}${past ? ` / ${caption(past, prior)}` : ""}`);
            show(output, "total", false);
            add(output, "div", `${lang.databaseRecords}: ${data.total.count}` + (measure.value ?
                ` / ${lang.collectionValues}: ${data.total.values} / ${lang.collectionError}: ${data.total.errors}` : ""));
            if (data.undated || past?.undated) add(output, "small", `${lang.reportUndated}: ${data.undated}${past ? ` / ${past.undated}` : ""}`);
            if (!cells.length || style.value === "metric") return;
            const container = add(output, "div");
            container.className = "database-report__chart";
            const table = add(container, "table");
            const pivot = style.value === "pivot";
            const name = (d: Dimension, axis: HTMLSelectElement) => axis.value ? label(d) : lang.reportAll;
            if (pivot) {
                const columns = new Map(cells.map(c => [JSON.stringify(c.column), c.column]));
                const rows = new Map<string, Map<string, Cell>>();
                for (const cell of cells) {
                    const key = JSON.stringify(cell.row);
                    if (!rows.has(key)) rows.set(key, new Map());
                    rows.get(key).set(JSON.stringify(cell.column), cell);
                }
                if (columns.size * rows.size > 10000) throw new Error(lang.reportTooWide);
                const header = add(table, "tr");
                add(header, "th", row.selectedOptions[0].text);
                for (const d of columns.values()) add(header, "th", name(d, column));
                for (const [key, group] of rows) {
                    const tr = add(table, "tr");
                    add(tr, "th", name(JSON.parse(key), row));
                    for (const k of columns.keys()) {
                        const td = add(tr, "td");
                        const cell = group.get(k);
                        if (cell) show(td, cell.id, false);
                        else td.textContent = "--";
                    }
                }
            } else {
                for (const cell of cells) {
                    const tr = add(table, "tr");
                    add(tr, "th", name(cell.row, row) + (column.value ? ` / ${label(cell.column)}` : ""));
                    const td = add(tr, "td");
                    td.className = "database-report__bar";
                    show(td, cell.id, true);
                }
            }
        } catch (error) {
            if (active() && token === version) add(output, "span", error.message).className = "ft__error";
        }
    };
    controls.onchange = event => {
        if (event.target === nameInput) return;
        if (event.target === measure) metric.value = measure.value ? "sum" : "count";
        void render();
    };
    button(controls, lang.refresh, render);
    void render();
};
