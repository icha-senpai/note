import {Constants} from "../../constants";
import {initColumnHandle} from "../../block/util";
import {refreshEditorLayout} from "../../editorLayout";
import {hideElements} from "../ui/hideElements";
import {fetchPost, fetchSyncPost} from "../../util/fetch";
import {processRender} from "./processCode";
import {highlightRender, syncCodeActions} from "../render/highlightRender";
import {blockRender} from "../render/blockRender";
import {bgFade, scrollCenter} from "../../util/highlightById";
import {pushBack} from "../../util/backForward";
import {focusBlock, focusByOffset} from "./selection";
import {hasClosestByAttribute} from "./hasClosest";
import {preventScroll} from "../scroll/preventScroll";
import {removeLoading} from "../ui/initUI";
import {isMobile} from "../../util/functions";
import {foldPassiveType} from "../wysiwyg/renderBacklink";
import {showMessage} from "../../dialog/message";
import {avRender} from "../render/av/render";
import {hideTooltip} from "../../dialog/tooltip";
import {stickyRow} from "../render/av/row";
import {getContenteditableElement} from "../wysiwyg/getBlock";
import {isEncryptedBox} from "../../util/pathName";
import {clearChildDocs, renderChildDocs} from "./childDocs";

const loadingDocument = new WeakMap<IProtyle, symbol>();

export const loadDocument = (protyle: IProtyle, url: string, params: IObject, loaded: (response: IWebSocketData) => void) => {
    const token = Symbol();
    loadingDocument.set(protyle, token);
    const initial = !protyle.wysiwyg.element.childElementCount;
    if (initial) protyle.wysiwyg.element.inert = true;
    const load = async () => {
        const response = await fetchSyncPost(url, params).catch(() => null);
        if (loadingDocument.get(protyle) !== token) return;
        const doc = url === "/api/filetree/getDoc";
        if ((response?.code === 0 && (doc ? typeof response.data?.content === "string" : response.data?.ial?.id === params.id)) ||
            (doc && (response?.code === 1 || response?.code === 3))) {
            if (initial && response.code === 0) protyle.wysiwyg.element.inert = false;
            loaded(response);
            return;
        }
        removeLoading(protyle);
        const status = document.createElement("div");
        status.className = "fn__loading wysiwygLoading";
        status.style.cssText = "background:var(--b3-theme-background);flex-direction:column;gap:12px";
        status.setAttribute("role", "alert");
        status.textContent = window.scribli.languages.documentLoadFailed;
        const retry = document.createElement("button");
        retry.className = "b3-button";
        retry.textContent = window.scribli.languages.retry;
        retry.onclick = () => {
            if (loadingDocument.get(protyle) !== token) return;
            retry.disabled = true;
            retry.textContent = window.scribli.languages.loading;
            void load();
        };
        status.append(" ", retry);
        protyle.element.append(status);
    };
    void load();
};

export const onGet = (options: {
    data: IWebSocketData,
    protyle: IProtyle,
    action?: TProtyleAction[],
    scrollAttr?: IScrollAttr
    updateReadonly?: boolean,
    scrollPosition?: ScrollLogicalPosition,
    afterCB?: () => void
}) => {
    if (!options.action) {
        options.action = [];
    }
    options.protyle.wysiwyg.element.removeAttribute("data-top");
    if (options.data.code === 1) {
        clearChildDocs(options.protyle);
        if (!options.action.includes(Constants.CB_GET_APPEND)) {
            if (options.protyle.model) {
                options.protyle.model.parent.parent.removeTab(options.protyle.model.parent.id);
            } else {
                options.protyle.element.innerHTML = `<div class="ft__smaller ft__secondary b3-form__space--small" contenteditable="false">${window.scribli.languages.refExpired}</div>`;
            }
        }
        return;
    }
    if (options.data.code === 3) {
        // block not found
        clearChildDocs(options.protyle);
        return;
    }
    options.protyle.notebookId = options.data.data.box;
    options.protyle.path = options.data.data.path;

    if (options.data.data.eof && !options.scrollAttr) {
        if (options.action.includes(Constants.CB_GET_BEFORE)) {
            options.protyle.wysiwyg.element.firstElementChild.setAttribute("data-eof", "1");
        } else {
            options.protyle.wysiwyg.element.lastElementChild.setAttribute("data-eof", "2");
        }
        if (options.data.data.mode !== 4) {
            return;
        }
    }
    hideElements(["gutterOnly"], options.protyle);
    options.protyle.block.parentID = options.data.data.parentID;
    options.protyle.block.parent2ID = options.data.data.parent2ID;
    options.protyle.block.rootID = options.data.data.rootID;
    options.protyle.block.showAll = options.action.includes(Constants.CB_GET_ALL);
    options.protyle.block.mode = options.data.data.mode;
    options.protyle.block.blockCount = options.data.data.blockCount;
    options.protyle.block.scroll = options.data.data.scroll;
    options.protyle.block.action = options.action;
    if (!options.action.includes(Constants.CB_GET_UNCHANGEID)) {
        options.protyle.block.id = options.data.data.id;
        options.protyle.scroll.lastScrollTop = 0;
        options.protyle.contentElement.scrollTop = 0;
        options.protyle.wysiwyg.element.setAttribute("data-doc-type", options.data.data.type);
    }

    if (options.protyle.options.render.title && options.protyle.title.element.getAttribute("data-render") !== "true") {
        // Intentionally empty.
    } else if (options.action.includes(Constants.CB_GET_APPEND) || options.action.includes(Constants.CB_GET_BEFORE) || options.action.includes(Constants.CB_GET_HTML)) {
        if (options.protyle.options.render.title && options.protyle.options.render.hideTitleOnZoom) {
            if (options.protyle.block.showAll) {
                options.protyle.title.element.classList.add("fn__none");
            } else {
                options.protyle.title.element.classList.remove("fn__none");
            }
        }
        setHTML({
            content: options.data.data.content,
            expand: options.data.data.isBacklinkExpand,
            action: options.action,
            scrollAttr: options.scrollAttr,
            updateReadonly: options.updateReadonly,
            isSyncing: options.data.data.isSyncing,
            afterCB: options.afterCB,
            scrollPosition: options.scrollPosition
        }, options.protyle);
        removeLoading(options.protyle);
        return;
    }

    void refreshEditorLayout(options.protyle);
    const docInfoParam: IObject = {
        id: options.protyle.block.rootID
    };
    if (isEncryptedBox(options.protyle.notebookId)) {
        docInfoParam.notebook = options.protyle.notebookId;
    }
    loadDocument(options.protyle, "/api/block/getDocInfo", docInfoParam, (response) => {
        if (docInfoParam.id !== options.protyle.block.rootID) return;
        if (options.protyle.options.render.title) {
            options.protyle.title.render(options.protyle, response);
        } else {
            if (options.protyle.options.render.background) {
                options.protyle.background.render(response.data.ial, options.protyle.block.rootID);
            }
            options.protyle.wysiwyg.renderCustom(response.data.ial);
        }

        setHTML({
            content: options.data.data.content,
            expand: options.data.data.isBacklinkExpand,
            action: options.action,
            scrollAttr: options.scrollAttr,
            updateReadonly: options.updateReadonly,
            isSyncing: options.data.data.isSyncing,
            afterCB: options.afterCB,
            scrollPosition: options.scrollPosition
        }, options.protyle);
        renderChildDocs(options.protyle);
        removeLoading(options.protyle);
    });
};

const setHTML = (options: {
    content: string,
    action?: string[],
    isSyncing: boolean,
    expand: boolean,
    updateReadonly?: boolean,
    scrollAttr?: IScrollAttr,
    scrollPosition?: ScrollLogicalPosition,
    afterCB?: () => void
}, protyle: IProtyle) => {
    if (protyle.contentElement.classList.contains("fn__none") && protyle.wysiwyg.element.innerHTML !== "") {
        return;
    }

    // XSS in inline memo elements 
    const parser = new DOMParser();
    const doc = parser.parseFromString(options.content, "text/html");
    doc.querySelectorAll("[data-inline-memo-content]").forEach(item => {
        const content = item.getAttribute("data-inline-memo-content");
        if (content) {
            item.setAttribute("data-inline-memo-content", window.DOMPurify.sanitize(content));
        }
    });
    options.content = doc.body.innerHTML;
    const REMOVED_OVER_HEIGHT = protyle.contentElement.clientHeight * 8;
    const updateReadonly = typeof options.updateReadonly === "undefined" ? protyle.wysiwyg.element.innerHTML === "" : options.updateReadonly;
    if (options.action.includes(Constants.CB_GET_APPEND)) {
        if (!protyle.wysiwyg.element.querySelector(".protyle-wysiwyg--select") && !protyle.scroll.keepLazyLoad && protyle.contentElement.scrollHeight > REMOVED_OVER_HEIGHT) {
            let removeElement = protyle.wysiwyg.element.firstElementChild as HTMLElement;
            const removeElements = [];
            while (protyle.wysiwyg.element.childElementCount > 2 && removeElements &&
            protyle.wysiwyg.element.lastElementChild !== removeElement) {
                if (protyle.contentElement.scrollHeight - removeElement.offsetTop > REMOVED_OVER_HEIGHT) {
                    removeElements.push(removeElement);
                } else {
                    break;
                }
                removeElement = removeElement.nextElementSibling as HTMLElement;
            }
            const lastRemoveTop = removeElement.getBoundingClientRect().top;
            removeElements.forEach(item => {
                item.remove();
            });
            protyle.contentElement.scrollTop = protyle.contentElement.scrollTop + (removeElement.getBoundingClientRect().top - lastRemoveTop) - 1;
            protyle.scroll.lastScrollTop = protyle.contentElement.scrollTop;
            hideElements(["toolbar"], protyle);
        }
        protyle.wysiwyg.element.insertAdjacentHTML("beforeend", options.content);
    } else if (options.action.includes(Constants.CB_GET_BEFORE)) {
        const firstElement = protyle.wysiwyg.element.firstElementChild as HTMLElement;
        const lastTop = firstElement.getBoundingClientRect().top;
        protyle.wysiwyg.element.insertAdjacentHTML("afterbegin", options.content);
        protyle.contentElement.scrollTop = protyle.contentElement.scrollTop + (firstElement.getBoundingClientRect().top - lastTop);
        protyle.scroll.lastScrollTop = protyle.contentElement.scrollTop;
        if (!protyle.wysiwyg.element.querySelector(".protyle-wysiwyg--select") && !protyle.scroll.keepLazyLoad) {
            const removeElements: Element[] = [];
            let childCount = protyle.wysiwyg.element.childElementCount;
            let scrollHeight = protyle.contentElement.scrollHeight;
            let lastElement = protyle.wysiwyg.element.lastElementChild;
            while (childCount > 2 && scrollHeight > REMOVED_OVER_HEIGHT && lastElement.getBoundingClientRect().top > window.innerHeight) {
                removeElements.push(lastElement);
                lastElement = lastElement.previousElementSibling;
                childCount--;
                scrollHeight -= lastElement.clientHeight + 8;
            }
            removeElements.forEach((item) => {
                item.remove();
            });
            hideElements(["toolbar"], protyle);
        }
    } else {
        protyle.wysiwyg.element.innerHTML = options.content;
        // 
        if (options.scrollAttr && typeof options.scrollAttr.scrollTop === "number") {
            protyle.contentElement.scrollTop = options.scrollAttr.scrollTop;
            protyle.scroll.lastScrollTop = options.scrollAttr.scrollTop;
        }
    }

    // 
    if (!protyle.block.showAll && protyle.wysiwyg.element.childElementCount === 1 && protyle.wysiwyg.element.firstElementChild.classList.contains("p")) {
        const editElement = getContenteditableElement(protyle.wysiwyg.element.firstElementChild);
        if (editElement && editElement.textContent === "") {
            editElement.classList.add("protyle-wysiwyg--empty");
            editElement.setAttribute("placeholder", window.scribli.languages.emptyPlaceholder);
        }
    }

    if (options.action.includes(Constants.CB_GET_BACKLINK)) {
        foldPassiveType(options.expand, protyle.wysiwyg.element);
    }
    processRender(protyle.wysiwyg.element);
    highlightRender(protyle.wysiwyg.element);
    avRender(protyle.wysiwyg.element, protyle);
    protyle.wysiwyg.element.querySelectorAll<HTMLElement>(".sb__resize").forEach(initColumnHandle);
    blockRender(protyle, protyle.wysiwyg.element);
    protyle.databaseAttributePanel?.render();
    if (options.action.includes(Constants.CB_GET_HISTORY)) {
        return;
    }
    if (protyle.options.render.scroll) {
        protyle.scroll.update(protyle);
    }
    if (options.action.includes(Constants.CB_GET_FOCUSFIRST)) {
        const headerHeight = protyle.wysiwyg.element.offsetTop - 16;
        preventScroll(protyle, headerHeight, Constants.TIMEOUT_INPUT);
        protyle.contentElement.scrollTop = headerHeight;
    }
    if (options.isSyncing) {
        disabledForeverProtyle(protyle);
    } else {
        if (protyle.breadcrumb) {
            protyle.breadcrumb.element.nextElementSibling.textContent = "";
        }
        if (protyle.element.hasAttribute("disabled-forever")) {
            if (protyle.wysiwyg.element.getAttribute("custom-sy-readonly") !== "true") {
                protyle.disabled = false;
            }
            protyle.element.removeAttribute("disabled-forever");
        }
        if (options.action.includes(Constants.CB_GET_OPENNEW) && window.scribli.config.editor.readOnly && !window.scribli.config.readonly) {
            enableProtyle(protyle);
        } else {
            setReadonlyByConfig(protyle, updateReadonly);
        }
    }

    focusElementById(protyle, options.action, options.scrollAttr, options.scrollPosition);

    if (options.action.includes(Constants.CB_GET_SETID)) {
        protyle.block.id = protyle.block.rootID;
        protyle.wysiwyg.element.setAttribute("data-doc-type", "NodeDocument");
    }
    protyle.options.defIds?.forEach(item => {
        protyle.wysiwyg.element.querySelectorAll(`[data-id="${item}"]`).forEach(item => {
            item.classList.add("def--mark");
        });
    });
    protyle.options.defIds = [];
    if (options.action.includes(Constants.CB_GET_APPEND) || options.action.includes(Constants.CB_GET_BEFORE)) {
        protyle.app.plugins.forEach(item => {
            item.eventBus.emit("loaded-protyle-dynamic", {
                protyle,
                position: options.action.includes(Constants.CB_GET_APPEND) ? "afterend" : "beforebegin"
            });
        });
        return;
    }


    if (protyle.options.render.breadcrumb) {
        protyle.breadcrumb.toggleExit(!protyle.block.showAll || protyle.block.id === protyle.block.rootID);
        protyle.breadcrumb.render(protyle);
    }
    if (options.afterCB) {
        options.afterCB();
    }
    if (options.scrollAttr && !protyle.scroll.element.classList.contains("fn__none") &&
        !protyle.element.classList.contains("block__edit") &&
        protyle.wysiwyg.element.lastElementChild.getAttribute("data-eof") !== "2" &&
        protyle.contentElement.scrollHeight > 0 &&
        !options.action.includes(Constants.CB_GET_FOCUSFIRST) &&
        protyle.contentElement.scrollHeight <= protyle.contentElement.clientHeight) {
        const getDocParam: IObject = {
            id: protyle.wysiwyg.element.lastElementChild.getAttribute("data-node-id"),
            mode: 2,
            size: window.scribli.config.editor.dynamicLoadBlocks,
        };
        if (isEncryptedBox(protyle.notebookId)) {
            getDocParam.notebook = protyle.notebookId;
        }
        fetchPost("/api/filetree/getDoc", getDocParam, getResponse => {
            onGet({data: getResponse, protyle, action: [Constants.CB_GET_APPEND, Constants.CB_GET_UNCHANGEID]});
        });
    }
    if (options.action.includes(Constants.CB_GET_FOCUSFIRST) &&
        protyle.wysiwyg.element.getBoundingClientRect().top > protyle.breadcrumb.element.getBoundingClientRect().bottom) {
        const getDocParam: IObject = {
            id: protyle.wysiwyg.element.firstElementChild.getAttribute("data-node-id"),
            mode: 1,
            size: window.scribli.config.editor.dynamicLoadBlocks,
        };
        if (isEncryptedBox(protyle.notebookId)) {
            getDocParam.notebook = protyle.notebookId;
        }
        fetchPost("/api/filetree/getDoc", getDocParam, getResponse => {
            onGet({
                data: getResponse,
                protyle,
                action: [Constants.CB_GET_BEFORE, Constants.CB_GET_UNCHANGEID],
            });
        });
    }
    if (options.scrollAttr && !protyle.scroll.element.classList.contains("fn__none") && !protyle.element.classList.contains("fn__none")) {
        const startId = options.scrollAttr.startId || protyle.wysiwyg.element.firstElementChild?.getAttribute("data-node-id");
        if (startId) {
            protyle.scroll.updateIndex(protyle, startId, (index) => {
                // 
                // 
                if (index > 1 && protyle.block.blockCount > 1 && protyle.contentElement.scrollHeight <= protyle.contentElement.clientHeight) {
                    showMessage(window.scribli.languages.scrollGetMore);
                }
            });
        }

    }
    protyle.app.plugins.forEach(item => {
        item.eventBus.emit("loaded-protyle-static", {protyle});
    });
};

export const disabledForeverProtyle = (protyle: IProtyle) => {
    disabledProtyle(protyle);
    if (protyle.breadcrumb && !isMobile()) {
        protyle.breadcrumb.element.nextElementSibling.textContent = window.scribli.languages["_kernel"][81];
    } else {
        showMessage(window.scribli.languages["_kernel"][81]);
    }
    protyle.element.setAttribute("disabled-forever", "true");
};

export const disabledWYSIWYG = (element: HTMLElement) => {
    element.querySelectorAll(".protyle-icons--show").forEach(item => {
        item.classList.remove("protyle-icons--show");
    });
    element.querySelectorAll(".av__gallery-fields--edit").forEach(item => {
        item.classList.remove("av__gallery-fields--edit");
    });
    element.querySelectorAll(".render-node .protyle-action__edit").forEach(item => {
        item.classList.add("fn__none");
        if (item.classList.contains("protyle-icon--first")) {
            item.nextElementSibling?.classList.add("protyle-icon--first");
        }
    });
    element.style.userSelect = "text";
    element.setAttribute("contenteditable", "false");
    element.setAttribute("data-readonly", "true");
    syncCodeActions(element, true);
    element.querySelectorAll(".scribli-canvas").forEach(board => board.dispatchEvent(new Event("canvas-lock")));
    element.querySelectorAll('[contenteditable="true"][spellcheck]').forEach(item => {
        item.setAttribute("contenteditable", "false");
    });
    element.querySelectorAll('.protyle-action[draggable="true"]').forEach(item => {
        item.setAttribute("draggable", "false");
    });
};

export const disabledProtyle = (protyle: IProtyle) => {
    window.scribli.menus.menu.remove();
    hideElements(["gutter", "toolbar", "select", "hint", "util"], protyle);
    protyle.disabled = true;
    if (protyle.title && protyle.title.editElement) {
        protyle.title.editElement.setAttribute("contenteditable", "false");
        protyle.title.editElement.style.userSelect = "text";
    }
    if (protyle.background) {
        protyle.background.cancelHeaderEdit();
        protyle.background.element.classList.remove("protyle-background--enable");
        protyle.background.element.classList.remove("protyle-background--mobileshow");
    }
    disabledWYSIWYG(protyle.wysiwyg.element);
    protyle.wysiwyg.element.querySelectorAll<HTMLElement>(".sb__resize").forEach(initColumnHandle);
    if (protyle.breadcrumb) {
        const readonlyButton = protyle.breadcrumb.element.parentElement.querySelector('[data-type="readonly"]');
        readonlyButton.querySelector("use").setAttribute("xlink:href", "#iconLock");
        readonlyButton.setAttribute("aria-label", window.scribli.config.editor.readOnly ? window.scribli.languages.tempUnlock : window.scribli.languages.unlockEdit);
        readonlyButton.setAttribute("data-subtype", "lock");
        const undoElement = protyle.breadcrumb.element.parentElement.querySelector('[data-type="undo"]');
        if (undoElement && !undoElement.classList.contains("fn__none")) {
            undoElement.classList.add("fn__none");
            protyle.breadcrumb.element.parentElement.querySelector('[data-type="redo"]').classList.add("fn__none");
            protyle.breadcrumb.element.parentElement.querySelector('[data-type="indent"]').classList.add("fn__none");
            protyle.breadcrumb.element.parentElement.querySelector('[data-type="outdent"]').classList.add("fn__none");
        }
    }
    hideTooltip();
};

export const enableProtyle = (protyle: IProtyle) => {
    if (protyle.element.getAttribute("disabled-forever") === "true") {
        return;
    }
    protyle.disabled = false;
    if (isMobile()) {
        document.getElementById("toolbarName").removeAttribute("readonly");
    } else {
        protyle.wysiwyg.element.setAttribute("contenteditable", "true");
        protyle.wysiwyg.element.style.userSelect = "";
    }
    protyle.wysiwyg.element.setAttribute("data-readonly", "false");
    syncCodeActions(protyle.wysiwyg.element, false);
    protyle.wysiwyg.element.querySelectorAll(".scribli-canvas").forEach(board => board.dispatchEvent(new Event("canvas-lock")));
    protyle.wysiwyg.element.querySelectorAll<HTMLElement>(".sb__resize").forEach(initColumnHandle);
    if (protyle.title && protyle.title.editElement) {
        protyle.title.editElement.setAttribute("contenteditable", "true");
        protyle.title.editElement.style.userSelect = "";
    }
    if (protyle.background) {
        protyle.background.element.classList.add("protyle-background--enable");
    }

    protyle.wysiwyg.element.querySelectorAll(".render-node .protyle-action__edit").forEach(item => {
        item.classList.remove("fn__none");
        if (item.classList.contains("protyle-icon--first")) {
            item.nextElementSibling?.classList.remove("protyle-icon--first");
        }
    });
    protyle.wysiwyg.element.querySelectorAll('[contenteditable="false"][spellcheck]').forEach(item => {
        item.setAttribute("contenteditable", "true");
    });
    protyle.wysiwyg.element.querySelectorAll('.protyle-action[draggable="false"]').forEach(item => {
        item.setAttribute("draggable", "true");
    });
    protyle.wysiwyg.element.querySelectorAll(".av").forEach((item: HTMLElement) => {
        if (item.querySelector(".av__scroll")) {
            stickyRow(item, protyle.contentElement, "all");
        }
    });
    if (protyle.breadcrumb) {
        const readonlyButton = protyle.breadcrumb.element.parentElement.querySelector('[data-type="readonly"]');
        readonlyButton.querySelector("use").setAttribute("xlink:href", "#iconUnlock");
        readonlyButton.setAttribute("aria-label", window.scribli.config.editor.readOnly ? window.scribli.languages.cancelTempUnlock : window.scribli.languages.lockEdit);
        readonlyButton.setAttribute("data-subtype", "unlock");
        const undoElement = protyle.breadcrumb.element.parentElement.querySelector('[data-type="undo"]');
        if (undoElement && undoElement.classList.contains("fn__none")) {
            undoElement.classList.remove("fn__none");
            protyle.breadcrumb.element.parentElement.querySelector('[data-type="redo"]').classList.remove("fn__none");
            protyle.breadcrumb.element.parentElement.querySelector('[data-type="indent"]').classList.remove("fn__none");
            protyle.breadcrumb.element.parentElement.querySelector('[data-type="outdent"]').classList.remove("fn__none");
        }
    }
    hideTooltip();
};

const focusElementById = (protyle: IProtyle, action: string[], scrollAttr?: IScrollAttr, scrollPosition?: ScrollLogicalPosition) => {
    let focusElement: Element;
    if (scrollAttr && scrollAttr.focusId) {
        focusElement = protyle.wysiwyg.element.querySelector(`[data-node-id="${scrollAttr.focusId}"]`);
    } else {
        Array.from(protyle.wysiwyg.element.querySelectorAll(`[data-node-id="${protyle.block.id}"]`)).find((item: HTMLElement) => {
            if (!hasClosestByAttribute(item, "data-type", "block-render", true)) {
                focusElement = item;
                return true;
            }
        });
    }
    if (!focusElement && protyle.title?.editElement &&
        (protyle.block.id === protyle.block.rootID || scrollAttr?.focusId === protyle.block.rootID)) {
        focusElement = protyle.title.editElement;
    }
    if (protyle.block.mode === 4) {
        preventScroll(protyle);
        focusElement = protyle.wysiwyg.element.lastElementChild;
    } else if (!focusElement || action.includes(Constants.CB_GET_FOCUSFIRST)) {
        focusElement = protyle.wysiwyg.element.firstElementChild;
    }
    if (action.includes(Constants.CB_GET_HL)) {
        preventScroll(protyle);
        bgFade(focusElement);
    }
    if (action.includes(Constants.CB_GET_FOCUS) || action.includes(Constants.CB_GET_FOCUSFIRST)) {
        setTimeout(() => {
            // A dialog or inline editor may have taken focus while the document was loading.
            const panel = document.activeElement?.closest(".b3-dialog, .protyle-util:not(.fn__none)");
            if (panel && !panel.contains(focusElement)) return;
            let range: Range;
            if (scrollAttr && scrollAttr.focusId) {
                range = focusByOffset(focusElement, scrollAttr.focusStart, scrollAttr.focusEnd) as Range;
            } else {
                range = focusBlock(focusElement, undefined, !action.includes(Constants.CB_GET_OUTLINE)) as Range;
            }
            if (!action.includes(Constants.CB_GET_UNUNDO)) {
                pushBack(protyle, range, focusElement);
            }
        }, focusElement.getAttribute("data-type") === "NodeCodeBlock" ? Constants.TIMEOUT_TRANSITION : 0);
    }
    const hasScrollTop = scrollAttr && typeof scrollAttr.scrollTop === "number";
    if (hasScrollTop) {
        protyle.contentElement.scrollTop = scrollAttr.scrollTop;
    }
    protyle.observerLoad?.disconnect();
    if (action.includes(Constants.CB_GET_FOCUS) || action.includes(Constants.CB_GET_SCROLL) || action.includes(Constants.CB_GET_HL) || action.includes(Constants.CB_GET_FOCUSFIRST)) {
        if (!hasScrollTop) {
            scrollCenter(protyle, focusElement, scrollPosition);
        }
    } else {
        return;
    }
    const userScrollAbort = new AbortController();
    const onUserScroll = () => userScrollAbort.abort();
    protyle.contentElement.addEventListener("wheel", onUserScroll, {
        capture: true,
        passive: true,
        signal: userScrollAbort.signal
    });
    protyle.contentElement.addEventListener("touchstart", onUserScroll, {
        capture: true,
        passive: true,
        signal: userScrollAbort.signal
    });
    protyle.contentElement.addEventListener("touchmove", onUserScroll, {
        capture: true,
        passive: true,
        signal: userScrollAbort.signal
    });
    protyle.contentElement.addEventListener("keydown", (event: KeyboardEvent) => {
        if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "].includes(event.key)) {
            userScrollAbort.abort();
        }
    }, {capture: true, signal: userScrollAbort.signal});
    protyle.observerLoad = new ResizeObserver(() => {
        if (userScrollAbort.signal.aborted) {
            protyle.observerLoad.disconnect();
            protyle.observer.observe(protyle.wysiwyg.element);
            return;
        }
        if (hasScrollTop) {
            protyle.contentElement.scrollTop = scrollAttr.scrollTop;
        }
        if (action.includes(Constants.CB_GET_FOCUS) || action.includes(Constants.CB_GET_HL) || action.includes(Constants.CB_GET_FOCUSFIRST)) {
            if (!hasScrollTop) {
                scrollCenter(protyle, focusElement, scrollPosition);
            }
        }
    });
    protyle.observerLoad.observe(protyle.wysiwyg.element);
    protyle.observer.unobserve(protyle.wysiwyg.element);
    setTimeout(() => {
        protyle.observerLoad.disconnect();
        userScrollAbort.abort();
        protyle.observer.observe(protyle.wysiwyg.element);
    }, 1000 * 3);

    if (focusElement === protyle.wysiwyg.element.firstElementChild && !hasScrollTop) {
        protyle.observerLoad.disconnect();
        userScrollAbort.abort();
    }
};

export const setReadonlyByConfig = (protyle: IProtyle, updateReadonly: boolean) => {
    let readOnly = window.scribli.config.readonly ? "true" : "false";
    if (!updateReadonly) {
        readOnly = protyle.disabled ? "true" : "false";
    } else if (readOnly === "false") {
        readOnly = window.scribli.config.editor.readOnly ? "true" : "false";
        if (readOnly === "false") {
            readOnly = protyle.wysiwyg.element.getAttribute(Constants.CUSTOM_SY_READONLY);
        }
    }
    if (readOnly === "true") {
        disabledProtyle(protyle);
    } else {
        enableProtyle(protyle);
    }
};
