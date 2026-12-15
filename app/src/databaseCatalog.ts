import {Dialog} from "./dialog";
import {databaseActions} from "./databaseActions";
import {databaseTransfer, type TransferResult} from "./databaseTransfer";
import {openTableImport} from "./databaseImport";
import {reviewRemoval} from "./databaseRemoval";
import {databaseKits, type KitResult} from "./databaseKits";
import {databaseProject, type Project, type ProjectTime} from "./databaseProject";
import {editRecordLayout, openRecordPage} from "./databaseRecord";
import {databaseReport, type Checkpoint, type CheckpointAudit, type Report, type Widget} from "./databaseReport";
import {databaseSpatial, type Spatial} from "./databaseSpatial";
import {openKnowledge} from "./knowledge";
import {openNotebookWorkspace} from "./notebookWorkspace";
import {colorRuleSummary, editColorRules} from "./protyle/render/av/conditionalColors";
import {fetchSyncPost} from "./util/fetch";
import {isBrowser} from "./util/functions";
import {getNotebookName} from "./util/pathName";

interface Entry {
    properties?: Record<string, string | boolean | number>;
    errors?: Record<string, string>;
    boundSource?: Entry;
    id: string;
    title: string;
    parent?: string;
    unavailable?: boolean;
}

interface Validation {
    maxLinks?: number;
    hierarchy?: boolean;
    unique?: boolean;
    integer?: boolean;
    minimum?: number;
    maximum?: number;
    maxLength?: number;
}

interface Description {
    project?: Record<string, string>;
    links?: Array<{id: string; fieldName: string; backName?: string; from: string; to: string; fromTitle: string; toTitle: string}>;
    incoming?: {references: Array<{kind: string; fieldID?: string; viewID?: string; sourceID: string; sourceName: string; ownerName: string; targetID?: string}>; unavailable: string[]};
    operators?: Record<string, string[]>;
    dependencies?: Array<{kind: string; fieldID?: string; viewID?: string; databaseID: string; targetID?: string}>;
    hierarchies?: Record<string, Array<{itemID: string; parentID?: string; depth: number}>>;
    items?: Array<{id: string; title: string}>;
    name: string;
    id: string;
    revision: string;
    spec: number;
    records: number;
    detached: number;
    views: Array<{id: string; name: string; layout: string; conditionalColors?: IAVConditionalColor[]}>;
    fields: Array<{id: string; name: string; type: string; numberFormat?: string; scribliFormula?: string; options?: Array<{name: string}>; scribliValidation?: Validation; relation?: {avID: string}}>;
    anchors: Array<{document: string; block: string}>;
}

interface BatchResult {
    revision: string;
    transfer?: TransferResult;
    samples?: Array<{itemID: string; value: unknown; error?: string}>;
    fieldID?: string;
    plan: string;
    changes: Array<{itemID: string; keyID: string; before: unknown; after: unknown}>;
}

const spreadsheetChanges = (text: string, fields: Description["fields"], items: string[]) => {
    const lang = window.scribli.languages;
    const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
    const headers = lines.shift().split("\t");
    if (lines.length !== items.length) throw new Error(lang.databasePasteRows);
    const used = new Set<string>();
    const columns = headers.map(header => {
        const byID = fields.find(f => f.id === header);
        const matches = byID ? [byID] : fields.filter(f => f.name === header);
        if (!header || matches.length !== 1 || used.has(matches[0].id)) throw new Error(`${lang.databasePasteField} ${header}`);
        used.add(matches[0].id);
        return matches[0];
    });
    const changes: Array<{itemID: string; keyID: string; value: unknown}> = [];
    lines.forEach((line, i) => {
        const cells = line.split("\t");
        if (cells.length !== columns.length) throw new Error(lang.databasePasteRows);
        cells.forEach((cell, j) => {
            if (cell === "") return;
            const {type, id, name} = columns[j];
            const invalid = new Error(`${lang.databasePasteValue} ${i + 2}: ${name}`);
            let value: unknown = cell;
            if (type === "number" || type === "date") {
                if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(cell) || !Number.isFinite(Number(cell))) throw invalid;
                value = type === "date" ? {start: Number(cell)} : Number(cell);
            } else if (type === "checkbox") {
                if (!/^(true|false|0|1)$/i.test(cell)) throw invalid;
                value = /^(true|1)$/i.test(cell);
            } else if (type === "select" || type === "mSelect") {
                value = type === "select" ? [cell] : cell.split(";").map(s => s.trim());
            }
            changes.push({itemID: items[i], keyID: id, value});
        });
    });
    if (!changes.length) throw new Error(lang.databaseBatchEmpty);
    return changes;
};

export const openDatabaseCatalog = (box: string, source = "", initialDatabase = "", importRows = false) => {
    const lang = window.scribli.languages;
    let generation = 0;
    let selection = 0;
    const close = (event: CustomEvent<string>) => { if (event.detail === box) dialog.destroy(); };
    const dialog = new Dialog({
        title: lang.databaseCatalog, width: "min(940px, 96vw)", height: "min(680px, 90vh)",
        content: `<div class="notebook-inbox database-catalog">
            <aside>
                <strong></strong>
                <select class="b3-select" aria-label="${lang.databaseCatalog}">
                    <option value="all">${lang.databaseAll}</option>
                    ${source ? `<option value="member">${lang.databaseMemberships}</option>` : ""}
                </select>
                <input type="search" class="b3-text-field" placeholder="${lang.search}" aria-label="${lang.search}">
                <div data-list></div>
                <button class="b3-button b3-button--outline">${lang.refresh}</button>
                ${window.scribli.config.readonly ? "" : `<button class="b3-button b3-button--text" data-import>${lang.importTable}</button>`}
                <button class="b3-button b3-button--text" data-kits>${lang.workspaceKits}</button>
            </aside>
            <main aria-live="polite"></main>
        </div>`,
        destroyCallback: () => {
            generation++;
            selection++;
            window.removeEventListener("scribli:closeNotebook", close);
            root.replaceChildren();
        }
    });
    window.addEventListener("scribli:closeNotebook", close);
    const root = dialog.element.querySelector<HTMLElement>(".database-catalog");
    root.querySelector("strong").textContent = getNotebookName(box);
    const main = root.querySelector("main");
    const list = root.querySelector<HTMLElement>("[data-list]");
    const mode = root.querySelector("select");
    const search = root.querySelector("input");
    const node = (parent: HTMLElement, tag: string, text: string) => {
        const el = document.createElement(tag);
        el.textContent = text;
        parent.append(el);
        return el;
    };
    const button = (parent: HTMLElement, label: string, run: () => void) => {
        const el = node(parent, "button", label);
        el.className = "b3-button b3-button--text";
        el.onclick = run;
        return el;
    };
    const request = async (action: string, args: object): Promise<{retention: {plan: string; remaining: number; bytes: number}; checkpoint: Checkpoint; checkpointAudit: CheckpointAudit; spatial: Spatial; kit: KitResult; objects: Entry[]; fields: Array<{id: string; name: string}>; total: number; database: Description; batch: BatchResult; report: Report; project: Project; timeLog: ProjectTime; revision: string; workspace: {widgets?: Widget[]}}> => {
        const response = await fetchSyncPost(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop", {notebook: box, action, ...args});
        if (response.code) throw new Error(response.msg);
        return response.data;
    };
    const schemaEditor = (entry: Entry, db: Description, back: () => void) => {
        const current = ++selection;
        main.replaceChildren();
        button(main, lang.cancel, back);
        node(main, "h2", db.name || db.id);
        const form = node(main, "form", "") as HTMLFormElement;
        const select = (label: string) => {
            const input = node(form, "select", "") as HTMLSelectElement;
            input.className = "b3-select";
            input.setAttribute("aria-label", label);
            input.required = true;
            return input;
        };
        const action = select(lang.databaseSchemaAction);
        action.add(new Option(lang.databaseCreateField, "create"));
        action.add(new Option(lang.rename, "rename"));
        action.add(new Option(lang.databaseConvertField, "convert"));
        action.add(new Option(lang.databaseValidation, "validate"));
        action.add(new Option(lang.databaseNewFormula, "newFormula"));
        action.add(new Option(lang.databaseEditFormula, "formula"));
        const sourceField = select(lang.field);
        const name = node(form, "input", "") as HTMLInputElement;
        name.className = "b3-text-field";
        name.placeholder = lang.databaseFieldName;
        name.required = true;
        const target = select(lang.type);
        for (const [type, label] of Object.entries(lang.databaseFieldTypes as Record<string, string>)) {
            target.add(new Option(label, type));
        }
        const relation = select(lang.relation);
        const linkedField = select(lang.databaseLinkedField);
        const operator = select(lang.databaseOperator);
        operator.required = false;
        const rollup = new Option(lang.databaseLookup, "rollup");
        for (const field of db.fields) {
            if (field.type === "relation" && field.relation?.avID) relation.add(new Option(`${field.name} / ${field.id}`, field.id));
        }
        if (relation.options.length) target.add(rollup);
        let linked: Description;
        let query = 0;
        const operations = () => {
            operator.replaceChildren();
            for (const op of linked?.operators?.[linkedField.value] || []) operator.add(new Option(lang.databaseOperators[op], op));
        };
        linkedField.onchange = operations;
        const loadFields = async () => {
            const token = ++query;
            linked = undefined;
            linkedField.replaceChildren();
            operations();
            if (relation.hidden) return;
            const id = db.fields.find(f => f.id === relation.value)?.relation?.avID;
            try {
                const description = id === db.id ? db : (await request("describe_database", {object: `database:${id}`})).database;
                if (token !== query || current !== selection) return;
                linked = description;
                for (const field of linked.fields) {
                    if (linked.operators?.[field.id]?.length) linkedField.add(new Option(`${field.name} (${field.type})`, field.id));
                }
                operations();
            } catch (error) {
                if (token === query && current === selection) review.textContent = error.message;
            }
        };
        relation.onchange = loadFields;
        const options = node(form, "textarea", "") as HTMLTextAreaElement;
        options.placeholder = lang.databaseFieldOptions;
        options.className = "b3-text-field";
        options.required = true;
        const rules = node(form, "fieldset", "") as HTMLFieldSetElement;
        const rule = (label: string, type: string) => {
            const input = node(node(rules, "label", label), "input", "") as HTMLInputElement;
            input.type = type;
            if (type === "number") {
                input.className = "b3-text-field fn__block";
                input.step = "any";
            }
            return input;
        };
        const unique = rule(lang.databaseUnique, "checkbox");
        const integer = rule(lang.databaseInteger, "checkbox");
        const minimum = rule(lang.databaseMinimum, "number");
        const maximum = rule(lang.databaseMaximum, "number");
        const length = rule(lang.databaseLength, "number");
        const maxLinks = rule(lang.databaseMaxLinks, "number");
        maxLinks.min = maxLinks.step = "1";
        const hierarchy = rule(lang.databaseHierarchy, "checkbox");
        const updateLimit = () => {
            maxLinks.disabled = maxLinks.parentElement.hidden || hierarchy.checked;
            if (hierarchy.checked) maxLinks.value = "1";
        };
        hierarchy.onchange = updateLimit;
        length.step = length.min = "1";
        length.max = "65536";
        const clearRules = button(rules, lang.databaseClearRules, () => {
            unique.checked = integer.checked = hierarchy.checked = false;
            minimum.value = maximum.value = length.value = maxLinks.value = "";
            updateLimit();
            rules.dispatchEvent(new Event("input", {bubbles: true}));
        }) as HTMLButtonElement;
        clearRules.type = "button";
        const fillRules = () => {
            const field = db.fields.find(f => f.id === sourceField.value);
            const numeric = field?.type === "number";
            const relation = field?.type === "relation";
            const currentRules = field?.scribliValidation || {};
            unique.checked = !!currentRules.unique;
            integer.checked = !!currentRules.integer;
            for (const input of [integer, minimum, maximum, length]) {
                input.parentElement.hidden = input.disabled = relation || (input === length ? numeric : !numeric);
            }
            unique.parentElement.hidden = unique.disabled = relation;
            maxLinks.parentElement.hidden = !relation;
            hierarchy.parentElement.hidden = hierarchy.disabled = !relation || field.relation?.avID !== db.id;
            hierarchy.checked = !!currentRules.hierarchy;
            maxLinks.value = currentRules.maxLinks?.toString() || "";
            updateLimit();
            minimum.value = currentRules.minimum?.toString() || "";
            maximum.value = currentRules.maximum?.toString() || "";
            length.value = currentRules.maxLength?.toString() || "";
        };
        const formula = node(form, "fieldset", "") as HTMLFieldSetElement;
        const expression = node(formula, "textarea", "") as HTMLTextAreaElement;
        expression.className = "b3-text-field fn__block";
        expression.rows = 3;
        expression.required = true;
        expression.setAttribute("aria-label", lang.knowledgeExpression);
        expression.placeholder = lang.knowledgeExpression;
        const searchTerm = node(formula, "input", "") as HTMLInputElement;
        searchTerm.placeholder = lang.databaseFormulaSearch;
        searchTerm.className = "b3-text-field";
        const suggestions = node(formula, "select", "") as HTMLSelectElement;
        suggestions.className = "b3-select";
        suggestions.setAttribute("aria-label", lang.knowledgeInsert);
        const choices = db.fields.filter(f => ["text", "block", "email", "phone", "url", "number", "date", "checkbox", "relation"].includes(f.type))
            .map(f => ({label: `${f.name} (${f.type})`, code: `${f.type === "relation" ? "count" : "field"}(${JSON.stringify(f.id)})`}));
        for (const op of ["choose", "coalesce", "present", "round", "abs", "length", "days", "contains", "min", "max"]) {
            choices.push({label: `${op}()`, code: `${op}()`});
        }
        const suggest = () => {
            const term = searchTerm.value.trim().toLowerCase();
            suggestions.replaceChildren(new Option(lang.knowledgeInsert, ""));
            for (const choice of choices) {
                if (choice.label.toLowerCase().includes(term)) suggestions.add(new Option(choice.label, choice.code));
            }
        };
        const insert = (code: string) => {
            if (!code) return;
            expression.setRangeText(code, expression.selectionStart, expression.selectionEnd, "end");
            if (code.endsWith("()")) expression.setSelectionRange(expression.selectionEnd - 1, expression.selectionEnd - 1);
            searchTerm.value = "";
            suggest();
            expression.focus();
            expression.dispatchEvent(new Event("input", {bubbles: true}));
        };
        searchTerm.oninput = suggest;
        searchTerm.onkeydown = event => {
            if (event.key === "Enter") {
                event.preventDefault();
                insert(suggestions.options[1]?.value);
            }
        };
        suggestions.onchange = () => insert(suggestions.value);
        suggest();
        sourceField.onchange = () => {
            fillRules();
            if (action.value === "formula") expression.value = db.fields.find(f => f.id === sourceField.value)?.scribliFormula || "";
        };
        const readRules = (): Validation => ({
            maxLinks: !maxLinks.disabled && maxLinks.value ? maxLinks.valueAsNumber : undefined,
            hierarchy: !hierarchy.disabled && hierarchy.checked || undefined,
            unique: unique.checked || undefined,
            integer: !integer.disabled && integer.checked || undefined,
            minimum: !minimum.disabled && minimum.value ? minimum.valueAsNumber : undefined,
            maximum: !maximum.disabled && maximum.value ? maximum.valueAsNumber : undefined,
            maxLength: !length.disabled && length.value ? length.valueAsNumber : undefined
        });
        const submit = node(form, "button", lang.databaseBatchPreview) as HTMLButtonElement;
        submit.className = "b3-button";
        const review = node(main, "div", "");
        review.setAttribute("role", "status");
        const update = () => {
            formula.disabled = formula.hidden = !["formula", "newFormula"].includes(action.value);
            rollup.disabled = action.value !== "create";
            if (rollup.disabled && target.value === "rollup") target.selectedIndex = 0;
            for (const el of [relation, linkedField, operator]) el.disabled = el.hidden = target.value !== "rollup";
            loadFields();
            rules.hidden = rules.disabled = action.value !== "validate";
            name.hidden = name.disabled = !rules.hidden || action.value === "formula";
            target.hidden = target.disabled = action.value === "rename" || !rules.hidden || action.value === "formula";
            options.hidden = options.disabled = target.hidden || !["select", "mSelect"].includes(target.value);
        };
        const reset = () => {
            sourceField.hidden = sourceField.disabled = ["create", "newFormula"].includes(action.value);
            for (const option of Array.from(target.options)) {
                option.disabled = action.value === "newFormula" && !["text", "number", "checkbox"].includes(option.value);
            }
            if (action.value === "newFormula") target.value = "number";
            sourceField.replaceChildren();
            for (const field of db.fields) {
                if (action.value === "formula" && !field.scribliFormula) continue;
                if (["convert", "validate"].includes(action.value) && field.scribliFormula) continue;
                if (action.value === "convert" && !Object.keys(lang.databaseFieldTypes).includes(field.type)) continue;
                if (action.value === "validate" && !["number", "text", "email", "phone", "url", "relation"].includes(field.type)) continue;
                sourceField.add(new Option(`${field.name} (${field.type})`, field.id));
            }
            name.value = "";
            expression.value = action.value === "formula" ? db.fields.find(f => f.id === sourceField.value)?.scribliFormula || "" : "";
            update();
            fillRules();
            submit.disabled = !sourceField.disabled && !sourceField.options.length;
        };
        action.onchange = reset;
        target.onchange = update;
        reset();
        let version = 0;
        let timer: number;
        form.oninput = event => {
            if (event.target === searchTerm || event.target === suggestions) return;
            version++;
            review.replaceChildren();
            window.clearTimeout(timer);
            timer = window.setTimeout(() => {
                if (current === selection && !formula.disabled && expression.value.trim() && form.checkValidity()) form.requestSubmit(submit);
            }, 300);
        };
        form.onsubmit = async event => {
            event.preventDefault();
            window.clearTimeout(timer);
            if (!formula.disabled && !expression.value.trim()) {
                review.textContent = lang.knowledgeExpression;
                expression.focus();
                return;
            }
            const token = ++version;
            review.replaceChildren();
            const schema = {
                action: action.value === "newFormula" ? "create" : action.value, name: name.disabled ? undefined : name.value,
                formula: formula.disabled ? undefined : expression.value.trim(),
                validation: rules.disabled ? undefined : readRules(),
                keyID: sourceField.disabled ? undefined : sourceField.value,
                type: target.disabled ? undefined : target.value,
                lookup: relation.disabled ? undefined : {relationID: relation.value, databaseID: linked.id, revision: linked.revision, fieldID: linkedField.value, operator: operator.value},
                options: options.disabled ? undefined : options.value.trim().split("\n").map(s => s.trim())
            };
            const batch = {revision: db.revision, schema};
            try {
                const {batch: result} = await request("preview_cells", {object: entry.id, batch});
                if (current !== selection || token !== version) return;
                const table = node(review, "table", "");
                for (const change of result.changes) {
                    const row = node(table, "tr", "");
                    node(row, "th", change.itemID || change.keyID);
                    node(row, "td", JSON.stringify(change.before));
                    node(row, "td", JSON.stringify(change.after));
                }
                if (result.samples?.length) {
                    node(review, "strong", lang.databaseFormulaSamples);
                    const samples = node(review, "table", "");
                    for (const sample of result.samples) {
                        const row = node(samples, "tr", "");
                        node(row, "th", sample.itemID);
                        node(row, "td", sample.error || (sample.value === null ? lang.databaseMissingValue : String(sample.value)));
                    }
                }
                button(review, lang.databaseSchemaApply, async () => {
                    if (current !== selection || token !== version) return;
                    version++;
                    review.replaceChildren();
                    try {
                        const newID = ["create", "convert"].includes(schema.action) ? result.fieldID : undefined;
                        await request("apply_cells", {object: entry.id, batch: {...batch, plan: result.plan, schema: {...schema, newID}}});
                        if (current === selection) back();
                    } catch (error) {
                        if (current === selection) review.textContent = error.message;
                    }
                });
            } catch (error) {
                if (current === selection && token === version) review.textContent = error.message;
            }
        };
    };
    const edit = async (entry: Entry, back: () => void) => {
        if (window.scribli.config.readonly) return;
        const current = ++selection;
        main.replaceChildren();
        const cancel = button(main, lang.cancel, back) as HTMLButtonElement;
        try {
            const {database: db} = await request("describe_database", {object: entry.id, includeItems: true});
            if (current !== selection) return;
            node(main, "h2", db.name || db.id);
            const form = node(main, "form", "") as HTMLFormElement;
            const paste = node(node(form, "label", lang.databasePaste), "input", "") as HTMLInputElement;
            paste.type = "checkbox";
            const sheet = node(form, "textarea", "") as HTMLTextAreaElement;
            sheet.className = "b3-text-field";
            sheet.rows = 5;
            sheet.placeholder = lang.databasePasteHelp;
            sheet.setAttribute("aria-label", lang.databasePaste);
            sheet.required = true;
            const single = node(form, "fieldset", "") as HTMLFieldSetElement;
            const fields = db.fields.filter(f => !f.scribliFormula && ["number", "text", "checkbox", "date", "select", "mSelect", "url", "email", "phone"].includes(f.type));
            const field = node(form, "select", "") as HTMLSelectElement;
            field.className = "b3-select";
            field.setAttribute("aria-label", lang.fields);
            for (const f of fields) field.add(new Option(`${f.name} (${f.type})`, f.id));
            field.selectedIndex = Math.max(0, fields.findIndex(f => !["select", "mSelect"].includes(f.type) || f.options?.length));
            const value = node(form, "input", "") as HTMLInputElement;
            value.placeholder = lang.databaseBatchValue;
            value.setAttribute("aria-label", lang.databaseBatchValue);
            value.className = "b3-text-field";
            const checked = node(form, "select", "") as HTMLSelectElement;
            checked.className = "b3-select";
            checked.setAttribute("aria-label", lang.databaseBatchValue);
            checked.add(new Option(lang.databaseBatchChecked, "true"));
            checked.add(new Option(lang.databaseBatchUnchecked, "false"));
            const options = node(form, "select", "") as HTMLSelectElement;
            options.className = "b3-select";
            options.setAttribute("aria-label", lang.databaseBatchValue);
            options.required = true;
            const dates = node(form, "div", "");
            const timed = node(node(dates, "label", lang.includeTime), "input", "") as HTMLInputElement;
            timed.type = "checkbox";
            const dateInput = (label: string) => {
                const input = node(node(dates, "label", label), "input", "") as HTMLInputElement;
                input.className = "b3-text-field";
                return input;
            };
            const start = dateInput(lang.databaseBatchStart);
            const end = dateInput(lang.endDate);
            start.required = true;
            timed.onchange = () => {
                for (const input of [start, end]) {
                    const previous = input.value;
                    input.type = timed.checked ? "datetime-local" : "date";
                    if (previous) input.value = timed.checked ? `${previous}T00:00` : previous.slice(0, 10);
                }
            };
            start.type = end.type = "date";
            const label = node(form, "label", lang.clear);
            const clear = node(label, "input", "") as HTMLInputElement;
            clear.type = "checkbox";
            single.append(field, value, checked, options, dates, label);
            sheet.disabled = sheet.hidden = true;
            paste.onchange = () => {
                single.disabled = single.hidden = paste.checked;
                sheet.disabled = sheet.hidden = !paste.checked;
                if (paste.checked) sheet.focus();
            };
            const update = () => {
                const selected = fields[field.selectedIndex];
                const type = selected?.type;
                value.type = type === "phone" ? "tel" : ["number", "email", "url"].includes(type) ? type : "text";
                value.step = "any";
                checked.hidden = type !== "checkbox";
                options.hidden = type !== "select" && type !== "mSelect";
                options.multiple = type === "mSelect";
                options.disabled = clear.checked || options.hidden;
                if (options.dataset.key !== field.value) {
                    options.dataset.key = field.value;
                    options.replaceChildren();
                    for (const option of selected?.options || []) options.add(new Option(option.name, option.name));
                }
                dates.hidden = type !== "date";
                timed.disabled = start.disabled = end.disabled = clear.checked || dates.hidden;
                value.hidden = !checked.hidden || !options.hidden || !dates.hidden;
                value.disabled = clear.checked || value.hidden;
                checked.disabled = clear.checked || checked.hidden;
                value.required = true;
            };
            update();
            field.onchange = () => {
                value.value = start.value = end.value = "";
                update();
            };
            clear.onchange = update;
            node(form, "strong", lang.databaseBatchRows);
            const rows = node(form, "select", "") as HTMLSelectElement;
            rows.multiple = true;
            rows.size = 6;
            rows.required = true;
            rows.setAttribute("aria-label", lang.databaseBatchRows);
            const names = new Map<string, string>();
            for (const row of db.items || []) {
                names.set(row.id, row.title);
                rows.add(new Option(`${row.title} / ${row.id}`, row.id));
            }
            const all = button(form, lang.selectAll, () => {
                Array.from(rows.options).forEach(o => o.selected = true);
                rows.dispatchEvent(new Event("input", {bubbles: true}));
            }) as HTMLButtonElement;
            all.type = "button";
            const submit = node(form, "button", lang.databaseBatchPreview) as HTMLButtonElement;
            submit.className = "b3-button";
            submit.disabled = !fields.length;
            const preview = node(main, "div", "");
            preview.setAttribute("role", "status");
            preview.className = "database-batch-preview";
            let version = 0;
            let saving = false;
            form.oninput = () => {
                if (saving) return;
                version++;
                preview.replaceChildren();
            };
            const review = async (undo: boolean) => {
                if (saving || current !== selection) return;
                const token = ++version;
                preview.textContent = lang.loading;
                const millis = (input: HTMLInputElement) => new Date(timed.checked ? input.value : `${input.value}T00:00`).getTime();
                const scalar = !dates.hidden ? {start: millis(start), dateOnly: !timed.checked, ...end.value ? {end: millis(end)} : {}} :
                    !options.hidden ? Array.from(options.selectedOptions, o => o.value) :
                        !checked.hidden ? checked.value === "true" : value.type === "number" ? value.valueAsNumber : value.value;
                try {
                    const ids = Array.from(rows.selectedOptions, o => o.value);
                    const changes = paste.checked && !undo ? spreadsheetChanges(sheet.value, fields, ids) : ids.map(itemID => ({
                        itemID, keyID: field.value, ...clear.checked ? {clear: true} : {value: scalar}
                    }));
                    const batch = {revision: db.revision, ...undo ? {undo: true} : {changes}};
                    const {batch: result} = await request("preview_cells", {object: entry.id, batch});
                    if (token !== version || current !== selection) return;
                    preview.replaceChildren();
                    if (!result.changes.length) {
                        preview.textContent = lang.databaseBatchEmpty;
                        return;
                    }
                    const table = node(preview, "table", "");
                    const headings = node(node(table, "thead", ""), "tr", "");
                    for (const title of [lang.databaseBulk, lang.formattingBefore, lang.formattingAfter]) {
                        node(headings, "th", title).setAttribute("scope", "col");
                    }
                    const body = node(table, "tbody", "");
                    for (const change of result.changes) {
                        const row = node(body, "tr", "");
                        node(row, "th", `${names.get(change.itemID) || change.itemID} / ${fields.find(f => f.id === change.keyID)?.name || change.keyID}`);
                        const display = (v: unknown) => {
                            if (v === null || v === undefined) return lang.empty;
                            if (typeof v === "object" && v && "start" in v) {
                                const range = v as {start: number; end?: number; dateOnly: boolean};
                                const format = (ms: number) => range.dateOnly ? new Date(ms).toLocaleDateString() : new Date(ms).toLocaleString();
                                return format(range.start) + (range.end ? ` - ${format(range.end)}` : "");
                            }
                            return JSON.stringify(v);
                        };
                        node(row, "td", display(change.before));
                        node(row, "td", display(change.after));
                    }
                    button(preview, `${undo ? lang.undo : lang.apply} (${result.changes.length})`, async () => {
                        if (saving || token !== version || current !== selection) return;
                        if (window.scribli.config.readonly) {
                            preview.textContent = lang.recordReadOnly;
                            return;
                        }
                        version++;
                        saving = form.inert = cancel.disabled = undoButton.disabled = true;
                        preview.textContent = lang.settingsSaving;
                        try {
                            await request("apply_cells", {object: entry.id, batch: {...batch, plan: result.plan}});
                            if (current === selection) back();
                        } catch (error) {
                            if (current !== selection) return;
                            saving = form.inert = cancel.disabled = undoButton.disabled = false;
                            preview.textContent = error.message;
                            button(preview, lang.databaseBatchReviewAgain, () => review(undo)).focus();
                        }
                    });
                    preview.scrollIntoView({block: "nearest"});
                } catch (error) {
                    if (token === version && current === selection) preview.textContent = error.message;
                }
            };
            form.onsubmit = event => { event.preventDefault(); review(false); };
            form.onkeydown = event => {
                if (event.ctrlKey && event.key === "Enter" && !event.isComposing) {
                    event.preventDefault();
                    event.stopPropagation();
                    if (!event.repeat && !submit.disabled && !saving) form.requestSubmit(submit);
                }
            };
            const undoButton = button(main, lang.databaseBatchUndo, () => review(true)) as HTMLButtonElement;
            main.append(preview);
            field.focus();
        } catch (error) {
            if (current !== selection) return;
            node(main, "span", error.message);
            button(main, lang.retry, () => edit(entry, back)).focus();
        }
    };
    const showHierarchy = async (entry: Entry, field: Description["fields"][number], back: () => void) => {
        const current = ++selection;
        main.replaceChildren();
        button(main, lang.cancel, back);
        node(main, "h2", field.name);
        try {
            const {database} = await request("describe_database", {object: entry.id, includeItems: true});
            if (selection !== current) return;
            const names = new Map(database.items?.map(item => [item.id, item.title]));
            const tree = node(main, "div", "");
            for (const item of database.hierarchies?.[field.id] || []) {
                const row = node(tree, "div", "");
                row.style.paddingInlineStart = `${Math.min(item.depth, 20) * 18}px`;
                row.dataset.depth = String(item.depth);
                const link = button(row, names.get(item.itemID) || item.itemID, () => openKnowledge(box, source, `record:${database.id}:${item.itemID}`));
                link.title = item.itemID;
                if (item.parentID) node(row, "small", ` / ${names.get(item.parentID) || item.parentID}`);
            }
            if (!tree.childElementCount) tree.textContent = lang.databaseEmpty;
        } catch (error) {
            if (selection === current) node(main, "span", error.message);
        }
    };
    const showRecords = async (entry: Entry, db: Description, membership?: Entry, page = 1) => {
        const current = ++selection;
        main.replaceChildren();
        button(main, lang.cancel, () => describe(entry, membership));
        node(main, "h2", `${db.name} / ${lang.databaseSourceCompare}`);
        button(main, lang.refresh, () => showRecords(entry, db, membership, page));
        try {
            const {objects, total, fields} = await request("query", {page, includeSources: true, query: {kind: "record", databaseID: db.id}});
            if (current !== selection) return;
            if (page > 1) button(main, lang.previous, () => showRecords(entry, db, membership, page - 1));
            node(main, "small", `${page} / ${Math.max(1, Math.ceil(total / 100))}`);
            if (page * 100 < total) button(main, lang.next, () => showRecords(entry, db, membership, page + 1));
            if (!objects.length) node(main, "span", lang.databaseEmpty);
            const table = node(main, "table", "");
            const header = node(table, "tr", "");
            node(header, "th", lang.databaseObjectProperties);
            node(header, "th", lang.databaseSourceProperties);
            const host = node(main, "div", "");
            const show = (row: HTMLElement, obj: Entry) => {
                const cell = node(row, "td", "");
                if (!obj) {
                    cell.textContent = lang.databaseNoSource;
                    return;
                }
                const open = button(cell, obj.title || obj.id, () => openKnowledge(box, source, obj.id));
                open.dataset.object = obj.id;
                open.title = obj.id;
                for (const field of fields) {
                    const value = obj.errors?.[field.id] ?? obj.properties?.[field.id];
                    if (value !== undefined) node(cell, "div", `${field.name}: ${value}`);
                }
            };
            for (const record of objects) {
                const row = node(table, "tr", "");
                show(row, record);
                button(row.firstElementChild as HTMLElement, lang.recordPage, async () => {
                    await openRecordPage(box, record.id, host);
                    if (host.childElementCount) host.scrollIntoView({block: "nearest"});
                });
                show(row, record.boundSource);
            }
        } catch (error) {
            if (selection === current) node(main, "span", error.message);
        }
    };
    const showLinks = async (entry: Entry, membership?: Entry) => {
        const current = ++selection;
        main.replaceChildren();
        button(main, lang.cancel, () => describe(entry, membership));
        node(main, "h2", lang.databaseLinks);
        try {
            const {database: db} = await request("describe_database", {object: entry.id, includeLinks: true});
            if (selection !== current) return;
            const filter = node(main, "input", "") as HTMLInputElement;
            filter.type = "search";
            filter.className = "b3-text-field";
            filter.placeholder = lang.search;
            const table = node(main, "table", "");
            const render = () => {
                table.replaceChildren();
                for (const link of db.links || []) {
                    if (membership && link.from !== membership.id && link.to !== membership.id) continue;
                    const reverse = link.backName && !link.from.startsWith(`record:${db.id}:`);
                    const [left, right] = reverse ? [link.to, link.from] : [link.from, link.to];
                    if (![left, right, link.fromTitle, link.toTitle, link.fieldName, link.backName].some(s => s?.toLowerCase().includes(filter.value.trim().toLowerCase()))) continue;
                    const row = node(table, "tr", "");
                    button(node(row, "td", ""), reverse ? link.toTitle : link.fromTitle, () => openKnowledge(box, source, left)).title = left;
                    node(row, "th", reverse ? link.backName : link.fieldName);
                    button(node(row, "td", ""), reverse ? link.fromTitle : link.toTitle, () => openKnowledge(box, source, right)).title = right;
                    button(node(row, "td", ""), lang.knowledgeLinkProperties, () => openKnowledge(box, source, link.id)).title = link.id;
                }
                if (!table.childElementCount) node(node(table, "tr", ""), "td", lang.databaseNoReferences);
            };
            filter.oninput = render;
            render();
        } catch (error) {
            if (current === selection) node(main, "span", error.message);
        }
    };
    const whereUsed = async (entry: Entry, membership?: Entry) => {
        const current = ++selection;
        main.replaceChildren();
        button(main, lang.cancel, () => describe(entry, membership));
        node(main, "h2", lang.databaseIncoming);
        try {
            const {database: db} = await request("describe_database", {object: entry.id, includeIncoming: true});
            if (current !== selection) return;
            const {references, unavailable} = db.incoming;
            if (unavailable.length) node(main, "strong", `${lang.databaseScanMissing}: ${unavailable.join(", ")}`);
            const picker = node(main, "select", "") as HTMLSelectElement;
            picker.className = "b3-select";
            picker.setAttribute("aria-label", lang.fields);
            picker.add(new Option(`${db.name} / ${lang.fields}`, ""));
            const names = new Map(db.fields.map(field => [field.id, field.name]));
            names.forEach((name, id) => picker.add(new Option(`${name} / ${id}`, id)));
            const table = node(main, "table", "");
            const render = () => {
                table.replaceChildren();
                for (const ref of references) {
                    if (picker.value && picker.value !== ref.targetID) continue;
                    const row = node(table, "tr", "");
                    button(node(row, "td", ""), ref.sourceName || ref.sourceID, () => {
                        mode.value = "all";
                        initialDatabase = ref.sourceID;
                        search.value = ref.sourceID;
                        load();
                    }).title = ref.sourceID;
                    node(row, "th", ref.ownerName || ref.fieldID || ref.viewID).title = ref.fieldID || ref.viewID;
                    node(row, "td", lang.databaseDependencyTypes[ref.kind]);
                    node(row, "td", names.get(ref.targetID) || ref.targetID || db.name);
                }
                if (!table.childElementCount) node(node(table, "tr", ""), "td", lang.databaseNoReferences);
            };
            picker.onchange = render;
            render();
        } catch (error) {
            if (current === selection) node(main, "span", error.message);
        }
    };
    const presentation = (entry: Entry, db: Description, back: () => void) => {
        const current = ++selection;
        main.replaceChildren();
        button(main, lang.cancel, back);
        node(main, "h2", `${db.name} / ${lang.databaseFormatting}`);
        const controls = node(main, "div", "");
        controls.className = "database-report__controls";
        const pick = (label: string, options: Array<{id: string; name: string}>) => {
            const input = node(node(controls, "label", label), "select", "") as HTMLSelectElement;
            input.className = "b3-select fn__block";
            input.setAttribute("aria-label", label);
            for (const option of options) input.add(new Option(option.name, option.id));
            return input;
        };
        const view = pick(lang.databaseViews, db.views);
        const output = node(main, "div", "");
        output.setAttribute("role", "status");
        let version = 0;
        const reset = () => {
            version++;
            output.replaceChildren();
        };
        controls.onchange = reset;
        const review = async (schema: {action: string; keyID?: string; viewID?: string; colors?: IAVConditionalColor[]; numberFormat?: string}) => {
            if (selection !== current) return;
            reset();
            const token = version;
            const batch = {revision: db.revision, schema};
            try {
                const {batch: result} = await request("preview_cells", {object: entry.id, batch});
                if (selection !== current || version !== token) return;
                const table = node(output, "table", "");
                const headings = node(table, "tr", "");
                for (const text of [lang.databaseFormatting, lang.formattingBefore, lang.formattingAfter]) node(headings, "th", text);
                for (const change of result.changes) {
                    const row = node(table, "tr", "");
                    node(row, "th", [...db.views, ...db.fields].find(item => item.id === change.keyID)?.name || change.keyID);
                    for (const value of [change.before, change.after]) {
                        const cell = node(row, "td", "");
                        if (schema.action === "format") {
                            cell.textContent = String(value || lang.numberFormatNone);
                        } else {
                            const rules = (value || []) as IAVConditionalColor[];
                            if (!rules.length) cell.textContent = lang.noColorRules;
                            for (const rule of rules) {
                                const line = node(cell, "div", `${rule.enabled ? "" : lang.ruleDisabled} ${rule.color} ${colorRuleSummary(rule.filter, db.fields)}`);
                                line.style.borderInlineStart = `6px solid ${rule.color}`;
                                line.style.overflowWrap = "anywhere";
                            }
                        }
                    }
                }
                if (!window.scribli.config.readonly) {
                    const save = button(output, lang.save, async () => {
                        controls.inert = true;
                        save.disabled = true;
                        try {
                            await request("apply_cells", {object: entry.id, batch: {...batch, plan: result.plan}});
                            if (selection === current) back();
                        } catch (error) {
                            output.textContent = error.message;
                        } finally { controls.inert = false; }
                    }) as HTMLButtonElement;
                }
            } catch (error) {
                if (selection === current && version === token) output.textContent = error.message;
            }
        };
        button(controls, lang.conditionalColors, () => {
            const selected = db.views.find(v => v.id === view.value);
            if (!selected) return;
            reset();
            editColorRules(db.fields.map(f => ({...f, type: f.type as TAVCol})), selected.conditionalColors || [],
                colors => review({action: "colors", viewID: selected.id, colors}), lang.databaseBatchPreview, box);
        });
        const numbers = db.fields.filter(f => f.type === "number");
        if (numbers.length) {
            const field = pick(lang.field, numbers);
            const format = pick(lang.format, ["None", "Commas", "Percent", "USD", "CNY", "EUR", "GBP", "JPY", "RUB", "INR", "KRW", "TRY", "CAD", "CHF", "THB", "AUD", "HKD", "TWD", "MOP", "SGD", "NZD", "ILS", "SKK"].map(key => ({
                id: key === "None" ? "" : key.length === 3 ? key : key.toLowerCase(), name: lang[`numberFormat${key}`] || key
            })));
            const load = () => { format.value = numbers.find(f => f.id === field.value)?.numberFormat || ""; };
            field.onchange = load;
            load();
            button(controls, lang.databaseBatchPreview, () => review({action: "format", keyID: field.value, numberFormat: format.value}));
        }
    };
    const describe = async (entry: Entry, membership?: Entry, importing = false) => {
        const current = ++selection;
        main.replaceChildren();
        try {
            const {database: db} = await request("describe_database", {object: entry.id});
            if (current !== selection) return;
            const transfer = () => {
                const token = ++selection;
                main.replaceChildren();
                node(main, "h2", `${importing ? lang.databaseImport : lang.databaseTransfer} / ${db.name || db.id}`);
                button(main, lang.cancel, () => describe(entry, membership));
                databaseTransfer(node(main, "div", ""), db, request, () => token === selection && root.isConnected, () => describe(entry, membership), importing);
            };
            if (importing) return transfer();
            node(main, "h2", db.name || db.id);
            node(main, "span", `${lang.databaseRecords}: ${db.records} / ${lang.databaseDetached}: ${db.detached}`);
            if (!window.scribli.config.readonly) button(main, lang.databaseBulk, () => edit(entry, () => describe(entry, membership)));
            if (!window.scribli.config.readonly) button(main, lang.removalTitle, async () => {
                const version = ++selection;
                main.replaceChildren();
                const back = () => describe(entry, membership);
                button(main, lang.cancel, back);
                try {
                    const {database} = await request("describe_database", {object: entry.id, includeItems: true});
                    if (!root.isConnected || version !== selection) return;
                    const pick = (name: string, multiple: boolean) => {
                        const select = node(node(main, "label", name), "select", "") as HTMLSelectElement;
                        select.className = "b3-select";
                        select.multiple = multiple;
                        return select;
                    };
                    const field = pick(lang.field, false);
                    for (const f of database.fields.filter(f => f.type !== "block")) field.add(new Option(f.name || f.id, f.id));
                    const paired = node(node(main, "label", lang.removalPaired), "input", "") as HTMLInputElement;
                    paired.type = "checkbox";
                    field.onchange = () => { paired.checked = false; };
                    button(main, lang.removalField, () => {
                        if (field.value) reviewRemoval({operation: "key_remove", notebook: box, id: db.id, keyID: field.value,
                            removeRelationDest: paired.checked}, field.selectedOptions[0].text, back);
                    });
                    const rows = pick(lang.databaseRecords, true);
                    for (const item of database.items || []) rows.add(new Option(item.title || item.id, item.id));
                    button(main, lang.removalRows, () => {
                        const chosen = Array.from(rows.selectedOptions);
                        if (chosen.length) reviewRemoval({operation: "item_remove", notebook: box, id: db.id,
                            itemIDs: chosen.map(o => o.value).join(",")}, chosen.map(o => o.text).join(", "), back);
                    });
                } catch (error) {
                    if (version === selection) node(main, "p", error.message);
                }
            });
            button(main, lang.databaseTransfer, transfer);
            button(main, lang.databaseSchema, () => schemaEditor(entry, db, () => describe(entry, membership)));
            button(main, lang.databaseFormatting, () => presentation(entry, db, () => describe(entry, membership)));
            button(main, lang.databaseIncoming, () => whereUsed(entry, membership));
            button(main, lang.databaseLinks, () => showLinks(entry, membership));
            button(main, lang.databaseSpatial, () => {
                const token = ++selection;
                main.replaceChildren();
                button(main, lang.cancel, () => describe(entry, membership));
                databaseSpatial(node(main, "div", ""), db, request, () => token === selection && root.isConnected,
                    id => openRecordPage(box, id), id => openKnowledge(box, source, id));
            });
            button(main, lang.databaseSourceCompare, () => showRecords(entry, db, membership));
            button(main, lang.databaseActions, () => {
                const token = ++selection;
                main.replaceChildren();
                button(main, lang.cancel, () => describe(entry, membership));
                node(main, "h2", lang.databaseActions);
                void databaseActions(node(main, "div", ""), db.id, request, () => token === selection && root.isConnected);
            });
            if (!window.scribli.config.readonly) button(main, lang.recordLayout, () => {
                selection++;
                main.replaceChildren();
                const back = () => describe(entry, membership);
                button(main, lang.cancel, back);
                node(main, "h2", lang.recordLayout);
                void editRecordLayout(main, box, db.id, back);
            });
            button(main, lang.projectTimeline, () => {
                const token = ++selection;
                main.replaceChildren();
                button(main, lang.cancel, () => describe(entry, membership));
                node(main, "h2", `${db.name} / ${lang.projectTimeline}`);
                databaseProject(main, db, (action, args) => request(action, {object: action.startsWith("time_") ? box : entry.id, ...args}),
                    () => token === selection && root.isConnected, item => openKnowledge(box, source, `record:${db.id}:${item}`));
            });
            button(main, lang.databaseReports, () => {
                const token = ++selection;
                main.replaceChildren();
                button(main, lang.cancel, () => describe(entry, membership));
                node(main, "h2", `${db.name} / ${lang.databaseReports}`);
                databaseReport(main, db.fields, async report => (await request("database_report", {object: entry.id, report})).report,
                    () => token === selection && root.isConnected, item => openKnowledge(box, source, `record:${db.id}:${item}`), async widget => {
                        const {workspace, revision} = await request("workspace", {});
                        if (token !== selection || !root.isConnected) return;
                        workspace.widgets = [...workspace.widgets || [], {...widget, object: entry.id}];
                        await request("save_workspace", {workspace, revision});
                        if (token === selection && root.isConnected) button(main, lang.notebookWorkspace, () => {
                            dialog.destroy();
                            openNotebookWorkspace(box, source);
                        });
                    }, async (checkpointName, databaseRevision, plan, historyCapture) => {
                        const result = await request(plan ? "recover_database_checkpoint" : "save_database_checkpoint", {object: entry.id, checkpointName, databaseRevision, plan, historyCapture});
                        return result.checkpoint;
                    }, async () => (await request("verify_database_checkpoints", {object: entry.id})).checkpointAudit,
                    async (databaseRevision, plan) => {
                        await request("rebuild_database_checkpoint", {object: entry.id, databaseRevision, plan});
                    }, async (checkpointID, plan) => (await request(plan ? "retire_checkpoint" : "preview_retire_checkpoint",
                        {object: entry.id, checkpointID, plan})).retention);
            });
            if (membership) button(main, lang.databaseObjectProperties, () => openKnowledge(box, source, membership.id));
            node(main, "strong", lang.databasePlacements);
            for (const anchor of db.anchors) {
                button(main, `${anchor.document} / ${anchor.block}`, () => {
                    dialog.destroy();
                    window.openFileByURL(`scribli://blocks/${anchor.block}?focus=1`);
                });
            }
            for (const [label, values] of [[lang.databaseViews, db.views], [lang.fields, db.fields]] as const) {
                node(main, "strong", label);
                const table = node(main, "table", "");
                for (const value of values || []) {
                    const row = node(table, "tr", "");
                    node(row, "th", value.name);
                    node(row, "td", "layout" in value ? value.layout : value.type);
                    node(row, "td", value.id);
                    if ("type" in value && value.scribliValidation?.hierarchy) {
                        button(node(row, "td", ""), lang.databaseTree, () => showHierarchy(entry, value, () => describe(entry, membership)));
                    }
                }
            }
            if (db.dependencies?.length) {
                const details = node(main, "details", "");
                node(details, "summary", `${lang.databaseDependencies} (${db.dependencies.length})`);
                const table = node(details, "table", "");
                const names = new Map([...db.fields, ...db.views].map(f => [f.id, f.name]));
                for (const edge of db.dependencies) {
                    const row = node(table, "tr", "");
                    const owner = edge.fieldID || edge.viewID;
                    node(row, "th", names.get(owner) || owner).title = owner;
                    node(row, "td", lang.databaseDependencyTypes[edge.kind]);
                    const target = node(row, "td", "");
                    if (edge.databaseID === db.id) {
                        target.textContent = names.get(edge.targetID) || edge.targetID || db.name;
                    } else {
                        button(target, edge.databaseID, () => {
                            search.value = edge.databaseID;
                            search.dispatchEvent(new Event("input"));
                        });
                        if (edge.targetID) node(target, "small", edge.targetID);
                    }
                }
            }
            node(main, "small", `${lang.databaseStorage}: ${db.spec} / ${db.id}`);
            node(main, "small", `${lang.databaseRevision}: ${db.revision}`);
        } catch (error) {
            if (current === selection) main.textContent = error.message;
        }
    };
    const load = async () => {
        const current = ++generation;
        selection++;
        list.replaceChildren();
        main.replaceChildren();
        search.oninput = null;
        try {
            const entries: Entry[] = [];
            let page = 1;
            while (current === generation) {
                const data = await request("query", {kind: "database", page: page++});
                if (current !== generation) return;
                entries.push(...data.objects);
                if (!data.objects.length || entries.length >= data.total) break;
            }
            const members = new Map<string, Entry>();
            if (mode.value === "member") {
                const data = await request("memberships", {object: source});
                if (current !== generation) return;
                for (const record of data.objects || []) members.set(record.parent, record);
            }
            const filter = () => {
                list.replaceChildren();
                selection++;
                main.textContent = lang.databaseEmpty;
                for (const entry of entries) {
                    if (mode.value === "member" && !members.has(entry.id)) continue;
                    if (!`${entry.title} ${entry.id}`.toLowerCase().includes(search.value.trim().toLowerCase())) continue;
                    const el = button(list, entry.title, () => {
                        list.querySelector("[aria-current]")?.removeAttribute("aria-current");
                        el.setAttribute("aria-current", "true");
                        describe(entry, members.get(entry.id), importRows && entry.id === `database:${initialDatabase}`);
                    });
                    el.dataset.database = entry.id;
                }
                const initial = Array.from(list.querySelectorAll("button")).find(el => el.dataset.database === `database:${initialDatabase}`);
                if (importRows && !initial) node(main, "p", lang.databaseViewNotFound);
                else (initial || list.querySelector("button"))?.click();
                importRows = false;
                initialDatabase = "";
            };
            search.oninput = filter;
            root.querySelector<HTMLButtonElement>("[data-kits]").onclick = () => {
                const token = ++selection;
                main.replaceChildren();
                databaseKits(main, entries.filter(e => !e.unavailable), request, () => token === selection && root.isConnected, load, id => {
                    dialog.destroy();
                    window.openFileByURL(`scribli://blocks/${id}?focus=1`);
                }, source);
            };
            filter();
        } catch (error) {
            if (current === generation) main.textContent = error.message;
        }
    };
    root.querySelector<HTMLButtonElement>("aside > button").onclick = load;
    const create = root.querySelector<HTMLButtonElement>("[data-import]");
    if (create) create.onclick = () => {
        dialog.destroy();
        openTableImport(box, source);
    };
    mode.onchange = load;
    load();
};
