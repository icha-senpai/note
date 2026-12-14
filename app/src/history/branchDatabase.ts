interface DraftField {
    key: {id: string; type: TAVCol; name: string; scribliFormula?: string; options?: Array<{name: string; color: string}>; numberFormat?: string};
    values?: Array<IAVCellValue & {createdAt?: number; updatedAt?: number}>;
}

interface DraftDatabase {
    name: string;
    keyIDs?: string[];
    keyValues: DraftField[];
    views: Array<{name: string; itemIds?: string[]; table?: {columns: Array<{id: string}>};
        gallery?: {fields: Array<{id: string}>}; kanban?: {fields: Array<{id: string}>}}>;
}

// Work with the stored values, not rendered cells: a filtered view must
// never discard hidden records or materialize computed values on save.
export const mountDatabaseDraft = (host: HTMLElement, db: DraftDatabase, changed: (db: DraftDatabase) => void) => {
    const lang = window.scribli.languages;
    let primary = db.keyValues.find(field => field.key.type === "block");
    if (!primary) throw new Error(lang.branchUnavailable);
    const toolbar = document.createElement("div");
    toolbar.className = "block__icons";
    const input = (title: string, value: string) => {
        const field = document.createElement("input");
        field.className = "b3-text-field";
        field.setAttribute("aria-label", title);
        field.value = value || "";
        return field;
    };
    const button = (text: string, onClick: () => void) => {
        const element = document.createElement("button");
        element.className = "b3-button b3-button--outline";
        element.textContent = text;
        element.onclick = onClick;
        return element;
    };
    const undo: DraftDatabase[] = [];
    const redo: DraftDatabase[] = [];
    let lastEditor: Element;
    const remember = (element?: Element) => {
        if (element && element === lastEditor) return;
        lastEditor = element;
        undo.push(structuredClone(db));
        if (undo.length > 30) undo.shift();
        redo.length = 0;
        undoButton.disabled = false;
        redoButton.disabled = true;
    };
    const restore = (from: DraftDatabase[], to: DraftDatabase[]) => {
        if (!from.length) return;
        lastEditor = undefined;
        to.push(db);
        db = from.pop();
        primary = db.keyValues.find(field => field.key.type === "block");
        title.value = db.name || "";
        undoButton.disabled = !undo.length;
        redoButton.disabled = !redo.length;
        changed(db);
        render();
    };
    const undoButton = button(lang.undo, () => restore(undo, redo));
    const redoButton = button(lang.redo, () => restore(redo, undo));
    undoButton.disabled = redoButton.disabled = true;
    const finishEdit = () => { lastEditor = undefined; };
    host.addEventListener("focusout", finishEdit);
    const title = input(lang.database, db.name);
    title.oninput = () => {
        remember(title);
        db.name = title.value;
        changed(db);
    };
    const table = document.createElement("table");
    const scroll = document.createElement("div");
    scroll.className = "history__branch-grid";
    scroll.append(table);
    host.replaceChildren(toolbar, scroll);
    const cellEditor = (field: DraftField, row: IAVCellValue, cell: HTMLTableCellElement, initial: DraftField["values"][number]) => {
        const {key} = field;
        if (key.scribliFormula) {
            cell.textContent = lang.knowledgeFormula;
            cell.title = key.scribliFormula;
            return;
        }
        const type = key.type;
        let value = initial;
        const set = (patch: Partial<IAVCellValue>) => {
            remember(type === "checkbox" || type === "select" || type === "mSelect" ? undefined : document.activeElement);
            const now = Date.now();
            if (!value) {
                value = {id: Lute.NewNodeID(), blockID: row.blockID, keyID: key.id, type, createdAt: now};
                (field.values ||= []).push(value);
            }
            Object.assign(value, patch, {updatedAt: now});
            changed(db);
        };
        const edit = input(key.name || type, "");
        switch (type) {
            case "block":
                edit.value = row.block?.content || "";
                edit.readOnly = !row.isDetached;
                edit.oninput = () => set({block: {...row.block, content: edit.value}});
                break;
            case "text": case "url": case "email": case "phone":
                edit.value = value?.[type]?.content || "";
                edit.oninput = () => set({[type]: {...value?.[type], content: edit.value}});
                break;
            case "number":
                edit.type = "number";
                edit.step = "any";
                if (value?.number?.isNotEmpty) edit.value = String(value.number.content);
                edit.oninput = () => {
                    if (edit.validity.valid) set({number: {...value?.number, content: Number(edit.value),
                        isNotEmpty: edit.value !== "", format: key.numberFormat || "", formattedContent: ""}});
                };
                break;
            case "checkbox":
                edit.type = "checkbox";
                edit.className = "b3-switch";
                edit.checked = !!value?.checkbox?.checked;
                edit.onchange = () => set({checkbox: {checked: edit.checked}});
                break;
            case "date": {
                const dateOnly = value?.date?.isNotTime ?? true;
                const end = input(lang.endDate, "");
                edit.type = end.type = dateOnly ? "date" : "datetime-local";
                const local = (timestamp: number) => {
                    const date = new Date(timestamp);
                    return new Date(timestamp - date.getTimezoneOffset() * 60000).toISOString().slice(0, dateOnly ? 10 : 16);
                };
                if (value?.date?.isNotEmpty) edit.value = local(value.date.content);
                if (value?.date?.isNotEmpty2) end.value = local(value.date.content2);
                const update = () => {
                    const milliseconds = (text: string) => text ? new Date(text + (dateOnly ? "T00:00" : "")).getTime() : 0;
                    const startTime = milliseconds(edit.value);
                    const endTime = milliseconds(end.value);
                    const invalid = end.value && (!edit.value || endTime < startTime);
                    end.setCustomValidity(invalid ? lang.branchInvalidCell : "");
                    if (!invalid) set({date: {...value?.date, content: startTime, content2: endTime,
                        isNotEmpty: !!edit.value, isNotEmpty2: !!end.value, hasEndDate: !!end.value, isNotTime: dateOnly, formattedContent: ""}});
                };
                edit.onchange = end.onchange = update;
                cell.append(edit, end);
                return;
            }
            case "select": case "mSelect": {
                const select = document.createElement("select");
                select.className = "b3-select";
                select.multiple = type === "mSelect";
                select.setAttribute("aria-label", key.name || type);
                if (!select.multiple) select.add(new Option("", ""));
                const options = new Map((key.options || []).map(option => [option.name, option.color]));
                for (const item of value?.mSelect || []) options.set(item.content, item.color);
                for (const [name] of options) select.add(new Option(name, name, false, value?.mSelect?.some(item => item.content === name)));
                select.onchange = () => set({mSelect: Array.from(select.selectedOptions).filter(item => item.value)
                    .map(item => ({content: item.value, color: options.get(item.value)}))});
                cell.append(select);
                const option = input(lang.branchNewOption, "");
                option.placeholder = lang.branchNewOption;
                const add = () => {
                    const name = option.value.trim();
                    if (!name || options.has(name)) return;
                    remember();
                    const color = String(options.size % 14 + 1);
                    (key.options ||= []).push({name, color});
                    changed(db);
                    render();
                };
                option.onkeydown = event => {
                    if (event.key === "Enter" && !event.isComposing) {
                        event.preventDefault();
                        add();
                    }
                };
                cell.append(option, button(lang.branchAddOption, add));
                return;
            }
            case "lineNumber":
                cell.textContent = String((cell.parentElement as HTMLTableRowElement).rowIndex);
                return;
            default:
                cell.textContent = value ? JSON.stringify(value[type] ?? "") : "";
                return;
        }
        cell.append(edit);
    };
    const render = () => {
        table.replaceChildren();
        const header = table.createTHead().insertRow();
        for (const field of db.keyValues) {
            const name = input(lang.column, field.key.name);
            name.oninput = () => {
                remember(name);
                field.key.name = name.value;
                changed(db);
            };
            header.insertCell().append(name);
        }
        const body = table.createTBody();
        const indexes = db.keyValues.map(field => new Map((field.values || []).map(value => [value.blockID, value])));
        for (const row of primary.values || []) {
            const tr = body.insertRow();
            db.keyValues.forEach((field, index) => cellEditor(field, row, tr.insertCell(), indexes[index].get(row.blockID)));
        }
    };
    const type = document.createElement("select");
    type.className = "b3-select";
    type.setAttribute("aria-label", lang.branchFieldType);
    for (const kind of ["text", "number", "checkbox", "date", "select", "mSelect", "url", "email", "phone"]) {
        type.add(new Option(kind === "mSelect" ? lang.branchMultiSelect : lang[kind] || kind, kind));
    }
    toolbar.append(title, undoButton, redoButton, button(lang.newRow, () => {
        remember();
        const blockID = Lute.NewNodeID();
        const now = Date.now();
        (primary.values ||= []).push({id: Lute.NewNodeID(), blockID, keyID: primary.key.id, type: "block", isDetached: true,
            createdAt: now, updatedAt: now, block: {content: ""}});
        for (const view of db.views) (view.itemIds ||= []).push(blockID);
        changed(db);
        render();
        table.querySelector<HTMLInputElement>("tbody tr:last-child input")?.focus();
    }), type, button(lang.kanbanAddColumn, () => {
        remember();
        const id = Lute.NewNodeID();
        const key = {id, type: type.value as TAVCol, name: `${lang.column} ${db.keyValues.length + 1}`};
        db.keyValues.push({key});
        if (db.keyIDs?.length) db.keyIDs.push(id);
        for (const view of db.views) {
            view.table?.columns?.push({id});
            view.gallery?.fields?.push({id});
            view.kanban?.fields?.push({id});
        }
        changed(db);
        render();
        table.querySelector<HTMLInputElement>("thead td:last-child input")?.select();
    }));
    render();
    return {
        flush: async () => {
            if (table.querySelector("input:invalid")) throw new Error(lang.branchInvalidCell);
        },
        destroy: () => {
            host.removeEventListener("focusout", finishEdit);
            host.replaceChildren();
        },
    };
};
