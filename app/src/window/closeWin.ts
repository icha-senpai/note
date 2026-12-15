import {App} from "../index";
import {Constants} from "../constants";
/// #if !BROWSER
import {ipcRenderer} from "electron";
/// #endif
import {getAllEditor} from "../layout/getAll";
import {failedBlockID, getPendingTransactionEditors, hasPausedWrites, waitForEditorSave} from "../protyle/util/transactionQueue";
import {hideElements} from "../protyle/ui/hideElements";
import {showMessage} from "../dialog/message";
import {bgFade} from "../util/highlightById";
import {flushCanvasText} from "../protyle/render/canvasRender";

let closing = false;

export const prepareWindowClose = async (editors: IProtyle[], wholeWindow = false) => {
    if (editors.some(editor => editor.upload?.isUploading)) {
        showMessage(window.scribli.languages.uploading);
        return false;
    }
    try {
        for (const editor of editors) {
            if (editor.wysiwyg?.element && !await flushCanvasText(editor.wysiwyg.element)) {
                const tab = editor.model?.parent;
                if (tab?.headElement && !tab.headElement.classList.contains("item--focus")) tab.parent.switchTab(tab.headElement, true);
                showMessage(window.scribli.languages.canvasTextPending, 6000, "error");
                return false;
            }
        }
        await Promise.all(editors.map(async editor => {
            if (editor.toolbar) hideElements(["util"], editor, true);
            editor.wysiwyg?.flushPendingInput();
            if (editor.title?.editElement) await editor.title.prepareLock(editor);
        }));
        const pending = new Set([...editors, ...(wholeWindow ? getPendingTransactionEditors() : [])]);
        await Promise.all(Array.from(pending, waitForEditorSave));
        return true;
    } catch (error) {
        console.warn("Editor save failed during close", error);
        const editor = editors.find(hasPausedWrites) || editors.find(item => failedBlockID(item));
        if (editor) {
            const tab = editor.model?.parent;
            if (tab?.headElement && !tab.headElement.classList.contains("item--focus")) tab.parent.switchTab(tab.headElement, true);
            if (hasPausedWrites(editor)) return false;
            const block = Array.from(editor.wysiwyg.element.querySelectorAll(`[data-node-id="${failedBlockID(editor)}"]`))
                .find(item => !item.closest(".protyle-wysiwyg__embed"));
            if (block) {
                block.scrollIntoView({block: "center"});
                bgFade(block);
            }
            showMessage(window.scribli.languages.windowBlockFailed, 8000, "error");
        } else {
            showMessage(window.scribli.languages.windowSaveFailed, 6000, "error");
        }
        return false;
    }
};

export const closeWindow = async (app: App) => {
    /// #if !BROWSER
    if (closing) return;
    closing = true;
    const wasInert = document.body.inert;
    document.body.inert = true;
    const editors = getAllEditor().map(editor => editor?.protyle).filter(Boolean);
    if (!await prepareWindowClose(editors, true)) {
        closing = false;
        document.body.inert = wasInert;
        return;
    }
    for (let i = 0; i < app.plugins.length; i++) {
        const plugin = app.plugins[i];
        try {
            await plugin.onunload();
        } catch (e) {
            console.error(e);
        }
        try {
            await plugin.inkwell?.destroy();
        } catch (e) {
            console.error(e);
        }
    }
    ipcRenderer.send(Constants.SCRIBLI_CMD, "destroy");
    /// #endif
};
