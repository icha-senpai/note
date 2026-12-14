import {Constants} from "./constants";
import {Dialog} from "./dialog";
import {setPadding} from "./protyle/ui/initUI";
import {isBrowser} from "./util/functions";
import {workspaceRequest} from "./util/workspaceEpoch";

interface Layout {
    width: string;
    font: string;
    spacing: string;
}

const request = async (notebook: string, object: string, revision?: string, editorLayout?: Layout) => {
    const res = await workspaceRequest(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop", {
        method: "POST",
        body: JSON.stringify({notebook, object, action: editorLayout ? "save_editor_layout" : "editor_layout", revision, editorLayout}),
    });
    const result = await res.json();
    if (result.code !== 0 || !result.data?.editorLayout) throw new Error(result.msg || window.scribli.languages.branchUnavailable);
    return result.data as {revision: string; editorLayout: {local: Layout; notebook: Layout; effective: Layout}};
};

const pending = new WeakMap<IProtyle, object>();
const style = (element: HTMLElement, layout?: Layout) => {
    element.dataset.writingWidth = layout?.width || "default";
    element.dataset.writingFont = layout?.font || "default";
    element.dataset.writingSpacing = layout?.spacing || "default";
};

export const refreshEditorLayout = async (p: IProtyle) => {
    if (!p.options.render.title || p.options.action.includes(Constants.CB_GET_HISTORY) || p.options.backlinkData) return;
    const box = p.notebookId;
    const id = p.block.rootID;
    const token = {};
    pending.set(p, token);
    if (p.element.dataset.writingDocument !== id) {
        style(p.element);
        p.element.dataset.writingDocument = id;
    }
    const data = await request(box, id).catch(() => null);
    if (pending.get(p) !== token || p.notebookId !== box || p.block.rootID !== id || !p.element.isConnected) return;
    style(p.element, data?.editorLayout.effective);
    setPadding(p);
};

export const openEditorLayout = (box: string, id = box, saved?: (before: string, after: string) => void) => {
    const l = window.scribli.languages;
    const notebook = box === id;
    let closed = false;
    let revision: string;
    let parent: Layout;
    const close = (event: CustomEvent<string>) => { if (event.detail === box) dialog.destroy(); };
    const dialog = new Dialog({
        title: notebook ? l.notebookWriting : l.documentWriting,
        width: "min(590px, 94vw)",
        content: `<div class="b3-dialog__content writing-layout">
            <label>${l.writingMeasure}<select class="b3-select" data-width></select></label>
            <label>${l.writingFace}<select class="b3-select" data-font></select></label>
            <label>${l.writingLeading}<select class="b3-select" data-spacing></select></label>
            <div class="writing-layout__sample"><p>${l.writingSample}</p></div>
            <div class="ft__on-surface">${l.writingWidthNote}</div>
            <div role="status" aria-live="polite"></div>
        </div>
        <div class="b3-dialog__action"><button class="b3-button b3-button--text" data-refresh>${l.refresh}</button>
        <button class="b3-button b3-button--cancel" data-cancel>${l.cancel}</button>
        <button class="b3-button" data-save disabled>${l.save}</button></div>`,
        destroyCallback: () => {
            closed = true;
            window.removeEventListener("scribli:closeNotebook", close);
        },
    });
    window.addEventListener("scribli:closeNotebook", close);
    const root = dialog.element;
    const [width, font, spacing] = Array.from(root.querySelectorAll("select"));
    const sample = root.querySelector<HTMLElement>(".writing-layout__sample");
    const status = root.querySelector("[role=status]");
    const save = root.querySelector<HTMLButtonElement>("[data-save]");
    const refresh = root.querySelector<HTMLButtonElement>("[data-refresh]");
    const preview = () => style(sample, {
        width: width.value || parent.width, font: font.value || parent.font, spacing: spacing.value || parent.spacing,
    });
    const populate = (select: HTMLSelectElement, key: keyof Layout, values: Record<string, string>, local: Layout) => {
        const labels: Record<string, string> = {default: l.writingAppDefault, ...values};
        select.replaceChildren();
        if (!notebook) select.add(new Option(`${l.writingInherit}: ${labels[parent[key] || "default"]}`, ""));
        for (const [value, label] of Object.entries(labels)) select.add(new Option(label, value));
        select.value = local[key] || (notebook ? "default" : "");
        select.onchange = preview;
    };
    const load = async () => {
        refresh.disabled = save.disabled = true;
        status.textContent = l.loading;
        try {
            const data = await request(box, id);
            if (closed) return;
            revision = data.revision;
            parent = data.editorLayout.notebook;
            const local = data.editorLayout.local;
            populate(width, "width", {narrow: l.writingNarrow, standard: l.writingStandard, wide: l.writingWide}, local);
            populate(font, "font", {serif: l.writingSerif, sans: l.writingSans, mono: l.writingMono}, local);
            populate(spacing, "spacing", {compact: l.writingCompact, relaxed: l.writingRelaxed, double: l.writingDouble}, local);
            preview();
            status.textContent = "";
            save.disabled = false;
        } catch (error) {
            status.textContent = error.message;
        } finally {
            refresh.disabled = false;
        }
    };
    save.onclick = async () => {
        refresh.disabled = save.disabled = true;
        try {
            const result = await request(box, id, revision, {width: width.value, font: font.value, spacing: spacing.value});
            if (!closed) {
                saved?.(revision, result.revision);
                dialog.destroy();
            }
        } catch (error) {
            status.textContent = error.message;
            refresh.disabled = false;
        }
    };
    root.querySelector<HTMLButtonElement>("[data-cancel]").onclick = () => dialog.destroy();
    refresh.onclick = load;
    void load();
};
