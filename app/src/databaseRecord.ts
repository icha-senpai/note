import {Dialog} from "./dialog";
import {openKnowledge} from "./knowledge";
import {fetchSyncPost} from "./util/fetch";
import {isBrowser} from "./util/functions";

interface Field {
    id: string;
    name: string;
    type: string;
    scribliFormula?: string;
    options?: Array<{name: string}>;
}
interface Placement {
    id: string;
    when?: string;
    unchecked?: boolean;
    required?: boolean;
    readOnly?: boolean;
}
interface Layout {
    mode: string;
    sections: Array<{name: string; tab?: string; fields: Placement[]}>;
}
interface Schema {
    fields: Field[];
    revision: string;
    recordLayout?: Layout;
}
interface Cell {
    value: unknown;
    visible: boolean;
    editable: boolean;
    error?: string;
}
interface Result {
    plan?: string;
    fields?: Field[];
    runs?: Array<{changes: Array<{field: string; before: unknown; after: unknown}>}>;
    revision: string;
    database: Schema;
    record: {
        title: string;
        source?: string;
        revision: string;
        layout: Layout;
        cells: Record<string, Cell>;
        links?: Array<{id: string; from: string; to: string; fromTitle: string; toTitle: string; fieldName: string; backName?: string}>;
        buttons?: Array<{id: string; name: string; native?: boolean}>;
    };
    batch: {plan: string; changes: Array<{keyID: string; before: unknown; after: unknown}>};
}

const request = async (notebook: string, id: string, action: string, args: object = {}): Promise<Result> => {
    const result = await fetchSyncPost(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop",
        {notebook, object: `database:${id}`, action, ...args});
    if (result.code) throw new Error(result.msg);
    return result.data;
};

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
const input = (parent: HTMLElement, name: string, value: string, update: (next: string) => void) => {
    const el = add(parent, "input");
    el.className = "b3-text-field";
    el.placeholder = name;
    el.setAttribute("aria-label", name);
    el.value = value;
    el.oninput = () => update(el.value);
    return el;
};
const pick = (parent: HTMLElement, name: string, options: string[][], value = "") => {
    const el = add(parent, "select");
    el.className = "b3-select";
    el.setAttribute("aria-label", name);
    for (const [key, label] of options) el.add(new Option(label, key));
    el.value = value;
    return el;
};
const check = (parent: HTMLElement, name: string, value: boolean, change: (next: boolean) => void) => {
    const el = add(add(parent, "label", name), "input");
    el.type = "checkbox";
    el.checked = !!value;
    el.onchange = () => change(el.checked);
    return el;
};

export const editRecordLayout = async (parent: HTMLElement, box: string, id: string, back: () => void) => {
    const lang = window.scribli.languages;
    const root = add(parent, "div");
    root.className = "record-layout";
    const error = add(root, "div");
    error.className = "ft__error";
    try {
        const {database: db, revision} = await request(box, id, "describe_database");
        if (!root.isConnected) return;
        const fields = db.fields.filter(f => ["text", "number", "checkbox", "select", "mSelect", "date", "phone", "email", "url"].includes(f.type));
        const layout: Layout = structuredClone(db.recordLayout || {mode: "inline", sections: [{name: "", fields: fields.map(f => ({id: f.id}))}]});
        const mode = pick(root, lang.recordMode, [["inline", lang.recordInline], ["dialog", lang.recordDialog], ["wide", lang.recordWide]], layout.mode);
        mode.onchange = () => { layout.mode = mode.value; };
        const body = add(root, "div");
        const order = <T>(row: HTMLElement, list: T[], i: number) => {
            for (const delta of [-1, 1]) {
                button(row, delta < 0 ? lang.moveUp : lang.moveDown, () => {
                    [list[i], list[i + delta]] = [list[i + delta], list[i]];
                    draw();
                }).disabled = !list[i + delta];
            }
            button(row, lang.remove, () => { list.splice(i, 1); draw(); });
        };
        const draw = () => {
            body.replaceChildren();
            const used = new Set(layout.sections.flatMap(s => s.fields.map(f => f.id)));
            layout.sections.forEach((section, i) => {
                const panel = add(body, "fieldset");
                input(panel, lang.recordTab, section.tab || "", value => { section.tab = value; });
                input(panel, lang.recordSection, section.name, value => { section.name = value; });
                order(panel, layout.sections, i);
                section.fields.forEach((placement, j) => {
                    const field = fields.find(f => f.id === placement.id);
                    const row = add(panel, "div");
                    row.dataset.placement = placement.id;
                    add(row, "strong", field?.name || placement.id);
                    if (field && !field.scribliFormula) {
                        check(row, lang.recordRequired, placement.required, v => { placement.required = v; });
                        check(row, lang.recordReadOnly, placement.readOnly, v => { placement.readOnly = v; });
                    }
                    const options = fields.filter(f => f.type === "checkbox" && !f.scribliFormula && f.id !== placement.id && used.has(f.id));
                    const condition = pick(row, lang.recordWhen, [["", lang.recordAlways], ...options.flatMap(f =>
                        [[f.id, `${f.name}: ${lang.databaseBatchChecked}`], [`!${f.id}`, `${f.name}: ${lang.databaseBatchUnchecked}`]])],
                    placement.when ? (placement.unchecked ? "!" : "") + placement.when : "");
                    condition.onchange = () => {
                        placement.unchecked = condition.value.startsWith("!");
                        placement.when = condition.value.replace(/^!/, "");
                    };
                    order(row, section.fields, j);
                });
                const available = fields.filter(f => !used.has(f.id));
                if (available.length) {
                    const field = pick(panel, lang.recordAddField, [["", lang.recordAddField], ...available.map(f => [f.id, f.name])]);
                    field.onchange = () => {
                        if (field.value) section.fields.push({id: field.value});
                        draw();
                    };
                }
            });
        };
        draw();
        button(root, lang.recordAddSection, () => { layout.sections.push({name: "", fields: []}); draw(); });
        const save = button(root, lang.recordSave, async () => {
            save.disabled = true;
            try {
                await request(box, id, "save_record_layout", {revision, databaseRevision: db.revision, recordLayout: layout});
                if (root.isConnected) back();
            } catch (e) {
                error.textContent = e.message;
                save.disabled = false;
            }
        });
    } catch (e) { error.textContent = e.message; }
};

const format = (v: unknown) => {
    if (v == null) return "--";
    if (Array.isArray(v)) return v.join(", ");
    if (typeof v === "object") {
        const d = v as {start: number; end?: number};
        return [d.start, d.end].filter(n => n != null).map(n => new Date(n).toLocaleString()).join(" - ");
    }
    return String(v);
};

const editor = (row: HTMLElement, f: Field, value: unknown, change: (v: unknown) => void) => {
    const lang = window.scribli.languages;
    if (f.type === "checkbox") {
        const el = pick(row, f.name, [["", "--"], ["true", lang.databaseBatchChecked], ["false", lang.databaseBatchUnchecked]], String(value ?? ""));
        el.onchange = () => change(el.value ? el.value === "true" : null);
    } else if (f.type === "select" || f.type === "mSelect") {
        const multiple = f.type === "mSelect";
        const el = pick(row, f.name, [...multiple ? [] : [["", "--"]], ...(f.options || []).map(o => [o.name, o.name])]);
        el.multiple = multiple;
        for (const option of Array.from(el.options)) option.selected = Array.isArray(value) && value.includes(option.value);
        el.onchange = () => {
            const names = Array.from(el.selectedOptions, o => o.value).filter(Boolean);
            change(names.length ? names : null);
        };
    } else if (f.type === "date") {
        const d = (value || {}) as {start?: number; end?: number; dateOnly?: boolean};
        const date = (label: string, n?: number) => {
            const el = add(row, "input");
            el.type = "datetime-local";
            el.step = "any";
            el.setAttribute("aria-label", label);
            if (n != null) el.value = new Date(n - new Date(n).getTimezoneOffset() * 60000).toISOString().slice(0, -1);
            el.oninput = () => update();
            return el;
        };
        const start = date(f.name, d.start);
        const end = date(`${f.name} / ${lang.endDate}`, d.end);
        const only = check(row, lang.recordDateOnly, d.dateOnly, () => update());
        const update = () => change(!start.value && !end.value ? null : {start: Date.parse(start.value),
            end: end.value ? Date.parse(end.value) : undefined, dateOnly: only.checked});
    } else {
        const el = input(row, f.name, String(value ?? ""), text => change(text === "" ? null : f.type === "number" ? Number(text) : text));
        if (f.type === "number") {
            el.type = "number";
            el.step = "any";
        }
    }
};

export const openRecordPage = async (box: string, recordID: string, host?: HTMLElement, forceInline = false, opener?: () => HTMLElement, locked?: () => boolean) => {
    const lang = window.scribli.languages;
    const readOnly = () => window.scribli.config.readonly || locked?.();
    const [, id, itemID] = recordID.split(":");
    let dialog: Dialog;
    let root: HTMLElement;
    let closed = false;
    let reopening = false;
    const close = (e: CustomEvent<string>) => {
        if (e.detail === box) {
            closed = true;
            dialog?.destroy();
        }
    };
    window.addEventListener("scribli:closeNotebook", close);
    const surface = (mode: string) => {
        if (host && (forceInline || mode === "inline")) {
            host.replaceChildren();
            window.removeEventListener("scribli:closeNotebook", close);
            return add(host, "div");
        }
        dialog = new Dialog({
            title: lang.recordPage, width: mode === "wide" ? "96vw" : "min(660px, 96vw)", height: "min(760px, 90vh)",
            content: "<div data-record-root></div>",
            destroyCallback: () => {
                closed = true;
                root?.replaceChildren();
                window.removeEventListener("scribli:closeNotebook", close);
                if (!reopening && document.activeElement === document.body) opener?.()?.focus();
            }
        });
        return dialog.element.querySelector<HTMLElement>("[data-record-root]");
    };
    try {
        const [{database: db}, {record, revision}] = await Promise.all([request(box, id, "describe_database"), request(box, id, "record", {itemID})]);
        if (closed || host && !host.isConnected || opener && document.activeElement !== opener()) return;
        if (db.revision !== record.revision) throw new Error(lang.recordChanged);
        root = surface(record.layout.mode);
        root.className = "record-page";
        root.dataset.record = recordID;
        const reload = () => {
            root.replaceChildren();
            delete root.dataset.record;
            reopening = true;
            dialog?.destroy();
            opener?.()?.focus();
            void openRecordPage(box, recordID, host, forceInline, opener, locked);
        };
        const heading = add(root, "h2", record.title || itemID);
        if (opener) {
            heading.tabIndex = -1;
            heading.focus();
        }
        button(root, lang.refresh, reload);
        if (!readOnly()) {
            button(root, lang.databaseObjectProperties, () => openKnowledge(box, "", recordID));
            if (record.source) button(root, lang.databaseSourceProperties, () => openKnowledge(box, "", record.source));
        }
        const tabs = add(root, "div");
        const panels = new Map<string, HTMLElement>();
        const rows = new Map<string, HTMLElement>();
        const edits = new Map<string, unknown>();
        const actions = add(root, "div");
        const fields = new Map(db.fields.map(f => [f.id, f]));
        const placements = record.layout.sections.flatMap(s => s.fields);
        let version = 0;
        const refresh = () => {
            version++;
            actions.hidden = edits.size > 0;
            review.replaceChildren();
            for (const p of placements) {
                const control = edits.has(p.when) ? edits.get(p.when) : record.cells[p.when]?.value;
                rows.get(p.id).hidden = !!p.when && control !== !p.unchecked;
            }
        };
        for (const section of record.layout.sections) {
            const tab = section.tab || "";
            if (!panels.has(tab)) {
                const panel = add(root, "div");
                panel.hidden = panels.size > 0;
                panels.set(tab, panel);
                const choose = button(tabs, tab || lang.recordGeneral, () => {
                    panels.forEach(el => { el.hidden = el !== panel; });
                    for (const el of Array.from(tabs.children)) el.setAttribute("aria-pressed", String(el === choose));
                });
                choose.setAttribute("aria-pressed", String(!panel.hidden));
            }
            const group = add(panels.get(tab), "fieldset");
            if (section.name) add(group, "legend", section.name);
            for (const p of section.fields) {
                const field = fields.get(p.id);
                const cell = record.cells[p.id];
                const row = add(group, "div");
                row.dataset.field = p.id;
                row.hidden = !cell.visible;
                rows.set(p.id, row);
                add(row, "strong", field.name + (p.required ? " *" : ""));
                if (!cell.editable || readOnly()) add(row, "span", cell.error || format(cell.value));
                else editor(row, field, cell.value, value => { edits.set(p.id, value); refresh(); });
            }
        }
        tabs.hidden = panels.size < 2;
        const review = add(root, "div");
        review.setAttribute("role", "status");
        for (const rule of readOnly() ? [] : record.buttons || []) {
            button(actions, rule.name, async () => {
                const token = ++version;
                review.replaceChildren();
                const args = {object: recordID, ruleID: rule.id, revision};
                const batch = {revision: record.revision, actionID: rule.id, itemID};
                try {
                    const result = rule.native ? await request(box, id, "preview_cells", {batch}) : await request(box, id, "preview_run", args);
                    if (token !== version || !root.isConnected) return;
                    if (result.revision !== revision) throw new Error(lang.ruleStale);
                    const changes = rule.native ? result.batch.changes.map(c => ({...c, field: c.keyID})) : result.runs[0].changes;
                    if (!changes.length) review.textContent = lang.databaseBatchEmpty;
                    for (const c of changes) {
                        const field = (rule.native ? db.fields : result.fields).find(f => f.id === c.field);
                        add(review, "div", `${field?.name || c.field}: ${format(c.before)} -> ${format(c.after)}`);
                    }
                    if (!changes.length) return;
                    button(review, `${lang.run} (${changes.length})`, async () => {
                        if (readOnly()) {
                            review.textContent = lang.recordReadOnly;
                            return;
                        }
                        root.inert = true;
                        try {
                            if (rule.native) await request(box, id, "apply_cells", {batch: {...batch, plan: result.batch.plan}});
                            else await request(box, id, "run", {...args, plan: result.plan});
                            if (root.isConnected && !closed) reload();
                        } catch (e) {
                            review.textContent = e.message;
                        } finally { root.inert = false; }
                    });
                } catch (e) {
                    if (token === version) review.textContent = e.message;
                }
            });
        }
        if (!readOnly()) button(root, lang.databaseBatchPreview, async () => {
            const changes = Array.from(edits).filter(([key]) => !rows.get(key).hidden).map(([keyID, value]) =>
                value == null ? {itemID, keyID, clear: true} : {itemID, keyID, value});
            const token = ++version;
            review.replaceChildren();
            if (!changes.length) {
                review.textContent = lang.databaseBatchEmpty;
                return;
            }
            const batch = {revision: record.revision, changes};
            try {
                const {batch: preview} = await request(box, id, "preview_record", {revision, itemID, batch});
                if (token !== version || !root.isConnected) return;
                if (!preview.changes.length) review.textContent = lang.databaseBatchEmpty;
                for (const delta of preview.changes) add(review, "div", `${fields.get(delta.keyID).name}: ${format(delta.before)} -> ${format(delta.after)}`);
                if (!preview.changes.length) return;
                const apply = button(review, `${lang.apply} (${preview.changes.length})`, async () => {
                    if (readOnly()) {
                        review.textContent = lang.recordReadOnly;
                        return;
                    }
                    apply.disabled = true;
                    root.inert = true;
                    try {
                        await request(box, id, "apply_record", {revision, itemID, batch: {...batch, plan: preview.plan}});
                        if (root.isConnected && !closed) reload();
                    } catch (e) {
                        review.textContent = e.message;
                    } finally { root.inert = false; }
                });
            } catch (e) {
                if (token === version) review.textContent = e.message;
            }
        });
        if (record.links?.length) add(root, "h3", lang.recordRelated);
        for (const link of record.links || []) {
            const forward = link.from === recordID;
            const row = add(root, "div");
            button(row, `${forward ? link.fieldName : link.backName || link.fieldName}: ${forward ? link.toTitle : link.fromTitle}`,
                () => openRecordPage(box, forward ? link.to : link.from, undefined, false, undefined, locked));
            if (!readOnly()) button(row, lang.databaseObjectProperties, () => openKnowledge(box, "", link.id));
        }
    } catch (e) {
        if (!closed && (!host || host.isConnected) && (!opener || document.activeElement === opener() || root)) {
            const error = add(root || surface("dialog"), "div", e.message);
            error.className = "ft__error";
            error.setAttribute("role", "alert");
            if (opener) {
                error.tabIndex = -1;
                error.focus();
            }
        }
    } finally {
        if (!dialog) window.removeEventListener("scribli:closeNotebook", close);
    }
};
