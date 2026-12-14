import type {QueryResult} from "./knowledgeQuery";

type Value = string | number | boolean;
interface Rule {
    start?: string;
    everyMinutes?: number;
    id: string;
    name: string;
    collectionID: string;
    trigger: string;
    watch?: string;
    field: string;
    value: Value;
    disabled: boolean;
}

interface Run {
    failure?: string;
    slot?: string;
    id: string;
    rule: string;
    source: string;
    name: string;
    time: string;
    trigger: string;
    undoOf?: string;
    changes: Array<{object: string; field: string; before: Value; after: Value}>;
}

export interface AutomationResult extends QueryResult {
    revision: string;
    rules: Rule[];
    runs?: Run[];
    plan?: string;
}

export const automationPanel = (host: HTMLElement, data: AutomationResult,
                                request: (action: string, args: object) => Promise<AutomationResult>,
                                write: (action: string, args: object) => Promise<void>,
                                run: (work: () => Promise<void>) => Promise<void>) => {
    const lang = window.scribli.languages;
    const previous = host.querySelector("select")?.value;
    host.innerHTML = `<summary>${lang.knowledgeAutomations}</summary>
        <div class="knowledge__rule">
            <select class="b3-select" aria-label="${lang.knowledgeAutomations}"></select>
            <input class="b3-text-field" placeholder="${lang.ruleName}" maxlength="100">
            <select class="b3-select" aria-label="${lang.ruleCollection}"></select>
            <select class="b3-select" aria-label="${lang.ruleTrigger}">
                <option value="manual">${lang.ruleManual}</option><option value="change">${lang.ruleChange}</option>
                <option value="button">${lang.ruleButton}</option><option value="schedule">${lang.ruleSchedule}</option>
            </select>
            <select class="b3-select" aria-label="${lang.ruleWatch}"></select>
            <select class="b3-select" aria-label="${lang.ruleField}"></select>
            <input class="b3-text-field" aria-label="${lang.ruleValue}" placeholder="${lang.ruleValue}">
            <label><input type="checkbox"> ${lang.ruleDisabled}</label>
            <label>${lang.ruleStart}<input type="datetime-local" class="b3-text-field"></label>
            <label>${lang.ruleInterval}<input type="number" min="0" max="525600" class="b3-text-field"></label>
        </div>
        <div class="block__icons">
            <button class="b3-button" data-rule="save">${lang.ruleSave}</button>
            <button class="b3-button b3-button--outline" data-rule="preview">${lang.rulePreview}</button>
            <button class="b3-button b3-button--text" data-rule="runs">${lang.ruleHistory}</button>
        </div>
        <div class="knowledge__runs"></div>`;
    const [picker, collection, trigger, watch, target] = Array.from(host.querySelectorAll("select"));
    const [name, value, disabled, start, interval] = Array.from(host.querySelectorAll("input"));
    const [save, preview, logs] = Array.from(host.querySelectorAll("button"));
    const output = host.querySelector(".knowledge__runs");
    picker.add(new Option(lang.ruleNew, ""));
    for (const rule of data.rules) picker.add(new Option(rule.name, rule.id));
    if (data.rules.some(item => item.id === previous)) picker.value = previous;
    collection.add(new Option(lang.ruleCollection, ""));
    for (const c of data.collections) {
        const option = new Option(c.archived ? `${lang.branchArchive}: ${c.name}` : c.name, c.id);
        option.disabled = !!c.archived;
        collection.add(option);
    }
    watch.add(new Option(lang.ruleWatch, ""));
    target.add(new Option(lang.ruleField, ""));
    for (const field of data.fields) {
        if ("formula" in field && field.formula) continue;
        watch.add(new Option(field.name, field.id));
        if (field.type !== "relation") target.add(new Option(field.name, field.id));
    }
    const configure = () => {
        watch.hidden = trigger.value !== "change";
        const scheduled = trigger.value === "schedule";
        start.parentElement.hidden = interval.parentElement.hidden = !scheduled;
        start.required = interval.required = scheduled;
        disabled.parentElement.hidden = scheduled;
        save.textContent = scheduled ? lang.ruleSavePaused : lang.ruleSave;
        const field = data.fields.find(f => f.id === target.value);
        value.type = field?.type === "boolean" ? "checkbox" : field?.type || "text";
        value.className = value.type === "checkbox" ? "b3-switch" : "b3-text-field";
        value.step = "any";
        value.required = value.type === "number" || value.type === "date";
    };
    const load = () => {
        const rule = data.rules.find(item => item.id === picker.value);
        name.value = rule?.name || "";
        collection.value = rule?.collectionID || "";
        trigger.value = rule?.trigger || "manual";
        const date = rule?.start ? new Date(rule.start) : new Date(Date.now() + 3600000);
        start.value = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        interval.value = String(rule?.everyMinutes || 0);
        watch.value = rule?.watch || "";
        target.value = rule?.field || "";
        configure();
        value.checked = rule?.value === true;
        value.value = String(rule?.value ?? "");
        disabled.checked = !!rule?.disabled;
        preview.disabled = !rule || (rule.trigger === "schedule" ? !rule.disabled : rule.disabled) || !!collection.selectedOptions[0]?.disabled;
        preview.textContent = rule?.trigger === "schedule" ? lang.ruleReviewSchedule : rule?.trigger === "button" ? lang.ruleReviewButton : lang.rulePreview;
        if (rule?.trigger === "schedule") save.textContent = rule.disabled ? lang.ruleSavePaused : lang.rulePause;
        output.replaceChildren();
    };
    picker.onchange = load;
    target.onchange = trigger.onchange = configure;
    host.oninput = event => {
        if (event.target === picker) return;
        preview.disabled = true;
        output.replaceChildren();
    };
    save.onclick = async () => {
        const scheduled = trigger.value === "schedule";
        if (!value.reportValidity() || scheduled && (!start.reportValidity() || !interval.reportValidity())) return;
        const rule = {id: picker.value, name: name.value, collectionID: collection.value, trigger: trigger.value,
            watch: watch.hidden ? "" : watch.value, field: target.value, disabled: scheduled || disabled.checked,
            start: scheduled ? new Date(start.value).toISOString() : undefined, everyMinutes: scheduled ? interval.valueAsNumber : undefined,
            value: value.type === "checkbox" ? value.checked : value.type === "number" ? value.valueAsNumber : value.value};
        await write("rule", {rule});
        const next = host.querySelector("select");
        const option = Array.from(next.options).find(item => item.text === rule.name.trim());
        if (option && next !== picker) {
            next.value = option.value;
            next.dispatchEvent(new Event("change"));
        }
    };
    const changes = (record: Run) => {
        const list = document.createElement("ol");
        for (const change of record.changes) {
            const item = document.createElement("li");
            const field = data.fields.find(f => f.id === change.field);
            item.textContent = `${change.object} · ${field?.name} · ${change.before ?? lang.knowledgeUnset} → ${change.after ?? lang.knowledgeUnset}`;
            list.append(item);
        }
        return list;
    };
    const inspect = (args: {ruleID?: string; runID?: string}) => run(async () => {
        const result = await request("preview_run", args);
        if (result.revision !== data.revision) throw new Error(lang.ruleStale);
        const record = result.runs[0];
        const rule = data.rules.find(item => item.id === args.ruleID);
        if (rule?.trigger === "schedule") {
            const activate = document.createElement("button");
            activate.className = "b3-button";
            activate.textContent = `${lang.ruleActivate} (${record.changes.length})`;
            activate.onclick = () => write("rule", {rule: {...rule, disabled: false}, plan: result.plan});
            output.replaceChildren(changes(record), activate);
            return;
        }
        const apply = document.createElement("button");
        apply.className = "b3-button";
        apply.disabled = !record.changes.length;
        apply.textContent = `${args.runID ? lang.undo : lang.run} (${record.changes.length})`;
        apply.onclick = () => write("run", {...args, plan: result.plan});
        output.replaceChildren(changes(record), apply);
    });
    preview.onclick = () => inspect({ruleID: picker.value});
    logs.onclick = () => run(async () => {
        const result = await request("runs", {ruleID: picker.value});
        const undone = new Set(result.runs?.map(r => r.undoOf));
        output.replaceChildren();
        for (const record of result.runs || []) {
            const row = document.createElement("details");
            const title = document.createElement("summary");
            title.textContent = `${record.name} · ${new Date(record.time).toLocaleString()} · ${record.source} · ${record.trigger} (${record.changes.length})`;
            row.append(title, changes(record));
            if (record.slot) row.append(new Date(record.slot).toLocaleString());
            if (record.failure) row.append(record.failure);
            if (record.changes.length && !record.undoOf && !undone.has(record.id)) {
                const undo = document.createElement("button");
                undo.className = "b3-button b3-button--outline";
                undo.textContent = lang.ruleUndo;
                undo.onclick = () => inspect({runID: record.id});
                row.append(undo);
            }
            output.append(row);
        }
        if (!output.childElementCount) output.textContent = lang.ruleEmpty;
    });
    load();
};
