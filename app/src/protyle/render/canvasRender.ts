import {fetchSyncPost} from "../../util/fetch";
import {escapeAttr, escapeHtml} from "../../util/escape";
import {hasClosestByClassName} from "../util/hasClosest";
import {genIconHTML} from "./util";
import {openAsset} from "../../editor/util";
import {openSearch} from "../../search/spread";
import {Constants} from "../../constants";
import {pathPosix} from "../../util/pathName";
import {Dialog} from "../../dialog";
import {pickCanvasReference} from "./canvasPicker";
import {canvasColor} from "../../util/color";
import {openColorPicker} from "../../util/colorPicker";
import {getAllEditor} from "../../layout/getAll";
import {openRecordPage} from "../../databaseRecord";
import {CanvasInk, editInk, inkPreview} from "./canvasInk";

interface ICanvasNode {
    id: string;
    color?: string;
    type?: string;
    text?: string;
    url?: string;
    label?: string;
    file?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    scribli?: {
        ink?: CanvasInk;
        shape?: string;
        kind?: string;
        label?: string;
        refID?: string;
        query?: string;
        assetPath?: string;
        databaseID?: string;
        notebook?: string;
        viewID?: string;
    };
}

interface ICanvasEdge {
    label?: string;
    fromEnd?: string;
    toEnd?: string;
    scribli?: {stroke?: string; width?: number; relationship?: string};
    id?: string;
    color?: string;
    fromNode: string;
    toNode: string;
}

interface ICanvasPayload {
    nodes?: ICanvasNode[];
    edges?: ICanvasEdge[];
    scribli?: {
        id?: string;
        title?: string;
        updated?: string;
    };
}

interface ILoadedCanvas {
    canvas: ICanvasPayload;
    id?: string;
    placeholder?: boolean;
}

interface ICanvasViewState {
    scale: number;
    panX: number;
    panY: number;
    selectedNodeID?: string;
    connectFromID?: string;
    history: ICanvasPayload[];
    panel?: "library" | "templates";
}

type InlineTextEditorElement = HTMLTextAreaElement & {
    scribliFinishTextEdit?: (save: boolean, explicit?: boolean) => Promise<boolean>;
};

const pendingText = (root: Element) => Array.from(root.querySelectorAll<InlineTextEditorElement>(".scribli-canvas__text-inline"))
    .find(editor => editor.value !== editor.defaultValue || editor.hasAttribute("aria-busy"));

export const hasPendingCanvasText = (root: HTMLElement) => Boolean(root && pendingText(root));

export const flushCanvasText = async (root: HTMLElement) => {
    const surfaces = root.matches(".scribli-canvas") ? [root] : Array.from(root.querySelectorAll(".scribli-canvas"));
    for (const surface of surfaces) {
        const editor = pendingText(surface);
        if (editor && !await editor.scribliFinishTextEdit?.(true)) {
            editor.focus();
            return false;
        }
    }
    return true;
};

const canvasStates = new WeakMap<HTMLElement, ICanvasViewState>();
const canvasRevisions = new WeakMap<ICanvasPayload, string>();
const drafts = new WeakMap<HTMLElement, {canvas: ICanvasPayload; changed: (canvas: ICanvasPayload) => void}>();
const canvasRuntime = new WeakMap<HTMLElement, { canvas: ICanvasPayload, id?: string, blockElement?: HTMLElement, placeholder?: boolean }>();
let canvasToolbarDelegationWired = false;
const canvasPointerButtons = new WeakSet<HTMLElement>();
let lastCanvasNodePointerCommand = {time: 0, nodeID: ""};

const DEFAULT_NODE_WIDTH = 300;
const DEFAULT_NODE_HEIGHT = 160;
const MIN_NODE_WIDTH = 160;
const MIN_NODE_HEIGHT = 90;

export const canvasRender = (element: Element) => {
    let canvasElements: Element[] | NodeListOf<Element> = [];
    if (isCanvasBlock(element)) {
        canvasElements = [element];
    } else {
        canvasElements = Array.from(element.querySelectorAll('[data-subtype="scribli-canvas"], [data-type="NodeCodeBlock"]')).filter(isCanvasBlock);
    }
    if (canvasElements.length === 0) {
        return;
    }

    const wysiwygElement = hasClosestByClassName(element, "protyle-wysiwyg", true);
    canvasElements.forEach((item: HTMLDivElement) => {
        if (pendingText(item)) return;
        const isCodeBlock = item.getAttribute("data-type") === "NodeCodeBlock";
        item.setAttribute("data-render", "true");
        item.setAttribute("data-subtype", "scribli-canvas");
        if (isCodeBlock) {
            item.classList.remove("code-block");
            item.classList.add("render-node");
            item.setAttribute("data-content", canvasBlockContent(item));
            item.innerHTML = `${genIconHTML(wysiwygElement, ["refresh", "edit", "more"])}<div></div><div class="protyle-attr" contenteditable="false">${Constants.ZWSP}</div>`;
        } else if (!item.firstElementChild?.classList.contains("protyle-icons")) {
            item.insertAdjacentHTML("afterbegin", genIconHTML(wysiwygElement, ["refresh", "edit", "more"]));
        }
        const renderElement = item.firstElementChild.nextElementSibling as HTMLElement;
        if (!renderElement) {
            return;
        }
        renderElement.innerHTML = `<div class="scribli-canvas"><div class="scribli-canvas__status">${escapeHtml(lang("loading", "Loading..."))}</div></div>`;
        loadCanvas(item).then(({canvas, id, placeholder}) => {
            renderCanvasSurface(renderElement.firstElementChild as HTMLElement, normalizeCanvasPayload(canvas), id, item, placeholder);
        }).catch((error) => {
            renderElement.innerHTML = `<div class="scribli-canvas scribli-canvas--error" contenteditable="false">${escapeHtml(error instanceof Error ? error.message : String(error))}</div>`;
        });
    });
};

const isCanvasBlock = (element: Element) => {
    if (element.querySelector(".scribli-canvas")) {
        return false;
    }
    if (element.getAttribute("data-subtype") === "scribli-canvas") {
        return true;
    }
    if (element.getAttribute("data-type") !== "NodeCodeBlock") {
        return false;
    }
    const language = element.querySelector(".protyle-action__language")?.textContent?.trim().toLowerCase();
    return language === "scribli-canvas";
};

// A branch surface has no live block ID. Keep every read and write local,
// including callbacks from a picker that outlives the review dialog.
export const mountCanvasDraft = (host: HTMLElement, payload: ICanvasPayload, changed: (canvas: ICanvasPayload) => void) => {
    const surface = document.createElement("div");
    surface.className = "scribli-canvas";
    host.replaceChildren(surface);
    drafts.set(host, {canvas: payload, changed});
    renderCanvasSurface(surface, cloneCanvas(payload), "draft", host);
    return {
        flush: async () => {
            for (const editor of Array.from(surface.querySelectorAll<InlineTextEditorElement>("[data-type='canvas-inline-text-editor']"))) {
                if (editor.value !== editor.defaultValue) await editor.scribliFinishTextEdit?.(true);
            }
        },
        destroy: () => {
            drafts.delete(host);
            canvasRuntime.delete(surface);
            canvasStates.delete(surface);
            surface.remove();
        },
    };
};

const canvasCall = async (block: HTMLElement | undefined, args: Record<string, unknown>) => {
    const draft = drafts.get(block);
    if (draft) {
        if (args.action === "update") {
            draft.canvas = cloneCanvas(args.canvas as ICanvasPayload);
            draft.changed(draft.canvas);
        } else if (args.action !== "get") {
            throw new Error(lang("readonly", "Read-only"));
        }
        return {code: 0, msg: "", data: {isError: false, structuredContent: {canvas: cloneCanvas(draft.canvas), id: "draft"}}};
    }
    if (block?.hasAttribute("data-canvas-draft")) throw new Error(lang("readonly", "Read-only"));
    const contextBlock = block?.dataset.nodeId;
    if (!contextBlock && args.action !== "get") throw new Error(lang("canvasLoadFailed", "Canvas load failed"));
    const response = await fetchSyncPost("/api/canvas/call", {...args, contextBlock});
    const data = response.data?.structuredContent;
    if (data?.canvas && data.revision) canvasRevisions.set(data.canvas, data.revision);
    return response;
};

const loadCanvas = async (blockElement: HTMLElement): Promise<ILoadedCanvas> => {
    const content = canvasBlockContent(blockElement);
    if (content === "") {
        return {canvas: {nodes: [], edges: []}, placeholder: true};
    }
    if (content.startsWith("{")) {
        return {canvas: JSON.parse(content)};
    }
    const id = content.split(/\s+/)[0];
    const response = await canvasCall(blockElement, {action: "get", id});
    if (response.code !== 0 || response.data?.isError) {
        throw new Error(response.msg || lang("canvasLoadFailed", "Canvas load failed"));
    }
    return {canvas: response.data?.structuredContent?.canvas || {}, id};
};

const canvasBlockContent = (blockElement: Element) => {
    const dataContent = Lute.UnEscapeHTMLStr(blockElement.getAttribute("data-content") || "").trim();
    if (dataContent) {
        return dataContent;
    }
    return (blockElement.querySelector(".hljs [contenteditable='true']")?.textContent || "").trim();
};

const renderCanvasSurface = (surfaceElement: HTMLElement, canvas: ICanvasPayload, id?: string, blockElement?: HTMLElement, placeholder = false) => {
    canvas = normalizeCanvasPayload(canvas);
    const state = canvasState(surfaceElement);
    if (canvasRuntime.get(surfaceElement)?.id !== id) {
        state.history = [];
        state.selectedNodeID = state.connectFromID = undefined;
    }
    const nodes = canvas.nodes || [];
    const edges = canvas.edges || [];
    const bounds = canvasBounds(nodes);
    const isBlankUnboundCanvas = !id && nodes.length === 0 && edges.length === 0;
    const records = Boolean(id && blockElement?.dataset.nodeId) && !drafts.has(blockElement) && canEditCanvasColors(blockElement);
    const toolbarHTML = id ? canvasToolbarHTML(state, records) : "";
    const emptyStateHTML = placeholder || isBlankUnboundCanvas ? emptyCanvasHTML() : "";
    const panelHTML = state.panel ? canvasPanelHTML(state.panel) : "";
    const editable = Boolean(id) && canEditCanvasColors(blockElement, true);
    surfaceElement.innerHTML = `${toolbarHTML}
<div class="scribli-canvas__viewport" data-type="canvas-viewport" style="height:${bounds.height}px">
    <div class="scribli-canvas__stage" style="width:${bounds.width}px;height:${bounds.height}px;transform: translate(${state.panX}px, ${state.panY}px) scale(${state.scale})">
        <svg class="scribli-canvas__edges" viewBox="${bounds.minX} ${bounds.minY} ${bounds.width} ${bounds.height}" preserveAspectRatio="none">${edgeHTML(edges, nodes, editable)}</svg>
        <div class="scribli-canvas__nodes" style="transform: translate(${-bounds.minX}px, ${-bounds.minY}px)">${nodes.map((node) => nodeHTML(node, state, editable, records)).join("")}</div>
    </div>
    ${emptyStateHTML}
    ${panelHTML}
</div>`;
    wireCanvasToolbar(surfaceElement, canvas, id, blockElement, placeholder);
    if (drafts.has(blockElement)) {
        surfaceElement.querySelectorAll('[data-type="canvas-library"], [data-type="canvas-import"], [data-type="canvas-import-file"]').forEach(item => item.remove());
    }
    wireCanvasDragging(surfaceElement, canvas, id, blockElement);
    wireCanvasResizing(surfaceElement, canvas, id, blockElement);
    wireCanvasPanning(surfaceElement, canvas, id, blockElement);
    wireCanvasTextEditing(surfaceElement, canvas, id, blockElement);
    syncCanvasLock(surfaceElement);
    if (editable) {
        surfaceElement.querySelectorAll<SVGElement>("[data-canvas-edge]").forEach(line => {
            const edit = (event: Event) => {
                event.preventDefault();
                event.stopPropagation();
                const edge = edges[Number(line.dataset.canvasEdge)];
                if (edge) { editCanvasColor(surfaceElement, id, blockElement, edge); }
            };
            line.addEventListener("pointerdown", event => event.stopPropagation());
            line.addEventListener("click", edit);
            line.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { edit(event); } });
        });
    }
};

const canEditCanvasColors = (blockElement?: HTMLElement, includeReadOnly = false) => {
    if (!blockElement || (!includeReadOnly && window.scribli.config.readonly)) { return false; }
    if (drafts.has(blockElement)) return true;
    if (!window.scribli.layout || !window.scribli.dialogs || !window.scribli.blockPanels) { return false; }
    const protyle = getAllEditor().find(editor => editor.protyle.wysiwyg.element.contains(blockElement))?.protyle;
    return Boolean(protyle && (includeReadOnly || !protyle.disabled) && !protyle.options.history);
};

const editCanvasColor = (surfaceElement: HTMLElement, id: string, blockElement: HTMLElement, item: ICanvasNode | ICanvasEdge) => {
    if (!canEditCanvasColors(blockElement)) { return; }
    const isEdge = "fromNode" in item;
    openColorPicker({title: lang(isEdge ? "canvasEdgeColor" : "canvasNodeColor", "Color"), color: canvasColor(item.color), allowReset: true, async onApply(color) {
        if (!canEditCanvasColors(blockElement)) { throw new Error(lang("readonly", "Read-only")); }
        const response = await canvasCall(blockElement, {action: "get", id});
        if (response.code !== 0 || response.data?.isError) { throw new Error(response.msg || lang("canvasLoadFailed", "Canvas load failed")); }
        const latest = normalizeCanvasPayload(response.data?.structuredContent?.canvas);
        const previous = cloneCanvas(latest);
        const target = isEdge ? latest.edges.find(edge => item.id ? edge.id === item.id : edge.fromNode === item.fromNode && edge.toNode === item.toNode) : latest.nodes.find(node => node.id === item.id);
        if (!target) { throw new Error(lang("notFound", "Not found")); }
        if (color) { target.color = color; } else { delete target.color; }
        if (!await persistCanvas(surfaceElement, latest, id, blockElement, previous)) { throw new Error(lang("failed", "Failed")); }
    }});
};

const canvasToolbarHTML = (state: ICanvasViewState, records: boolean) => `<div class="scribli-canvas__toolbar" contenteditable="false">
    ${iconButton("canvas-add-text", "iconAdd", lang("text", "Text"))}
    ${iconButton("canvas-ink", "iconEdit", window.scribli.languages.canvasInk)}
    ${iconButton("canvas-add-document", "iconFile", lang("document", "Document"))}
    ${iconButton("canvas-add-block", "iconFiles", lang("block", "Block"))}
    ${iconButton("canvas-add-asset", "iconImage", lang("assets", "Assets"))}
    ${iconButton("canvas-add-query", "iconSearch", lang("search", "Search"))}
    ${iconButton("canvas-add-database", "iconDatabase", lang("database", "Database"))}
    ${records ? iconButton("canvas-add-record", "iconTable", window.scribli.languages.canvasAddRecord) : ""}
    <span class="fn__space"></span>
    ${iconButton("canvas-connect", "iconLink", lang("canvasConnect", "Connect"), state.connectFromID !== undefined)}
    ${iconButton("canvas-style", "iconSettings", lang("canvasStyle", "Shapes and connectors"))}
    ${iconButton("canvas-duplicate", "iconCopy", lang("duplicate", "Duplicate"))}
    ${iconButton("canvas-delete", "iconTrashcan", lang("delete", "Delete"))}
    ${iconButton("canvas-undo", "iconRefresh", lang("undo", "Undo"))}
    <span class="fn__space"></span>
    ${iconButton("canvas-library", "iconFiles", lang("canvasLibrary", "Canvas Library"), state.panel === "library")}
    ${iconButton("canvas-templates", "iconBoth", lang("canvasTemplates", "Templates"), state.panel === "templates")}
    ${iconButton("canvas-import", "iconUpload", lang("import", "Import"))}
    ${iconButton("canvas-export", "iconDownload", lang("export", "Export"))}
    <input class="fn__none" data-type="canvas-import-file" type="file" accept=".canvas,.json,application/json">
    <span class="fn__space"></span>
    ${iconButton("canvas-zoom-out", "iconZoomOut", lang("zoomOut", "Zoom out"))}
    <span class="scribli-canvas__zoom">${Math.round(state.scale * 100)}%</span>
    ${iconButton("canvas-zoom-in", "iconZoomIn", lang("zoomIn", "Zoom in"))}
    ${iconButton("canvas-reset-view", "iconRefresh", lang("reset", "Reset"))}
</div>`;

const emptyCanvasHTML = () => `<div class="scribli-canvas__empty" contenteditable="false">
    <div class="scribli-canvas__empty-actions">
        <button class="b3-button b3-button--outline" data-type="canvas-create"><svg><use xlink:href="#iconAdd"></use></svg>${escapeHtml(lang("createCanvas", "Create Canvas"))}</button>
        ${canvasTemplateButtonsHTML("canvas-create-template")}
        <button class="b3-button b3-button--outline" data-type="canvas-library"><svg><use xlink:href="#iconFiles"></use></svg>${escapeHtml(lang("canvasLibrary", "Canvas Library"))}</button>
        <button class="b3-button b3-button--outline" data-type="canvas-import"><svg><use xlink:href="#iconUpload"></use></svg>${escapeHtml(lang("import", "Import"))}</button>
        <input class="fn__none" data-type="canvas-import-file" type="file" accept=".canvas,.json,application/json">
    </div>
</div>`;

const canvasPanelHTML = (panel: "library" | "templates") => `<div class="scribli-canvas__panel" contenteditable="false" data-panel="${panel}">
    <div class="scribli-canvas__panel-header">
        <strong>${escapeHtml(panel === "library" ? lang("canvasLibrary", "Canvas Library") : lang("canvasTemplates", "Templates"))}</strong>
        ${iconButton("canvas-close-panel", "iconClose", lang("close", "Close"))}
    </div>
    <div class="scribli-canvas__panel-body">
        ${panel === "library" ? `<div class="scribli-canvas__status">${escapeHtml(lang("loading", "Loading..."))}</div>` : canvasTemplateButtonsHTML("canvas-apply-template")}
    </div>
</div>`;

const canvasTemplateButtonsHTML = (type: string) => CANVAS_TEMPLATES.map((template) =>
    `<button class="b3-button b3-button--outline" data-type="${type}" data-template="${escapeAttr(template.id)}">${escapeHtml(template.title)}</button>`
).join("");

const iconButton = (type: string, icon: string, label: string, pressed?: boolean) =>
    `<button class="block__icon ariaLabel scribli-canvas__toolbar-button${pressed ? " scribli-canvas__toolbar-button--active" : ""}" ${pressed === undefined ? "" : `aria-pressed="${pressed}"`} data-type="${type}" data-position="4north" aria-label="${escapeAttr(label)}"><svg><use xlink:href="#${icon}"></use></svg></button>`;

const nodeButton = (type: string, icon: string, label: string) =>
    `<button class="ariaLabel scribli-canvas__node-button" data-type="${type}" data-position="4north" aria-label="${escapeAttr(label)}"><svg><use xlink:href="#${icon}"></use></svg></button>`;

const readingCommands = new Set(["canvas-zoom-in", "canvas-zoom-out", "canvas-reset-view", "canvas-export", "canvas-open-node", "canvas-close-panel"]);

const syncCanvasLock = (surface: HTMLElement) => {
    const locked = Boolean(window.scribli.config.readonly || surface.closest('[data-readonly="true"]'));
    if (locked) cancelConnection(surface);
    surface.querySelectorAll<HTMLButtonElement>('button[data-type^="canvas-"]').forEach(button => {
        if (readingCommands.has(button.dataset.type)) return;
        if (locked && !button.disabled) {
            button.dataset.canvasLocked = "true";
            button.disabled = true;
        } else if (!locked && button.dataset.canvasLocked) {
            delete button.dataset.canvasLocked;
            button.disabled = false;
        }
    });
    const pending = pendingText(surface);
    surface.querySelectorAll<HTMLTextAreaElement>(".scribli-canvas__text-inline").forEach(editor => {
        editor.readOnly = locked || Boolean(pending?.hasAttribute("aria-busy"));
    });
    surface.querySelectorAll<HTMLElement>(".scribli-canvas__drag-handle, .scribli-canvas__resize, [data-canvas-edge]").forEach(handle => {
        handle.tabIndex = locked ? -1 : 0;
        handle.setAttribute("aria-disabled", String(locked));
        if (locked) handle.dispatchEvent(new Event("canvas-discard"));
    });
};

const wireCanvasToolbar = (surfaceElement: HTMLElement, canvas: ICanvasPayload, id?: string, blockElement?: HTMLElement, placeholder = false) => {
    if (!canvasRuntime.has(surfaceElement)) surfaceElement.addEventListener("canvas-lock", () => syncCanvasLock(surfaceElement));
    canvasRuntime.set(surfaceElement, {canvas, id, blockElement, placeholder});
    ensureCanvasToolbarDelegation();
    surfaceElement.querySelector('[data-type="canvas-import-file"]')?.addEventListener("change", async (event) => {
        try {
            await importCanvasFile(surfaceElement, blockElement, event.target as HTMLInputElement);
        } catch {
            showCanvasError(surfaceElement, window.scribli.languages.canvasInvalidImport);
        }
    });
    if (canvasState(surfaceElement).panel === "library") {
        renderCanvasLibrary(surfaceElement, blockElement);
    }
};

const ensureCanvasToolbarDelegation = () => {
    if (canvasToolbarDelegationWired) {
        return;
    }
    const handleTextEditorEvent = (event: Event) => {
        const editorElement = (event.target as HTMLElement).closest('[data-type="canvas-inline-text-editor"]') as HTMLTextAreaElement | null;
        if (!editorElement?.closest(".scribli-canvas")) {
            return;
        }
        event.stopImmediatePropagation();
        if (event.type === "pointerdown") editorElement.focus();
    };
    const handleToolbarEvent = async (event: Event) => {
        const target = (event.target as HTMLElement).closest("button[data-type^=\"canvas-\"], input[data-type^=\"canvas-\"]") as HTMLElement;
        const surfaceElement = target?.closest(".scribli-canvas") as HTMLElement;
        if (!target || !surfaceElement) {
            return;
        }
        const type = target.dataset.type || "";
        if (target.matches(":disabled") || (!readingCommands.has(type) &&
            (window.scribli.config.readonly || surfaceElement.closest('[data-readonly="true"]')))) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (type === "canvas-import-file") {
            return;
        }
        if (event.type === "pointerdown") {
            if ((event as PointerEvent).button !== 0) return;
            canvasPointerButtons.add(target);
        } else if (canvasPointerButtons.delete(target) && (event as MouseEvent).detail > 0) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (target.closest(".scribli-canvas__node") && type === "canvas-open-node") {
            event.preventDefault();
            event.stopPropagation();
            await openCanvasNode(target);
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (!await flushCanvasText(surfaceElement)) return;
        const runtime = await resolveCanvasRuntime(surfaceElement);
        if (type === "canvas-node-duplicate" || type === "canvas-node-delete" || type === "canvas-node-edit-info" || type === "canvas-node-color") {
            const nodeID = target.closest(".scribli-canvas__node")?.getAttribute("data-node-id") || "";
            const state = canvasState(surfaceElement);
            state.selectedNodeID = nodeID;
            if (runtime.id && type === "canvas-node-duplicate") {
                await duplicateSelectedNode(surfaceElement, runtime.canvas, runtime.id, runtime.blockElement);
            } else if (runtime.id && type === "canvas-node-delete") {
                await deleteSelectedNode(surfaceElement, runtime.canvas, runtime.id, runtime.blockElement);
            } else if (runtime.id && type === "canvas-node-edit-info") {
                await editScribliNodeInfo(surfaceElement, runtime.canvas, runtime.id, runtime.blockElement, nodeID);
            } else if (runtime.id && type === "canvas-node-color") {
                const node = runtime.canvas.nodes.find(item => item.id === nodeID);
                if (node) { editCanvasColor(surfaceElement, runtime.id, runtime.blockElement, node); }
            }
            return;
        }
        const returnFocus = event.type === "click" && target === document.activeElement &&
            target.closest(".scribli-canvas__toolbar");
        await handleCanvasCommand(surfaceElement, runtime.canvas, runtime.id, runtime.blockElement, target, runtime.placeholder);
        if (returnFocus && !target.isConnected && document.activeElement === document.body) {
            surfaceElement.querySelector<HTMLButtonElement>(`.scribli-canvas__toolbar [data-type="${type}"]`)?.focus();
        }
    };
    const handleNodeClick = async (event: Event) => {
        const target = event.target as HTMLElement;
        const nodeElement = target.closest(".scribli-canvas__node") as HTMLElement;
        const surfaceElement = nodeElement?.closest(".scribli-canvas") as HTMLElement;
        if (!nodeElement || !surfaceElement || pendingText(surfaceElement) || isCanvasNodeControlTarget(target, nodeElement)) {
            return;
        }
        const runtime = await resolveCanvasRuntime(surfaceElement);
        const nodeID = nodeElement.dataset.nodeId || "";
        const state = canvasState(surfaceElement);
        if (event.type === "click" && lastCanvasNodePointerCommand.nodeID === nodeID && Date.now() - lastCanvasNodePointerCommand.time < 750) {
            return;
        }
        if (event.type === "pointerdown" && state.connectFromID !== undefined) return;
        if (event.type === "pointerdown") {
            lastCanvasNodePointerCommand = {time: Date.now(), nodeID};
            state.selectedNodeID = state.selectedNodeID === nodeID ? undefined : nodeID;
            updateCanvasNodeSelection(surfaceElement, state.selectedNodeID);
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (state.connectFromID !== undefined && runtime.id) {
            await connectNode(surfaceElement, runtime.canvas, runtime.id, runtime.blockElement, nodeID);
            return;
        }
        state.selectedNodeID = state.selectedNodeID === nodeID ? undefined : nodeID;
        renderCanvasSurface(surfaceElement, runtime.canvas, runtime.id, runtime.blockElement);
    };
    document.addEventListener("pointerdown", handleTextEditorEvent, true);
    document.addEventListener("pointerup", handleTextEditorEvent, true);
    document.addEventListener("mousedown", handleTextEditorEvent, true);
    document.addEventListener("mouseup", handleTextEditorEvent, true);
    document.addEventListener("click", handleTextEditorEvent, true);
    // Embedded buttons must not send Space or Enter to the document editor.
    document.addEventListener("keydown", event => {
        const target = event.target as HTMLElement;
        if (target.matches?.(".scribli-canvas__drag-handle, .scribli-canvas__resize")) {
            event.stopPropagation();
            if (event.key !== "Tab") {
                event.preventDefault();
                target.dispatchEvent(new CustomEvent("canvas-key", {detail: event}));
            }
            return;
        }
        if (event.key === "Escape" && target.closest?.(".scribli-canvas")) {
            const surface = target.closest<HTMLElement>(".scribli-canvas");
            if (canvasState(surface).connectFromID !== undefined) {
                event.preventDefault();
                event.stopPropagation();
                cancelConnection(surface);
                return;
            }
        }
        if (!target.matches?.(".scribli-canvas button[data-type^='canvas-']") || event.isComposing) return;
        if (event.key === "Tab") {
            event.stopPropagation();
        } else if (event.key === " " || event.key === "Enter") {
            event.stopPropagation();
            event.preventDefault();
            if (!event.repeat) target.click();
        }
    }, true);
    document.addEventListener("keyup", event => {
        if ((event.target as HTMLElement).matches?.(".scribli-canvas button[data-type^='canvas-'], .scribli-canvas__drag-handle, .scribli-canvas__resize")) {
            event.stopPropagation();
        }
    }, true);
    document.addEventListener("pointerdown", handleToolbarEvent, true);
    document.addEventListener("click", handleToolbarEvent, true);
    document.addEventListener("pointerdown", handleNodeClick, true);
    document.addEventListener("click", handleNodeClick, true);
    canvasToolbarDelegationWired = true;
};

const updateCanvasNodeSelection = (surfaceElement: HTMLElement, selectedNodeID?: string) => {
    surfaceElement.querySelectorAll(".scribli-canvas__node").forEach((nodeElement: HTMLElement) => {
        nodeElement.classList.toggle("scribli-canvas__node--selected", nodeElement.dataset.nodeId === selectedNodeID);
    });
};

const isCanvasNodeControlTarget = (target: HTMLElement, nodeElement: HTMLElement) => {
    const typedElement = target.closest("[data-type]");
    if (typedElement && nodeElement.contains(typedElement)) {
        return true;
    }
    const formElement = target.closest("input, textarea, select");
    if (formElement && nodeElement.contains(formElement)) {
        return true;
    }
    const editableElement = target.closest("[contenteditable=true], [contenteditable='plaintext-only']");
    return !!editableElement && nodeElement.contains(editableElement);
};

const resolveCanvasRuntime = async (surfaceElement: HTMLElement) => {
    const runtime = canvasRuntime.get(surfaceElement);
    if (runtime?.id) {
        return runtime;
    }
    const blockElement = currentCanvasBlock(surfaceElement, runtime?.blockElement);
    if (!blockElement) {
        return runtime || {canvas: {nodes: [], edges: []}};
    }
    const loaded = await loadCanvas(blockElement);
    const resolved = {
        canvas: normalizeCanvasPayload(loaded.canvas),
        id: loaded.id,
        blockElement,
        placeholder: loaded.placeholder,
    };
    canvasRuntime.set(surfaceElement, resolved);
    return resolved;
};

const loadStoredCanvas = async (id: string, fallback: ICanvasPayload, blockElement?: HTMLElement) => {
    const response = await canvasCall(blockElement, {action: "get", id});
    if (response.code !== 0 || response.data?.isError) {
        throw new Error(response.msg || lang("canvasLoadFailed", "Canvas load failed"));
    }
    return normalizeCanvasPayload(response.data?.structuredContent?.canvas || fallback);
};

const handleCanvasCommand = async (surfaceElement: HTMLElement, canvas: ICanvasPayload, id: string | undefined, blockElement: HTMLElement | undefined, target: HTMLElement, placeholder = false) => {
    const state = canvasState(surfaceElement);
    const type = target.dataset.type || "";
    const isPlaceholder = placeholder || (!id && (canvas.nodes || []).length === 0 && (canvas.edges || []).length === 0);
    if (type === "canvas-create") {
        await createCanvasFromPlaceholder(surfaceElement, blockElement);
        return;
    }
    if (type === "canvas-create-template") {
        await createCanvasFromPlaceholder(surfaceElement, blockElement, templateCanvas(target.dataset.template || ""));
        return;
    }
    if (type === "canvas-library") {
        state.panel = state.panel === "library" ? undefined : "library";
        renderCanvasSurface(surfaceElement, canvas, id, blockElement, isPlaceholder);
        return;
    }
    if (type === "canvas-import") {
        (surfaceElement.querySelector('[data-type="canvas-import-file"]') as HTMLInputElement)?.click();
        return;
    }
    if (type === "canvas-close-panel") {
        state.panel = undefined;
        renderCanvasSurface(surfaceElement, canvas, id, blockElement, isPlaceholder);
        return;
    }
    if (type === "canvas-open-library") {
        await openCanvasFromLibrary(surfaceElement, target.dataset.id || "");
        return;
    }
    if (!id) {
        return;
    }
    switch (type) {
        case "canvas-ink": {
            if (!canEditCanvasColors(blockElement)) return;
            const nodeID = target.closest(".scribli-canvas__node")?.getAttribute("data-node-id");
            const node = canvas.nodes.find(n => n.id === nodeID);
            if (nodeID && !node?.scribli?.ink) return;
            editInk(node?.scribli?.ink || {width: 960, height: 540, strokes: []}, async ink => {
                if (!surfaceElement.isConnected || !canEditCanvasColors(blockElement) ||
                    canvasRuntime.get(surfaceElement)?.id !== id || (!drafts.has(blockElement) && !canvasRevisions.get(canvas))) return false;
                const next = cloneCanvas(canvas);
                if (node) {
                    next.nodes.find(n => n.id === nodeID).scribli.ink = ink;
                } else {
                    next.nodes.push({id: Lute.NewNodeID(), type: "text", text: window.scribli.languages.canvasInk,
                        ...nextNodePosition(next.nodes), width: 420, height: 270, scribli: {kind: "ink", ink}});
                }
                return persistCanvas(surfaceElement, next, id, blockElement, canvas);
            });
            return;
        }
        case "canvas-style":
            if (canEditCanvasColors(blockElement)) openCanvasStyle(surfaceElement, canvas, id, blockElement);
            return;
        case "canvas-add-text":
            await addTextNode(surfaceElement, canvas, id, blockElement);
            return;
        case "canvas-add-document":
            await addScribliNodeFromPrompt(surfaceElement, canvas, id, blockElement, "document");
            return;
        case "canvas-add-block":
            await addScribliNodeFromPrompt(surfaceElement, canvas, id, blockElement, "block");
            return;
        case "canvas-add-asset":
            await addScribliNodeFromPrompt(surfaceElement, canvas, id, blockElement, "asset");
            return;
        case "canvas-add-query":
            await addScribliNodeFromPrompt(surfaceElement, canvas, id, blockElement, "query");
            return;
        case "canvas-add-database":
            await addScribliNodeFromPrompt(surfaceElement, canvas, id, blockElement, "database");
            return;
        case "canvas-add-record":
            await linkCanvasRecord(surfaceElement, canvas, id, blockElement);
            return;
        case "canvas-connect":
            if (!canEditCanvasColors(blockElement)) return;
            state.connectFromID = state.connectFromID === undefined ? "" : undefined;
            target.classList.toggle("scribli-canvas__toolbar-button--active", state.connectFromID !== undefined);
            target.setAttribute("aria-pressed", String(state.connectFromID !== undefined));
            surfaceElement.querySelector(".scribli-canvas__node--connecting")?.classList.remove("scribli-canvas__node--connecting");
            if (target === document.activeElement && state.connectFromID !== undefined) {
                surfaceElement.querySelector<HTMLElement>(".scribli-canvas__drag-handle")?.focus();
            }
            return;
        case "canvas-duplicate":
            await duplicateSelectedNode(surfaceElement, canvas, id, blockElement);
            return;
        case "canvas-delete":
            await deleteSelectedNode(surfaceElement, canvas, id, blockElement);
            return;
        case "canvas-undo":
            await undoCanvas(surfaceElement, id, blockElement);
            return;
        case "canvas-templates":
            state.panel = state.panel === "templates" ? undefined : "templates";
            renderCanvasSurface(surfaceElement, canvas, id, blockElement);
            return;
        case "canvas-apply-template":
            await appendTemplate(surfaceElement, canvas, id, blockElement, target.dataset.template || "");
            return;
        case "canvas-export":
            exportCanvas(id, canvas);
            return;
        case "canvas-zoom-in":
        case "canvas-zoom-out":
        case "canvas-reset-view": {
            if (type === "canvas-reset-view") {
                state.scale = 1;
                state.panX = state.panY = 0;
            } else {
                state.scale = clampScale(state.scale + (type === "canvas-zoom-in" ? 0.1 : -0.1));
            }
            const stage = surfaceElement.querySelector<HTMLElement>(".scribli-canvas__stage");
            stage.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.scale})`;
            surfaceElement.querySelector(".scribli-canvas__zoom").textContent = `${Math.round(state.scale * 100)}%`;
            return;
        }
    }
};

const createCanvasFromPlaceholder = async (surfaceElement: HTMLElement, blockElement?: HTMLElement, initialCanvas?: ICanvasPayload) => {
    blockElement = currentCanvasBlock(surfaceElement, blockElement);
    if (!blockElement) {
        return;
    }
    const buttonElement = surfaceElement.querySelector('[data-type="canvas-create"]') as HTMLButtonElement;
    if (buttonElement) {
        buttonElement.disabled = true;
    }
    try {
        const response = await canvasCall(blockElement, {
            action: "create",
            title: initialCanvas?.scribli?.title || lang("canvas", "Canvas"),
            canvas: initialCanvas,
        });
        if (response.code !== 0 || response.data?.isError) {
            throw new Error(response.msg || lang("canvasCreateFailed", "Canvas create failed"));
        }
        const structured = response.data?.structuredContent || {};
        const boundBlock = await bindCanvasToBlock(blockElement, structured.id);
        const currentBlock = currentCanvasBlock(surfaceElement, boundBlock, structured.id) || boundBlock;
        const currentSurface = currentCanvasSurface(surfaceElement, currentBlock);
        renderCanvasSurface(currentSurface, structured.canvas || {nodes: [], edges: []}, structured.id, currentBlock);
    } catch (error) {
        if (buttonElement) buttonElement.disabled = false;
        showCanvasError(surfaceElement, error instanceof Error ? error.message : lang("canvasCreateFailed", "Canvas create failed"));
    }
};

const bindCanvasToBlock = async (blockElement: HTMLElement, id: string) => {
    if (!id) {
        throw new Error(lang("canvasCreateFailed", "Canvas create failed"));
    }
    const markdown = `\`\`\`scribli-canvas\n${id}\n\`\`\``;
    const updateResponse = await fetchSyncPost("/api/block/updateBlock", {
        id: blockElement.getAttribute("data-node-id"),
        dataType: "markdown",
        data: markdown,
    });
    if (updateResponse.code !== 0) {
        throw new Error(updateResponse.msg || lang("canvasCreateFailed", "Canvas create failed"));
    }
    const operation = updateResponse.data?.[0]?.doOperations?.find((item: IOperation) =>
        item.action === "update" && item.id === blockElement.getAttribute("data-node-id") && item.data
    );
    if (operation?.data) {
        const template = document.createElement("template");
        template.innerHTML = operation.data.trim();
        const nextBlock = template.content.firstElementChild as HTMLElement;
        if (nextBlock) {
            blockElement.setAttribute("updated", nextBlock.getAttribute("updated") || blockElement.getAttribute("updated") || "");
            blockElement.setAttribute("data-content", id);
            blockElement.setAttribute("data-subtype", "scribli-canvas");
            blockElement.setAttribute("data-render", "true");
            blockElement.classList.remove("code-block");
            blockElement.classList.add("render-node");
            blockElement.innerHTML = `${blockElement.firstElementChild?.outerHTML || ""}<div><div class="scribli-canvas"></div></div><div class="protyle-attr" contenteditable="false">${Constants.ZWSP}</div>`;
            return blockElement;
        }
    }
    blockElement.setAttribute("data-content", id);
    return blockElement;
};

const currentCanvasBlock = (surfaceElement: HTMLElement, blockElement?: HTMLElement, blockID?: string) => {
    const closestBlock = surfaceElement.closest(".protyle-wysiwyg [data-node-id][data-type]") as HTMLElement | null;
    const isEditableBlock = (element?: Element | null): boolean => isEditableCanvasBlock(element);
    if (!blockID && closestBlock && isEditableBlock(closestBlock)) {
        return closestBlock;
    }
    if (blockElement && isEditableBlock(blockElement)) {
        return blockElement;
    }
    if (closestBlock && isEditableBlock(closestBlock)) {
        return closestBlock;
    }
    const id = blockID || blockElement?.getAttribute("data-node-id") || closestBlock?.getAttribute("data-node-id") || surfaceElement.closest("[data-node-id]")?.getAttribute("data-node-id") || "";
    if (!id) {
        return blockElement;
    }
    const selector = `[data-node-id="${escapeSelector(id)}"][data-type]`;
    const roots = [
        blockElement?.closest(".protyle-wysiwyg"),
        surfaceElement.closest(".protyle-wysiwyg"),
        document.querySelector(".layout__wnd--active .protyle-wysiwyg"),
        document,
    ].filter(Boolean) as Array<Element | Document>;
    for (const root of roots) {
        const candidates = Array.from(root.querySelectorAll(selector)) as HTMLElement[];
        const visibleBlock = candidates.find((candidate) => isEditableCanvasBlock(candidate) && candidate.getBoundingClientRect().width > 0);
        if (visibleBlock) {
            return visibleBlock;
        }
        const editableBlock = candidates.find(isEditableCanvasBlock);
        if (editableBlock) {
            return editableBlock;
        }
    }
    return blockElement;
};

const currentCanvasSurface = (surfaceElement: HTMLElement, blockElement?: HTMLElement) => {
    const blockSurface = blockElement?.querySelector(":scope > div > .scribli-canvas") as HTMLElement;
    if (blockSurface) {
        return blockSurface;
    }
    return blockElement?.querySelector(".scribli-canvas") as HTMLElement || surfaceElement;
};

const isEditableCanvasBlock = (element?: Element | null): element is HTMLElement => {
    return !!element && element instanceof HTMLElement &&
        element.isConnected &&
        !!element.closest(".protyle-wysiwyg") &&
        !!element.getAttribute("data-node-id") &&
        !!element.getAttribute("data-type") &&
        !element.classList.contains("protyle-breadcrumb__item") &&
        !element.closest(".popover__block");
};

const escapeSelector = (value: string) => {
    return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(value) : value.replace(/["\\]/g, "\\$&");
};

const addTextNode = async (surfaceElement: HTMLElement, canvas: ICanvasPayload, id: string, blockElement?: HTMLElement) => {
    const text = await canvasInputDialog(lang("canvasTextPrompt", "Text"), lang("new", "New") + " " + lang("text", "Text"));
    if (text === null) {
        return;
    }
    const latestCanvas = await loadStoredCanvas(id, canvas, blockElement);
    const previous = cloneCanvas(latestCanvas);
    const nodes = latestCanvas.nodes || [];
    nodes.push({
        id: Lute.NewNodeID(),
        type: "text",
        text,
        ...nextNodePosition(nodes),
        width: 260,
        height: 140,
    });
    latestCanvas.nodes = nodes;
    await persistCanvas(surfaceElement, latestCanvas, id, blockElement, previous);
};

const addScribliNodeFromPrompt = async (surfaceElement: HTMLElement, canvas: ICanvasPayload, id: string, blockElement: HTMLElement | undefined, kind: string) => {
    const reference = kind === "query" ? null : await pickCanvasReference(kind, blockElement?.dataset.nodeId, !drafts.has(blockElement));
    const value = kind === "query" ? await canvasInputDialog(scribliNodeValueLabel(kind)) : reference?.value;
    if (!value) {
        return;
    }
    const label = reference?.label || value;
    const latestCanvas = await loadStoredCanvas(id, canvas, blockElement);
    const position = nextNodePosition(latestCanvas.nodes || []);
    if (drafts.has(blockElement)) {
        const previous = cloneCanvas(latestCanvas);
        const node: ICanvasNode = {id: Lute.NewNodeID(), type: kind === "asset" ? "file" : "text",
            text: label, scribli: {kind, label}, ...position, width: DEFAULT_NODE_WIDTH, height: DEFAULT_NODE_HEIGHT};
        applyScribliNodeValue(node, kind, value, reference?.refID);
        latestCanvas.nodes.push(node);
        await persistCanvas(surfaceElement, latestCanvas, id, blockElement, previous);
        return;
    }
    const args: Record<string, any> = {
        action: "add_scribli_node",
        revision: canvasRevisions.get(latestCanvas),
        id,
        kind,
        label,
        x: position.x,
        y: position.y,
        width: DEFAULT_NODE_WIDTH,
        height: DEFAULT_NODE_HEIGHT,
    };
    if (kind === "asset") {
        args.assetPath = value;
    } else if (kind === "query") {
        args.query = value;
    } else if (kind === "database") {
        args.databaseID = value;
        args.refID = reference?.refID;
    } else {
        args.refID = value;
    }
    const previous = cloneCanvas(latestCanvas);
    const response = await canvasCall(blockElement, args);
    if (response.code === 0 && !response.data?.isError) {
        pushCanvasHistory(surfaceElement, previous);
        renderCanvasSurface(surfaceElement, response.data?.structuredContent?.canvas || canvas, id, blockElement);
    }
};

const linkCanvasRecord = async (surface: HTMLElement, canvas: ICanvasPayload, id: string, block: HTMLElement, replaceNode?: string) => {
    if (!block?.dataset.nodeId || drafts.has(block) || !canEditCanvasColors(block)) return;
    const revision = canvasRevisions.get(canvas);
    if (!revision) return showCanvasError(surface, window.scribli.languages.canvasConflict);
    const reference = await pickCanvasReference("record", block.dataset.nodeId, false, id);
    if (!reference || !surface.isConnected || !canEditCanvasColors(block) || canvasRuntime.get(surface)?.id !== id) return;
    const position = replaceNode ? {} : nextNodePosition(canvas.nodes || []);
    const response = await canvasCall(block, {action: "link_record", id, revision, refID: reference.value,
        scan: reference.scan, search: reference.search, replaceNode, ...position});
    if (response.code !== 0 || response.data?.isError) {
        return showCanvasError(surface, response.msg || window.scribli.languages.canvasConflict);
    }
    pushCanvasHistory(surface, canvas);
    renderCanvasSurface(surface, response.data.structuredContent.canvas, id, block);
};

const editScribliNodeInfo = async (surfaceElement: HTMLElement, canvas: ICanvasPayload, id: string, blockElement: HTMLElement | undefined, nodeID: string) => {
    if (!nodeID) {
        return;
    }
    if (canvas.nodes?.find(item => item.id === nodeID)?.scribli?.kind === "record") {
        return linkCanvasRecord(surfaceElement, canvas, id, blockElement, nodeID);
    }
    const latestCanvas = await loadStoredCanvas(id, canvas, blockElement);
    const node = (latestCanvas.nodes || []).find((item) => item.id === nodeID);
    if (!node) {
        return;
    }
    const kind = node.scribli?.kind || node.type || "text";
    if (!canEditScribliNodeInfo(node, kind)) {
        return;
    }
    const reference = kind === "query" ? null : await pickCanvasReference(kind === "executable_output" ? "block" : kind, blockElement?.dataset.nodeId, !drafts.has(blockElement));
    const nextValue = kind === "query" ? await canvasInputDialog(scribliNodeValueLabel(kind), scribliNodeCurrentValue(node, kind)) : reference?.value;
    if (!nextValue?.trim()) {
        return;
    }
    const currentLabel = node.scribli?.label || firstLine(node.text) || scribliNodeCurrentValue(node, kind);
    const nextLabel = reference?.label || (kind === "query" ? await canvasInputDialog(lang("canvasLabelPrompt", "Label"), currentLabel) : currentLabel);
    if (nextLabel === null) {
        return;
    }
    const previous = cloneCanvas(latestCanvas);
    if (!node.scribli) {
        node.scribli = {};
    }
    node.scribli.kind = kind;
    node.scribli.label = nextLabel.trim() || nextValue.trim();
    node.text = node.scribli.label;
    applyScribliNodeValue(node, kind, nextValue.trim(), reference?.refID);
    await persistCanvas(surfaceElement, latestCanvas, id, blockElement, previous);
};

const scribliNodeValueLabel = (kind: string) => {
    return {
        document: lang("canvasDocumentPrompt", "Document ID"),
        block: lang("canvasBlockPrompt", "Block ID"),
        executable_output: lang("canvasBlockPrompt", "Block ID"),
        asset: lang("canvasAssetPrompt", "Asset path"),
        query: lang("canvasQueryPrompt", "Search query"),
        database: lang("canvasDatabasePrompt", "Database ID"),
    }[kind] || kind;
};

const scribliNodeCurrentValue = (node: ICanvasNode, kind: string) => {
    if (kind === "asset") {
        return node.file || node.scribli?.assetPath || "";
    }
    if (kind === "query") {
        return node.scribli?.query || "";
    }
    if (kind === "database") {
        return node.scribli?.refID || node.scribli?.databaseID || "";
    }
    return node.scribli?.refID || "";
};

const applyScribliNodeValue = (node: ICanvasNode, kind: string, value: string, refID?: string) => {
    if (!node.scribli) {
        node.scribli = {};
    }
    if (kind === "asset") {
        node.file = value;
        node.scribli.assetPath = value;
    } else if (kind === "query") {
        node.scribli.query = value;
    } else if (kind === "database") {
        if (node.scribli.databaseID !== value) delete node.scribli.viewID;
        node.scribli.databaseID = value;
        node.scribli.refID = refID;
    } else {
        node.scribli.refID = value;
    }
};

const canEditScribliNodeInfo = (node: ICanvasNode, kind: string) => {
    if (!node.scribli) {
        return false;
    }
    return ["document", "block", "executable_output", "asset", "query", "database", "record"].includes(kind);
};

const canvasInputDialog = (title: string, value = ""): Promise<string | null> => {
    return new Promise((resolve) => {
        let settled = false;
        const dialog = new Dialog({
            title,
            content: `<div class="b3-dialog__content">
    <input class="b3-text-field fn__block" data-type="canvas-prompt-input" value="${escapeAttr(value)}">
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel" data-type="canvas-prompt-cancel">${escapeHtml(lang("cancel", "Cancel"))}</button>
    <button class="b3-button b3-button--text" data-type="canvas-prompt-confirm">${escapeHtml(lang("confirm", "Confirm"))}</button>
</div>`,
            width: "420px",
            destroyCallback: () => {
                if (!settled) {
                    resolve(null);
                }
            },
        });
        const inputElement = dialog.element.querySelector('[data-type="canvas-prompt-input"]') as HTMLInputElement;
        const finish = (nextValue: string | null) => {
            settled = true;
            resolve(nextValue);
            dialog.destroy();
        };
        dialog.element.querySelector('[data-type="canvas-prompt-confirm"]')?.addEventListener("click", () => finish(inputElement.value));
        dialog.element.querySelector('[data-type="canvas-prompt-cancel"]')?.addEventListener("click", () => finish(null));
        dialog.bindInput(inputElement, () => finish(inputElement.value));
        inputElement.select();
    });
};

const appendTemplate = async (surfaceElement: HTMLElement, canvas: ICanvasPayload, id: string, blockElement: HTMLElement | undefined, templateID: string) => {
    const template = templateCanvas(templateID);
    if (!template) {
        return;
    }
    const latestCanvas = await loadStoredCanvas(id, canvas, blockElement);
    const previous = cloneCanvas(latestCanvas);
    const offset = (latestCanvas.nodes || []).length * 24;
    const nextNodes = (latestCanvas.nodes || []).concat((template.nodes || []).map((node) => ({
        ...cloneNode(node),
        id: Lute.NewNodeID(),
        x: numberValue(node.x, 0) + offset,
        y: numberValue(node.y, 0) + offset,
    })));
    const idMap = new Map<string, string>();
    (template.nodes || []).forEach((node, index) => idMap.set(node.id, nextNodes[(latestCanvas.nodes || []).length + index].id));
    const nextEdges = (latestCanvas.edges || []).concat((template.edges || []).map((edge) => ({
        ...edge,
        id: Lute.NewNodeID(),
        fromNode: idMap.get(edge.fromNode) || edge.fromNode,
        toNode: idMap.get(edge.toNode) || edge.toNode,
    })));
    latestCanvas.nodes = nextNodes;
    latestCanvas.edges = nextEdges;
    await persistCanvas(surfaceElement, latestCanvas, id, blockElement, previous);
};

const duplicateSelectedNode = async (surfaceElement: HTMLElement, canvas: ICanvasPayload, id: string, blockElement?: HTMLElement) => {
    const state = canvasState(surfaceElement);
    const latestCanvas = await loadStoredCanvas(id, canvas, blockElement);
    const node = (latestCanvas.nodes || []).find((item) => item.id === state.selectedNodeID);
    if (!node) {
        return;
    }
    const previous = cloneCanvas(latestCanvas);
    const clone = cloneNode(node);
    clone.id = Lute.NewNodeID();
    Object.assign(clone, nextNodePosition(latestCanvas.nodes, numberValue(node.x, 0) + 36, numberValue(node.y, 0) + 36));
    latestCanvas.nodes = (latestCanvas.nodes || []).concat(clone);
    state.selectedNodeID = clone.id;
    await persistCanvas(surfaceElement, latestCanvas, id, blockElement, previous);
};

const wireCanvasTextEditing = (surfaceElement: HTMLElement, canvas: ICanvasPayload, id?: string, blockElement?: HTMLElement) => {
    const editors = surfaceElement.querySelectorAll<InlineTextEditorElement>('[data-type="canvas-inline-text-editor"]');
    let saving: InlineTextEditorElement;
    let destination: InlineTextEditorElement;
    editors.forEach(editorElement => {
        const nodeID = editorElement.dataset.nodeId || "";
        const original = canvas.nodes.find(node => node.id === nodeID);
        let finishPromise: Promise<boolean>;
        let rejected = false;
        const finish = async (save: boolean, explicit = false) => {
            if (finishPromise) return finishPromise;
            if (!id || !editorElement.isConnected) return false;
            if (save && editorElement.value === editorElement.defaultValue) return true;
            if (save && (rejected && !explicit || !canEditCanvasColors(blockElement))) return false;
            const text = editorElement.value;
            saving = editorElement;
            destination = document.activeElement === editorElement ? editorElement : undefined;
            editorElement.setAttribute("aria-busy", "true");
            editors.forEach(item => item.readOnly = true);
            finishPromise = (async () => {
                const latest = await loadStoredCanvas(id, canvas, blockElement);
                if (!editorElement.isConnected) return false;
                const node = latest.nodes.find(item => item.id === nodeID);
                if (!save || node && (node.text || "") === text) {
                    renderCanvasSurface(surfaceElement, latest, id, blockElement);
                    return true;
                }
                if (!canEditCanvasColors(blockElement)) throw new Error(window.scribli.languages.canvasTextPending);
                if (!node || !original || (node.text || "") !== (original.text || "") ||
                    node.type !== original.type || node.scribli?.kind !== original.scribli?.kind ||
                    node.scribli?.label !== original.scribli?.label) {
                    throw new Error(window.scribli.languages.canvasTextConflict);
                }
                const previous = cloneCanvas(latest);
                node.text = text;
                if (node.scribli?.kind === "text") node.scribli.label = firstLine(text);
                const saved = await persistCanvas(surfaceElement, latest, id, blockElement, previous);
                if (!saved && !surfaceElement.querySelector('[role="alert"]')) throw new Error(window.scribli.languages.canvasTextPending);
                return saved;
            })().catch(error => {
                if (editorElement.isConnected) showCanvasError(surfaceElement, error.message || window.scribli.languages.canvasLoadFailed);
                return false;
            }).then(saved => {
                rejected = !saved;
                if (!saved && editorElement.isConnected) {
                    editorElement.setAttribute("aria-invalid", "true");
                    const alert = surfaceElement.querySelector('[role="alert"]');
                    if (alert) {
                        const retry = document.createElement("button");
                        retry.className = "b3-button b3-button--outline";
                        retry.textContent = window.scribli.languages.retry;
                        retry.onclick = () => { void finish(true, true); };
                        alert.append(" ", retry);
                    }
                }
                if (destination && document.activeElement === document.body) {
                    const target = surfaceElement.querySelector<HTMLTextAreaElement>(`.scribli-canvas__text-inline[data-node-id="${CSS.escape(destination.dataset.nodeId)}"]`);
                    target?.focus();
                    if (target?.value === destination.value) target.setSelectionRange(destination.selectionStart, destination.selectionEnd);
                } else if (!saved && destination && destination === document.activeElement) {
                    editorElement.focus();
                }
                return saved;
            }).finally(() => {
                finishPromise = undefined;
                saving = undefined;
                destination = undefined;
                editorElement.removeAttribute("aria-busy");
                if (editorElement.isConnected) syncCanvasLock(surfaceElement);
            });
            return finishPromise;
        };
        editorElement.scribliFinishTextEdit = finish;
        editorElement.addEventListener("input", () => {
            rejected = false;
            editorElement.removeAttribute("aria-invalid");
            surfaceElement.querySelector('[role="alert"]')?.remove();
        });
        editorElement.addEventListener("focus", () => {
            if (saving) {
                destination = editorElement;
                return;
            }
            const pending = pendingText(surfaceElement);
            if (pending && pending !== editorElement) pending.focus();
        });
        ["keydown", "keyup", "beforeinput", "input", "compositionstart", "compositionend", "paste", "pointerdown", "mousedown", "click"].forEach((eventName) => {
            editorElement.addEventListener(eventName, (event) => {
                event.stopPropagation();
            });
        });
        editorElement.addEventListener("keydown", (event) => {
            if (event.isComposing) return;
            if (event.key === "Escape") {
                event.preventDefault();
                if (!event.repeat) void finish(false);
            } else if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                event.preventDefault();
                if (!event.repeat) void finish(true, true);
            }
        });
        editorElement.addEventListener("blur", event => {
            if (saving) {
                // Chromium fires blur before detaching a focused card on redraw.
                if (destination === editorElement && event.relatedTarget) destination = undefined;
                return;
            }
            void finish(true);
        });
    });
};

const deleteSelectedNode = async (surfaceElement: HTMLElement, canvas: ICanvasPayload, id: string, blockElement?: HTMLElement) => {
    const state = canvasState(surfaceElement);
    const selectedID = state.selectedNodeID;
    if (!selectedID) {
        return;
    }
    const latestCanvas = await loadStoredCanvas(id, canvas, blockElement);
    const previous = cloneCanvas(latestCanvas);
    latestCanvas.nodes = (latestCanvas.nodes || []).filter((node) => node.id !== selectedID);
    latestCanvas.edges = (latestCanvas.edges || []).filter((edge) => edge.fromNode !== selectedID && edge.toNode !== selectedID);
    state.selectedNodeID = undefined;
    state.connectFromID = undefined;
    await persistCanvas(surfaceElement, latestCanvas, id, blockElement, previous);
};

const openCanvasStyle = (surface: HTMLElement, canvas: ICanvasPayload, id: string, block: HTMLElement) => {
    const l = window.scribli.languages;
    const close = (): void => dialog.destroy();
    const dialog = new Dialog({title: l.canvasStyle, width: "min(440px, 94vw)",
        destroyCallback: () => window.removeEventListener("scribli:closeNotebook", close),
        content: `<div class="b3-dialog__content canvas-style"><div role="alert" class="ft__error"></div></div>
        <div class="b3-dialog__action"><button class="b3-button b3-button--cancel">${l.cancel}</button>
        <button class="b3-button">${l.apply}</button></div>`});
    window.addEventListener("scribli:closeNotebook", close);
    const root = dialog.element.querySelector<HTMLElement>(".canvas-style");
    const [cancel, apply] = Array.from(dialog.element.querySelectorAll<HTMLButtonElement>(".b3-dialog__action button"));
    cancel.onclick = () => dialog.destroy();
    const control = <T extends HTMLSelectElement | HTMLInputElement>(name: string, el: T) => {
        const label = document.createElement("label");
        label.className = "fn__flex fn__flex-center";
        label.textContent = name;
        el.setAttribute("aria-label", name);
        el.className = el instanceof HTMLSelectElement ? "b3-select" : "b3-text-field";
        el.style.cssText = "max-width:62%;margin:6px 0 6px auto";
        label.append(el);
        root.append(label);
        return el;
    };
    const pick = (name: string, options: Record<string, string>) => {
        const select = control(name, document.createElement("select"));
        for (const [value, text] of Object.entries(options)) select.add(new Option(text, value));
        return select;
    };
    const items = pick(l.canvasStyleItem, {});
    const titles = new Map(canvas.nodes.map(n => [n.id, n.scribli?.label || firstLine(n.text) || n.file || n.id]));
    canvas.nodes.forEach((n, i) => items.add(new Option(titles.get(n.id), `n${i}`)));
    canvas.edges.forEach((e, i) => items.add(new Option(`${titles.get(e.fromNode) || e.fromNode} → ${titles.get(e.toNode) || e.toNode}`, `e${i}`)));
    const shape = pick(l.canvasShape, {card: l.canvasCard, round: l.canvasRound, ellipse: l.canvasEllipse, diamond: l.canvasDiamond});
    const label = control(l.canvasConnectorLabel, document.createElement("input"));
    label.maxLength = 128;
    const ends = {none: l.canvasNone, arrow: l.canvasArrow};
    const start = pick(l.canvasStart, ends);
    const end = pick(l.canvasEnd, ends);
    const stroke = pick(l.canvasStroke, {solid: l.canvasSolid, dashed: l.canvasDashed, dotted: l.canvasDotted});
    const width = pick(l.canvasWeight, Object.fromEntries(Array.from({length: 8}, (_, i) => [i + 1, `${i + 1} px`])));
    const selected = canvas.nodes.findIndex(n => n.id === canvasState(surface).selectedNodeID);
    if (selected >= 0) items.value = `n${selected}`;
    const load = () => {
        const index = Number(items.value.slice(1));
        const edge = items.value.startsWith("e") && canvas.edges[index];
        shape.parentElement.hidden = !!edge;
        for (const el of [label, start, end, stroke, width]) el.parentElement.hidden = !edge;
        if (edge) {
            label.value = edge.label || "";
            start.value = edge.fromEnd || "none";
            end.value = edge.toEnd || "none";
            stroke.value = edge.scribli?.stroke || "solid";
            width.value = String(edge.scribli?.width || 2);
        } else shape.value = canvas.nodes[index]?.scribli?.shape || "card";
        apply.disabled = !items.value;
    };
    items.onchange = load;
    load();
    apply.onclick = async () => {
        if (!canEditCanvasColors(block) || !surface.isConnected || canvasRuntime.get(surface)?.id !== id) return dialog.destroy();
        apply.disabled = true;
        const next = cloneCanvas(canvas);
        const index = Number(items.value.slice(1));
        const edge = items.value.startsWith("e") ? next.edges[index] : undefined;
        const node = next.nodes[index];
        const style = edge ? {edge: edge.id, label: label.value, fromEnd: start.value, toEnd: end.value, stroke: stroke.value, width: Number(width.value)} :
            {node: node.id, shape: shape.value};
        try {
            if (drafts.has(block) || !(edge || node).id) {
                if (edge) {
                    edge.id ||= Lute.NewNodeID();
                    edge.label = label.value;
                    edge.fromEnd = start.value;
                    edge.toEnd = end.value;
                    edge.scribli = {...edge.scribli, stroke: stroke.value, width: Number(width.value)};
                } else node.scribli = {...node.scribli, shape: shape.value};
                if (!await persistCanvas(surface, next, id, block, canvas)) throw new Error(l.canvasConflict);
            } else {
                const response = await canvasCall(block, {action: "style", id, revision: canvasRevisions.get(canvas), style});
                if (response.code || response.data?.isError) throw new Error(response.msg || l.canvasConflict);
                pushCanvasHistory(surface, canvas);
                renderCanvasSurface(surface, response.data.structuredContent.canvas, id, block);
            }
            dialog.destroy();
        } catch (error) {
            root.querySelector("[role=alert]").textContent = error.message;
            apply.disabled = false;
        }
    };
    items.focus();
};

const undoCanvas = async (surfaceElement: HTMLElement, id: string, blockElement?: HTMLElement) => {
    const state = canvasState(surfaceElement);
    const previous = state.history.at(-1);
    if (!previous) {
        return;
    }
    state.selectedNodeID = undefined;
    state.connectFromID = undefined;
    if (await persistCanvas(surfaceElement, previous, id, blockElement, undefined, false)) state.history.pop();
};

const persistCanvas = async (surfaceElement: HTMLElement, canvas: ICanvasPayload, id: string, blockElement: HTMLElement | undefined, previous?: ICanvasPayload, pushHistory = true) => {
    if (!canEditCanvasColors(blockElement)) return false;
    canvas = normalizeCanvasPayload(canvas);
    const revision = canvasRevisions.get(previous || canvasRuntime.get(surfaceElement)?.canvas);
    let response: Awaited<ReturnType<typeof canvasCall>>;
    try {
        response = await canvasCall(blockElement, {action: "update", id, canvas, revision});
    } catch (error) {
        showCanvasError(surfaceElement, error.message || lang("canvasConflict", "Canvas changed; reload before saving"));
        return false;
    }
    if (response.code === 0 && !response.data?.isError) {
        if (pushHistory && previous) {
            pushCanvasHistory(surfaceElement, previous);
        }
        renderCanvasSurface(surfaceElement, response.data?.structuredContent?.canvas || canvas, id, blockElement);
        return true;
    }
    showCanvasError(surfaceElement, response.msg || lang("canvasConflict", "Canvas changed; reload before saving"));
    return false;
};

const showCanvasError = (surfaceElement: HTMLElement, message: string) => {
    const error = document.createElement("div");
    error.setAttribute("role", "alert");
    error.textContent = message;
    surfaceElement.querySelector("[role=alert]")?.remove();
    surfaceElement.prepend(error);
};

const pushCanvasHistory = (surfaceElement: HTMLElement, canvas: ICanvasPayload) => {
    const state = canvasState(surfaceElement);
    if (canvasRevisions.get(canvas) !== canvasRevisions.get(canvasRuntime.get(surfaceElement)?.canvas)) state.history = [];
    state.history.push(cloneCanvas(canvas));
    if (state.history.length > 30) {
        state.history.shift();
    }
};

const cancelConnection = (surface: HTMLElement) => {
    canvasState(surface).connectFromID = undefined;
    const button = surface.querySelector('[data-type="canvas-connect"]');
    button?.classList.remove("scribli-canvas__toolbar-button--active");
    button?.setAttribute("aria-pressed", "false");
    surface.querySelector(".scribli-canvas__node--connecting")?.classList.remove("scribli-canvas__node--connecting");
};

const connectNode = async (surfaceElement: HTMLElement, canvas: ICanvasPayload, id: string, blockElement: HTMLElement | undefined, nodeID: string) => {
    if (!canEditCanvasColors(blockElement) || surfaceElement.hasAttribute("aria-busy")) return;
    const state = canvasState(surfaceElement);
    if (!state.connectFromID) {
        state.connectFromID = nodeID;
        state.selectedNodeID = nodeID;
        updateCanvasNodeSelection(surfaceElement, nodeID);
        surfaceElement.querySelector(`.scribli-canvas__node[data-node-id="${CSS.escape(nodeID)}"]`)?.classList.add("scribli-canvas__node--connecting");
        return;
    }
    if (state.connectFromID === nodeID) {
        cancelConnection(surfaceElement);
        return;
    }
    const from = state.connectFromID;
    const latestCanvas = cloneCanvas(canvas);
    latestCanvas.edges = (latestCanvas.edges || []).concat({
        id: Lute.NewNodeID(),
        fromNode: state.connectFromID,
        toNode: nodeID,
    });
    cancelConnection(surfaceElement);
    surfaceElement.setAttribute("aria-busy", "true");
    try {
        const saved = await persistCanvas(surfaceElement, latestCanvas, id, blockElement, canvas);
        if (!saved && canEditCanvasColors(blockElement) && canvasRuntime.get(surfaceElement)?.canvas === canvas) {
            state.connectFromID = from;
            const button = surfaceElement.querySelector('[data-type="canvas-connect"]');
            button?.setAttribute("aria-pressed", "true");
            button?.classList.add("scribli-canvas__toolbar-button--active");
            surfaceElement.querySelector(`.scribli-canvas__node[data-node-id="${CSS.escape(from)}"]`)?.classList.add("scribli-canvas__node--connecting");
        }
    } finally {
        surfaceElement.removeAttribute("aria-busy");
    }
};

const openCanvasNode = async (buttonElement: HTMLElement) => {
    const nodeElement = buttonElement.closest(".scribli-canvas__node") as HTMLElement;
    if (!nodeElement) {
        return;
    }
    const kind = nodeElement.dataset.kind || "";
    const refID = nodeElement.dataset.refId || "";
    if (kind === "record") {
        const box = nodeElement.querySelector<HTMLElement>("[data-record-box]")?.dataset.recordBox;
        if (/^\d{14}-[a-z0-9]{7}$/.test(box || "") && /^record:\d{14}-[a-z0-9]{7}:\d{14}-[a-z0-9]{7}$/.test(refID)) {
            await openRecordPage(box, refID);
        }
        return;
    }
    if (["document", "block", "executable_output"].includes(kind) && refID) {
        window.openFileByURL(`scribli://blocks/${refID}?focus=1`);
        return;
    }
    if (kind === "database" && refID) {
        window.openFileByURL(`scribli://blocks/${refID}?focus=1`);
        return;
    }
    const app = window.scribli.ws?.app;
    if (!app) {
        return;
    }
    if (kind === "asset" && nodeElement.dataset.assetPath) {
        openAsset(app, nodeElement.dataset.assetPath, 1, "right");
        return;
    }
    if (kind === "query" && nodeElement.dataset.query) {
        await openSearch({app, hotkey: Constants.DIALOG_GLOBALSEARCH, key: nodeElement.dataset.query});
        return;
    }
    if (kind === "database") {
        if (nodeElement.dataset.databaseId) {
            await openSearch({app, hotkey: Constants.DIALOG_GLOBALSEARCH, key: nodeElement.dataset.databaseId});
        }
    }
};

const wireCanvasDragging = (surfaceElement: HTMLElement, canvas: ICanvasPayload, id?: string, blockElement?: HTMLElement) => {
    const cards = new Map(Array.from(surfaceElement.querySelectorAll<HTMLElement>(".scribli-canvas__node"), el => [el.dataset.nodeId, el] as const));
    const bounds = (n: ICanvasNode) => ({
        x: numberValue(n.x, 0), y: numberValue(n.y, 0),
        w: numberValue(n.width, DEFAULT_NODE_WIDTH), h: numberValue(n.height, DEFAULT_NODE_HEIGHT),
    });
    type Member = {element: HTMLElement; index: number; x: number; y: number};
    let active: {members: Member[]; startX: number; startY: number; dx: number; dy: number} | undefined;
    const handleDragMove = (event: PointerEvent | MouseEvent) => {
        if (!active) {
            return;
        }
        const scale = canvasState(surfaceElement).scale;
        active.dx = (event.clientX - active.startX) / scale;
        active.dy = (event.clientY - active.startY) / scale;
        for (const m of active.members) {
            m.element.style.left = `${m.x + active.dx}px`;
            m.element.style.top = `${m.y + active.dy}px`;
        }
    };
    const cancelDrag = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        void handleDragUp(event);
    };
    const handleDragUp = async (event: Event) => {
        if (!active) {
            return;
        }
        const {members, dx, dy} = active;
        active = undefined;
        document.removeEventListener("pointermove", handleDragMove, true);
        document.removeEventListener("pointerup", handleDragUp, true);
        document.removeEventListener("mousemove", handleDragMove, true);
        document.removeEventListener("mouseup", handleDragUp, true);
        document.removeEventListener("pointercancel", handleDragUp, true);
        document.removeEventListener("keydown", cancelDrag, true);
        if (!dx && !dy) return;
        try {
            if (id && (event.type === "pointerup" || event.type === "mouseup") && canvasRuntime.get(surfaceElement)?.canvas === canvas &&
                canEditCanvasColors(blockElement) && (drafts.has(blockElement) || canvasRevisions.has(canvas))) {
                const next = cloneCanvas(canvas);
                for (const m of members) {
                    next.nodes[m.index].x = m.x + dx;
                    next.nodes[m.index].y = m.y + dy;
                }
                await persistCanvas(surfaceElement, next, id, blockElement, canvas);
            }
        } finally {
            // Successful saves replace the surface. Cancelled or stale moves leave it mounted.
            for (const m of members) {
                m.element.style.left = `${m.x}px`;
                m.element.style.top = `${m.y}px`;
            }
        }
    };
    const handles = Array.from(surfaceElement.querySelectorAll<HTMLElement>(".scribli-canvas__drag-handle"));
    surfaceElement.querySelectorAll(".scribli-canvas__node").forEach((nodeElement: HTMLElement) => {
        const dragHandle = nodeElement.querySelector(".scribli-canvas__drag-handle") as HTMLElement;
        if (!dragHandle) {
            return;
        }
        const node = canvas.nodes.find(item => item.id === nodeElement.dataset.nodeId);
        if (!node) return;
        const movable = (alone: boolean) => {
            // JSON Canvas groups have no membership list. Freeze containment at drag start.
            const group = bounds(node);
            const members: Member[] = [];
            canvas.nodes.forEach((candidate, index) => {
                const {x, y, w, h} = bounds(candidate);
                if (candidate !== node && (node.type !== "group" || alone || x < group.x || y < group.y ||
                    x + w > group.x + group.w || y + h > group.y + group.h)) return;
                const element = cards.get(candidate.id);
                if (element) members.push({element, index, x, y});
            });
            return members;
        };
        let draft: {members: Member[], dx: number, dy: number};
        const discard = () => {
            draft?.members.forEach(m => {
                m.element.style.left = `${m.x}px`;
                m.element.style.top = `${m.y}px`;
            });
            draft = undefined;
            dragHandle.removeAttribute("aria-pressed");
        };
        dragHandle.addEventListener("blur", discard);
        dragHandle.addEventListener("canvas-discard", discard);
        dragHandle.addEventListener("canvas-key", async (command: CustomEvent<KeyboardEvent>) => {
            const event = command.detail;
            if (!id || active || pendingText(surfaceElement) || surfaceElement.hasAttribute("aria-busy")) return;
            const state = canvasState(surfaceElement);
            if (event.key === "Escape") {
                discard();
                cancelConnection(surfaceElement);
                return;
            }
            if (!canEditCanvasColors(blockElement)) {
                discard();
                return;
            }
            const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
            const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
            if (dx || dy) {
                if (state.connectFromID !== undefined || event.ctrlKey) {
                    handles[(handles.indexOf(dragHandle) + dx + dy + handles.length) % handles.length].focus();
                    return;
                }
                draft ||= {members: movable(event.altKey), dx: 0, dy: 0};
                draft.dx += dx * (event.shiftKey ? 10 : 1);
                draft.dy += dy * (event.shiftKey ? 10 : 1);
                dragHandle.setAttribute("aria-pressed", "true");
                draft.members.forEach(m => {
                    m.element.style.left = `${m.x + draft.dx}px`;
                    m.element.style.top = `${m.y + draft.dy}px`;
                });
                return;
            }
            if (event.repeat || !["Enter", " "].includes(event.key)) return;
            if (state.connectFromID !== undefined) {
                await connectNode(surfaceElement, canvas, id, blockElement, node.id);
            } else {
                state.selectedNodeID = node.id;
                updateCanvasNodeSelection(surfaceElement, node.id);
                if (!draft || (!draft.dx && !draft.dy)) return discard();
                const next = cloneCanvas(canvas);
                for (const m of draft.members) {
                    next.nodes[m.index].x = m.x + draft.dx;
                    next.nodes[m.index].y = m.y + draft.dy;
                }
                discard();
                surfaceElement.setAttribute("aria-busy", "true");
                try {
                    await persistCanvas(surfaceElement, next, id, blockElement, canvas);
                } finally {
                    surfaceElement.removeAttribute("aria-busy");
                }
            }
            if (!dragHandle.isConnected && document.activeElement === document.body) {
                surfaceElement.querySelector<HTMLElement>(`.scribli-canvas__node[data-node-id="${CSS.escape(node.id)}"] .scribli-canvas__drag-handle`)?.focus();
            }
        });
        const startDrag = (event: PointerEvent | MouseEvent) => {
            if (active || event.button !== 0 || pendingText(surfaceElement) || !canEditCanvasColors(blockElement) || surfaceElement.hasAttribute("aria-busy") ||
                canvasState(surfaceElement).connectFromID !== undefined) return;
            discard();
            event.preventDefault();
            event.stopPropagation();
            if ("pointerId" in event) nodeElement.setPointerCapture(event.pointerId);
            active = {members: movable(event.altKey), startX: event.clientX, startY: event.clientY, dx: 0, dy: 0};
            canvasState(surfaceElement).selectedNodeID = node.id;
            document.addEventListener("pointermove", handleDragMove, true);
            document.addEventListener("pointerup", handleDragUp, true);
            document.addEventListener("pointercancel", handleDragUp, true);
            document.addEventListener("keydown", cancelDrag, true);
            document.addEventListener("mousemove", handleDragMove, true);
            document.addEventListener("mouseup", handleDragUp, true);
        };
        dragHandle.addEventListener("pointerdown", startDrag);
        dragHandle.addEventListener("mousedown", startDrag);
    });
};

const wireCanvasResizing = (surfaceElement: HTMLElement, canvas: ICanvasPayload, id?: string, blockElement?: HTMLElement) => {
    let active: { element: HTMLElement, node: ICanvasNode, startX: number, startY: number, width: number, height: number, next: ICanvasPayload } | undefined;
    const handleResizeMove = (event: PointerEvent) => {
        if (!active) {
            return;
        }
        const scale = canvasState(surfaceElement).scale;
        const width = Math.max(MIN_NODE_WIDTH, active.width + (event.clientX - active.startX) / scale);
        const height = Math.max(MIN_NODE_HEIGHT, active.height + (event.clientY - active.startY) / scale);
        active.node.width = width;
        active.node.height = height;
        const nodeElement = active.element.closest(".scribli-canvas__node") as HTMLElement;
        nodeElement.style.width = `${width}px`;
        nodeElement.style.height = `${height}px`;
    };
    const cancelResize = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        void handleResizeUp(event);
    };
    const handleResizeUp = async (event: Event) => {
        if (!active) {
            return;
        }
        const {element, node, width, height, next} = active;
        active = undefined;
        document.removeEventListener("pointermove", handleResizeMove, true);
        document.removeEventListener("pointerup", handleResizeUp, true);
        document.removeEventListener("pointercancel", handleResizeUp, true);
        document.removeEventListener("keydown", cancelResize, true);
        const card = element.closest<HTMLElement>(".scribli-canvas__node");
        card.style.width = `${width}px`;
        card.style.height = `${height}px`;
        if (id && event.type === "pointerup" && element.isConnected && canEditCanvasColors(blockElement) &&
            (numberValue(node.width, width) !== width || numberValue(node.height, height) !== height)) {
            await persistCanvas(surfaceElement, next, id, blockElement, canvas);
        }
    };
    surfaceElement.querySelectorAll(".scribli-canvas__resize").forEach((resizeElement: HTMLElement) => {
        const card = resizeElement.closest<HTMLElement>(".scribli-canvas__node");
        const index = canvas.nodes.findIndex(node => node.id === card.dataset.nodeId);
        if (index < 0) return;
        const width = numberValue(canvas.nodes[index].width, DEFAULT_NODE_WIDTH);
        const height = numberValue(canvas.nodes[index].height, DEFAULT_NODE_HEIGHT);
        let w = width;
        let h = height;
        const discard = () => {
            w = width;
            h = height;
            card.style.width = `${width}px`;
            card.style.height = `${height}px`;
            resizeElement.removeAttribute("aria-pressed");
        };
        resizeElement.addEventListener("blur", discard);
        resizeElement.addEventListener("canvas-discard", discard);
        resizeElement.addEventListener("canvas-key", async (command: CustomEvent<KeyboardEvent>) => {
            const event = command.detail;
            if (event.key === "Escape") {
                cancelConnection(surfaceElement);
                discard();
                return;
            }
            if (!id || active || pendingText(surfaceElement) || !canEditCanvasColors(blockElement) || surfaceElement.hasAttribute("aria-busy")) return;
            const step = event.shiftKey ? 10 : 1;
            if (event.key.startsWith("Arrow")) {
                if (event.key === "ArrowRight" || event.key === "ArrowLeft") w = Math.max(MIN_NODE_WIDTH, w + (event.key === "ArrowRight" ? step : -step));
                if (event.key === "ArrowDown" || event.key === "ArrowUp") h = Math.max(MIN_NODE_HEIGHT, h + (event.key === "ArrowDown" ? step : -step));
                card.style.width = `${w}px`;
                card.style.height = `${h}px`;
                resizeElement.setAttribute("aria-pressed", "true");
                return;
            }
            if (event.repeat || !["Enter", " "].includes(event.key)) return;
            if (w === width && h === height) return discard();
            const next = cloneCanvas(canvas);
            next.nodes[index].width = w;
            next.nodes[index].height = h;
            discard();
            surfaceElement.setAttribute("aria-busy", "true");
            try {
                await persistCanvas(surfaceElement, next, id, blockElement, canvas);
            } finally {
                surfaceElement.removeAttribute("aria-busy");
            }
            if (!resizeElement.isConnected && document.activeElement === document.body) {
                surfaceElement.querySelector<HTMLElement>(`.scribli-canvas__node[data-node-id="${CSS.escape(card.dataset.nodeId)}"] .scribli-canvas__resize`)?.focus();
            }
        });
        resizeElement.addEventListener("pointerdown", (event: PointerEvent) => {
            event.preventDefault();
            event.stopPropagation();
            if (active || event.button !== 0 || pendingText(surfaceElement) || !canEditCanvasColors(blockElement) || surfaceElement.hasAttribute("aria-busy")) return;
            const nodeElement = resizeElement.closest(".scribli-canvas__node") as HTMLElement;
            const next = cloneCanvas(canvas);
            const node = next.nodes.find((item) => item.id === nodeElement?.dataset.nodeId);
            if (!node) {
                return;
            }
            resizeElement.setPointerCapture(event.pointerId);
            active = {
                element: resizeElement,
                node,
                startX: event.clientX,
                startY: event.clientY,
                width: numberValue(node.width, DEFAULT_NODE_WIDTH),
                height: numberValue(node.height, DEFAULT_NODE_HEIGHT),
                next,
            };
            document.addEventListener("pointermove", handleResizeMove, true);
            document.addEventListener("pointerup", handleResizeUp, true);
            document.addEventListener("pointercancel", handleResizeUp, true);
            document.addEventListener("keydown", cancelResize, true);
        });
    });
};

const wireCanvasPanning = (surfaceElement: HTMLElement, canvas: ICanvasPayload, id?: string, blockElement?: HTMLElement) => {
    const viewport = surfaceElement.querySelector('[data-type="canvas-viewport"]') as HTMLElement;
    if (!viewport) {
        return;
    }
    let active: { startX: number, startY: number, panX: number, panY: number } | undefined;
    // Keep keyboard navigation in the same coordinate system as pointer panning.
    const reveal = (target: HTMLElement) => {
        const card = target.closest<HTMLElement>(".scribli-canvas__node");
        if (!card || !target.matches(":focus-visible, .scribli-canvas__drag-handle, .scribli-canvas__resize")) return;
        const frame = viewport.getBoundingClientRect();
        if (!frame.width) return;
        const rect = card.getBoundingClientRect();
        const handle = target.getBoundingClientRect();
        const align = (start: number, end: number, low: number, high: number, far: boolean) => {
            if (end - start > high - low - 8) return far ? high - 4 - end : low + 4 - start;
            return Math.max(low + 4 - start, Math.min(0, high - 4 - end));
        };
        const state = canvasState(surfaceElement);
        state.panX += align(rect.left, rect.right, frame.left, frame.right, handle.left > rect.left + rect.width / 2);
        const toast = document.querySelector("#message .b3-snackbar")?.getBoundingClientRect();
        const bottom = toast?.width && toast.left < frame.right && toast.right > frame.left &&
            toast.top - frame.top >= rect.height + 8 ? Math.min(frame.bottom, toast.top - 4) : frame.bottom;
        state.panY += align(rect.top, rect.bottom, frame.top, bottom, handle.top > rect.top + rect.height / 2);
        viewport.querySelector<HTMLElement>(".scribli-canvas__stage").style.transform =
            `translate(${state.panX}px, ${state.panY}px) scale(${state.scale})`;
    };
    viewport.addEventListener("focusin", event => {
        const target = event.target as HTMLElement;
        reveal(target);
        // Chromium can scroll the focused control after focusin, and a dock
        // transition can change the available width while it stays focused.
        const observer = new ResizeObserver(() => {
            if (!target.isConnected || target !== document.activeElement) observer.disconnect();
            else reveal(target);
        });
        observer.observe(viewport);
        target.addEventListener("blur", () => observer.disconnect(), {once: true});
    });
    viewport.addEventListener("pointerdown", (event: PointerEvent) => {
        if (pendingText(surfaceElement) || (event.target as HTMLElement).closest(".scribli-canvas__node, .scribli-canvas__toolbar, .scribli-canvas__panel, .scribli-canvas__empty")) {
            return;
        }
        active = {
            startX: event.clientX,
            startY: event.clientY,
            panX: canvasState(surfaceElement).panX,
            panY: canvasState(surfaceElement).panY,
        };
        viewport.setPointerCapture(event.pointerId);
    });
    viewport.addEventListener("pointermove", (event: PointerEvent) => {
        if (!active) {
            return;
        }
        const state = canvasState(surfaceElement);
        state.panX = active.panX + event.clientX - active.startX;
        state.panY = active.panY + event.clientY - active.startY;
        const stage = surfaceElement.querySelector(".scribli-canvas__stage") as HTMLElement;
        if (stage) {
            stage.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.scale})`;
        }
    });
    viewport.addEventListener("pointerup", () => {
        if (!active) { return; }
        active = undefined;
        renderCanvasSurface(surfaceElement, canvas, id, blockElement);
    });
};

const renderCanvasLibrary = async (surfaceElement: HTMLElement, blockElement?: HTMLElement) => {
    const bodyElement = surfaceElement.querySelector('.scribli-canvas__panel[data-panel="library"] .scribli-canvas__panel-body');
    if (!bodyElement) {
        return;
    }
    const search = document.createElement("input");
    search.type = "search";
    search.className = "b3-text-field fn__block";
    search.placeholder = lang("canvasLibrarySearch", "Find a board by title or ID");
    search.setAttribute("aria-label", search.placeholder);
    const l = window.scribli.languages;
    const scope = document.createElement("select");
    scope.className = "b3-select fn__block";
    scope.setAttribute("aria-label", l.canvasSearchScope);
    scope.append(new Option(l.canvasSearchBoards, "boards"), new Option(l.canvasSearchCards, "cards"),
        new Option(l.canvasSearchEdges, "connectors"), new Option(l.canvasSearchAll, "all"));
    const controls = document.createElement("div");
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    const list = document.createElement("div");
    bodyElement.replaceChildren(scope, search, controls, status, list);
    let generation = 0;
    const action = (label: string, run: () => void) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "b3-button b3-button--text";
        button.textContent = label;
        button.onclick = run;
        controls.append(button);
    };
    const load = async (page = 1, scan = "", query = search.value) => {
        const token = ++generation;
        list.replaceChildren();
        controls.replaceChildren();
        status.textContent = lang("loading", "Loading...");
        action(lang("search", "Search"), () => load());
        try {
            if (!query.trim() && ["cards", "connectors"].includes(scope.value)) {
                status.textContent = l.canvasSearchContent;
                return;
            }
            const response = await canvasCall(blockElement, {action: "list", searchIn: scope.value, search: query, page, pageSize: 25, scan});
            if (!list.isConnected || token !== generation) return;
            if (response.code !== 0 || response.data?.isError) {
                throw new Error(response.msg || lang("canvasLoadFailed", "Canvas load failed"));
            }
            const data = response.data.structuredContent;
            status.textContent = data.total ? `${(page - 1) * 25 + 1}-${(page - 1) * 25 + data.count} / ${data.total}` :
                lang("canvasLibraryEmpty", "No canvases found");
            if (page > 1) action(lang("previous", "Previous"), () => load(page - 1, data.scan, query));
            if (data.nextPage) action(lang("next", "Next"), () => load(data.nextPage, data.scan, query));
            list.innerHTML = data.items.map((item: Record<string, any>) => `<button class="b3-list-item b3-list-item--two" data-type="canvas-open-library" ${item.error ? "disabled" : ""} data-id="${escapeAttr(String(item.id || ""))}">
    <div class="b3-list-item__first"><svg class="b3-list-item__graphic"><use xlink:href="#iconBoth"></use></svg><span class="b3-list-item__text">${escapeHtml(String(item.title || item.id || ""))}</span></div>
    <span class="b3-list-item__meta">${escapeHtml(item.error ? lang("canvasLoadFailed", "Canvas load failed") : item.matchingCards || item.matchingConnectors ?
        `${l.canvasMatchedCards}: ${item.matchingCards} / ${l.canvasMatchedEdges}: ${item.matchingConnectors}` : `${item.nodes || 0}/${item.edges || 0}`)}</span>
</button>`).join("");
        } catch (error) {
            if (list.isConnected && token === generation) status.textContent = error.message;
        }
    };
    search.onkeydown = event => {
        event.stopPropagation();
        if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            void load();
        }
    };
    // A select emits input before change. Neither is a native document edit.
    scope.oninput = event => event.stopPropagation();
    scope.onchange = event => {
        event.stopPropagation();
        search.placeholder = scope.value === "boards" ? l.canvasLibrarySearch : l.canvasSearchContent;
        search.setAttribute("aria-label", search.placeholder);
        void load();
    };
    search.oninput = event => event.stopPropagation();
    await load();
};

const openCanvasFromLibrary = async (surfaceElement: HTMLElement, id: string) => {
    const currentBlock = currentCanvasBlock(surfaceElement);
    if (!id || !currentBlock) {
        return;
    }
    const getResponse = await canvasCall(currentBlock, {action: "get", id});
    if (getResponse.code !== 0 || getResponse.data?.isError) {
        const bodyElement = surfaceElement.querySelector('.scribli-canvas__panel[data-panel="library"] .scribli-canvas__panel-body');
        if (bodyElement) {
            bodyElement.innerHTML = `<div class="scribli-canvas__status ft__error">${escapeHtml(getResponse.msg || lang("canvasLoadFailed", "Canvas load failed"))}</div>`;
        }
        return;
    }
    const boundBlock = await bindCanvasToBlock(currentBlock, id);
    const state = canvasState(surfaceElement);
    state.panel = undefined;
    const currentSurface = currentCanvasSurface(surfaceElement, boundBlock);
    renderCanvasSurface(currentSurface, getResponse.data?.structuredContent?.canvas || {}, id, boundBlock);
};

const importCanvasFile = async (surfaceElement: HTMLElement, blockElement: HTMLElement | undefined, inputElement: HTMLInputElement) => {
    const file = inputElement.files?.[0];
    inputElement.value = "";
    if (!file || !blockElement) {
        return;
    }
    const text = await file.text();
    const canvas = JSON.parse(text);
    if (!canvas || typeof canvas !== "object" || Array.isArray(canvas) ||
        !Array.isArray(canvas.nodes) || ("edges" in canvas && !Array.isArray(canvas.edges)) ||
        ("scribli" in canvas && (!canvas.scribli || typeof canvas.scribli !== "object" || Array.isArray(canvas.scribli)))) {
        throw new Error(window.scribli.languages.canvasInvalidImport);
    }
    if (!canvas.scribli) {
        canvas.scribli = {};
    }
    if (!canvas.scribli.title) {
        canvas.scribli.title = file.name.replace(/\.(canvas|json)$/i, "");
    }
    await createCanvasFromPlaceholder(surfaceElement, blockElement, canvas);
};

const exportCanvas = (id: string, canvas: ICanvasPayload) => {
    const blob = new Blob([JSON.stringify(normalizeCanvasPayload(canvas), undefined, 2) + "\n"], {type: "application/json"});
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${id || "scribli-canvas"}.canvas`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
};

const nodeHTML = (node: ICanvasNode, state: ICanvasViewState, editable: boolean, records: boolean) => {
    const kind = node.scribli?.kind || node.type || "text";
    const title = node.scribli?.label || (kind === "ink" ? window.scribli.languages.canvasInk : node.label || firstLine(node.text) || node.file || node.url || node.id);
    const body = nodeBody(node);
    const shape = node.scribli?.shape;
    const selectedClass = (state.selectedNodeID === node.id ? " scribli-canvas__node--selected" : "") +
        (["round", "ellipse", "diamond"].includes(shape) ? ` scribli-canvas__node--${shape}` : "");
    const connectClass = state.connectFromID === node.id ? " scribli-canvas__node--connecting" : "";
    const color = canvasColor(node.color);
    return `<div class="scribli-canvas__node${selectedClass}${connectClass}${color ? " scribli-canvas__node--colored" : ""}" data-node-id="${escapeAttr(node.id)}" data-kind="${escapeAttr(kind)}" data-ref-id="${escapeAttr(node.scribli?.refID || "")}" data-query="${escapeAttr(node.scribli?.query || "")}" data-asset-path="${escapeAttr(node.file || node.scribli?.assetPath || "")}" data-database-id="${escapeAttr(node.scribli?.databaseID || "")}" style="left:${numberValue(node.x, 0)}px;top:${numberValue(node.y, 0)}px;width:${numberValue(node.width, DEFAULT_NODE_WIDTH)}px;height:${numberValue(node.height, DEFAULT_NODE_HEIGHT)}px;${color ? `--scribli-canvas-color:${color}` : ""}">
    <div class="scribli-canvas__node-title" contenteditable="false"><div class="scribli-canvas__drag-handle" role="button" tabindex="0" aria-label="${escapeAttr(window.scribli.languages.move + ": " + title)}" title="${escapeAttr(window.scribli.languages.canvasMoveKeys)}"><svg><use xlink:href="#iconDrag"></use></svg></div><span>${escapeHtml(title)}</span>${nodeActionHTML(node, kind, records)}${editable ? nodeButton("canvas-node-color", "iconPaintBucket", lang("canvasNodeColor", "Card color")) : ""}${nodeButton("canvas-node-duplicate", "iconCopy", lang("duplicate", "Duplicate"))}${nodeButton("canvas-node-delete", "iconTrashcan", lang("delete", "Delete"))}</div>
    <div class="scribli-canvas__node-body" contenteditable="false">${body}</div>
    <div class="scribli-canvas__resize" contenteditable="false" role="button" tabindex="0" aria-label="${escapeAttr(window.scribli.languages.canvasResize + ": " + title)}" title="${escapeAttr(window.scribli.languages.canvasResizeKeys)}"></div>
</div>`;
};

const nodeBody = (node: ICanvasNode) => {
    const kind = node.scribli?.kind || node.type || "text";
    if (kind === "ink") return inkPreview(node.scribli?.ink);
    if (kind === "link" && typeof node.url === "string" && /^https?:\/\//i.test(node.url)) {
        return `<a href="${escapeAttr(node.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(node.url)}</a>`;
    }
    if (kind === "group") return "";
    if (kind === "record") {
        return `<div class="scribli-canvas__node-kicker" data-record-box="${escapeAttr(node.scribli?.notebook || "")}">${escapeHtml(window.scribli.languages.recordPage)}</div><code>${escapeHtml(node.scribli?.refID || "")}</code>`;
    }
    const assetPath = node.file || node.scribli?.assetPath || "";
    if (kind === "asset" && assetPath) {
        const ext = pathPosix().extname(assetPath).toLowerCase();
        if (Constants.SCRIBLI_ASSETS_IMAGE.includes(ext)) {
            return `<img src="${escapeAttr(assetPath)}" alt="${escapeAttr(node.scribli?.label || assetPath)}"><code>${escapeHtml(assetPath)}</code>`;
        }
        return `<code>${escapeHtml(assetPath)}</code>`;
    }
    if (node.scribli?.query) {
        return `<div class="scribli-canvas__node-kicker">${escapeHtml(lang("search", "Search"))}</div><code>${escapeHtml(node.scribli.query)}</code>`;
    }
    if (node.scribli?.databaseID) {
        return `<div class="scribli-canvas__node-kicker">${escapeHtml(lang("database", "Database"))}</div><code>${escapeHtml(node.scribli.databaseID)}${node.scribli.viewID ? " / " + escapeHtml(node.scribli.viewID) : ""}</code>`;
    }
    if (kind === "text" || node.type === "text") {
        return `<textarea class="scribli-canvas__text-inline" data-type="canvas-inline-text-editor" data-node-id="${escapeAttr(node.id)}" spellcheck="${window.scribli.config.editor.spellcheck}" tabindex="0">${escapeHtml(node.text || "")}</textarea>`;
    }
    return escapeHtml(node.text || node.scribli?.refID || "");
};

const nodeActionHTML = (node: ICanvasNode, kind: string, records: boolean) => {
    if (kind === "ink") return nodeButton("canvas-ink", "iconEdit", window.scribli.languages.canvasInk);
    if (!isActionableNode(node, kind)) {
        return "";
    }
    const editButton = canEditScribliNodeInfo(node, kind) && (kind !== "record" || records) ? nodeButton("canvas-node-edit-info", "iconEdit", lang("edit", "Edit")) : "";
    return `${nodeButton("canvas-open-node", "iconOpenWindow", nodeActionLabel(kind))}${editButton}`;
};

const nodeActionLabel = (kind: string) => {
    if (kind === "record") return window.scribli.languages.recordPage;
    if (kind === "asset") {
        return lang("assets", "Assets");
    }
    if (kind === "query") {
        return lang("search", "Search");
    }
    if (kind === "database") {
        return lang("database", "Database");
    }
    return lang("openDocument", "Open document");
};

const isActionableNode = (node: ICanvasNode, kind: string) => {
    if (kind === "record") return Boolean(node.scribli?.notebook && node.scribli.refID);
    if (["document", "block", "executable_output"].includes(kind)) {
        return Boolean(node.scribli?.refID);
    }
    if (kind === "asset") {
        return Boolean(node.file || node.scribli?.assetPath);
    }
    if (kind === "query") {
        return Boolean(node.scribli?.query);
    }
    if (kind === "database") {
        return Boolean(node.scribli?.refID || node.scribli?.databaseID);
    }
    return false;
};

const edgeHTML = (edges: ICanvasEdge[], nodes: ICanvasNode[], editable: boolean) => {
    const nodeMap = new Map(nodes.map((node) => [node.id, node]));
    return edges.map((edge, index) => {
        const fromNode = nodeMap.get(edge.fromNode);
        const toNode = nodeMap.get(edge.toNode);
        if (!fromNode || !toNode) {
            return "";
        }
        const center = (n: ICanvasNode) => {
            const w = Math.max(1, numberValue(n.width, DEFAULT_NODE_WIDTH) / 2);
            const h = Math.max(1, numberValue(n.height, DEFAULT_NODE_HEIGHT) / 2);
            return {x: numberValue(n.x, 0) + w, y: numberValue(n.y, 0) + h, w, h, shape: n.scribli?.shape};
        };
        const a = center(fromNode);
        const b = center(toNode);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        // Intersect the center ray with the visible outline rather than hiding the arrow inside a card.
        const distance = (n: typeof a) => {
            const x = Math.abs(dx / n.w);
            const y = Math.abs(dy / n.h);
            return Math.min(.5, 1 / (n.shape === "ellipse" ? Math.hypot(x, y) : n.shape === "diamond" ? x + y : Math.max(x, y)));
        };
        const x1 = a.x + dx * distance(a);
        const y1 = a.y + dy * distance(a);
        const x2 = b.x - dx * distance(b);
        const y2 = b.y - dy * distance(b);
        const color = canvasColor(edge.color);
        const coordinates = `x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"`;
        const ink = color || "var(--b3-theme-on-surface-light)";
        const width = Math.min(8, Math.max(1, numberValue(edge.scribli?.width, 2)));
        const dash = edge.scribli?.stroke === "dashed" ? "10 6" : edge.scribli?.stroke === "dotted" ? "1 6" : "none";
        const arrow = (x: number, y: number, sign: number) => {
            const angle = Math.atan2(dy * sign, dx * sign) * 180 / Math.PI;
            return `<polygon points="0,0 -12,-6 -12,6" transform="translate(${x} ${y}) rotate(${angle})" fill="${ink}"/>`;
        };
        const text = typeof edge.label === "string" ? edge.label : "";
        const label = text ? `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 7}" text-anchor="middle">${escapeHtml(text)}</text>` : "";
        return `<line ${coordinates} style="stroke:${ink};stroke-opacity:${color ? 1 : .75};stroke-width:${width};stroke-dasharray:${dash};stroke-linecap:round"></line>` +
            (edge.fromEnd === "arrow" ? arrow(x1, y1, -1) : "") + (edge.toEnd === "arrow" ? arrow(x2, y2, 1) : "") + label +
            (editable ? `<line ${coordinates} class="scribli-canvas__edge-hit" data-canvas-edge="${index}" tabindex="0" role="button" aria-label="${escapeAttr(lang("canvasEdgeColor", "Connector color") + (text ? `: ${text}` : ""))}"></line>` : "");
    }).join("");
};

const normalizeCanvasPayload = (canvas: ICanvasPayload = {}) => {
    if (!Array.isArray(canvas.nodes)) {
        canvas.nodes = [];
    }
    if (!Array.isArray(canvas.edges)) {
        canvas.edges = [];
    }
    return canvas;
};

const canvasBounds = (nodes: ICanvasNode[]) => {
    if (nodes.length === 0) {
        return {minX: 0, minY: 0, width: 1100, height: 560};
    }
    const minX = Math.min(...nodes.map((node) => numberValue(node.x, 0))) - 120;
    const minY = Math.min(...nodes.map((node) => numberValue(node.y, 0))) - 120;
    const maxX = Math.max(...nodes.map((node) => numberValue(node.x, 0) + numberValue(node.width, DEFAULT_NODE_WIDTH))) + 120;
    const maxY = Math.max(...nodes.map((node) => numberValue(node.y, 0) + numberValue(node.height, DEFAULT_NODE_HEIGHT))) + 120;
    return {minX, minY, width: Math.max(1100, maxX - minX), height: Math.max(560, maxY - minY)};
};

const nextNodePosition = (nodes: ICanvasNode[], x = nodes.length * 36, y = nodes.length * 36) => {
    // Removing a card leaves gaps; never cover an existing card's drag handle.
    const occupied = new Set(nodes.map(node => `${Math.round(node.x)},${Math.round(node.y)}`));
    for (let i = 0; i < nodes.length && occupied.has(`${Math.round(x)},${Math.round(y)}`); i++) {
        x += 36;
        y += 36;
    }
    return {x, y};
};

const canvasState = (surfaceElement: HTMLElement) => {
    let state = canvasStates.get(surfaceElement);
    if (!state) {
        state = {scale: 1, panX: 0, panY: 0, history: []};
        canvasStates.set(surfaceElement, state);
    }
    return state;
};

const templateCanvas = (id: string): ICanvasPayload | undefined => {
    const template = CANVAS_TEMPLATES.find((item) => item.id === id);
    return template ? cloneCanvas(template.canvas) : undefined;
};

const cloneCanvas = (canvas: ICanvasPayload): ICanvasPayload => {
    const copy = JSON.parse(JSON.stringify(normalizeCanvasPayload(canvas)));
    const revision = canvasRevisions.get(canvas);
    if (revision) canvasRevisions.set(copy, revision);
    return copy;
};

const cloneNode = (node: ICanvasNode): ICanvasNode => JSON.parse(JSON.stringify(node));

const numberValue = (value: unknown, fallback: number) => typeof value === "number" && Number.isFinite(value) ? value : fallback;

const firstLine = (value?: string) => (value || "").split(/\r?\n/)[0].trim();

const clampScale = (value: number) => Math.max(0.4, Math.min(2.5, Number(value.toFixed(2))));

const lang = (key: string, fallback: string) => window.scribli.languages[key] || fallback;

const CANVAS_TEMPLATES: Array<{ id: string, title: string, canvas: ICanvasPayload }> = [{
    id: "blank",
    title: "Blank",
    canvas: {nodes: [], edges: [], scribli: {title: "Blank Canvas"}},
}, {
    id: "research",
    title: "Research",
    canvas: {
        scribli: {title: "Research Board"},
        nodes: [
            {id: "question", type: "text", text: "Question", x: 0, y: 0, width: 260, height: 120},
            {id: "sources", type: "text", text: "Sources", x: 340, y: 0, width: 260, height: 120},
            {id: "findings", type: "text", text: "Findings", x: 170, y: 210, width: 280, height: 140},
        ],
        edges: [
            {id: "question-sources", fromNode: "question", toNode: "sources"},
            {id: "sources-findings", fromNode: "sources", toNode: "findings"},
        ],
    },
}, {
    id: "project",
    title: "Project",
    canvas: {
        scribli: {title: "Project Board"},
        nodes: [
            {id: "goal", type: "text", text: "Goal", x: 0, y: 0, width: 260, height: 120},
            {id: "work", type: "text", text: "Work", x: 340, y: 0, width: 260, height: 120},
            {id: "risks", type: "text", text: "Risks", x: 0, y: 210, width: 260, height: 120},
            {id: "done", type: "text", text: "Done", x: 340, y: 210, width: 260, height: 120},
        ],
        edges: [
            {id: "goal-work", fromNode: "goal", toNode: "work"},
            {id: "work-done", fromNode: "work", toNode: "done"},
        ],
    },
}, {
    id: "character",
    title: "Character",
    canvas: {
        scribli: {title: "Character Board"},
        nodes: [
            {id: "person", type: "text", text: "Character", x: 180, y: 0, width: 280, height: 130},
            {id: "wants", type: "text", text: "Wants", x: 0, y: 220, width: 240, height: 120},
            {id: "fears", type: "text", text: "Fears", x: 400, y: 220, width: 240, height: 120},
        ],
        edges: [
            {id: "person-wants", fromNode: "person", toNode: "wants"},
            {id: "person-fears", fromNode: "person", toNode: "fears"},
        ],
    },
}];
