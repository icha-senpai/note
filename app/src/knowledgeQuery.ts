type Scalar = string | number | boolean;
interface Field {
    formula?: string;
    name: string;
    id: string;
    type: string;
}

interface Filter {
    field: string;
    op: string;
    value?: Scalar;
}

interface Query {
    databaseID?: string;
    captureState?: string;
    relation?: string;
    from?: string;
    to?: string;
    search?: string;
    document?: string;
    kind?: string;
    typeID?: string;
    filters?: Filter[];
    matchAny?: boolean;
    order?: string;
    descending?: boolean;
    group?: string;
    measure?: string;
}

export interface Collection {
    localFields?: string[];
    id?: string;
    name: string;
    archived?: boolean;
    query: Query;
}

interface Summary {
    groupError?: boolean;
    key?: Scalar;
    count: number;
    values: number;
    sum: number;
    average: number;
    minimum: number;
    maximum: number;
    errors: number;
}

export interface QueryResult {
    collections: Collection[];
    groups?: Summary[];
    summary?: Summary;
    fields: Field[];
}

export const knowledgeQuery = (aside: HTMLElement, rootID: string, refresh: () => void,
                               save: (collection: Collection) => void, report: (message: string) => void, current: () => string,
                               databases: () => Promise<Array<{nativeID?: string; title: string}>>) => {
    const lang = window.scribli.languages;
    const search = aside.querySelector("input");
    const [scope, field, type] = Array.from(aside.querySelectorAll("select"));
    const local = aside.querySelector<HTMLInputElement>("[data-local] input");
    const endpoints = aside.querySelector<HTMLElement>("[data-endpoints]");
    const captureState = aside.querySelector<HTMLSelectElement>("[data-capture]");
    const database = aside.querySelector<HTMLSelectElement>("[data-database-scope]");
    let databaseLoad = 0;
    const selectDatabase = (id: string) => {
        if (id && !Array.from(database.options).some(option => option.value === id)) database.add(new Option(id, id));
        database.value = id;
    };
    const relation = endpoints.querySelector("select");
    const [from, to] = Array.from(endpoints.querySelectorAll("input"));
    const [source, target] = Array.from(endpoints.querySelectorAll("button"));
    const toggleLocal = () => {
        local.parentElement.hidden = ["all", "notebook", "current", "pinned", "relationship"].includes(scope.value);
        endpoints.hidden = scope.value !== "relationship";
        captureState.hidden = scope.value !== "capture";
        database.hidden = scope.value !== "record";
        const version = ++databaseLoad;
        if (!database.hidden) {
            databases().then(items => {
                if (version !== databaseLoad) return;
                const id = database.value;
                database.replaceChildren(new Option(lang.databaseAll, ""));
                for (const item of items) {
                    if (item.nativeID) database.add(new Option(`${item.title} / ${item.nativeID}`, item.nativeID));
                }
                selectDatabase(id);
            }).catch(error => { if (version === databaseLoad) report(error.message); });
        }
    };
    const host = aside.querySelector<HTMLElement>(".knowledge__query");
    host.innerHTML = `<select class="b3-select fn__block" aria-label="${lang.collectionSaved}"></select>
        <details><summary>${lang.collectionOptions}</summary>
            <div data-filters></div>
            <button class="b3-button b3-button--text" data-op="add">${lang.collectionAddFilter}</button>
            <label><input type="checkbox"> ${lang.collectionAny}</label>
            <select class="b3-select fn__block" aria-label="${lang.collectionOrder}"></select>
            <label><input type="checkbox"> ${lang.collectionDescending}</label>
            <select class="b3-select fn__block" aria-label="${lang.collectionGroup}"></select>
            <select class="b3-select fn__block" aria-label="${lang.collectionMeasure}"></select>
            <fieldset data-overrides><legend>${lang.collectionLocal}</legend></fieldset>
            <button class="b3-button b3-button--outline" data-op="apply">${lang.apply}</button>
            <input class="b3-text-field fn__block" placeholder="${lang.collectionName}" maxlength="100">
            <button class="b3-button b3-button--text" data-op="save">${lang.collectionSave}</button>
            <button class="b3-button b3-button--text" data-op="copy">${lang.duplicate}</button>
            <button class="b3-button b3-button--text" data-op="archive">${lang.branchArchive}</button>
        </details><div class="knowledge__summary"></div>`;
    const [saved, order, group, measure] = Array.from(host.querySelectorAll("select"));
    const [matchAny, descending, name] = Array.from(host.querySelectorAll("input"));
    const filters = host.querySelector("[data-filters]");
    const overrides = host.querySelector<HTMLFieldSetElement>("[data-overrides]");
    const localPicker = document.createElement("select");
    localPicker.className = "b3-select fn__block";
    localPicker.setAttribute("aria-label", lang.collectionLocal);
    localPicker.multiple = true;
    localPicker.style.height = "auto";
    overrides.append(localPicker);
    const localFields = () => Array.from(localPicker.selectedOptions).map(option => option.value);
    const populate = (ids: string[]) => {
        localPicker.replaceChildren();
        for (const field of fields) {
            if (field.type === "relation" || field.formula) continue;
            localPicker.add(new Option(field.name, field.id, false, ids.includes(field.id)));
        }
        localPicker.size = Math.min(5, Math.max(2, localPicker.options.length));
        overrides.hidden = !localPicker.options.length;
    };
    const summary = host.querySelector(".knowledge__summary");
    const op = (id: string) => host.querySelector<HTMLButtonElement>(`[data-op="${id}"]`);
    let fields: Field[] = [];
    let collections: Collection[] = [];
    let drill: Filter;
    let pinnedDoc = rootID;
    let pending = "";
    const labels: Record<string, string> = {
        eq: "=", ne: "!=", lt: "<", lte: "<=", gt: ">", gte: ">=", contains: lang.collectionContains,
        missing: lang.collectionMissing, present: lang.collectionPresent, error: lang.collectionError,
        incoming: lang.collectionIncoming, outgoing: lang.collectionOutgoing,
    };
    const options = (select: HTMLSelectElement, items: Field[]) => {
        const previous = select.value;
        select.replaceChildren(new Option(select.getAttribute("aria-label"), ""), ...items.map(item => new Option(item.name, item.id)));
        if (items.some(item => item.id === previous)) select.value = previous;
    };
    const checks = new Map<Element, () => Filter>();
    const addFilter = (initial?: Filter) => {
        const row = document.createElement("div");
        row.className = "knowledge__condition";
        const property = document.createElement("select");
        property.className = "b3-select";
        property.setAttribute("aria-label", lang.collectionProperty);
        options(property, fields);
        property.value = initial?.field || field.value || fields[0]?.id || "";
        const operator = document.createElement("select");
        operator.className = "b3-select";
        operator.setAttribute("aria-label", lang.collectionOperator);
        const value = document.createElement("input");
        value.className = "b3-text-field";
        value.setAttribute("aria-label", lang.collectionValue);
        const configure = () => {
            const kind = fields.find(item => item.id === property.value)?.type;
            const ops = kind === "relation" ? ["incoming", "outgoing"] : ["eq", "ne"];
            if (kind === "text") ops.push("contains");
            if (kind !== "relation" && kind !== "boolean") ops.push("gt", "gte", "lt", "lte");
            ops.push("present", "missing", "error");
            operator.replaceChildren(...ops.map(key => new Option(labels[key], key)));
            value.type = kind === "boolean" ? "checkbox" : kind === "relation" ? "text" : kind || "text";
            value.step = "any";
            value.placeholder = kind === "relation" ? lang.collectionEndpoint : lang.collectionValue;
            value.hidden = false;
        };
        configure();
        property.onchange = configure;
        const toggle = () => { value.hidden = ["missing", "present", "error"].includes(operator.value); };
        operator.onchange = toggle;
        if (initial) {
            operator.value = initial.op;
            value.value = String(initial.value ?? "");
            value.checked = initial.value === true;
            toggle();
        }
        const remove = document.createElement("button");
        remove.className = "b3-button b3-button--text";
        remove.textContent = lang.remove;
        remove.onclick = () => {
            checks.delete(row);
            row.remove();
        };
        row.append(property, operator, value, remove);
        filters.append(row);
        checks.set(row, () => {
            if (!property.value) throw new Error(lang.collectionProperty);
            const condition: Filter = {field: property.value, op: operator.value};
            if (!value.hidden && !(["incoming", "outgoing"].includes(operator.value) && !value.value)) {
                condition.value = value.type === "checkbox" ? value.checked : value.type === "number" ? value.valueAsNumber : value.value;
                if (Number.isNaN(condition.value) || !value.checkValidity()) throw new Error(lang.branchInvalidCell);
            }
            return condition;
        });
    };
    const query = (): Query => {
        const conditions = Array.from(checks.values()).map(read => read());
        if (field.value) conditions.unshift({field: field.value, op: "present"});
        return {document: scope.value === "current" ? rootID : scope.value === "pinned" || local.checked && !local.parentElement.hidden ? pinnedDoc : "",
            ...endpoints.hidden ? {} : {relation: relation.value, from: from.value.trim(), to: to.value.trim()},
            captureState: captureState.hidden ? undefined : captureState.value,
            databaseID: database.hidden ? undefined : database.value || undefined,
            kind: ["current", "pinned", "all"].includes(scope.value) ? "" : scope.value, typeID: type.value,
            search: search.value, filters: conditions, matchAny: matchAny.checked, order: order.value,
            descending: descending.checked, group: group.value, measure: measure.value};
    };
    const selected = () => collections.find(item => item.id === saved.value);
    const syncActions = () => {
        op("archive").hidden = op("copy").hidden = !selected();
        op("archive").textContent = selected()?.archived ? lang.restore : lang.branchArchive;
    };
    const apply = () => {
        drill = undefined;
        refresh();
    };
    const load = () => {
        const item = selected();
        const q = item?.query || {};
        populate(item?.localFields || []);
        name.value = item?.name || "";
        search.value = q.search || "";
        pinnedDoc = q.document || rootID;
        scope.querySelector("option[value=pinned]")?.remove();
        if (q.document && pinnedDoc !== rootID && !q.kind) scope.add(new Option(`${lang.agentCatDoc} ${pinnedDoc}`, "pinned"));
        scope.value = q.kind || (q.document ? pinnedDoc === rootID ? "current" : "pinned" : "all");
        local.checked = !!(q.document && q.kind);
        local.parentElement.lastChild.textContent = ` ${pinnedDoc === rootID ? lang.knowledgeThisDoc : pinnedDoc}`;
        toggleLocal();
        selectDatabase(q.databaseID || "");
        relation.value = q.relation || "";
        captureState.value = q.captureState || "";
        from.value = q.from || "";
        to.value = q.to || "";
        type.value = q.typeID || "";
        field.value = "";
        order.value = q.order || "";
        descending.checked = !!q.descending;
        group.value = q.group || "";
        measure.value = q.measure || "";
        matchAny.checked = !!q.matchAny;
        filters.replaceChildren();
        checks.clear();
        q.filters?.forEach(addFilter);
        syncActions();
        drill = undefined;
    };
    saved.onchange = () => {
        load();
        apply();
    };
    scope.onchange = () => {
        toggleLocal();
        apply();
    };
    local.onchange = apply;
    database.onchange = apply;
    relation.onchange = apply;
    captureState.onchange = apply;
    from.onkeydown = to.onkeydown = event => { if (event.key === "Enter") apply(); };
    source.onclick = () => { from.value = current(); apply(); };
    target.onclick = () => { to.value = current(); apply(); };
    const persist = (copy: boolean) => {
        try {
            if (!name.value.trim()) throw new Error(lang.collectionName);
            const next = query();
            pending = name.value.trim();
            drill = undefined;
            save({id: copy ? undefined : saved.value, name: pending, query: next, localFields: localFields(), archived: !copy && selected()?.archived});
        } catch (error) {
            report(error.message);
        }
    };
    op("save").onclick = () => persist(false);
    op("copy").onclick = () => persist(true);
    op("archive").onclick = () => save({...selected(), archived: !selected().archived});
    op("add").onclick = () => addFilter();
    op("apply").onclick = apply;
    const format = (data: Summary) => {
        const labels = [`${lang.collectionCount}: ${data.count}`];
        if (measure.value) {
            labels.push(`${lang.collectionValues}: ${data.values}`, `${lang.collectionError}: ${data.errors}`);
            if (data.values) labels.push(`${lang.collectionSum}: ${data.sum}`, `${lang.collectionMean}: ${data.average}`,
                `${lang.collectionRange}: ${data.minimum} - ${data.maximum}`);
        }
        return labels.join(" · ");
    };
    return {
        apply,
        clearDrill: () => { drill = undefined; },
        selected,
        params: () => ({query: {...query(), localCollectionID: selected()?.localFields?.length ? saved.value : undefined}, drill}),
        configure: (data: QueryResult, past: boolean) => {
            for (const action of ["save", "copy", "archive"]) op(action).disabled = past;
            fields = data.fields;
            collections = data.collections;
            const scalar = fields.filter(f => f.type !== "relation");
            options(relation, [{id: "native", name: lang.databaseLinks, type: "relation"}, ...fields.filter(f => f.type === "relation")]);
            options(order, scalar);
            options(group, scalar);
            options(measure, scalar.filter(f => f.type === "number"));
            for (const row of checks.keys()) options(row.querySelector("select"), fields);
            const id = collections.find(c => c.name === pending)?.id || saved.value;
            pending = "";
            saved.replaceChildren(new Option(lang.collectionSaved, ""), ...collections.map(c =>
                new Option(c.archived ? `${lang.branchArchive}: ${c.name}` : c.name, c.id)));
            saved.value = collections.some(c => c.id === id) ? id : "";
            overrides.disabled = past;
            populate(selected()?.localFields || []);
            op("add").disabled = !fields.length;
            syncActions();
        },
        openCollection: (id: string) => {
            saved.value = id;
            load();
        },
        display: (data: QueryResult) => {
            summary.replaceChildren();
            if (!data.summary) return;
            summary.append(format(data.summary));
            if (drill) {
                const clear = document.createElement("button");
                clear.className = "b3-button b3-button--text";
                clear.textContent = lang.collectionAllGroups;
                clear.onclick = apply;
                summary.append(clear);
            }
            for (const bucket of data.groups || []) {
                const entry = document.createElement("button");
                entry.className = "b3-button b3-button--text";
                entry.textContent = `${bucket.groupError ? lang.collectionError : bucket.key ?? lang.knowledgeUnset} · ${format(bucket)}`;
                entry.onclick = () => {
                    drill = bucket.key == null ? {field: group.value, op: bucket.groupError ? "error" : "missing"} : {field: group.value, op: "eq", value: bucket.key};
                    refresh();
                };
                summary.append(entry);
            }
        },
    };
};
