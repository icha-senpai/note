import {hasClosestBlock, isInEmbedBlock} from "../protyle/util/hasClosest";
import {getContenteditableElement} from "../protyle/wysiwyg/getBlock";
import {focusByOffset, focusByRange, getSelectionOffset} from "../protyle/util/selection";
import {hideElements} from "../protyle/ui/hideElements";
import {fetchPost, fetchSyncPost} from "./fetch";
import {Constants} from "../constants";
import {Wnd} from "../layout/Wnd";
import {getInstanceById, getWndByLayout} from "../layout/util";
import {Tab} from "../layout/Tab";
import {Editor} from "../editor";
import {scrollCenter} from "./highlightById";
import {zoomOut} from "../menus/protyle";
import {showMessage} from "../dialog/message";
import {saveScroll} from "../protyle/scroll/saveScroll";
import {getAllModels} from "../layout/getAll";
import {App} from "../index";
import {onGet} from "../protyle/util/onGet";
import {isEncryptedBox} from "./pathName";

let forwardStack: IBackStack[] = [];
let previousIsBack = false;

const focusStack = async (app: App, stack: IBackStack) => {
    hideElements(["gutter", "toolbar", "hint", "util", "dialog"], stack.protyle);
    let blockElement: HTMLElement;
    if (!document.contains(stack.protyle.element)) {
        // A document can survive replacement of the paragraph saved in history.
        const rootID = stack.protyle.block.rootID;
        const ids = Array.from(new Set([rootID, stack.id, stack.zoomId].filter(Boolean)));
        const response = await fetchSyncPost("/api/block/checkBlocksExist", {ids});
        if (response.code !== 0 || !stack.id || ids.some(id => !response.data?.[id])) {
            return false;
        }
        let wnd: Wnd;
        const element = document.querySelector(".layout__wnd--active");
        if (element) {
            wnd = getInstanceById(element.getAttribute("data-id")) as Wnd;
        }
        if (!wnd) {
            wnd = getWndByLayout(window.scribli.layout.centerLayout);
        }
        if (wnd) {
            const blockInfoParam: IObject = {id: stack.id};
            if (isEncryptedBox(stack.protyle.notebookId)) {
                blockInfoParam.notebook = stack.protyle.notebookId;
            }
            const info = await fetchSyncPost("/api/block/getBlockInfo", blockInfoParam);
            if (info.code === 3) showMessage(info.msg);
            if (info.code !== 0 || info.data?.rootID !== rootID) return false;
            const tab = new Tab({
                title: info.data.rootTitle,
                docIcon: info.data.rootIcon,
                callback(tab) {
                    const scrollAttr = (saveScroll(stack.protyle, true) || {}) as IScrollAttr;
                    scrollAttr.rootId = stack.protyle.block.rootID;
                    scrollAttr.focusId = stack.id;
                    scrollAttr.focusStart = stack.position.start;
                    scrollAttr.focusEnd = stack.position.end;
                    window.scribli.storage[Constants.LOCAL_FILEPOSITION][stack.protyle.block.rootID] = scrollAttr;
                    const editor = new Editor({
                        app: app,
                        tab,
                        blockId: stack.zoomId || stack.id || stack.protyle.block.rootID,
                        rootId: stack.protyle.block.rootID,
                        action: stack.zoomId ? [Constants.CB_GET_FOCUS, Constants.CB_GET_SCROLL, Constants.CB_GET_ALL, Constants.CB_GET_UNUNDO] :
                            [Constants.CB_GET_FOCUS, Constants.CB_GET_SCROLL, Constants.CB_GET_UNUNDO]
                    });
                    tab.addModel(editor);
                }
            });
            if (window.scribli.config.fileTree.openFilesUseCurrentTab) {
                let unUpdateTab: Tab;
                wnd.children.forEach((item) => {
                    if (item.headElement && item.headElement.classList.contains("item--unupdate") && !item.headElement.classList.contains("item--pin")) {
                        unUpdateTab = item;
                    }
                });
                wnd.addTab(tab);
                if (unUpdateTab) {
                    wnd.removeTab(unUpdateTab.id);
                }
            } else {
                wnd.addTab(tab);
            }
            wnd.showHeading();
            const protyle = (tab.model as Editor).editor.protyle;
            stack.protyle = protyle;
            forwardStack.forEach(item => {
                if (!document.contains(item.protyle.element) && item.protyle.block.rootID === info.data.rootID) {
                    item.protyle = protyle;
                }
            });
            window.scribli.backStack.forEach(item => {
                if (!document.contains(item.protyle.element) && item.protyle.block.rootID === info.data.rootID) {
                    item.protyle = protyle;
                }
            });
            if (info.data.rootID === stack.id) {
                focusByOffset(protyle.title.editElement, stack.position.start, stack.position.end);
            } else {
                Array.from(protyle.wysiwyg.element.querySelectorAll(`[data-node-id="${stack.id}"]`)).find((item: HTMLElement) => {
                    if (!isInEmbedBlock(item)) {
                        blockElement = item;
                        return true;
                    }
                });
                if (blockElement) {
                    focusByOffset(getContenteditableElement(blockElement), stack.position.start, stack.position.end);
                    scrollCenter(protyle, blockElement, "start");
                }
            }
            return true;
        } else {
            return false;
        }
    }

    const currentZoomId = stack.protyle.block.showAll ? stack.protyle.block.id : undefined;
    const focusTitle = () => {
        if (stack.protyle.title.editElement.getBoundingClientRect().height === 0) {
            stack.protyle.model.parent.parent.switchTab(stack.protyle.model.parent.headElement);
            stack.protyle.toolbar.range = undefined;
        }
        focusByOffset(stack.protyle.title.editElement, stack.position.start, stack.position.end);
    };
    if (stack.protyle.block.rootID === stack.id) {
        if (currentZoomId !== stack.zoomId) {
            zoomOut({
                protyle: stack.protyle,
                id: stack.zoomId || stack.protyle.block.rootID,
                isPushBack: false,
                callback: focusTitle,
            });
        } else {
            focusTitle();
        }
        return true;
    }
    Array.from(stack.protyle.wysiwyg.element.querySelectorAll(`[data-node-id="${stack.id}"]`)).find((item: HTMLElement) => {
        if (!isInEmbedBlock(item)) {
            blockElement = item;
            return true;
        }
    });
    if (blockElement &&
        currentZoomId === stack.zoomId
    ) {
        if (blockElement.getBoundingClientRect().height === 0) {
            stack.protyle.model.parent.parent.switchTab(stack.protyle.model.parent.headElement);
        }
        focusByOffset(getContenteditableElement(blockElement), stack.position.start, stack.position.end);
        scrollCenter(stack.protyle, blockElement, "start");
        getAllModels().outline.forEach(item => {
            if (item.blockId === stack.protyle.block.rootID) {
                item.setCurrent(blockElement);
            }
        });
        return true;
    }
    if (stack.protyle.element.parentElement) {
        const response = await fetchSyncPost("/api/block/checkBlockExist", {id: stack.id});
        if (!response.data) {
            if (getSelection().rangeCount > 0) {
                focusByRange(getSelection().getRangeAt(0));
            }
            return false;
        }
        if (!blockElement && !stack.zoomId && !stack.protyle.scroll.element.classList.contains("fn__none")) {
            const getDocParam: IObject = {
                id: stack.id,
                mode: 3,
                size: window.scribli.config.editor.dynamicLoadBlocks,
            };
            if (isEncryptedBox(stack.protyle.notebookId)) {
                getDocParam.notebook = stack.protyle.notebookId;
            }
            fetchPost("/api/filetree/getDoc", getDocParam, getResponse => {
                onGet({
                    data: getResponse,
                    protyle: stack.protyle,
                    afterCB() {
                        Array.from(stack.protyle.wysiwyg.element.querySelectorAll(`[data-node-id="${stack.id}"]`)).find((item: HTMLElement) => {
                            if (!isInEmbedBlock(item)) {
                                blockElement = item;
                                return true;
                            }
                        });
                        if (!blockElement) {
                            return;
                        }
                        getAllModels().outline.forEach(item => {
                            if (item.blockId === stack.protyle.block.rootID) {
                                item.setCurrent(blockElement);
                            }
                        });
                        focusByOffset(getContenteditableElement(blockElement), stack.position.start, stack.position.end);
                        scrollCenter(stack.protyle, blockElement, "start");
                    }
                });
            });
            return true;
        }

        zoomOut({
            protyle: stack.protyle,
            id: stack.zoomId || stack.protyle.block.rootID,
            isPushBack: false,
            callback: () => {
                Array.from(stack.protyle.wysiwyg.element.querySelectorAll(`[data-node-id="${stack.id}"]`)).find((item: HTMLElement) => {
                    if (!isInEmbedBlock(item)) {
                        blockElement = item;
                        return true;
                    }
                });
                if (!blockElement) {
                    return;
                }
                getAllModels().outline.forEach(item => {
                    if (item.blockId === stack.protyle.block.rootID) {
                        item.setCurrent(blockElement);
                    }
                });
                focusByOffset(getContenteditableElement(blockElement), stack.position.start, stack.position.end);
                scrollCenter(stack.protyle, blockElement, "start");
            }
        });
        return true;
    }
};

const setNavigationEnabled = (id: "barForward" | "barBack", enabled: boolean) => {
    const button = document.getElementById(id);
    button?.toggleAttribute("disabled", !enabled);
    button?.classList.toggle("toolbar__item--disabled", !enabled);
};

export const goBack = async (app: App) => {
    if (window.scribli.backStack.length === 0) {
        if (forwardStack.length > 0) {
            await focusStack(app, forwardStack[forwardStack.length - 1]);
        }
        return;
    }
    setNavigationEnabled("barForward", true);
    if (!previousIsBack &&
        document.contains(window.scribli.backStack[window.scribli.backStack.length - 1].protyle.element)) {
        forwardStack.push(window.scribli.backStack.pop());
    }
    let stack = window.scribli.backStack.pop();
    while (stack) {
        const isFocus = await focusStack(app, stack);
        if (isFocus) {
            forwardStack.push(stack);
            break;
        } else {
            stack = window.scribli.backStack.pop();
        }
    }
    previousIsBack = true;
    if (window.scribli.backStack.length === 0) {
        setNavigationEnabled("barBack", false);
    }
};

export const goForward = async (app: App) => {
    if (forwardStack.length === 0) {
        if (window.scribli.backStack.length > 0) {
            await focusStack(app, window.scribli.backStack[window.scribli.backStack.length - 1]);
        }
        return;
    }
    setNavigationEnabled("barBack", true);
    if (previousIsBack) {
        window.scribli.backStack.push(forwardStack.pop());
    }

    let stack = forwardStack.pop();
    while (stack) {
        const isFocus = await focusStack(app, stack);
        if (isFocus) {
            window.scribli.backStack.push(stack);
            break;
        } else {
            stack = forwardStack.pop();
        }
    }
    previousIsBack = false;
    if (forwardStack.length === 0) {
        setNavigationEnabled("barForward", false);
    }
};

export const pushBack = (protyle: IProtyle, range?: Range, blockElement?: Element) => {
    if (!protyle.model) {
        return;
    }
    if (!blockElement && range) {
        blockElement = hasClosestBlock(range.startContainer) as Element;
    }
    if (!blockElement) {
        return;
    }
    let editElement;
    if (blockElement.classList.contains("protyle-title__input")) {
        editElement = blockElement;
    } else {
        editElement = getContenteditableElement(blockElement);
    }
    if (editElement) {
        const position = getSelectionOffset(editElement, undefined, range);
        const id = blockElement.getAttribute("data-node-id") || protyle.block.rootID;
        const lastStack = window.scribli.backStack[window.scribli.backStack.length - 1];
        if (lastStack && lastStack.id === id && (
            (protyle.block.showAll && lastStack.zoomId === protyle.block.id) || (!lastStack.zoomId && !protyle.block.showAll)
        )) {
            lastStack.position = position;
        } else {
            if (forwardStack.length > 0) {
                if (previousIsBack) {
                    window.scribli.backStack.push(forwardStack.pop());
                }
                forwardStack = [];
                setNavigationEnabled("barForward", false);
            }
            window.scribli.backStack.push({
                position,
                id,
                protyle,
                zoomId: protyle.block.showAll ? protyle.block.id : undefined,
            });
            if (window.scribli.backStack.length > Constants.SIZE_UNDO) {
                window.scribli.backStack.shift();
            }
            previousIsBack = false;
        }
        if (window.scribli.backStack.length > 1) {
            setNavigationEnabled("barBack", true);
        }
    }
};
