export interface KitResult {
    parentPath?: string;
    document?: string;
    definition: string;
    name: string;
    plan: string;
    warnings?: string[];
    impact: Array<{name: string; database: string; fields: number; views: number; actions: number; widgets: number; records: number}>;
}

export const databaseKits = (parent: HTMLElement, entries: Array<{id: string; title: string}>,
                             request: (action: string, args: object) => Promise<{kit: KitResult; revision: string}>,
                             active: () => boolean, reload: () => void, openDocument: (id: string) => void, source = "") => {
    const lang = window.scribli.languages;
    const add = <T extends keyof HTMLElementTagNameMap>(host: HTMLElement, tag: T, text = "") => {
        const el = document.createElement(tag);
        el.textContent = text;
        host.append(el);
        return el;
    };
    const root = add(parent, "div");
    add(root, "h2", lang.workspaceKits);
    const status = add(root, "div");
    status.setAttribute("role", "status");
    const work = async (fn: () => Promise<void>) => {
        root.inert = true;
        status.textContent = "";
        try { await fn(); } catch (error) { status.textContent = error.message; }
        finally { root.inert = false; }
    };
    const button = (host: HTMLElement, text: string, run: () => void) => {
        const el = add(host, "button", text);
        el.className = "b3-button b3-button--outline";
        el.onclick = run;
        return el;
    };
    const sources = add(root, "details");
    add(sources, "summary", lang.kitExport);
    const ids = new Set<string>();
    for (const entry of entries) {
        const label = add(add(sources, "div"), "label", entry.title);
        const check = add(label, "input");
        check.type = "checkbox";
        const id = entry.id.slice("database:".length);
        check.onchange = () => check.checked ? ids.add(id) : ids.delete(id);
    }
    const choose = (starter?: string) => work(async () => {
        const {kit} = await request("export_kit", {kit: starter ? {starter} : {databases: Array.from(ids)}});
        if (!active()) return;
        definition.value = JSON.stringify(JSON.parse(kit.definition), null, 2);
        status.textContent = (kit.warnings || []).join(" / ");
        map();
    });
    button(sources, lang.kitBuild, () => choose());
    button(root, lang.kitProjects, () => choose("projects"));
    button(root, lang.kitReading, () => choose("reading"));
    const definition = add(root, "textarea");
    definition.className = "b3-text-field fn__block";
    definition.rows = 9;
    definition.spellcheck = false;
    definition.setAttribute("aria-label", lang.kitDefinition);
    definition.placeholder = lang.kitDefinition;
    const file = add(root, "input");
    file.type = "file";
    file.accept = ".json";
    file.setAttribute("aria-label", lang.kitFile);
    file.onchange = () => work(async () => {
        if (!file.files.length) return;
        if (file.files[0].size > 2097152) throw new Error(lang.kitSize);
        definition.value = await file.files[0].text();
        map();
    });
    button(root, lang.kitDownload, () => work(async () => {
        const data = JSON.stringify(JSON.parse(definition.value), null, 2);
        const a = document.createElement("a");
        a.download = "workspace.scribli-kit.json";
        a.href = URL.createObjectURL(new Blob([data], {type: "application/json"}));
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }));
    const targets = add(root, "div");
    const impact = add(root, "div");
    definition.oninput = () => { targets.replaceChildren(); impact.replaceChildren(); };
    const map = () => {
        targets.replaceChildren();
        impact.replaceChildren();
        const input = JSON.parse(definition.value);
        if (!Array.isArray(input.databases) || !input.databases.length || input.databases.length > 12) throw new Error(lang.kitInvalid);
        add(targets, "h3", lang.kitTargets);
        const fresh = add(add(targets, "label", lang.kitNewDatabases), "input");
        fresh.type = "checkbox";
        fresh.checked = !entries.length;
        const title = add(add(targets, "label", lang.kitNewDocument), "input");
        title.className = "b3-text-field fn__block";
        title.value = input.name || "";
        title.oninput = () => impact.replaceChildren();
        const child = add(add(targets, "label", lang.templateChild), "input");
        child.type = "checkbox";
        child.onchange = () => impact.replaceChildren();
        const existing = add(targets, "div");
        const toggle = () => {
            impact.replaceChildren();
            title.parentElement.hidden = !fresh.checked;
            child.parentElement.hidden = !fresh.checked || !source;
            existing.hidden = fresh.checked;
        };
        fresh.onchange = toggle;
        toggle();
        const selectors: HTMLSelectElement[] = [];
        for (const db of input.databases) {
            const picker = add(add(existing, "label", db.name), "select");
            picker.className = "b3-select fn__block";
            picker.setAttribute("aria-label", `${lang.kitDestination}: ${db.name}`);
            picker.add(new Option("--", ""));
            for (const entry of entries) picker.add(new Option(entry.title, entry.id.slice("database:".length)));
            picker.onchange = () => impact.replaceChildren();
            selectors.push(picker);
        }
        button(targets, lang.kitPreview, () => work(async () => {
            impact.replaceChildren();
            if (fresh.checked && !title.value.trim()) throw new Error(lang.kitNewDocument);
            const kit = {definition: definition.value, ...(fresh.checked ? {
                newDocument: title.value.trim(), parentID: child.checked ? source : undefined
            } : {databases: selectors.map(el => el.value)})};
            const {kit: preview, revision} = await request("preview_kit", {kit});
            if (!active()) return;
            for (const [i, d] of preview.impact.entries()) {
                const destination = "newDocument" in kit ? `${preview.parentPath ? preview.parentPath + "/" : ""}${kit.newDocument}` : selectors[i].selectedOptions[0].text;
                add(impact, "h3", `${d.name} -> ${destination}`);
                add(impact, "div", `${lang.databaseRecords}: ${d.records} / ${lang.databaseFields}: +${d.fields} / ${lang.databaseViews}: +${d.views}`);
                add(impact, "div", `${lang.databaseActions}: +${d.actions} / ${lang.workspaceDashboard}: +${d.widgets}`);
            }
            for (const warning of preview.warnings || []) add(impact, "div", warning);
            if (!window.scribli.config.readonly) button(impact, lang.kitApply, () => work(async () => {
                const result = await request("apply_kit", {revision, kit, plan: preview.plan});
                if (!active()) return;
                if (result.kit.document) openDocument(result.kit.document);
                else reload();
            }));
        }));
    };
    button(root, lang.kitMap, () => work(async () => map()));
    if (!window.scribli.config.readonly) button(root, lang.kitResume, () => work(async () => {
        const result = await request("resume_kit", {});
        if (!active()) return;
        if (result.kit.document) openDocument(result.kit.document);
        else reload();
    }));
};
