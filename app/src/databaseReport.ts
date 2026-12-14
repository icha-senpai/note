import {type CalculationStep, showCalculation} from "./calculation";

// One Tab stop for the chart. Preserve the column and comparison side
// vertically, skipping empty intersections rather than changing series.
const reportNavigation = (table: HTMLTableElement) => {
    const rows: HTMLButtonElement[][] = [];
    let current: HTMLButtonElement;
    const select = (next: HTMLButtonElement) => {
        if (next === current) return;
        if (current) current.tabIndex = -1;
        current = next;
        current.tabIndex = 0;
    };
    return (el: HTMLButtonElement, row: number, column: number) => {
        if (el.disabled) return;
        if (!rows[row]) rows[row] = [];
        rows[row][column] = el;
        el.tabIndex = -1;
        if (!current) select(el);
        el.onfocus = () => select(el);
        el.onkeydown = event => {
            if (event.altKey || event.shiftKey || event.isComposing) return;
            const edge = event.key === "Home" || event.key === "End";
            const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
            if (!edge && !vertical && event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            if (!edge && (event.ctrlKey || event.metaKey)) return;
            event.preventDefault();
            event.stopPropagation();
            const step = ["ArrowLeft", "ArrowUp", "End"].includes(event.key) ? -1 : 1;
            let next: HTMLButtonElement;
            if (edge && (event.ctrlKey || event.metaKey)) {
                const all = table.querySelectorAll<HTMLButtonElement>("button:enabled");
                next = all[step === 1 ? 0 : all.length - 1];
            } else if (vertical) {
                for (let i = row + step; i >= 0 && i < rows.length && !next; i += step) next = rows[i]?.[column];
            } else {
                const line = rows[row];
                const start = edge ? (step === 1 ? 0 : line.length - 1) : column + step;
                for (let i = start; i >= 0 && i < line.length && !next; i += step) next = line[i];
            }
            next?.focus();
        };
    };
};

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

export interface CheckpointAudit {
    missing?: Array<{revision: string; labels: string[]; source?: string; capture?: string; plan?: string}>;
    bytes: number;
    verified: number;
    damaged: number;
    invalidLabels: number;
    sharedBytes: number;
    recoverable: number;
    copies: Array<{revision: string; verified: boolean; labels: string[]; bytes: number; records: number; fields: number; plan?: string}>;
}

export interface Checkpoint {
    sourceCapture?: string;
    id: string;
    name: string;
    created: string;
    records: number;
    fields: number;
    bytes: number;
}

export const checkpointLabel = (c: Checkpoint) => `${c.name} / ${new Date(c.created).toLocaleString()}`;

export interface Report {
    historyWindows?: Array<{capture: string; bytes: number; eligibleAt: string; eligible: boolean}>;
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
    computed?: boolean;
    calculation?: CalculationStep[];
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
                               retain: (checkpointName: string, databaseRevision: string, plan?: string, historyCapture?: string) => Promise<Checkpoint>,
                               verify: () => Promise<CheckpointAudit>,
                               rebuild: (revision: string, plan: string) => Promise<void>,
                               retire: (id: string, plan?: string) => Promise<{plan: string; remaining: number; bytes: number}>) => {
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
    const retention = add(storage, "div");
    const selectedVersion = add(storage, "p");
    const editor = add(storage, "div");
    editor.hidden = window.scribli.config.readonly;
    const checkpointName = add(add(editor, "label", lang.reportCheckpointName), "input");
    checkpointName.className = "b3-text-field";
    const notice = add(storage, "div");
    notice.setAttribute("role", "status");
    const keep = button(editor, lang.reportRetain, () => undefined);
    keep.disabled = true;
    const verification = add(storage, "div");
    const titles = new Map<string, string>();
    const verifyButton = button(storage, lang.reportVerifyCopies, async () => {
        verifyButton.disabled = true;
        verification.replaceChildren();
        notice.textContent = lang.loading;
        try {
            const audit = await verify();
            if (!active()) return;
            notice.textContent = [
                `${lang.reportVerifiedCopies}: ${audit.verified}`,
                `${lang.reportDamagedCopies}: ${audit.damaged}`,
                `${lang.reportInvalidNames}: ${audit.invalidLabels}`,
                `${lang.reportMissingCopies}: ${audit.missing?.length || 0}`,
                `${lang.reportUnnamedCopies}: ${audit.recoverable}`,
                `${lang.reportSharedBytes}: ${audit.sharedBytes.toLocaleString()} B`,
            ].join(" / ");
            for (const copy of audit.missing || []) {
                const row = add(verification, "div");
                add(row, "strong", `${lang.reportMissingCopies} / ${copy.revision.slice(0, 12)}`);
                add(row, "div", `${lang.reportAffectedLabels}: ${copy.labels.length}`);
                if (!copy.plan) {
                    add(row, "p", lang.reportNoMatch);
                    continue;
                }
                add(row, "p", copy.source === "live" ? lang.reportLiveMatch : `${lang.reportHistoryMatch}: ${copy.capture}`);
                if (window.scribli.config.readonly) continue;
                const repair = button(row, lang.reportRebuild, async () => {
                    repair.disabled = true;
                    try {
                        await rebuild(copy.revision, copy.plan);
                        if (!active()) return;
                        verification.replaceChildren();
                        notice.textContent = lang.reportRebuilt;
                        await render();
                    } catch (error) {
                        if (active()) notice.textContent = error.message;
                    }
                });
            }
            for (const copy of audit.copies) {
                const row = add(verification, "div");
                const label = add(row, "strong", copy.labels.map(id => titles.get(id) || id).join(", ") || lang.reportUnnamedCopies);
                if (!copy.verified) label.className = "ft__error";
                add(row, "div", `${copy.verified ? lang.reportVerifiedCopies : lang.reportDamagedCopies} / ${copy.revision.slice(0, 12)} / ${copy.bytes.toLocaleString()} B`);
                if (!copy.plan || window.scribli.config.readonly) continue;
                add(row, "p", `${lang.databaseRecords}: ${copy.records} / ${lang.databaseFields}: ${copy.fields}`);
                const name = add(add(row, "label", lang.reportRecoveredName), "input");
                name.className = "b3-text-field";
                const recover = button(row, lang.reportRecoverCopy, async () => {
                    recover.disabled = true;
                    try {
                        await retain(name.value.trim(), copy.revision, copy.plan);
                        if (!active()) return;
                        verification.replaceChildren();
                        notice.textContent = lang.reportCheckpointSaved;
                        await render();
                    } catch (error) {
                        notice.textContent = error.message;
                        recover.disabled = false;
                    }
                });
                recover.disabled = true;
                name.oninput = () => { recover.disabled = !name.value.trim(); };
            }
        } catch (error) {
            if (active()) notice.textContent = error.message;
        } finally {
            verifyButton.disabled = false;
        }
    });
    const controls = add(main, "div");
    controls.className = "database-report__controls";
    const pick = (name: string, choices: Record<string, string>) => {
        const select = add(add(controls, "label", name), "select");
        select.className = "b3-select fn__block";
        select.setAttribute("aria-label", name);
        for (const [key, label] of Object.entries(choices)) select.add(new Option(label, key));
        return select;
    };
    const dateTypes = ["date", "created", "updated"];
    const options = (types: string[]) => Object.fromEntries(fields.filter(f => types.includes(f.type)).map(f => {
        const source = f.type === "created" ? lang.reportRecordCreated : f.type === "updated" ? lang.reportRecordUpdated : "";
        return [f.id, source ? `${f.name || f.id} (${source})` : f.name || f.id];
    }));
    const axes = {"": lang.reportAll, ...options(["text", "number", "checkbox", ...dateTypes, "select", "email", "phone", "url"])};
    const row = pick(lang.reportRow, axes);
    const column = pick(lang.reportColumn, axes);
    const period = pick(lang.reportPeriod, {day: lang.day, week: lang.week, month: lang.month, quarter: lang.reportQuarter, year: lang.year});
    const measure = pick(lang.collectionMeasure, {"": lang.databaseRecords, ...options(["number", "checkbox"])});
    const metric = pick(lang.reportMetric, {count: lang.databaseRecords, sum: lang.collectionSum, average: lang.collectionMean,
        minimum: lang.reportMin, maximum: lang.reportMax, values: lang.collectionValues, errors: lang.collectionError});
    const capture = pick(lang.reportVersion, {"": lang.reportLive});
    const comparison = pick(lang.reportCompare, {"": lang.reportOff});
    const style = pick(lang.reportStyle, {bars: lang.reportBars, pivot: lang.reportPivot, metric: lang.reportMetric});
    const dates = options(dateTypes);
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
    detail.tabIndex = -1;
    detail.hidden = true;
    let trigger: HTMLButtonElement;
    const back = () => {
        selection++;
        detail.hidden = true;
        detail.replaceChildren();
        trigger?.focus();
    };
    detail.onkeydown = event => {
        if (event.key !== "Escape" || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        back();
    };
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
        detail.hidden = true;
        trigger = undefined;
        detail.replaceChildren();
        output.replaceChildren();
        period.disabled = !fields.some(f => dateTypes.includes(f.type) && [row.value, column.value].includes(f.id));
        for (const input of [from, through, priorFrom, priorThrough]) input.parentElement.hidden = !dateField.value;
        metric.disabled = !measure.value;
        if (metric.disabled) metric.value = "count";
        const params = {row: row.value, column: column.value, measure: measure.value, period: period.value,
            dateField: dateField.value, from: dateField.value && from.value, through: dateField.value && through.value};
        const compareDates = dateField.value && (priorFrom.value || priorThrough.value);
        const prior = compareDates ? {...params, from: priorFrom.value, through: priorThrough.value} : params;
        const caption = (report: Report, bounds: typeof params) => [titles.get(report.capture) || report.capture || lang.reportLive,
            bounds.from || bounds.through ? `${bounds.from || "..."} - ${bounds.through || "..."}` : ""].filter(Boolean).join(" / ");
        const value = (stats?: Stats) => {
            if (!stats || !stats.values && !["count", "values", "errors"].includes(metric.value)) return undefined;
            return stats[metric.value as keyof Stats];
        };
        const drill = async (report: Report, bounds: typeof params, id: string, page = 1) => {
            const generation = ++selection;
            detail.hidden = false;
            detail.replaceChildren();
            detail.setAttribute("aria-label", trigger.getAttribute("aria-label"));
            button(detail, lang.reportBack, back);
            const summary = add(detail, "strong", lang.loading);
            summary.setAttribute("role", "status");
            detail.focus();
            try {
                const data = await request({...bounds, capture: report.capture, revision: report.revision, drill: id, page});
                if (!active() || token !== version || selection !== generation) return;
                summary.textContent = `${caption(report, bounds)} / ${lang.databaseRecords}: ${data.matches} / ${lang.reportPage.replace("${page}", String(page)).replace("${pages}", String(Math.max(1, Math.ceil(data.matches / 100))))}`;
                if (page > 1) button(detail, lang.previous, () => drill(report, bounds, id, page - 1));
                if (page * 100 < data.matches) button(detail, lang.next, () => drill(report, bounds, id, page + 1));
                for (const record of data.records || []) {
                    const line = add(detail, "div");
                    line.dataset.item = record.itemID;
                    const title = record.title || record.itemID;
                    if (report.capture) add(line, "span", title);
                    else button(line, title, () => open(record.itemID));
                    if (measure.value) add(line, "strong", record.error || String(record.value ?? "--"));
                    add(line, "small", record.itemID);
                    if (data.computed) {
                        const toggle = button(line, lang.knowledgeExplain, async () => {
                            if (output.childElementCount) {
                                output.replaceChildren();
                                toggle.setAttribute("aria-expanded", "false");
                                return;
                            }
                            toggle.disabled = true;
                            output.textContent = lang.loading;
                            try {
                                const result = await request({capture: report.capture, revision: report.revision,
                                    measure: bounds.measure, explainItem: record.itemID});
                                if (!active() || token !== version || selection !== generation) return;
                                showCalculation(output, result.calculation, result.revision);
                                toggle.setAttribute("aria-expanded", "true");
                            } catch (error) {
                                output.textContent = error.message;
                            } finally {
                                toggle.disabled = false;
                            }
                        });
                        toggle.setAttribute("aria-expanded", "false");
                        const output = add(line, "section");
                        output.setAttribute("aria-live", "polite");
                    }
                }
            } catch (error) {
                if (active() && token === version && generation === selection) summary.textContent = error.message;
            }
            if (active() && token === version && generation === selection && detail.contains(document.activeElement)) detail.scrollIntoView({block: "nearest"});
        };
        try {
            const data = await request({...params, capture: capture.value});
            if (!active() || token !== version) return;
            const checkpoints = data.checkpoints || [];
            const bytes = (size: number) => `${size.toLocaleString()} B`;
            coverage.textContent = `${lang.reportCheckpoints}: ${checkpoints.length} (${bytes(data.checkpointBytes)}) / ${lang.reportHistory}: ${data.captures.length - checkpoints.length} (${bytes(data.historyBytes)})`;
            checkpointList.replaceChildren();
            retention.replaceChildren();
            const windows = data.historyWindows || [];
            const eligible = windows.filter(w => w.eligible);
            if (windows.length) {
                const historyList = add(retention, "details");
                add(historyList, "summary", `${lang.reportEligible}: ${eligible.length} / ${windows.length} (${bytes(eligible.reduce((n, w) => n + w.bytes, 0))})`);
                add(historyList, "small", lang.reportExpiryNote);
                const list = add(historyList, "div");
                const display = (page: number) => {
                    list.replaceChildren();
                    const start = page * 25;
                    for (const w of windows.slice(start, start + 25)) {
                        const line = add(list, "div");
                        button(line, w.capture, () => {
                            capture.value = w.capture;
                            void render();
                        });
                        add(line, "small", `${bytes(w.bytes)} / ${w.eligible ? lang.reportEligible : lang.reportEligibleAt}: ${new Date(w.eligibleAt).toLocaleString()}`);
                    }
                    if (page) button(list, lang.previous, () => display(page - 1));
                    if (start + 25 < windows.length) button(list, lang.next, () => display(page + 1));
                };
                display(0);
            }
            titles.clear();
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
                if (cp.sourceCapture) add(line, "small", ` / ${lang.reportRetainedFrom}: ${cp.sourceCapture}`);
                if (window.scribli.config.readonly) continue;
                const review = button(line, lang.reportReviewRetention, async () => {
                    review.disabled = true;
                    try {
                        const impact = await retire(cp.id);
                        if (!active() || token !== version) return;
                        const panel = add(line, "div");
                        add(panel, "p", `${impact.remaining ? lang.reportRetireAlias : lang.reportRetireLast} ${bytes(impact.bytes)}`);
                        const apply = button(panel, lang.reportMoveToHistory, async () => {
                            panel.inert = true;
                            try {
                                await retire(cp.id, impact.plan);
                                if (!active()) return;
                                if (capture.value === cp.id) capture.value = "";
                                if (comparison.value === cp.id) comparison.value = "";
                                verification.replaceChildren();
                                notice.textContent = lang.reportRetired;
                                await render();
                            } catch (error) {
                                notice.textContent = error.message;
                                panel.remove();
                                review.disabled = false;
                            }
                        });
                        button(panel, lang.cancel, () => {
                            panel.remove();
                            review.disabled = false;
                            review.focus();
                        });
                        apply.focus();
                    } catch (error) {
                        notice.textContent = error.message;
                        review.disabled = false;
                    }
                });
            }
            const saved = data.capture?.startsWith("saved-");
            const historical = data.capture && !saved;
            keep.disabled = !!saved;
            keep.textContent = historical ? lang.reportKeepHistory : lang.reportRetain;
            selectedVersion.textContent = historical ? `${lang.reportRetentionTarget}: ${data.capture}` : "";
            selectedVersion.hidden = !historical;
            editor.hidden = window.scribli.config.readonly || !!saved;
            keep.onclick = async () => {
                keep.disabled = true;
                notice.textContent = "";
                try {
                    const cp = await retain(checkpointName.value.trim(), data.revision, undefined, historical ? data.capture : undefined);
                    if (!active() || token !== version) return;
                    if (historical) {
                        capture.add(new Option(checkpointLabel(cp), cp.id));
                        capture.value = cp.id;
                    }
                    verification.replaceChildren();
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
            const metricName = `${measure.selectedOptions[0].text} / ${metric.selectedOptions[0].text}`;
            const table = document.createElement("table");
            const register = reportNavigation(table);
            const show = (parent: HTMLElement, id: string, bars: boolean, group = lang.reportAll, y = 0, x = 0) => {
                const a = value(id === "total" ? data.total : current.get(id)?.stats);
                const b = value(id === "total" ? past?.total : previous.get(id)?.stats);
                const point = (report: Report, n?: number) => {
                    const bounds = report === data ? params : prior;
                    const el = button(parent, number(n), () => {
                        trigger = el;
                        void drill(report, bounds, id);
                    });
                    el.disabled = id !== "total" && !(report === data ? current : previous).has(id);
                    el.title = caption(report, bounds);
                    el.setAttribute("aria-label", `${number(n)} / ${group} / ${metricName} / ${el.title}`);
                    if (id !== "total") register(el, y, x * 2 + (report === data ? 0 : 1));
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
            container.append(table);
            add(table, "caption", `${metricName} / ${lang.reportKeys}`);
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
                add(header, "th", row.selectedOptions[0].text).scope = "col";
                for (const d of columns.values()) add(header, "th", name(d, column)).scope = "col";
                let y = 0;
                for (const [key, group] of rows) {
                    const tr = add(table, "tr");
                    const rowName = name(JSON.parse(key), row);
                    add(tr, "th", rowName).scope = "row";
                    let x = 0;
                    for (const [k, dimension] of columns) {
                        const td = add(tr, "td");
                        const cell = group.get(k);
                        if (cell) show(td, cell.id, false, `${rowName} / ${name(dimension, column)}`, y, x);
                        else td.textContent = "--";
                        x++;
                    }
                    y++;
                }
            } else {
                for (const [y, cell] of cells.entries()) {
                    const tr = add(table, "tr");
                    const group = name(cell.row, row) + (column.value ? ` / ${label(cell.column)}` : "");
                    add(tr, "th", group).scope = "row";
                    const td = add(tr, "td");
                    td.className = "database-report__bar";
                    show(td, cell.id, true, group, y);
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
