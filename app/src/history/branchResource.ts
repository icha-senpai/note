import {Dialog} from "../dialog";
import {mountCanvasDraft} from "../protyle/render/canvasRender";
import {fetchSyncPost} from "../util/fetch";
import {mountDatabaseDraft} from "./branchDatabase";

export interface ResourceRef {
    kind: "asset" | "database" | "canvas";
    source: string;
}

const encode = (bytes: Uint8Array) => {
    let text = "";
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
};

const display = (encoded: string) => {
    const text = new TextDecoder().decode(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)));
    JSON.parse(text);
    return text;
};

export const openBranchResource = async (context: {notebook: string; document: string; branch: string; revision: string; block: string},
                                         resource: ResourceRef, save: (data: object) => Promise<boolean>) => {
    const lang = window.scribli.languages;
    const asset = resource.kind === "asset";
    let closed = false;
    let editor: {flush: () => Promise<void>; destroy: () => void};
    const lock = (event: CustomEvent<string>) => {
        if (event.detail === context.notebook && !closed) dialog.destroy();
    };
    const dialog = new Dialog({
        title: lang.branchFork,
        width: "min(1040px, 94vw)",
        content: `<div class="b3-dialog__content">
            <p></p><div class="ft__on-surface">${lang.branchForkTip}</div>
            ${asset ? "" : `<button class="b3-button b3-button--text" data-switch disabled>${lang.branchSourceCompare}</button>
            <div data-visual hidden></div>`}
            <div class="history__branch-values">
                <label>${lang.branchBase}<textarea class="b3-text-field fn__block" readonly></textarea></label>
                <label>${lang.currentVer}<textarea class="b3-text-field fn__block" readonly></textarea></label>
                <label>${lang.branchProposed}<textarea class="b3-text-field fn__block"></textarea></label>
            </div>
            ${asset ? '<input type="file">' : ""}
            <div role="status"></div>
        </div>
        <div class="b3-dialog__action"><button class="b3-button" disabled>${lang.branchSave}</button></div>`,
        destroyCallback: () => {
            closed = true;
            editor?.destroy();
            window.removeEventListener("scribli:closeNotebook", lock);
        },
    });
    window.addEventListener("scribli:closeNotebook", lock);
    const root = dialog.element;
    const [base, current, proposed] = Array.from(root.querySelectorAll("textarea"));
    const status = root.querySelector("[role=status]");
    const submit = root.querySelector<HTMLButtonElement>(".b3-dialog__action button");
    root.querySelector("p").textContent = `${resource.kind}: ${resource.source}`;
    status.textContent = lang.loading;
    try {
        const response = await fetchSyncPost("/api/history/getBranchResource", {...context, resource});
        if (closed) return;
        if (response.code || !response.data?.resource) throw new Error(response.msg || lang.branchUnavailable);
        const {content, original, proposed: draft, hash} = response.data.resource;
        const describe = async (encoded: string) => {
            const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
            const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
            return `${bytes.length} B\nSHA-256: ${Array.from(digest, v => v.toString(16).padStart(2, "0")).join("")}`;
        };
        for (const area of [base, current, proposed]) area.rows = asset ? 5 : 18;
        proposed.readOnly = asset;
        base.value = asset ? await describe(original ?? content) : display(original ?? content);
        current.value = asset ? await describe(content) : display(content);
        proposed.value = asset ? await describe(draft ?? content) : display(draft ?? content);
        let replacement = draft ?? content;
        const visual = root.querySelector<HTMLElement>("[data-visual]");
        const source = root.querySelector<HTMLElement>(".history__branch-values");
        const toggle = root.querySelector<HTMLButtonElement>("[data-switch]");
        const switchEditor = async () => {
            try {
                if (editor) {
                    await editor.flush();
                    editor.destroy();
                    editor = undefined;
                } else {
                    const data = JSON.parse(proposed.value, (_key, value) => {
                        if (Number.isInteger(value) && !Number.isSafeInteger(value)) throw new Error(lang.branchNumericPrecision);
                        return value;
                    });
                    const changed = (next: object) => {
                        if (!closed) proposed.value = JSON.stringify(next, null, 2);
                    };
                    if (resource.kind === "canvas") {
                        visual.dataset.canvasDraft = "";
                        editor = mountCanvasDraft(visual, data, changed);
                    } else {
                        editor = mountDatabaseDraft(visual, data, changed);
                    }
                }
                status.textContent = "";
            } catch (error) {
                status.textContent = error.message;
            }
            source.hidden = !!editor;
            visual.hidden = !editor;
            toggle.textContent = editor ? lang.branchSourceCompare : lang.branchVisualEdit;
        };
        if (asset) {
            const file = root.querySelector("input");
            file.onchange = async () => {
                if (!file.files.length) return;
                submit.disabled = true;
                try {
                    replacement = encode(new Uint8Array(await file.files[0].arrayBuffer()));
                    proposed.value = await describe(replacement);
                    submit.disabled = false;
                } catch (error) {
                    status.textContent = error.message;
                }
            };
        }
        status.textContent = "";
        if (!asset) {
            toggle.onclick = switchEditor;
            toggle.disabled = false;
            await switchEditor();
        }
        submit.disabled = false;
        submit.onclick = async () => {
            if (closed) return;
            root.inert = true;
            try {
                if (!asset) {
                    await editor?.flush();
                    if (closed) return;
                    JSON.parse(proposed.value);
                    replacement = encode(new TextEncoder().encode(proposed.value));
                }
                if (await save({...resource, hash, content: replacement}) && !closed) dialog.destroy();
            } catch (error) {
                status.textContent = error.message;
            } finally {
                root.inert = false;
            }
        };
    } catch (error) {
        status.textContent = error.message;
    }
};
