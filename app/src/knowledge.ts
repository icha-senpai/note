import {type CalculationStep, showCalculation} from "./calculation";
import {Dialog} from "./dialog";
import {confirmDialog} from "./dialog/confirmDialog";
import {automationPanel, type AutomationResult} from "./knowledgeAutomation";
import {knowledgeQuery, type Collection} from "./knowledgeQuery";
import {fetchSyncPost} from "./util/fetch";
import {isBrowser} from "./util/functions";

interface Field {
    formula?: string;
    id: string;
    name: string;
    type: string;
    inherit: boolean;
}

interface KnowledgeLink {
    id: string;
    field: string;
    from: string;
    to: string;
}

interface KnowledgeObject {
    capture?: {text: string; origin?: string; filedUnder?: string};
    relationship?: KnowledgeLink;
    nativeID?: string;
    parent?: string;
    boundBlock?: string;
    unavailable?: boolean;
    anchors?: Array<{document: string; block: string}>;
    errors?: Record<string, string>;
    typeID?: string;
    role?: string;
    layout?: string;
    fieldOrder?: string[];
    id: string;
    title: string;
    kind: string;
    origins: Record<string, string>;
    properties: Record<string, string | number | boolean>;
    links: KnowledgeLink[];
}

interface Schema {
    id?: string;
    name: string;
    parent?: string;
    role?: string;
    layout?: string;
    fields?: Array<{field: string; default?: string | number | boolean}>;
}

interface PropertyState {
    value: string | boolean | number | null;
    origin?: string;
    error?: string;
}

interface Result extends AutomationResult {
    connector?: {notebook: string; document?: string; fullMCP?: boolean; expires: string};
    connectorToken?: string;
    impact?: {object: string; target?: string; field?: string; operation: string; rules?: string[];
        previousType?: string; typeID?: string; collectionID?: string;
        values: Array<{field: string; before: PropertyState; after: PropertyState}>};
    nextPage?: number;
    calculation?: CalculationStep[];
    provenance?: Array<{revision: string; time: string; action: string; source: string; before: PropertyState; after: PropertyState;
        link?: KnowledgeLink; runs?: Array<{id: string; rule: string; trigger: string; undoOf?: string}>}>;
    client: string;
    access: {http: string; mcp: string};
    previewID?: string;
    schemas: Schema[];
    fields: Field[];
    objects: KnowledgeObject[];
    revision: string;
    total: number;
    history?: Array<{revision: string; action: string; time: string; source: string; field: Field; value?: unknown; target?: string; schema?: Schema; typeID?: string; collection?: Collection; collectionID?: string}>;
}

export const openKnowledge = (notebook: string, rootID: string, initialObject = rootID, initialCollection = "") => {
    const lang = window.scribli.languages;
    const kinds: Record<string, string> = {notebook: lang.agentCatNotebook, document: lang.agentCatDoc, block: lang.agentCatBlock,
        asset: lang.assets, canvas: lang.canvas, database: lang.database, record: lang.knowledgeRecords, card: lang.knowledgeCards,
        relationship: lang.knowledgeRelationships, capture: lang.captureInbox};
    const types: Record<string, string> = {text: lang.text, number: lang.number, date: lang.date, boolean: lang.checkbox, relation: lang.relation};
    let closed = false;
    let current = rootID;
    let page = 1;
    let revision = "";
    let at = "";
    const close = (event: CustomEvent<string>) => {
        if (event.detail === notebook && !closed) dialog.destroy();
    };
    const dialog = new Dialog({
        title: lang.knowledge,
        width: "min(1100px, 96vw)",
        height: "min(780px, 88vh)",
        content: `<div class="knowledge">
            <aside>
                <div class="block__icons"><button class="b3-button b3-button--text" data-op="notebook">${kinds.notebook}</button>
                <button class="b3-button b3-button--text" data-op="document">${kinds.document}</button></div>
                <input class="b3-text-field fn__block" placeholder="${lang.knowledgeFind}">
                <select class="b3-select fn__block" aria-label="${lang.knowledgeScope}">
                    <option value="current">${lang.knowledgeCurrent}</option>
                    <option value="document">${lang.knowledgeDocuments}</option>
                    <option value="block">${lang.agentCatBlock}</option>
                    <option value="notebook">${lang.agentCatNotebook}</option>
                    <option value="all">${lang.knowledgeAll}</option>
                    <option value="asset">${lang.assets}</option>
                    <option value="canvas">${lang.canvas}</option>
                    <option value="database">${lang.database}</option>
                    <option value="record">${lang.knowledgeRecords}</option>
                    <option value="card">${lang.knowledgeCards}</option>
                    <option value="relationship">${lang.knowledgeRelationships}</option>
                    <option value="capture">${lang.captureInbox}</option>
                </select>
                <label data-local hidden><input type="checkbox"> ${lang.knowledgeThisDoc}</label>
                <select class="b3-select fn__block" aria-label="${lang.field}"></select>
                <select class="b3-select fn__block" aria-label="${lang.knowledgeTypeFilter}"></select>
                <select class="b3-select fn__block" data-database-scope aria-label="${lang.databaseRecordScope}" hidden>
                    <option value="">${lang.databaseAll}</option>
                </select>
                <select data-capture class="b3-select fn__block" aria-label="${lang.captureView}" hidden>
                    <option value="">${lang.captureAll}</option>
                    <option value="inbox">${lang.inbox}</option>
                    <option value="filed">${lang.captureFiled}</option>
                    <option value="archived">${lang.captureArchived}</option>
                </select>
                <div data-endpoints hidden>
                    <select class="b3-select fn__block" aria-label="${lang.knowledgeRelationKind}"></select>
                    <input class="b3-text-field fn__block" placeholder="${lang.knowledgeFrom}">
                    <button class="b3-button b3-button--text">${lang.knowledgeUseSource}</button>
                    <input class="b3-text-field fn__block" placeholder="${lang.knowledgeTo}">
                    <button class="b3-button b3-button--text">${lang.knowledgeUseTarget}</button>
                </div>
                <div class="knowledge__query"></div>
                <div class="knowledge__list"></div>
                <div class="block__icons">
                    <button class="b3-button b3-button--text" data-op="previous">${lang.previous}</button>
                    <span class="fn__flex-1"></span>
                    <button class="b3-button b3-button--text" data-op="next">${lang.next}</button>
                </div>
            </aside>
            <main>
                <div class="knowledge__past" hidden>${lang.knowledgeHistorical}</div>
                <div role="status" class="ft__error"></div>
                <div class="block__icons"><strong class="fn__flex-1"></strong>
                    <button class="b3-button b3-button--text" data-op="refresh">${lang.refresh}</button>
                    <button class="b3-button b3-button--text" data-op="history">${lang.history}</button>
                </div>
                <section class="knowledge__anchors"></section>
                <label><input type="checkbox" data-review> ${lang.knowledgeReview}</label>
                <section class="knowledge__impact" hidden></section>
                <section class="knowledge__types"></section>
                <section data-local-values hidden></section>
                <div class="knowledge__fields"></div>
                <form>
                    <input class="b3-text-field" placeholder="${lang.knowledgeName}" required maxlength="100">
                    <select class="b3-select" aria-label="${lang.branchFieldType}"></select>
                    <label><input type="checkbox"> ${lang.knowledgeInherit}</label>
                    <label><input type="checkbox"> ${lang.knowledgeFormula}</label>
                    <div class="knowledge__formula" hidden>
                        <select class="b3-select" aria-label="${lang.knowledgeInsert}"></select>
                        <textarea class="b3-text-field fn__block" aria-label="${lang.knowledgeExpression}" rows="3" maxlength="2048"></textarea>
                        <small>${lang.knowledgeFunctions}</small>
                        <div role="status" aria-live="polite"></div>
                    </div>
                    <button class="b3-button">${lang.knowledgeDefine}</button>
                    <button type="button" class="b3-button b3-button--text">${lang.cancel}</button>
                </form>
                <div class="knowledge__links"></div>
                <details class="knowledge__automation"></details>
                <details class="knowledge__access" hidden>
                    <summary>${lang.knowledgeAccess}</summary>
                    <div class="block__icons">
                        <label>HTTP <select class="b3-select"></select></label>
                        <label>MCP <select class="b3-select"></select></label>
                        <button class="b3-button b3-button--outline">${lang.knowledgeSaveAccess}</button>
                    </div>
                </details>
                <details data-connector hidden>
                    <summary>${lang.connectorTitle}</summary>
                    <div data-connected-notebook></div>
                    <p>${lang.connectorScope}</p>
                    <code></code>
                    <p aria-live="polite"></p>
                    <div class="block__icons" style="flex-wrap:wrap;gap:4px">
                        <button class="b3-button" data-op="grantFull">${lang.connectorGrantFull}</button>
                        <button class="b3-button b3-button--outline" data-op="grantDocument" hidden>${lang.connectorGrantDocument}</button>
                        <button class="b3-button b3-button--outline" data-op="grant">${lang.connectorGrant}</button>
                        <button class="b3-button b3-button--text" data-op="copyToken" hidden>${lang.connectorCopy}</button>
                        <button class="b3-button b3-button--text" data-op="revoke" hidden>${lang.connectorRevoke}</button>
                    </div>
                </details>
                <div class="knowledge__history"></div>
            </main>
        </div>`,
        destroyCallback: () => {
            closed = true;
            window.clearTimeout(expiryTimer);
            window.removeEventListener("scribli:closeNotebook", close);
        },
    });
    window.addEventListener("scribli:closeNotebook", close);
    const root = dialog.element.querySelector<HTMLElement>(".knowledge");
    const status = root.querySelector("[role=status]");
    const search = root.querySelector<HTMLInputElement>("aside input");
    const [, filter, typeFilter] = Array.from(root.querySelectorAll<HTMLSelectElement>("aside select"));
    const form = root.querySelector("form");
    const [name, inherit, computed] = Array.from(form.querySelectorAll("input"));
    const expression = form.querySelector("textarea");
    const formulaBox = form.querySelector<HTMLElement>(".knowledge__formula");
    const previewValue = formulaBox.querySelector("[role=status]");
    const insert = formulaBox.querySelector("select");
    let previewSeq = 0;
    let timer: number;
    const definition = () => ({id: name.dataset.field, name: name.value, type: type.value, inherit: inherit.checked,
        formula: computed.checked ? expression.value : undefined});
    const previewFormula = () => {
        const seq = ++previewSeq;
        clearTimeout(timer);
        previewValue.textContent = "";
        if (!computed.checked || !expression.value.trim() || !name.value.trim()) return;
        timer = window.setTimeout(async () => {
            if (closed) return;
            try {
                const result = await request("preview_formula", {field: definition()});
                if (closed || previewSeq !== seq) return;
                const object = result.objects[0];
                previewValue.textContent = object.errors?.[result.previewID] ?? String(object.properties[result.previewID] ?? lang.knowledgeUnset);
            } catch (error) {
                if (!closed && previewSeq === seq) previewValue.textContent = error.message;
            }
        }, 250);
    };
    expression.oninput = name.oninput = previewFormula;
    insert.onchange = () => {
        if (!insert.value) return;
        expression.setRangeText(insert.value, expression.selectionStart, expression.selectionEnd, "end");
        insert.selectedIndex = 0;
        expression.focus();
        previewFormula();
    };
    const type = form.querySelector("select");
    const history = root.querySelector(".knowledge__history");
    const review = root.querySelector<HTMLInputElement>("[data-review]");
    const impact = root.querySelector<HTMLElement>(".knowledge__impact");
    let displayed: Result;
    const dismiss = () => {
        impact.hidden = true;
        impact.replaceChildren();
    };
    root.addEventListener("input", dismiss);
    const list = root.querySelector(".knowledge__list");
    const op = (key: string) => root.querySelector<HTMLButtonElement>(`[data-op="${key}"]`);
    const button = (label: string, click: () => void) => {
        const el = document.createElement("button");
        el.className = "b3-button b3-button--text";
        el.textContent = label;
        el.onclick = click;
        return el;
    };
    const request = async (action: string, args: object = {}): Promise<Result> => {
        const response = await fetchSyncPost(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop", {action, notebook, object: current, revision, ...args});
        if (response.code || !response.data) throw new Error(response.msg || lang.branchUnavailable);
        return response.data;
    };
    const run = async (work: () => Promise<void>) => {
        if (closed || root.inert) return;
        root.inert = true;
        status.textContent = "";
        try {
            await work();
        } catch (error) {
            status.textContent = error.message;
        } finally {
            root.inert = false;
        }
    };
    const localValues = root.querySelector<HTMLElement>("[data-local-values]");
    const connector = root.querySelector<HTMLDetailsElement>("[data-connector]");
    const notebookLabel = connector.querySelector<HTMLElement>("[data-connected-notebook]");
    notebookLabel.textContent = `${window.scribli.notebooks.find(box => box.id === notebook)?.name || lang.agentCatNotebook} / ${notebook}`;
    connector.querySelector("code").textContent = `${location.protocol}//127.0.0.1:${location.port}/mcp/openai`;
    const grantStatus = connector.querySelector("p[aria-live]");
    let expiryTimer = 0;
    const clearGrant = () => {
        window.clearTimeout(expiryTimer);
        op("copyToken").onclick = null;
        op("copyToken").hidden = op("revoke").hidden = true;
        grantStatus.textContent = lang.connectorOff;
    };
    const connection = (action: string, args: object = {}) => run(async () => {
        const data = await request(action, args);
        clearGrant();
        if (closed || !data.connector) return;
        const expiry = new Date(data.connector.expires);
        expiryTimer = window.setTimeout(clearGrant, Math.max(0, expiry.getTime() - Date.now()));
        const scope = data.connector.fullMCP ? lang.connectorFull :
            data.connector.document ? `${lang.connectorDocumentOnly}: ${data.connector.document}` : lang.connectorNotebook;
        const active = `${scope} / ${lang.connectorUntil} ${expiry.toLocaleString()}`;
        grantStatus.textContent = active;
        op("revoke").hidden = false;
        if (data.connectorToken) {
            op("copyToken").hidden = false;
            op("copyToken").onclick = () => run(async () => {
                await navigator.clipboard.writeText(data.connectorToken);
                grantStatus.textContent = `${active} / ${lang.connectorCopied}`;
            });
        }
    });
    connector.ontoggle = () => {
        if (connector.open) void connection("openai_status");
        else clearGrant();
    };
    op("grant").onclick = () => confirmDialog(lang.connectorTitle, `${notebookLabel.innerHTML}<br>${lang.connectorConsent}`, () => {
        if (!connector.hidden && connector.open) void connection("openai_grant");
    });
    op("grantFull").onclick = () => confirmDialog(lang.connectorFull, lang.connectorFullConsent, () => {
        if (!closed && !connector.hidden && connector.open && !op("grantFull").disabled) void connection("openai_grant_full");
    });
    op("revoke").onclick = () => connection("openai_revoke");
    const describe = (state: PropertyState) => {
        const value = state.error || (state.value === null ? lang.collectionMissing : JSON.stringify(state.value));
        return state.origin ? `${value} (${state.origin})` : value;
    };
    const trace = (field: Field, collectionID = "") => {
        const show = (number: number, snapshot: string) => run(async () => {
            const data = await request("provenance", {field: {id: field.id}, collectionID, at: snapshot, page: number, pageSize: 20});
            if (closed) return;
            const heading = document.createElement("h3");
            heading.tabIndex = -1;
            heading.textContent = `${lang.knowledgeTrace}: ${field.name} (${data.total})`;
            history.replaceChildren(heading);
            const explain = (revision: string, label = lang.knowledgeExplain) => {
                const output = document.createElement("div");
                const toggle = button(label, () => run(async () => {
                    if (output.childElementCount) {
                        output.replaceChildren();
                        toggle.setAttribute("aria-expanded", "false");
                        window.requestAnimationFrame(() => toggle.focus());
                        return;
                    }
                    const result = await request("provenance", {field: {id: field.id}, collectionID, at: revision, explain: true});
                    if (closed || !output.isConnected) return;
                    showCalculation(output, result.calculation, result.revision);
                    toggle.setAttribute("aria-expanded", "true");
                }));
                toggle.setAttribute("aria-expanded", "false");
                history.append(toggle, output);
            };
            if (field.formula && number === 1 && data.provenance?.[0]?.revision !== data.revision) {
                explain(data.revision, lang.knowledgeExplainSelected);
            }
            for (const change of data.provenance || []) {
                const parts = [new Date(change.time).toLocaleString(), change.source, change.action,
                    `${describe(change.before)} → ${describe(change.after)}`];
                if (change.link) parts.push(`${change.link.from} → ${change.link.to}`);
                for (const item of change.runs || []) parts.push(`${item.trigger}: ${item.rule} / ${item.id}`);
                history.append(button(parts.join(" · "), () => inspectRevision(change.revision, collectionID)));
                if (field.formula) explain(change.revision);
            }
            if (number > 1) history.append(button(lang.previous, () => show(number - 1, data.revision)));
            if (data.nextPage) history.append(button(lang.next, () => show(data.nextPage, data.revision)));
            if (!data.total) history.append(lang.emptyContent);
            window.requestAnimationFrame(() => heading.focus());
        });
        const control = button(lang.knowledgeTrace, () => show(1, at));
        const context = document.createElement("span");
        context.className = "knowledge__trace-context";
        context.textContent = `: ${field.name}${collectionID ? ` / ${lang.collectionLocal}` : ""}`;
        control.append(context);
        return control;
    };
    const showOverrides = async (data: Result) => {
        const collection = queries.selected();
        localValues.hidden = true;
        localValues.replaceChildren();
        if (!collection?.localFields?.length) return;
        const visible = data.objects.find(item => item.id === current);
        const obj = visible || (await request("get", {collectionID: collection.id, at})).objects[0];
        if (closed) return;
        const writable = !at && !window.scribli.config.readonly && !collection.archived &&
            (data.client === "local-ui" || ["manage", "edit"].includes(data.access.http));
        const title = document.createElement("strong");
        title.textContent = `${lang.collectionLocal}: ${collection.name}`;
        localValues.append(title);
        for (const id of collection.localFields) {
            const field = data.fields.find(f => f.id === id);
            if (!field) continue;
            const overridden = obj.origins[id] === `collection:${collection.id}`;
            const row = document.createElement("div");
            row.className = "knowledge__row";
            const label = document.createElement("label");
            label.textContent = field.name;
            const origin = document.createElement("small");
            origin.textContent = overridden ? collection.name : lang.collectionLocalFrom;
            label.append(origin);
            const input = document.createElement("input");
            input.setAttribute("aria-label", `${lang.collectionLocal}: ${field.name}`);
            input.disabled = !writable || !visible;
            if (field.type === "boolean") {
                input.type = "checkbox";
                input.checked = obj.properties[id] === true;
                input.indeterminate = obj.properties[id] === undefined;
                input.className = "b3-switch";
            } else {
                input.type = field.type;
                input.className = "b3-text-field";
                input.required = field.type !== "text";
                if (field.type === "number") input.step = "any";
                input.value = String(obj.properties[id] ?? "");
            }
            row.append(label, input);
            const args = {collectionID: collection.id, field: {id}, object: obj.id};
            if (!input.disabled) row.append(button(lang.collectionLocalSave, () => {
                if (!input.reportValidity()) return;
                const value = field.type === "boolean" ? input.checked : field.type === "number" ? input.valueAsNumber : input.value;
                void mutate("set_local", {...args, value}, true);
            }));
            if (writable && overridden) row.append(button(lang.collectionLocalReset, () => mutate("clear_local", args, true)));
            row.append(trace(field, collection.id));
            localValues.append(row);
        }
        const source = document.createElement("strong");
        source.textContent = lang.collectionSource;
        localValues.append(source);
        localValues.hidden = false;
    };
    const browse = async () => {
        const data = await request("query", {...queries.params(), page, at});
        if (closed) return;
        queries.display(data);
        list.replaceChildren(...data.objects.map(item => {
            const entry = button(`${item.title} · ${item.id.slice(-7)}${item.unavailable ? ` (${lang.branchUnavailable})` : ""}`, () => select(item.id));
            entry.title = item.id;
            entry.dataset.object = item.id;
            entry.setAttribute("aria-current", String(current === item.id));
            return entry;
        }));
        op("previous").disabled = page <= 1;
        op("next").disabled = page * 100 >= data.total;
        await showOverrides(data);
    };
    const typePanel = root.querySelector<HTMLElement>(".knowledge__types");
    const choices = (result: Result, label: string, selected = "", exclude = "") => {
        const select = document.createElement("select");
        select.className = "b3-select";
        select.setAttribute("aria-label", label);
        select.add(new Option(lang.knowledgeNoType, ""));
        for (const schema of result.schemas) {
            if (schema.id !== exclude) select.add(new Option(schema.name, schema.id));
        }
        select.value = selected;
        return select;
    };
    const editType = (result: Result, schema?: Schema) => {
        const input = (label: string, value = "") => {
            const el = document.createElement("input");
            el.className = "b3-text-field";
            el.placeholder = label;
            el.setAttribute("aria-label", label);
            el.value = value;
            return el;
        };
        const title = input(lang.knowledgeTypeName, schema?.name);
        const role = input(lang.knowledgeRole, schema?.role);
        const parent = choices(result, lang.knowledgeParent, schema?.parent, schema?.id);
        parent.options[0].text = lang.knowledgeParent;
        const layout = document.createElement("select");
        layout.className = "b3-select";
        layout.setAttribute("aria-label", lang.knowledgeLayout);
        layout.add(new Option(lang.knowledgeLayout, ""));
        layout.add(new Option(lang.list, "list"));
        layout.add(new Option(lang.knowledgeGrid, "grid"));
        layout.value = schema?.layout || "";
        const controls = document.createElement("div");
        controls.className = "block__icons";
        controls.append(title, role, parent, layout);
        const rows = document.createElement("div");
        const slots = new Map((schema?.fields || []).map(slot => [slot.field, slot]));
        const values = new Map<Element, () => Schema["fields"][number]>();
        const order = new Set([...slots.keys(), ...result.fields.map(field => field.id)]);
        for (const id of order) {
            const field = result.fields.find(item => item.id === id);
            const slot = slots.get(id);
            const row = document.createElement("div");
            row.className = "knowledge__row";
            const include = document.createElement("input");
            include.type = "checkbox";
            include.checked = !!slot;
            const label = document.createElement("label");
            label.append(include, ` ${field.name}`);
            const enable = document.createElement("input");
            enable.type = "checkbox";
            enable.checked = slot?.default !== undefined;
            const defaultLabel = document.createElement("label");
            defaultLabel.append(enable, ` ${lang.knowledgeDefault}`);
            const entry = input(`${field.name} ${lang.knowledgeDefault}`);
            entry.type = field.type === "boolean" ? "checkbox" : field.type;
            entry.step = "any";
            entry.checked = slot?.default === true;
            entry.value = String(slot?.default ?? "");
            entry.disabled = !enable.checked;
            enable.onchange = () => {
                entry.disabled = !enable.checked;
                if (enable.checked) include.checked = true;
            };
            include.onchange = () => {
                if (!include.checked) {
                    enable.checked = false;
                    entry.disabled = true;
                }
            };
            row.append(label);
            if (field.type !== "relation" && !field.formula) row.append(defaultLabel, entry);
            row.append(button(lang.up, () => row.previousElementSibling?.before(row)),
                button(lang.down, () => row.nextElementSibling?.after(row)));
            values.set(row, () => {
                if (!include.checked) return undefined;
                if (!enable.checked) return {field: id};
                const value = field.type === "boolean" ? entry.checked : field.type === "number" ? entry.valueAsNumber : entry.value;
                if (Number.isNaN(value) || !entry.checkValidity()) throw new Error(lang.branchInvalidCell);
                return {field: id, default: value};
            });
            rows.append(row);
        }
        typePanel.replaceChildren(controls, rows, button(lang.knowledgeSaveType, () => {
            try {
                const fields = Array.from(rows.children).map(row => values.get(row)()).filter(Boolean);
                mutate("schema", {schema: {id: schema?.id, name: title.value, role: role.value, layout: layout.value, parent: parent.value, fields}});
            } catch (error) {
                status.textContent = error.message;
            }
        }), button(lang.cancel, () => render(result)));
        title.focus();
    };
    const render = (result: Result, past = false, preview = false) => {
        dismiss();
        displayed = result;
        const obj = result.objects[0];
        const desktop = result.client === "local-ui";
        const manage = !past && !window.scribli.config.readonly && (desktop || result.access.http === "manage");
        const editable = manage || (!past && !window.scribli.config.readonly && result.access.http === "edit");
        review.parentElement.hidden = !editable;
        const permissions = root.querySelector<HTMLElement>(".knowledge__access");
        connector.hidden = !desktop || past;
        const grantDocument = op("grantDocument");
        grantDocument.hidden = obj.kind !== "document";
        grantDocument.disabled = !manage || result.access.mcp === "off";
        grantDocument.onclick = () => {
            const label = document.createElement("strong");
            label.textContent = `${obj.title} / ${obj.id}`;
            confirmDialog(lang.connectorTitle, `${label.innerHTML}<br>${lang.connectorDocumentConsent}`, () => {
                if (current === obj.id && !grantDocument.disabled && !connector.hidden && connector.open) {
                    void connection("openai_grant_document", {document: obj.id});
                }
            });
        };
        op("grant").disabled = !manage || result.access.mcp === "off";
        op("grantFull").disabled = !manage || result.access.mcp !== "manage";
        if (connector.hidden || result.access.mcp === "off") clearGrant();
        else if (connector.open && op("grantFull").disabled) void connection("openai_status");
        permissions.hidden = !desktop || !manage;
        if (!permissions.hidden) {
            const [http, mcp] = Array.from(permissions.querySelectorAll("select"));
            for (const select of [http, mcp]) {
                select.replaceChildren(new Option(lang.knowledgeOff, "off"), new Option(lang.knowledgeRead, "read"),
                    new Option(lang.knowledgeEdit, "edit"), new Option(lang.knowledgeManage, "manage"));
            }
            http.value = result.access.http;
            mcp.value = result.access.mcp;
            permissions.querySelector("button").onclick = () => mutate("access", {access: {http: http.value, mcp: mcp.value}});
        }
        queries.configure(result, !manage);
        const automation = root.querySelector<HTMLElement>(".knowledge__automation");
        automation.hidden = !manage;
        if (manage) automationPanel(automation, result, request, mutate, run);
        root.querySelector<HTMLElement>(".knowledge__past").hidden = !at;
        current = obj.id;
        if (!past) revision = result.revision;
        root.querySelector("strong").textContent = `${kinds[obj.kind]} / ${obj.title} · ${obj.id}`;
        const anchors = root.querySelector(".knowledge__anchors");
        anchors.replaceChildren();
        if (obj.capture) {
            const note = document.createElement("pre");
            note.textContent = obj.capture.text;
            anchors.append(note);
            if (obj.capture.origin) anchors.append(button(`${lang.captureSource}: ${obj.capture.origin}`, () => select(obj.capture.origin)));
            if (obj.capture.filedUnder) anchors.append(button(`${lang.captureDocument}: ${obj.capture.filedUnder}`, () => select(obj.capture.filedUnder)));
        }
        if (obj.relationship) {
            const {from, to} = obj.relationship;
            anchors.append(button(`${lang.knowledgeFrom}: ${from}`, () => select(from)),
                button(`${lang.knowledgeTo}: ${to}`, () => select(to)));
        }
        if (obj.unavailable) anchors.append(lang.branchUnavailable);
        if (obj.parent) anchors.append(button(`${lang.knowledgeParentObject}: ${obj.parent}`, () => select(obj.parent)));
        if (obj.boundBlock) anchors.append(button(`${lang.knowledgeBound}: ${obj.boundBlock}`, () => select(obj.boundBlock)));
        for (const anchor of obj.anchors || []) {
            anchors.append(button(`${lang.knowledgeSource}: ${anchor.block}`, () => select(anchor.block)),
                button(`${lang.knowledgeOpen}: ${anchor.document}`, () => {
                    dialog.destroy();
                    window.openFileByURL(`scribli://blocks/${anchor.block}?focus=1`);
                }));
        }
        const fields = root.querySelector(".knowledge__fields");
        const links = root.querySelector(".knowledge__links");
        fields.replaceChildren();
        links.replaceChildren();
        form.hidden = !manage;
        const existingFilter = typeFilter.value;
        typeFilter.replaceChildren(new Option(lang.knowledgeAllTypes, ""), ...result.schemas.map(t => new Option(t.name, t.id)));
        if (result.schemas.some(t => t.id === existingFilter)) typeFilter.value = existingFilter;
        const picker = choices(result, lang.knowledgeType, obj.typeID);
        picker.disabled = !editable;
        const details = document.createElement("span");
        details.textContent = obj.role || "";
        typePanel.replaceChildren(picker, details);
        if (preview) {
            typePanel.append(button(lang.apply, () => mutate("assign", {typeID: obj.typeID || ""})), button(lang.cancel, () => select(current)));
        } else if (editable) {
            typePanel.append(button(lang.knowledgePreview, () => run(async () => {
                const data = await request("preview_type", {typeID: picker.value});
                if (data.revision !== revision) throw new Error(lang.knowledgeStale);
                render(data, true, true);
            })));
            const edit = button(lang.knowledgeEditType, () => editType(result, result.schemas.find(t => t.id === picker.value)));
            edit.disabled = !picker.value;
            picker.onchange = () => { edit.disabled = !picker.value; };
            if (manage) typePanel.append(button(lang.knowledgeNewType, () => editType(result)), edit);
        }
        fields.classList.toggle("knowledge__fields--grid", obj.layout === "grid");
        const prior = filter.value;
        filter.replaceChildren(new Option(lang.knowledgeAllFields, ""));
        insert.replaceChildren(new Option(lang.knowledgeInsert, ""));
        const ordered = new Set([...(obj.fieldOrder || []), ...result.fields.map(field => field.id)]);
        for (const id of ordered) {
            const field = result.fields.find(item => item.id === id);
            filter.add(new Option(field.name, field.id));
            insert.add(new Option(field.name, `${field.type === "relation" ? "count" : "field"}("${field.id}")`));
            if (obj.relationship && field.type === "relation") continue;
            const row = document.createElement("div");
            row.className = "knowledge__row";
            const label = document.createElement("label");
            label.textContent = field.name;
            const edit = document.createElement("input");
            edit.className = "b3-text-field";
            edit.setAttribute("aria-label", field.name);
            edit.disabled = !editable || !!field.formula;
            const relation = field.type === "relation";
            const value = obj.properties[field.id];
            if (relation) {
                edit.placeholder = lang.knowledgeTarget;
                const options = document.createElement("datalist");
                options.id = `targets-${field.id}`;
                edit.setAttribute("list", options.id);
                edit.onfocus = () => {
                    options.replaceChildren(...Array.from(list.querySelectorAll<HTMLButtonElement>("[data-object]"))
                        .filter(item => item.dataset.object !== current).map(item => new Option(item.textContent, item.dataset.object)));
                };
                row.append(options);
            } else if (field.type === "boolean") {
                edit.type = "checkbox";
                edit.className = "b3-switch";
                edit.checked = value === true;
                edit.indeterminate = value === undefined;
            } else {
                edit.type = field.type;
                if (field.type === "number") edit.step = "any";
                edit.value = String(value ?? "");
            }
            const origin = obj.origins[field.id];
            const note = document.createElement("small");
            const template = result.schemas.find(t => t.id === origin);
            note.textContent = origin && origin !== current ? `${lang.knowledgeInherited} ${template?.name || origin}` : types[field.type];
            if (field.formula) {
                note.textContent = obj.errors?.[field.id] || lang.knowledgeFormula;
                note.title = field.formula;
            }
            label.append(note);
            row.append(label, edit);
            if (editable) {
                if (!field.formula) row.append(button(relation ? lang.link : lang.save, () => {
                    if (relation) return mutate("link", {field, target: edit.value.trim()});
                    if (!edit.reportValidity()) return;
                    const value = field.type === "boolean" ? edit.checked : field.type === "number" ? edit.valueAsNumber : edit.value;
                    mutate("set", {field, value});
                }));
                if (origin === current) row.append(button(lang.clear, () => mutate("clear", {field})));
                if (manage) row.append(button(field.formula ? lang.edit : lang.rename, () => {
                    name.value = field.name;
                    name.dataset.field = field.id;
                    type.value = field.type;
                    type.disabled = true;
                    inherit.checked = field.inherit;
                    computed.checked = !!field.formula;
                    computed.disabled = true;
                    expression.value = field.formula || "";
                    configureFormula();
                    form.querySelector("button").textContent = lang.save;
                    name.focus();
                }));
            }
            if (!preview) row.append(trace(field));
            fields.append(row);
        }
        filter.value = prior;
        if (!filter.value) filter.selectedIndex = 0;
        for (const link of obj.links) {
            const outgoing = link.from === current;
            const other = outgoing ? link.to : link.from;
            const field = result.fields.find(item => item.id === link.field);
            const row = document.createElement("div");
            row.append(button(`${field.name} ${outgoing ? "→" : "←"} ${other}`, () => select(other)));
            row.append(button(lang.knowledgeLinkProperties, () => select(link.id)));
            if (editable) row.append(button(lang.remove, () => mutate("unlink", {object: link.from, target: link.to, field}, true)));
            links.append(row);
        }
    };
    const resetForm = () => {
        form.reset();
        delete name.dataset.field;
        type.disabled = inherit.disabled = computed.disabled = false;
        configureFormula();
        form.querySelector("button").textContent = lang.knowledgeDefine;
    };
    const select = (id: string, live = false) => run(async () => {
        const data = await request("get", {object: id, at: live ? "" : at});
        if (closed) return;
        if (live && at) {
            at = "";
            queries.clearDrill();
            page = 1;
        }
        resetForm();
        history.replaceChildren();
        render(data, !!at);
        if (initialCollection) {
            queries.openCollection(initialCollection);
            initialCollection = "";
        }
        await browse();
    });
    const mutate = (action: string, args: object, reload = false) => run(async () => {
        if (at) throw new Error(lang.knowledgeHistorical);
        dismiss();
        if (review.checked && ["set", "clear", "set_local", "clear_local", "link", "unlink", "assign"].includes(action)) {
            const input = {...args, operation: action};
            const result = await request("preview_change", input);
            if (closed) return;
            const change = result.impact;
            const fieldName = (id: string) => displayed.fields.find(f => f.id === id)?.name || id;
            const typeName = (id: string) => displayed.schemas.find(s => s.id === id)?.name || id || lang.knowledgeNoType;
            const line = (text: string) => {
                const el = document.createElement("div");
                el.textContent = text;
                impact.append(el);
            };
            const heading = document.createElement("h3");
            heading.tabIndex = -1;
            heading.textContent = lang.knowledgeImpact;
            impact.append(heading);
            const operations: Record<string, string> = {set: lang.save, clear: lang.clear, set_local: lang.collectionLocalSave,
                clear_local: lang.collectionLocalReset, link: lang.link, unlink: lang.remove, assign: lang.knowledgeType};
            line([operations[action], fieldName(change.field), change.object, change.target, change.collectionID].filter(Boolean).join(" / "));
            if (action === "assign") line(`${typeName(change.previousType)} → ${typeName(change.typeID)}`);
            for (const delta of change.values) line(`${fieldName(delta.field)}: ${describe(delta.before)} → ${describe(delta.after)}`);
            for (const id of change.rules || []) line(`${lang.knowledgeAutomations}: ${displayed.rules?.find(r => r.id === id)?.name || id}`);
            impact.append(button(lang.apply, () => mutate("apply_change", {...input, plan: result.plan, revision: result.revision}, true)),
                button(lang.cancel, dismiss));
            impact.hidden = false;
            window.requestAnimationFrame(() => heading.focus());
            return;
        }
        const data = await request(action, args);
        if (closed) return;
        resetForm();
        history.replaceChildren();
        render(reload ? await request("get") : data);
        await browse();
    });
    for (const [value, label] of Object.entries(types)) type.add(new Option(label, value));
    const configureFormula = () => {
        if (type.value === "relation") computed.checked = false;
        computed.disabled = !!name.dataset.field || type.value === "relation";
        inherit.disabled = computed.checked || type.value === "relation";
        if (inherit.disabled) inherit.checked = false;
        formulaBox.hidden = !computed.checked;
        expression.required = computed.checked;
        previewFormula();
    };
    computed.onchange = type.onchange = configureFormula;
    form.querySelector<HTMLButtonElement>("button[type=button]").onclick = resetForm;
    form.onsubmit = event => {
        event.preventDefault();
        if (computed.checked && !expression.value.trim()) return;
        mutate("define", {field: definition()});
    };
    const refresh = () => {
        page = 1;
        void run(browse);
    };
    const queries = knowledgeQuery(root.querySelector("aside"), rootID, refresh, collection => {
        page = 1;
        void mutate("collection", {collection});
    }, message => { status.textContent = message; }, () => current, async () => {
        const databases: KnowledgeObject[] = [];
        for (let page = 1; ; page++) {
            const result = await request("query", {object: notebook, kind: "database", page});
            databases.push(...result.objects);
            if (closed || databases.length >= result.total || !result.objects.length) return databases;
        }
    });
    search.onkeydown = event => { if (event.key === "Enter") queries.apply(); };
    filter.onchange = typeFilter.onchange = queries.apply;
    op("previous").onclick = () => { page--; void run(browse); };
    op("next").onclick = () => { page++; void run(browse); };
    op("notebook").onclick = () => select(notebook);
    op("document").onclick = () => select(rootID);
    op("refresh").onclick = () => select(current, true);
    const inspectRevision = (id: string, collectionID?: string) => run(async () => {
        const result = await request("get", {at: id});
        if (closed) return;
        at = id;
        page = 1;
        render(result, true);
        queries.clearDrill();
        if (collectionID && result.collections?.some(item => item.id === collectionID)) queries.openCollection(collectionID);
        await browse();
    });
    const showHistory = (number: number, snapshot: string) => run(async () => {
        const data = await request("history", {at: snapshot, page: number, pageSize: 20});
        if (closed) return;
        const heading = document.createElement("h3");
        heading.tabIndex = -1;
        heading.textContent = `${lang.history} (${data.total})`;
        history.replaceChildren(heading, ...(data.history || []).map(event => button(
            `${new Date(event.time).toLocaleString()} · ${event.source} · ${event.action} ${event.schema?.name || event.collection?.name || event.field.name} ${event.target ?? event.value ?? event.typeID ?? ""}`,
            () => inspectRevision(event.revision, event.collectionID || event.collection?.id))));
        if (!data.total) history.append(lang.emptyContent);
        if (number > 1) history.append(button(lang.previous, () => showHistory(number - 1, data.revision)));
        if (data.nextPage) history.append(button(lang.next, () => showHistory(data.nextPage, data.revision)));
        window.requestAnimationFrame(() => heading.focus());
    });
    op("history").onclick = () => showHistory(1, at);
    if (rootID === notebook) root.querySelector<HTMLSelectElement>("aside select").value = "all";
    void select(initialObject);
};
