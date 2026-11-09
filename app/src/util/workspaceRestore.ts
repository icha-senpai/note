import {drainPendingRequests, requestFailureSequence} from "./fetch";
import {assertNoTransactionFailure, getPendingTransactionEditors, waitForPendingTransactions} from "../protyle/util/transactionQueue";
import {getAllEditor} from "../layout/getAll";
import {flushAnnotationSaves, getAnnotationDrafts} from "../asset/anno";
import {writeText} from "../protyle/util/compatibility";
import {onWorkspaceEpochMismatch, waitForWorkspaceEpoch, workspaceEpoch, workspaceRequest} from "./workspaceEpoch";

interface RestoreState {
    token?: string;
    phase?: string;
    reload?: boolean;
    backupID?: string;
    failed?: boolean;
    workspaceEpoch?: string;
}

let token = "";
let phase = "";
let frozen = false;
let version = 0;
let composing = 0;
let disconnected = false;
let stale = false;
let drafts = "";
let disconnectSequence = 0;
let currentSocket: WebSocket;
let reconnectCallback: () => void;
let overlayKind: "restore" | "connection" | "stale" = "restore";
let preparingSocket: WebSocket;
let overlay: HTMLElement;
let dialog: import("../dialog").Dialog;
const frontendTasks = new Set<Promise<unknown>>();
const trackedDocuments = new WeakSet<Document>();
const finishedTokens = new Set<string>();
const preparedTokens = new Set<string>();

export const workspaceRestoreFrozen = () => frozen;

export const trackFrontendTool = <T>(task: Promise<T>) => {
    frontendTasks.add(task);
    void task.then(() => frontendTasks.delete(task), () => frontendTasks.delete(task));
    return task;
};

export const trackWorkspaceDocument = (doc: Document) => {
    if (trackedDocuments.has(doc)) {
        return;
    }
    trackedDocuments.add(doc);
    doc.addEventListener("compositionstart", () => composing++, true);
    doc.addEventListener("compositionend", () => composing = Math.max(0, composing - 1), true);
    ["keydown", "keyup", "beforeinput", "input", "paste", "cut", "drop", "mousedown", "mouseup", "click", "dblclick", "touchstart", "touchend", "contextmenu"].forEach(type => {
        doc.addEventListener(type, event => {
            if (frozen && !overlay?.contains(event.target as Node)) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        }, true);
    });
};

if (typeof document !== "undefined") {
    trackWorkspaceDocument(document);
}

const allEditors = (): IProtyle[] => {
    let live: IProtyle[] = [];
    if (window.scribli?.layout && window.scribli?.dialogs && window.scribli?.blockPanels) {
        try {
            live = getAllEditor().map(item => item?.protyle).filter(Boolean);
        } catch {
            live = [];
        }
    }
    return Array.from(new Set([...live, ...getPendingTransactionEditors()]));
};

const captureDrafts = () => {
    const entries: string[] = [];
    for (const editor of allEditors()) {
        const element = editor.wysiwyg?.element;
        if (!element && !editor.title) {
            continue;
        }
        let body = element?.textContent || "";
        try {
            if (element && editor.lute) {
                body = editor.lute.BlockDOM2Md(element.innerHTML);
            }
        } catch {
            body = element?.textContent || "";
        }
        entries.push(`[${editor.notebookId || ""} / ${editor.block?.rootID || ""} / ${editor.path || ""}]\n` +
            `${editor.title?.editElement?.textContent || ""}\n\n${body}`);
    }
    for (const annotation of getAnnotationDrafts()) {
        entries.push(`[${annotation.path}]\n${annotation.data}`);
    }
    return entries.join("\n\n---\n\n");
};

const renderOverlay = () => {
    const content = dialog ? overlay.querySelector(".b3-dialog__body") as HTMLElement : overlay;
    if (!content) {
        return;
    }
    content.replaceChildren();
    const message = document.createElement("div");
    message.className = "b3-dialog__content";
    const languages = window.scribli?.languages;
    message.textContent = overlayKind === "restore" ? languages?._kernel?.[344] || "" :
        overlayKind === "stale" ? languages?.workspaceStateChanged || "" : languages?.workspaceConnectionLost || "";
    content.append(message);
    if (overlayKind !== "restore") {
        const label = document.createElement("label");
        label.textContent = languages?.workspaceDrafts || "";
        const textarea = document.createElement("textarea");
        textarea.className = "b3-text-field fn__block";
        textarea.readOnly = true;
        textarea.value = drafts;
        textarea.rows = 12;
        label.append(textarea);
        const actions = document.createElement("div");
        actions.className = "b3-dialog__action";
        const copy = document.createElement("button");
        copy.className = "b3-button b3-button--outline";
        copy.textContent = languages?.workspaceCopyDrafts || "";
        copy.addEventListener("click", () => writeText(textarea.value));
        const reload = document.createElement("button");
        reload.className = "b3-button b3-button--text";
        reload.textContent = languages?.workspaceReloadDiscard || "";
        reload.addEventListener("click", () => window.location.reload());
        actions.append(copy, reload);
        content.append(label, actions);
    }
    overlay.focus();
};

const showOverlay = async (kind: "restore" | "connection" | "stale" = "restore") => {
    if (overlay && overlayKind === kind) {
        return;
    }
    overlayKind = kind;
    if (!overlay && window.scribli?.config && window.scribli?.menus && window.scribli?.dialogs) {
        const {Dialog} = await import("../dialog");
        if (!frozen) {
            return;
        }
        if (!overlay) {
            dialog = new Dialog({content: "", disableClose: true, hideCloseIcon: true, disableAnimation: true});
            overlay = dialog.element;
        }
    } else if (!overlay) {
        overlay = document.createElement("div");
        overlay.className = "b3-dialog";
        overlay.style.zIndex = "2147483647";
        document.body.append(overlay);
    }
    overlay.tabIndex = -1;
    renderOverlay();
};

const unfreeze = () => {
    frozen = false;
    token = "";
    phase = "";
    preparingSocket = undefined;
    disconnected = false;
    drafts = "";
    if (dialog) {
        dialog.destroy();
        dialog = undefined;
    } else {
        overlay?.remove();
    }
    overlay = undefined;
};

const sendReady = (ws: WebSocket, current: string, ok: boolean) => {
    if (token === current && phase === "preparing" && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({cmd: "workspaceRestoreReady", reqId: Date.now(), param: {token: current, ok}}));
        return true;
    }
    return false;
};

const prepare = async (state: RestoreState, ws: WebSocket, sequence: number) => {
    const current = state.token;
    token = current;
    preparingSocket = ws;
    try {
        const {hideElements} = await import("../protyle/ui/hideElements");
        if (token !== current) {
            return;
        }
        const initial = allEditors();
        const documents = new Set(initial.map(editor => editor.element?.ownerDocument).filter(Boolean));
        documents.add(document);
        if (composing || Array.from(documents).some(doc => doc.onmouseup || doc.onmousemove)) {
            sendReady(ws, current, false);
            if (disconnected) {
                void showOverlay("connection");
            }
            return;
        }
        frozen = true;
        for (;;) {
            const editors = allEditors();
            const titleTasks: Promise<void>[] = [];
            for (const editor of editors) {
                hideElements(["util"], editor);
                editor.wysiwyg?.flushPendingInput();
                if (editor.title) {
                    titleTasks.push(editor.title.flushPendingRename());
                }
            }
            const titleResult = Promise.all(titleTasks).then(() => undefined, error => error);
            await showOverlay();
            const titleError = await titleResult;
            if (titleError) {
                throw titleError;
            }
            await Promise.all(Array.from(frontendTasks, task => task.catch(() => undefined)));
            await Promise.all(editors.map(editor => waitForPendingTransactions(editor, true)));
            assertNoTransactionFailure();
            await flushAnnotationSaves();
            await drainPendingRequests(sequence);
            if (token !== current) {
                return;
            }
            if (frontendTasks.size === 0 && getPendingTransactionEditors().length === 0) {
                break;
            }
        }
        if (sendReady(ws, current, true)) {
            preparedTokens.add(current);
            if (preparedTokens.size > 16) {
                preparedTokens.delete(preparedTokens.values().next().value);
            }
        }
    } catch {
        sendReady(ws, current, false);
    }
};

const markStale = () => {
    if (stale) {
        return;
    }
    if (!disconnected && !stale) {
        drafts = captureDrafts();
    }
    stale = true;
    frozen = true;
    void showOverlay("stale");
};

onWorkspaceEpochMismatch(markStale);

export const workspaceRestoreDisconnected = () => {
    if (!disconnected && !stale) {
        drafts = captureDrafts();
        disconnectSequence = requestFailureSequence();
    }
    disconnected = true;
    frozen = true;
    void showOverlay(stale ? "stale" : "connection");
};

const resumeConnected = async (ws: WebSocket, observed: number) => {
    if (!disconnected) {
        reconnectCallback?.();
        return;
    }
    try {
        const {hideElements} = await import("../protyle/ui/hideElements");
        for (;;) {
            const editors = allEditors();
            const documents = new Set(editors.map(editor => editor.element?.ownerDocument).filter(Boolean));
            documents.add(document);
            if (composing || Array.from(documents).some(doc => doc.onmouseup || doc.onmousemove)) {
                throw new Error("active editor gesture");
            }
            const titles: Promise<void>[] = [];
            for (const editor of editors) {
                hideElements(["util"], editor);
                editor.wysiwyg?.flushPendingInput();
                if (editor.title) {
                    titles.push(editor.title.flushPendingRename());
                }
            }
            await Promise.all(titles);
            await Promise.all(Array.from(frontendTasks, task => task.catch(() => undefined)));
            await Promise.all(editors.map(editor => waitForPendingTransactions(editor, true)));
            assertNoTransactionFailure();
            await flushAnnotationSaves();
            await drainPendingRequests(disconnectSequence);
            if (currentSocket !== ws || ws.readyState !== WebSocket.OPEN || version !== observed || stale) {
                return;
            }
            if (frontendTasks.size === 0 && getPendingTransactionEditors().length === 0) {
                break;
            }
        }
        reconnectCallback?.();
        unfreeze();
    } catch {
        if (currentSocket === ws && !stale) {
            void showOverlay("connection");
        }
    }
};

export const workspaceRestoreMessage = (state: RestoreState, ws: WebSocket) => {
    version++;
    const observed = version;
    if (!workspaceEpoch()) {
        if (state?.phase === "preparing" || state?.phase === "applying") {
            frozen = true;
            void showOverlay();
        }
        void waitForWorkspaceEpoch().then(() => {
            if (version === observed && ws.readyState === WebSocket.OPEN) {
                workspaceRestoreMessage(state, ws);
            }
        });
        return;
    }
    if (stale) {
        if (state?.phase === "preparing" && state.token) {
            token = state.token;
            phase = "preparing";
            sendReady(ws, token, false);
        }
        return;
    }
    if (!state?.workspaceEpoch || state.workspaceEpoch !== workspaceEpoch()) {
        if (state?.phase === "finished" && state.reload && preparedTokens.has(state.token)) {
            if (state.failed) {
                sessionStorage.setItem("workspaceRestoreFailed", "1");
            }
            window.location.reload();
        } else if (state?.phase === "applying" && preparedTokens.has(state.token)) {
            frozen = true;
            void showOverlay();
        } else {
            markStale();
            if (state?.phase === "preparing") {
                token = state.token;
                phase = "preparing";
                sendReady(ws, token, false);
            }
        }
        return;
    }
    if (!state.token) {
        if (disconnected) {
            void resumeConnected(ws, observed);
        } else {
            reconnectCallback?.();
        }
        return;
    }
    if (finishedTokens.has(state.token)) {
        if (disconnected) {
            void resumeConnected(ws, observed);
        } else {
            reconnectCallback?.();
        }
        return;
    }
    if (token === state.token) {
        const ranks: Record<string, number> = {preparing: 1, applying: 2, finished: 3};
        if ((ranks[state.phase] || 0) < (ranks[phase] || 0)) {
            return;
        }
    }
    phase = state.phase;
    if (state.phase === "preparing") {
        if (token !== state.token || preparingSocket !== ws) {
            void prepare(state, ws, requestFailureSequence());
        }
    } else if (state.phase === "applying") {
        token = state.token;
        frozen = true;
        void showOverlay();
    } else if (state.phase === "finished") {
        finishedTokens.add(state.token);
        if (finishedTokens.size > 16) {
            finishedTokens.delete(finishedTokens.values().next().value);
        }
        if (token !== state.token) {
            if (disconnected) {
                void resumeConnected(ws, observed);
            } else {
                reconnectCallback?.();
            }
            return;
        }
        if (state.reload) {
            if (preparedTokens.has(state.token)) {
                if (state.failed) {
                    sessionStorage.setItem("workspaceRestoreFailed", "1");
                }
                window.location.reload();
            } else {
                markStale();
            }
        } else {
            if (disconnected) {
                void resumeConnected(ws, observed);
            } else {
                unfreeze();
            }
        }
    }
};

export const workspaceRestoreOpen = (ws: WebSocket, onReady?: () => void) => {
    currentSocket = ws;
    reconnectCallback = onReady;
    const observed = version;
    void waitForWorkspaceEpoch().then(() => workspaceRequest("/api/repo/getWorkspaceRestoreState", {method: "POST", body: "{}"}))
        .then(response => response.json())
        .then(result => {
            if (version !== observed || ws !== currentSocket || ws.readyState !== WebSocket.OPEN) {
                return;
            }
            const state = result?.data as RestoreState;
            workspaceRestoreMessage(state, ws);
        }).catch(() => undefined);
};
