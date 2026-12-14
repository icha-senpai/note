type Scalar = string | number | boolean;
interface Condition {
    field: string;
    op: string;
    value?: Scalar;
}
interface Action {
    start?: string;
    everyMinutes?: number;
    id?: string;
    name: string;
    trigger: string;
    field: string;
    value: Scalar;
    disabled?: boolean;
    matchAny?: boolean;
    filters?: Condition[];
}
interface Result {
    revision: string;
    database: {
        revision: string;
        fields: Array<{id: string; type: string; name: string; scribliFormula?: string}>;
        actions?: Action[];
        executions?: Array<{time: string; actionID: string; trigger: string; count: number; source: string; slot?: string}>;
    };
    batch: {plan: string; changes: Array<{itemID: string; before: unknown; after: unknown}>};
}

export const databaseActions = async (parent: HTMLElement, id: string, request: (action: string, args: object) => Promise<Result>,
                                      active: () => boolean, selected = "") => {
    const lang = window.scribli.languages;
    const object = `database:${id}`;
    parent.replaceChildren();
    const add = <T extends keyof HTMLElementTagNameMap>(host: HTMLElement, tag: T, text = "") => {
        const el = document.createElement(tag);
        el.textContent = text;
        host.append(el);
        return el;
    };
    const button = (host: HTMLElement, title: string, click: () => void) => {
        const el = add(host, "button", title);
        el.className = "b3-button b3-button--text";
        el.onclick = click;
        return el;
    };
    const select = (host: HTMLElement, name: string, options: string[][], value: string) => {
        const el = add(host, "select");
        el.className = "b3-select";
        el.setAttribute("aria-label", name);
        for (const [key, label] of options) el.add(new Option(label, key));
        el.value = value;
        return el;
    };
    const message = add(parent, "div");
    message.setAttribute("role", "status");
    const work = async (fn: () => Promise<void>) => {
        parent.inert = true;
        message.textContent = "";
        try { await fn(); } catch (error) { message.textContent = error.message; }
        finally { parent.inert = false; }
    };
    await work(async () => {
        const {database: db, revision} = await request("describe_database", {object});
        if (!active()) return;
        const actions = db.actions || [];
        const fields = db.fields.filter(f => ["text", "number", "checkbox"].includes(f.type));
        const writable = fields.filter(f => !f.scribliFormula);
        const picker = select(parent, lang.databaseActions, [["", lang.ruleNew], ...actions.map(a => [a.id, a.name])], selected);
        const reload = (key: string) => databaseActions(parent, id, request, active, key);
        picker.onchange = () => reload(picker.value);
        const saved = actions.find(a => a.id === selected);
        const controls = add(parent, "div");
        controls.className = "database-report__controls";
        const name = add(controls, "input");
        name.className = "b3-text-field";
        name.placeholder = lang.ruleName;
        name.value = saved?.name || "";
        const trigger = select(controls, lang.ruleTrigger, [["manual", lang.ruleManual], ["button", lang.ruleButton], ["schedule", lang.ruleSchedule]], saved?.trigger || "manual");
        const start = add(add(controls, "label", lang.ruleStart), "input");
        start.className = "b3-text-field fn__block";
        start.type = "datetime-local";
        start.step = "1";
        if (saved?.start) {
            const date = new Date(saved.start);
            start.value = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
        }
        const interval = add(add(controls, "label", lang.ruleInterval), "input");
        interval.className = "b3-text-field fn__block";
        interval.type = "number";
        interval.min = "0";
        interval.max = "525600";
        interval.value = String(saved?.everyMinutes || 0);
        const target = select(controls, lang.ruleField, [["", lang.ruleField], ...writable.map(f => [f.id, f.name])], saved?.field || "");
        const toggle = (label: string, checked: boolean) => {
            const el = add(add(controls, "label", label), "input");
            el.type = "checkbox";
            el.checked = !!checked;
            return el;
        };
        const valueInput = (host: HTMLElement, label: string, field: HTMLSelectElement, initial?: Scalar) => {
            const el = add(host, "input");
            el.setAttribute("aria-label", label);
            el.placeholder = label;
            const configure = () => {
                el.type = fields.find(f => f.id === field.value)?.type || "text";
                el.className = el.type === "checkbox" ? "b3-switch" : "b3-text-field";
                el.step = "any";
                el.required = el.type === "number";
            };
            configure();
            field.onchange = configure;
            el.value = String(initial ?? "");
            el.checked = initial === true;
            return {el, read: () => el.type === "checkbox" ? el.checked : el.type === "number" ? el.valueAsNumber : el.value};
        };
        const value = valueInput(controls, lang.ruleValue, target, saved?.value);
        const any = toggle(lang.collectionAny, saved?.matchAny);
        const disabled = toggle(lang.ruleDisabled, saved?.disabled);
        const conditions = add(parent, "div");
        const filters = new Map<HTMLElement, () => Condition>();
        const addCondition = (c?: Condition) => {
            const row = add(conditions, "div");
            row.className = "database-report__controls";
            const field = select(row, lang.collectionProperty, [["", lang.collectionProperty], ...fields.map(f => [f.id, f.name])], c?.field || "");
            const op = select(row, lang.collectionOperator, [["eq", "="], ["ne", "!="], ["gt", ">"], ["gte", ">="], ["lt", "<"], ["lte", "<="],
                ["contains", lang.collectionContains], ["present", lang.collectionPresent], ["missing", lang.collectionMissing], ["error", lang.collectionError]], c?.op || "eq");
            const operand = valueInput(row, lang.collectionValue, field, c?.value);
            const configure = () => { operand.el.hidden = ["present", "missing", "error"].includes(op.value); };
            configure();
            op.onchange = configure;
            filters.set(row, () => ({field: field.value, op: op.value, value: operand.el.hidden ? undefined : operand.read()}));
            button(row, lang.remove, () => { filters.delete(row); row.remove(); dirty(); });
        };
        for (const c of saved?.filters || []) addCondition(c);
        button(parent, lang.collectionAddFilter, () => { addCondition(); dirty(); });
        const save = button(parent, lang.ruleSave, () => work(async () => {
            for (const el of Array.from(parent.querySelectorAll("input"))) if (!el.closest("[hidden]") && !el.reportValidity()) return;
            const databaseAction: Action = {id: selected, name: name.value, trigger: trigger.value, value: value.read(), field: target.value,
                disabled: disabled.checked, matchAny: any.checked, filters: Array.from(filters.values(), read => read())};
            if (trigger.value === "schedule") {
                databaseAction.disabled = true;
                databaseAction.start = new Date(start.value).toISOString();
                databaseAction.everyMinutes = interval.valueAsNumber;
            }
            const result = await request("save_database_action", {object, revision, databaseRevision: db.revision, databaseAction});
            if (active()) await reload(result.database.actions[0].id);
        }));
        save.hidden = window.scribli.config.readonly;
        const scheduled = saved?.trigger === "schedule";
        trigger.onchange = () => {
            const clock = trigger.value === "schedule";
            start.parentElement.hidden = interval.parentElement.hidden = !clock;
            start.required = interval.required = clock;
            disabled.parentElement.hidden = clock;
            save.textContent = clock ? (scheduled && !saved.disabled ? lang.rulePause : lang.ruleSavePaused) : lang.ruleSave;
        };
        trigger.dispatchEvent(new Event("change"));
        const preview = button(parent, scheduled ? lang.ruleReviewSchedule : lang.databaseBatchPreview, () => work(async () => {
            const batch = {revision: db.revision, actionID: selected};
            const result = await request("preview_cells", {object, batch});
            output.replaceChildren();
            if (!result.batch.changes.length) {
                message.textContent = lang.databaseBatchEmpty;
                if (!scheduled) return;
            }
            for (const change of result.batch.changes) {
                add(output, "div", `${change.itemID}: ${change.before ?? "--"} -> ${change.after ?? "--"}`);
            }
            if (scheduled) {
                add(output, "p", lang.databaseScheduleScope);
                if (!window.scribli.config.readonly) button(output, lang.ruleActivate, () => work(async () => {
                    await request("save_database_action", {object, revision, databaseRevision: db.revision,
                        databaseAction: {...saved, disabled: false}, plan: result.batch.plan});
                    if (active()) await reload(selected);
                }));
            } else if (!window.scribli.config.readonly) button(output, `${lang.run} (${result.batch.changes.length})`, () => work(async () => {
                await request("apply_cells", {object, batch: {...batch, plan: result.batch.plan}});
                if (active()) await reload(selected);
            }));
        }));
        preview.hidden = scheduled ? !saved.disabled : !saved || saved.disabled || saved.trigger !== "manual";
        const output = add(parent, "div");
        const dirty = () => { preview.disabled = true; output.replaceChildren(); };
        controls.oninput = conditions.oninput = dirty;
        const history = add(parent, "details");
        add(history, "summary", lang.ruleHistory);
        for (const entry of (db.executions || []).slice().reverse()) {
            if (selected && selected !== entry.actionID) continue;
            const title = actions.find(a => a.id === entry.actionID)?.name || entry.actionID;
            const slot = entry.slot ? ` / ${lang.databaseScheduleSlot}: ${new Date(entry.slot).toLocaleString()}` : "";
            add(history, "div", `${title} / ${new Date(entry.time).toLocaleString()} / ${entry.source} / ${entry.trigger} (${entry.count})${slot}`);
        }
    });
};
