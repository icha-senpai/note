import {Constants} from "../../constants";
import {fetchPost, fetchSyncPost} from "../../util/fetch";
import {confirmDialog} from "../../dialog/confirmDialog";
import {showMessage} from "../../dialog/message";
import {hasPausedWrites, waitForPendingTransactions} from "../util/transactionQueue";
import {getActiveTab} from "../../layout/tabUtil";
import {escapeHtml} from "../../util/escape";

interface IUndoStateMirror {
    canUndo: boolean;
    canRedo: boolean;
}

const undoStateMirror = new Map<string, IUndoStateMirror>();
const pending = new Map<string, Promise<void>>();

export const markMirror = (rootID: string, state: Partial<IUndoStateMirror>) => {
    const cur = undoStateMirror.get(rootID) || {canUndo: false, canRedo: false};
    undoStateMirror.set(rootID, {...cur, ...state});
};

export const getMirror = (rootID: string): IUndoStateMirror => {
    return undoStateMirror.get(rootID) || {canUndo: false, canRedo: false};
};

export const syncMirrorFromBroadcast = (undoState: { [rootID: string]: { canUndo: boolean; canRedo: boolean } }) => {
    if (!undoState) {
        return;
    }
    Object.entries(undoState).forEach(([rootID, state]) => {
        undoStateMirror.set(rootID, {canUndo: !!state.canUndo, canRedo: !!state.canRedo});
    });
};

export const initMirror = (rootID: string) => {
    if (!rootID) {
        return;
    }
    fetchPost("/api/transactions/undoState", {rootID}, (response) => {
        const data = response.data;
        if (data) {
            undoStateMirror.set(rootID, {canUndo: !!data.canUndo, canRedo: !!data.canRedo});
        }
    });
};

export const refreshUndoButtons = (protyle: IProtyle) => {
    if (!protyle.block?.rootID) {
        return;
    }
    const state = getMirror(protyle.block.rootID);
    if (protyle.breadcrumb) {
        const parent = protyle.breadcrumb.element.parentElement;
        const undoElement = parent.querySelector('[data-type="undo"]') as HTMLElement;
        const redoElement = parent.querySelector('[data-type="redo"]') as HTMLElement;
        if (undoElement) {
            if (state.canUndo) {
                undoElement.removeAttribute("disabled");
            } else {
                undoElement.setAttribute("disabled", "disabled");
            }
        }
        if (redoElement) {
            if (state.canRedo) {
                redoElement.removeAttribute("disabled");
            } else {
                redoElement.setAttribute("disabled", "disabled");
            }
        }
    }
};

export const getActiveProtyle = (): IProtyle => {
    const activeTab = getActiveTab();
    const model = activeTab?.model;
    if (model && (model as any).editor?.protyle) {
        return (model as any).editor.protyle;
    }
    const allProtyle = window.scribli?.blockPanels || [];
    for (const panel of allProtyle) {
        if (!panel.element || !document.activeElement || !panel.element.contains(document.activeElement)) {
            continue;
        }
        const editor = panel.editors.find(item => item.protyle.element.contains(document.activeElement));
        if (editor?.protyle) {
            return editor.protyle;
        }
    }
    return undefined;
};

const resolveRootNames = async (rootIDs: string[]): Promise<string[]> => {
    const names: string[] = [];
    for (const id of rootIDs) {
        const response = await fetchSyncPost("/api/filetree/getHPathByID", {id});
        names.push(response.code === 0 && response.data ? response.data : id);
    }
    return names;
};

const focusRootIDs = (rootIDs: string[], focusBlockId?: string) => {
    const protyle = getActiveProtyle();
    if (protyle && rootIDs.includes(protyle.block?.rootID) && focusBlockId) {
        const target = protyle.wysiwyg.element.querySelector(`[data-node-id="${focusBlockId}"]`);
        if (target) {
            const rect = target.getBoundingClientRect();
            if (rect.bottom < 0 || rect.top > window.innerHeight) {
                target.scrollIntoView({behavior: "smooth", block: "center"});
            }
        }
    }
};

const confirmUndo = async (protyle: IProtyle, rootID: string) => {
    const response = await fetchSyncPost("/api/transactions/undoState", {rootID});
    if (response.code !== 0 || !response.data) throw new Error("Missing undo state");
    const peekMutatedRootIDs: string[] = response.data.peekMutatedRootIDs || [];

    if (peekMutatedRootIDs.length > 1) {
        const names = await resolveRootNames(peekMutatedRootIDs);
        const blockInput = (e: Event) => {
            e.stopImmediatePropagation();
            e.preventDefault();
        };
        const editor = protyle.wysiwyg.element;
        const previousFocus = document.activeElement as HTMLElement;
        editor.addEventListener("keydown", blockInput, true);
        editor.addEventListener("beforeinput", blockInput, true);
        try {
            return await new Promise<boolean>((resolve) => {
                const cancel = () => resolve(false);
                const dialog = confirmDialog(`⚠️ ${window.scribli.languages.undo}`,
                    `${window.scribli.languages.undoCrossDocConfirm}<div style="margin-top: 8px;">${names.map(n => `• ${escapeHtml(n)}`).join("<br>")}</div>`,
                    () => resolve(true), cancel, false, cancel);
                const buttons = dialog.element.querySelectorAll<HTMLButtonElement>(".b3-dialog__action button");
                buttons[0].focus({preventScroll: true});
                dialog.element.addEventListener("keydown", event => {
                    if (event.key === "Tab") {
                        event.preventDefault();
                        buttons[event.target === buttons[0] ? 1 : 0].focus();
                    } else if (event.key === "Escape") {
                        event.preventDefault();
                        buttons[0].click();
                    }
                    event.stopPropagation();
                });
            });
        } finally {
            editor.removeEventListener("keydown", blockInput, true);
            editor.removeEventListener("beforeinput", blockInput, true);
            if (editor.contains(previousFocus) && (document.activeElement === document.body ||
                document.activeElement.closest(`[data-key="${Constants.DIALOG_CONFIRM}"]`))) {
                previousFocus.focus({preventScroll: true});
            }
        }
    }
    return true;
};

const requestHistory = async (protyle: IProtyle, action: "undo" | "redo") => {
    const rootID = protyle?.block?.rootID;
    if (!rootID) return;
    const current = () => protyle.block?.rootID === rootID && !protyle.disabled && protyle.wysiwyg.element.isConnected;
    // A fast Redo must consult the state returned by the preceding Undo, not the old mirror.
    const previous = pending.get(rootID);
    const task = (async () => {
        if (previous) await previous;
        if (!current() || !getMirror(rootID)[action === "undo" ? "canUndo" : "canRedo"]) return;
        await waitForPendingTransactions(protyle);
        if (hasPausedWrites(protyle)) return;
        if (action === "undo" && !(await confirmUndo(protyle, rootID))) return;
        if (!current()) return;
        const response = await fetchSyncPost(`/api/transactions/${action}`, {
            rootID, app: Constants.SCRIBLI_APPID, session: protyle.id,
        });
        const data = response.data;
        if (response.code !== 0 || !data) throw new Error("Missing history response");
        if (data.failed) {
            throw new Error(data.msg || "History operation failed");
        }
        markMirror(rootID, {canUndo: !!data.canUndo, canRedo: !!data.canRedo});
        if (!current()) return;
        const mutatedRootIDs: string[] = data.mutatedRootIDs || [];
        if (mutatedRootIDs.length <= 1 && data.doOperations?.length) {
            protyle.undo.renderLocal(protyle, data.doOperations);
            const focusBlockId = data.doOperations?.find((op: IOperation) => op.id)?.id;
            focusRootIDs(mutatedRootIDs, focusBlockId);
        }
        refreshUndoButtons(protyle);
    })();
    pending.set(rootID, task);
    try {
        await task;
    } catch {
        if (pending.get(rootID) === task) showMessage(window.scribli.languages.editorHistoryFailed, 6000, "error");
    } finally {
        if (pending.get(rootID) === task) pending.delete(rootID);
    }
};

export const requestUndo = (protyle: IProtyle) => requestHistory(protyle, "undo");
export const requestRedo = (protyle: IProtyle) => requestHistory(protyle, "redo");
