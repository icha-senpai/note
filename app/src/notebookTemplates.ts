import {Dialog} from "./dialog";
import {fetchSyncPost} from "./util/fetch";
import {isBrowser} from "./util/functions";

interface Template {
    id: string;
    name: string;
    markdown: string;
    archived: boolean;
    default: boolean;
}

interface Library {
    revision: string;
    templates?: Template[];
    templateSource?: string;
    templateDocument?: {id: string; markdown: string; parentPath?: string; title: string};
    plan?: string;
    history?: Array<{time: string; source: string; template?: Template}>;
}

export const openNotebookTemplates = (notebook: string, documentID = "", saved?: (before: string, after: string) => void,
                                      created?: () => void) => {
    const l = window.scribli.languages;
    let closed = false;
    let library: Library;
    let plan: Library;
    const close = (event: CustomEvent<string>) => { if (event.detail === notebook) dialog.destroy(); };
    const dialog = new Dialog({
        title: l.notebookTemplates, width: "min(760px, 94vw)",
        content: `<div class="b3-dialog__content notebook-templates">
            <div class="block__icons">
                <select class="b3-select fn__flex-1" aria-label="${l.notebookTemplates}"></select>
                <button class="b3-button b3-button--text" data-new>${l.templateBlank}</button>
                <button class="b3-button b3-button--text" data-source>${l.templateCapture}</button>
                <button class="b3-button b3-button--text" data-refresh>${l.refresh}</button>
            </div>
            <input class="b3-text-field fn__block" placeholder="${l.templateLabel}" aria-label="${l.templateLabel}">
            <textarea class="b3-text-field fn__block" rows="8" spellcheck="true" aria-label="${l.templateBody}" placeholder="${l.templateTokens}"></textarea>
            <div class="block__icons">
                <label><input type="checkbox" data-default> ${l.templatePreferred}</label>
                <label><input type="checkbox" data-archive> ${l.templateArchived}</label>
                <button class="b3-button b3-button--text" data-history>${l.templateVersions}</button>
                <button class="b3-button b3-button--outline" data-save>${l.templateStore}</button>
            </div>
            <select class="b3-select fn__block fn__none" aria-label="${l.templateVersions}"></select>
            <div class="block__icons">
                <input class="b3-text-field fn__flex-1" placeholder="${l.templateDocumentTitle}" aria-label="${l.templateDocumentTitle}">
                <button class="b3-button b3-button--outline" data-preview>${l.templateInspect}</button>
                <button class="b3-button" data-create>${l.templateCreate}</button>
            </div>
            <label><input type="checkbox" data-child> ${l.templateChild}</label>
            <div role="status" aria-live="polite"></div>
            <pre></pre>
        </div>`,
        destroyCallback: () => {
            closed = true;
            window.removeEventListener("scribli:closeNotebook", close);
        },
    });
    window.addEventListener("scribli:closeNotebook", close);
    const root = dialog.element.querySelector<HTMLElement>(".notebook-templates");
    const [picker, versions] = Array.from(root.querySelectorAll("select"));
    const [name, preferred, archive, title, child] = Array.from(root.querySelectorAll("input"));
    child.parentElement.hidden = !documentID || documentID === notebook;
    const text = root.querySelector("textarea");
    const status = root.querySelector("[role=status]");
    const output = root.querySelector("pre");
    const button = (key: string) => root.querySelector<HTMLButtonElement>(`[data-${key}]`);
    const call = async (action: string, args: object = {}): Promise<Library> => {
        const response = await fetchSyncPost(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop", {notebook, action, ...args});
        if (closed || response.code !== 0 || !response.data) throw new Error(response.msg || l.branchUnavailable);
        return response.data;
    };
    const run = async (task: () => Promise<void>) => {
        root.inert = true;
        status.textContent = l.loading;
        try {
            await task();
            status.textContent = "";
        } catch (error) {
            status.textContent = error.message;
        } finally {
            root.inert = false;
        }
    };
    const selected = () => library?.templates?.find(t => t.id === picker.value);
    const invalidate = () => {
        plan = undefined;
        output.textContent = "";
        button("create").disabled = true;
        const t = selected();
        const dirty = (t?.markdown || "") !== text.value || (t?.name || "") !== name.value ||
            !!t?.default !== preferred.checked || !!t?.archived !== archive.checked;
        picker.disabled = dirty;
        button("new").disabled = button("source").disabled = dirty;
        button("save").disabled = !dirty || !name.value.trim() || !text.value.trim();
        button("history").disabled = !t || dirty;
        button("preview").disabled = dirty || !t || t.archived || !title.value.trim();
        preferred.disabled = archive.checked;
    };
    const fill = (t?: Template) => {
        name.value = t?.name || "";
        text.value = t?.markdown || "";
        preferred.checked = !!t?.default;
        archive.checked = !!t?.archived;
        invalidate();
    };
    const choose = () => {
        versions.classList.add("fn__none");
        fill(selected());
    };
    const display = (data: Library, label?: string) => {
        library = data;
        const items = data.templates || [];
        picker.replaceChildren(new Option(l.templateBlank, ""), ...items.map(t =>
            new Option(`${t.archived ? l.templateArchived + ": " : ""}${t.name}`, t.id)));
        picker.value = (label ? items.find(t => t.name === label) : items.find(t => t.default) || items.find(t => !t.archived))?.id || "";
        choose();
    };
    picker.onchange = choose;
    for (const input of [text, name, title, preferred, archive, child]) input.oninput = () => {
        if (archive.checked) preferred.checked = false;
        invalidate();
    };
    button("new").onclick = () => { picker.value = ""; choose(); name.focus(); };
    button("source").classList.toggle("fn__none", !documentID || documentID === notebook);
    button("source").onclick = () => run(async () => {
        const data = await call("templates", {document: documentID});
        display(data);
        picker.value = "";
        choose();
        text.value = data.templateSource || "";
        invalidate();
        name.focus();
    });
    button("history").onclick = () => run(async () => {
        const events = (await call("history")).history.filter(e => e.template?.id === picker.value);
        versions.replaceChildren(...events.map((e, i) => new Option(`${new Date(e.time).toLocaleString()} / ${e.source} / ${e.template.name}`, String(i))));
        versions.classList.remove("fn__none");
        versions.onchange = () => fill(events[versions.selectedIndex].template);
    });
    button("save").onclick = () => run(async () => {
        const revision = library.revision;
        const template = {id: picker.value, name: name.value.trim(), markdown: text.value, default: preferred.checked, archived: archive.checked};
        const data = await call("save_template", {revision, template});
        saved?.(revision, data.revision);
        display(data, template.name);
    });
    const input = () => ({templateID: picker.value, templateTitle: title.value, templateParent: child.checked ? documentID : undefined});
    button("preview").onclick = () => run(async () => {
        invalidate();
        const data = await call("preview_template", input());
        if (data.revision !== library.revision) throw new Error(l.templateChanged);
        const doc = data.templateDocument;
        output.textContent = `${doc.parentPath || ""}/${doc.title}\n\n${doc.markdown}`;
        plan = data;
        button("create").disabled = false;
    });
    button("create").onclick = () => run(async () => {
        const reviewed = plan;
        invalidate();
        const data = await call("create_from_template", {...input(), revision: reviewed.revision, plan: reviewed.plan, document: reviewed.templateDocument.id});
        dialog.destroy();
        created?.();
        window.openFileByURL(`scribli://blocks/${data.templateDocument.id}?focus=1`);
    });
    const refresh = () => run(async () => display(await call("templates")));
    button("refresh").onclick = refresh;
    void refresh();
};
