import {Tab} from "../Tab";
import {Model} from "../Model";
import {Tree} from "../../util/Tree";
import {getInstanceById, setPanelFocus} from "../util";
import {getDockByType} from "../tabUtil";
import {fetchPost, fetchPostStrict} from "../../util/fetch";
import {showMessage} from "../../dialog/message";
import {failedBlockID, hasPausedWrites, queueTransaction} from "../../protyle/util/transactionQueue";
import {getAllModels} from "../getAll";
import {hasClosestBlock, hasClosestByClassName, hasTopClosestByClassName} from "../../protyle/util/hasClosest";
import {
    setStorageVal,
    updateHotkeyAfterTip,
    writeText
} from "../../protyle/util/compatibility";
import {openFileById} from "../../editor/util";
import {Constants} from "../../constants";
import {MenuItem} from "../../menus/Menu";
import {escapeHtml} from "../../util/escape";
import {unicode2Emoji} from "../../emoji";
import {getPreviousBlock} from "../../protyle/wysiwyg/getBlock";
import {App} from "../../index";
import {checkFold} from "../../util/noRelyPCFunction";
import {transaction, turnsIntoTransaction} from "../../protyle/wysiwyg/transaction";
import {goHome} from "../../protyle/wysiwyg/commonHotkey";
import {isEncryptedBox} from "../../util/pathName";
import {Editor} from "../../editor";
import {mathRender} from "../../protyle/render/mathRender";
import {genEmptyElement} from "../../block/util";
import {focusBlock, focusByWbr} from "../../protyle/util/selection";
import {dragOverScroll, stopScrollAnimation} from "../../boot/globalEvent/dragover";
import {getDocDisplayName} from "../../util/pathName";

export class Outline extends Model {
    public tree: Tree;
    public element: HTMLElement;
    public headerElement: HTMLElement;
    public type: "pin" | "local";
    public blockId: string;
    public isPreview: boolean;
    public protyle: IProtyle;
    private preFilterExpandIds: string[] | null = null;

    constructor(options: {
        app: App,
        tab: Tab,
        blockId: string,
        type: "pin" | "local",
        isPreview: boolean
    }) {
        super({app: options.app});
        this.connect({
            id: options.tab.id,
            type: "outline",
            callback: this.handleCallback.bind(this),
            msgCallback: this.handleMsgCallback.bind(this)
        });
        this.isPreview = options.isPreview;
        this.blockId = options.blockId;
        this.type = options.type;
        options.tab.panelElement.classList.add("fn__flex-column", "file-tree", "sy__outline", "dockPanel");
        options.tab.panelElement.innerHTML = `<div class="block__icons fn__hidescrollbar">
    <div class="block__logo fn__flex-1">${window.scribli.languages.outline}</div>
    <input class="b3-text-field search__label fn__none fn__size200" placeholder="${window.scribli.languages.filterKeywordEnter}" />
    <span data-type="search" class="block__icon ariaLabel" data-position="north" aria-label="${window.scribli.languages.filter}">
        <svg><use xlink:href='#iconFilter'></use></svg>
    </span>
    <span class="fn__space"></span>
    <span data-type="keepCurrentExpand" class="block__icon ariaLabel${window.scribli.storage[Constants.LOCAL_OUTLINE].keepCurrentExpand ? " block__icon--active" : ""}" data-position="north" aria-label="${window.scribli.languages.outlineKeepCurrentExpand}">
        <svg><use xlink:href="#iconFocus"></use></svg>
    </span>
    <span class="fn__space"></span>
    <span data-type="expandLevel" class="block__icon ariaLabel" data-position="north" aria-label="${window.scribli.languages.expandLevel}">
        <svg><use xlink:href="#iconExpandLevel"></use></svg>
    </span>
    <span class="fn__space"></span>
    <span data-type="expand" class="block__icon ariaLabel" data-position="north" aria-label="${window.scribli.languages.expandAll}${updateHotkeyAfterTip(window.scribli.config.keymap.editor.general.expand.custom)}">
        <svg><use xlink:href="#iconExpand"></use></svg>
    </span>
    <span class="fn__space"></span>
    <span data-type="collapse" class="block__icon ariaLabel" data-position="north" aria-label="${window.scribli.languages.foldAll}${updateHotkeyAfterTip(window.scribli.config.keymap.editor.general.collapse.custom)}">
        <svg><use xlink:href="#iconContract"></use></svg>
    </span>
    <span class="${this.type === "local" ? "fn__none " : ""}fn__space"></span>
    <span data-type="min" class="${this.type === "local" ? "fn__none " : ""}block__icon ariaLabel" data-position="north" aria-label="${window.scribli.languages.min}${updateHotkeyAfterTip(window.scribli.config.keymap.general.closeTab.custom)}">
        <svg><use xlink:href='#iconMin'></use></svg>
    </span>
</div>
<div class="b3-list-item fn__none"></div>
<div class="fn__flex-1" style="padding: 3px 0 8px"></div>`;
        this.element = options.tab.panelElement.lastElementChild as HTMLElement;
        this.headerElement = options.tab.panelElement.firstElementChild as HTMLElement;
        const inputElement = this.headerElement.querySelector("input.b3-text-field.search__label") as HTMLInputElement;
        inputElement.setAttribute("aria-label", window.scribli.languages.filter);
        inputElement.addEventListener("blur", () => {
            inputElement.classList.add("fn__none");
            const filterIconElement = inputElement.nextElementSibling as HTMLElement;
            const value = inputElement.value;
            if (value) {
                filterIconElement.classList.add("block__icon--active");
                filterIconElement.setAttribute("aria-label", window.scribli.languages.filter + " " + value);
            } else {
                filterIconElement.classList.remove("block__icon--active");
                filterIconElement.setAttribute("aria-label", window.scribli.languages.filter);
            }
            if (inputElement.dataset.value !== value) {
                inputElement.dataset.value = value;
                this.setFilter();
            }
        });
        inputElement.addEventListener("keydown", (event: KeyboardEvent) => {
            if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Enter") {
                inputElement.dataset.value = inputElement.value;
                this.setFilter();
            } else {
                inputElement.value = inputElement.dataset.value || "";
                (inputElement.nextElementSibling as HTMLElement).focus();
            }
        });
        this.tree = new Tree({
            element: this.element,
            data: null,
            click: (element: HTMLElement, event?: MouseEvent) => {
                window.scribli.menus.menu.remove();
                if (event) {
                    const actionElement = hasClosestByClassName(event.target as HTMLElement, "b3-list-item__action");
                    if (actionElement) {
                        this.showContextMenu(element, event);
                        return;
                    }
                }
                const id = element.getAttribute("data-node-id");
                if (this.isPreview) {
                    const headElement = document.getElementById(id);
                    if (headElement) {
                        const tabElement = hasTopClosestByClassName(headElement, "protyle");
                        if (tabElement) {
                            const tab = getInstanceById(tabElement.getAttribute("data-id")) as Tab;
                            tab.parent.switchTab(tab.headElement);
                        }
                        headElement.scrollIntoView();
                    } else {
                        openFileById({
                            app: options.app,
                            id: this.blockId,
                            mode: "preview",
                        });
                    }
                } else {
                    checkFold(id, (zoomIn) => {
                        openFileById({
                            app: options.app,
                            id,
                            scrollPosition: "start",
                            action: zoomIn ? [Constants.CB_GET_FOCUS, Constants.CB_GET_ALL, Constants.CB_GET_HTML, Constants.CB_GET_OUTLINE] : [Constants.CB_GET_FOCUS, Constants.CB_GET_OUTLINE, Constants.CB_GET_SETID, Constants.CB_GET_CONTEXT, Constants.CB_GET_HTML],
                        });
                    });
                }
            },
            ctrlClick: (element: HTMLElement, event) => {
                const arrowElement = hasClosestByClassName(event.target as Element, "b3-list-item__toggle");
                if (arrowElement && !arrowElement.classList.contains("fn__hidden")) {
                    this.collapseChildren(element);
                    return;
                }
                const id = element.getAttribute("data-node-id");
                openFileById({
                    app: options.app,
                    id,
                    action: [Constants.CB_GET_FOCUS, Constants.CB_GET_ALL, Constants.CB_GET_HTML],
                    zoomIn: true,
                });
            },
            altClick: (element: HTMLElement, event: MouseEvent) => {
                const arrowElement = hasClosestByClassName(event.target as HTMLElement, "b3-list-item__toggle");
                if (arrowElement) {
                    this.collapseSameLevel(element);
                }
            },
            rightClick: (element: HTMLElement, event: MouseEvent) => {
                this.showContextMenu(element, event);
            },
            toggleClick: (liElement) => {
                if (!liElement.nextElementSibling) {
                    return;
                }
                const svgElement = liElement.firstElementChild.firstElementChild;
                if (svgElement.classList.contains("b3-list-item__arrow--open")) {
                    svgElement.classList.remove("b3-list-item__arrow--open");
                    liElement.nextElementSibling.classList.add("fn__none");
                    if (liElement.nextElementSibling.nextElementSibling && liElement.nextElementSibling.nextElementSibling.tagName === "UL") {
                        liElement.nextElementSibling.nextElementSibling.classList.add("fn__none");
                    }
                } else {
                    svgElement.classList.add("b3-list-item__arrow--open");
                    liElement.nextElementSibling.classList.remove("fn__none");
                    if (liElement.nextElementSibling.nextElementSibling && liElement.nextElementSibling.nextElementSibling.tagName === "UL") {
                        liElement.nextElementSibling.nextElementSibling.classList.remove("fn__none");
                    }
                }
                this.saveExpendIds();
            },
            blockExtHTML: window.scribli.config.readonly ? undefined : '<span class="b3-list-item__action"><svg><use xlink:href="#iconMore"></use></svg></span>',
            topExtHTML: window.scribli.config.readonly ? undefined : '<span class="b3-list-item__action"><svg><use xlink:href="#iconMore"></use></svg></span>',
        });
        options.tab.panelElement.querySelector('[data-type="collapse"]').addEventListener("click", () => {
            this.tree.collapseAll();
            this.saveExpendIds();
        });

        options.tab.panelElement.querySelector('[data-type="expand"]').addEventListener("click", () => {
            this.tree.expandAll();
            this.saveExpendIds();
        });

        options.tab.panelElement.querySelector('[data-type="keepCurrentExpand"]').addEventListener("click", (event: MouseEvent & {
            target: Element
        }) => {
            const iconElement = hasClosestByClassName(event.target, "block__icon");
            if (!iconElement) {
                return;
            }
            if (iconElement.classList.contains("block__icon--active")) {
                iconElement.classList.remove("block__icon--active");
                window.scribli.storage[Constants.LOCAL_OUTLINE].keepCurrentExpand = false;
            } else {
                iconElement.classList.add("block__icon--active");
                window.scribli.storage[Constants.LOCAL_OUTLINE].keepCurrentExpand = true;
                let focusElement;
                getAllModels().editor.find(editItem => {
                    if (editItem.editor.protyle.block.rootID === this.blockId) {
                        const selection = getSelection();
                        if (selection.rangeCount > 0) {
                            const blockElement = hasClosestBlock(selection.getRangeAt(0).startContainer);
                            if (blockElement) {
                                focusElement = blockElement;
                                return true;
                            }
                        }
                    }
                });
                if (focusElement) {
                    this.setCurrent(focusElement);
                }
            }
            setStorageVal(Constants.LOCAL_OUTLINE, window.scribli.storage[Constants.LOCAL_OUTLINE]);
        });
        options.tab.panelElement.addEventListener("click", (event: MouseEvent & { target: HTMLElement }) => {
            let target = event.target as HTMLElement;
            if (target.tagName === "INPUT") {
                return;
            }
            let isFocus = true;
            while (target && !target.isEqualNode(options.tab.panelElement)) {
                if (target.classList.contains("block__icon")) {
                    const type = target.getAttribute("data-type");
                    switch (type) {
                        case "min":
                            getDockByType("outline").toggleModel("outline", false, true);
                            isFocus = false;
                            break;
                        case "search":
                            inputElement.classList.remove("fn__none");
                            inputElement.select();
                            break;
                        case "expandLevel":
                            this.showExpandLevelMenu(target);
                            event.preventDefault();
                            event.stopPropagation();
                            break;
                    }
                    break;
                } else if (this.blockId && (target === this.headerElement.nextElementSibling || target.classList.contains("block__icons"))) {
                    openFileById({
                        app: options.app,
                        id: this.blockId,
                        afterOpen: (model: Editor) => {
                            if (model) {
                                if (this.isPreview) {
                                    model.editor.protyle.preview.element.querySelector(".b3-typography").scrollTop = 0;
                                } else {
                                    goHome(model.editor.protyle);
                                }
                            }
                        }
                    });
                    isFocus = false;
                    break;
                }
                target = target.parentElement;
            }
            if (isFocus) {
                if (this.type === "local") {
                    setPanelFocus(options.tab.panelElement.parentElement.parentElement);
                } else {
                    setPanelFocus(options.tab.panelElement);
                }
            }
        });
        this.bindSort();

        const outlineParam: IObject = {
            id: this.blockId,
            preview: this.isPreview
        };
        let notebookId: string;
        getAllModels().editor.some(item => {
            if (item.editor.protyle.block.rootID === this.blockId) {
                notebookId = item.editor.protyle.notebookId;
                return true;
            }
        });
        if (isEncryptedBox(notebookId)) {
            outlineParam.notebook = notebookId;
        }
        fetchPost("/api/outline/getDocOutline", outlineParam, response => {
            this.update(response);
            if (this.blockId) {
                this.updateDocTitle((options.tab.model as Editor)?.editor?.protyle?.background?.ial, response.data?.length || 0);
            }
        });
    }

    private handleCallback() {
        if (this.type === "local") {
            fetchPost("/api/block/checkBlockExist", {id: this.blockId}, existResponse => {
                if (!existResponse.data) {
                    this.parent.parent.removeTab(this.parent.id);
                }
            });
        }
    }

    private handleMsgCallback(data: IWebSocketData) {
        if (data) {
            switch (data.cmd) {
                case "savedoc":
                    this.onTransaction(data);
                    break;
                case "rename":
                    if (this.type === "local" && this.blockId === data.data.id) {
                        this.parent.updateTitle(getDocDisplayName(data.data.title, data.data.empty));
                        this.protyle.model.parent.updateTitle(getDocDisplayName(data.data.title, data.data.empty));
                    } else {
                        this.updateDocTitle({
                            title: data.data.title,
                            icon: Constants.ZWSP
                        }, -1);
                    }
                    break;
                case "closeBox":
                case "removeBox":
                    if (this.type === "local") {
                        fetchPost("/api/block/checkBlockExist", {id: this.blockId}, existResponse => {
                            if (!existResponse.data) {
                                this.parent.parent.removeTab(this.parent.id);
                            }
                        });
                    }
                    break;
                case "removeDoc":
                    if (data.data.ids.includes(this.blockId) && this.type === "local") {
                        this.parent.parent.removeTab(this.parent.id);
                    }
                    break;
            }
        }
    }

    private bindSort() {
        const previous = (row: Element) => {
            const sibling = row.previousElementSibling;
            return sibling?.tagName === "UL" ? sibling.previousElementSibling : sibling;
        };
        const parent = (row: Element) => row.parentElement.classList.contains("b3-list") ? null : row.parentElement.previousElementSibling;
        const sourceEditor = () => getAllModels().editor.find(item => item.editor.protyle.block.rootID === this.blockId)?.editor.protyle;
        const allowed = (editor: IProtyle) => editor && !editor.disabled && !window.scribli.config.readonly && !this.isPreview &&
            !this.preFilterExpandIds && !this.element.hasAttribute("aria-busy") && !this.element.hasAttribute("data-loading") &&
            !hasPausedWrites(editor) && !failedBlockID(editor);
        const move = async (editor: IProtyle, row: HTMLElement, target: HTMLElement, placement: string, keyboard = false) => {
            if (!allowed(editor) || row === target || !this.element.contains(row) || !this.element.contains(target) ||
                (row.nextElementSibling?.tagName === "UL" && row.nextElementSibling.contains(target))) return;
            const id = row.dataset.nodeId;
            const rootID = this.blockId;
            const oldPrevious = previous(row)?.getAttribute("data-node-id");
            const oldParent = parent(row)?.getAttribute("data-node-id");
            const previousID = (placement === "after" ? target : placement === "before" ? previous(target) : null)?.getAttribute("data-node-id");
            const parentID = (placement === "inside" ? target : parent(target))?.getAttribute("data-node-id");
            if (!id || previousID === id || parentID === id || (previousID === oldPrevious && parentID === oldParent)) return;
            const outlineStructure = Array.from(this.element.querySelectorAll<HTMLElement>("li[data-node-id]"),
                item => `${item.dataset.nodeId}:${item.dataset.subtype};`).join("");
            const doOperations: IOperation[] = [{action: "moveOutlineHeading", id, previousID, parentID, context: {outlineStructure}}];
            const undoOperations: IOperation[] = [{action: "moveOutlineHeading", id, previousID: oldPrevious, parentID: oldParent}];
            this.element.setAttribute("aria-busy", "true");
            try {
                editor.wysiwyg.flushPendingInput();
                await queueTransaction(editor, async () => {
                    if (editor.disabled || editor.block.rootID !== rootID || !row.isConnected || !target.isConnected ||
                        hasPausedWrites(editor) || failedBlockID(editor)) return;
                    await fetchPostStrict("/api/transactions", {app: Constants.SCRIBLI_APPID, session: editor.id,
                        transactions: [{doOperations, undoOperations}]});
                    editor.undo.add(doOperations, undoOperations, editor);
                });
            } catch (error) {
                showMessage(error.message || window.scribli.languages.settingsSaveFailed, 5000, "error");
            } finally {
                this.element.removeAttribute("aria-busy");
                if (keyboard && this.blockId === rootID && (document.activeElement === row || document.activeElement === document.body)) {
                    this.element.querySelector<HTMLElement>(`li[data-node-id="${id}"]`)?.focus();
                }
            }
        };
        this.element.addEventListener("keydown", event => {
            const row = (event.target as HTMLElement).closest<HTMLElement>("li[data-node-id]");
            if (!row || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            const next = row.nextElementSibling;
            const up = event.key === "ArrowUp";
            const target = up ? previous(row) : next?.tagName === "UL" ? next.nextElementSibling : next;
            if (target instanceof HTMLElement && target.dataset.nodeId) void move(sourceEditor(), row, target, up ? "before" : "after", true);
        });
        this.element.addEventListener("mousedown", (event: MouseEvent) => {
            const item = hasClosestByClassName(event.target as HTMLElement, "b3-list-item");
            const editor = sourceEditor();
            if (event.button !== 0 || !item || item.tagName !== "LI" || !allowed(editor) ||
                (event.target as HTMLElement).closest(".b3-list-item__toggle,button")) {
                return;
            }
            const documentSelf = document;
            documentSelf.ondragstart = () => false;
            let ghostElement: HTMLElement;
            let selectItem: HTMLElement;
            const contentRect = this.element.getBoundingClientRect();
            documentSelf.onmousemove = (moveEvent: MouseEvent) => {
                if (!editor || editor.disabled || !ghostElement && Math.abs(moveEvent.clientY - event.clientY) < 3 &&
                    Math.abs(moveEvent.clientX - event.clientX) < 3) {
                    return;
                }
                moveEvent.preventDefault();
                moveEvent.stopPropagation();
                if (!ghostElement) {
                    item.style.opacity = "0.38";
                    ghostElement = item.cloneNode(true) as HTMLElement;
                    this.element.append(ghostElement);
                    ghostElement.setAttribute("id", "dragGhost");
                    ghostElement.firstElementChild.setAttribute("style", "padding-left:4px");
                    ghostElement.setAttribute("style", `border-radius: var(--b3-border-radius);background-color: var(--b3-list-hover);position: fixed; top: ${event.clientY}px; left: ${event.clientX}px; z-index:999997;`);
                    ghostElement.style.pointerEvents = "none";
                    ghostElement.removeAttribute("data-node-id");
                }
                ghostElement.style.top = moveEvent.clientY + "px";
                ghostElement.style.left = moveEvent.clientX + "px";
                dragOverScroll(moveEvent, contentRect, this.element);
                if (!this.element.contains(moveEvent.target as Element)) {
                    this.element.querySelectorAll(".dragover__top, .dragover__bottom, .dragover, .dragover__current").forEach(item => {
                        item.classList.remove("dragover__top", "dragover__bottom", "dragover", "dragover__current");
                    });
                    return;
                }
                selectItem = hasClosestByClassName(moveEvent.target as HTMLElement, "b3-list-item") as HTMLElement;
                this.element.querySelectorAll(".dragover__top, .dragover__bottom, .dragover, .dragover__current").forEach(item => {
                    item.classList.remove("dragover__top", "dragover__bottom", "dragover", "dragover__current");
                });
                if (!selectItem || selectItem.tagName !== "LI" || selectItem.style.position === "fixed" ||
                    (item.nextElementSibling?.tagName === "UL" && item.nextElementSibling.contains(selectItem))) return;
                if (selectItem === item) {
                    selectItem.classList.add("dragover__current");
                    return;
                }
                const selectRect = selectItem.getBoundingClientRect();
                const dragHeight = selectRect.height * .2;
                if (moveEvent.clientY > selectRect.bottom - dragHeight) {
                    selectItem.classList.add("dragover__bottom");
                } else if (moveEvent.clientY < selectRect.top + dragHeight) {
                    selectItem.classList.add("dragover__top");
                } else {
                    selectItem.classList.add("dragover");
                }
            };

            const cancel = (key: KeyboardEvent) => {
                if (key.key !== "Escape") return;
                key.preventDefault();
                key.stopImmediatePropagation();
                finish();
            };
            const blur = () => finish();
            const finish = (release?: MouseEvent) => {
                document.removeEventListener("keydown", cancel, true);
                window.removeEventListener("blur", blur);
                documentSelf.onmousemove = null;
                documentSelf.onmouseup = null;
                documentSelf.ondragstart = null;
                documentSelf.onselectstart = null;
                documentSelf.onselect = null;
                ghostElement?.remove();
                item.style.opacity = "";
                stopScrollAnimation();
                if (release && selectItem?.contains(release.target as Node)) {
                    const placement = selectItem.classList.contains("dragover__top") ? "before" :
                        selectItem.classList.contains("dragover__bottom") ? "after" : selectItem.classList.contains("dragover") ? "inside" : "";
                    if (placement) void move(editor, item, selectItem, placement);
                }
                this.element.querySelectorAll(".dragover__top, .dragover__bottom, .dragover, .dragover__current").forEach(item => {
                    item.classList.remove("dragover__top", "dragover__bottom", "dragover", "dragover__current");
                });
            };
            document.addEventListener("keydown", cancel, true);
            window.addEventListener("blur", blur);
            documentSelf.onmouseup = finish;
        });
    }

    public updateDocTitle(ial?: Record<string, string>, count?: number) {
        const docTitleElement = this.headerElement.nextElementSibling as HTMLElement;
        if (this.type === "pin") {
            if (!ial && typeof count === "undefined") {
                docTitleElement.classList.add("fn__none");
                return;
            }
            if (ial) {
                let iconHTML = `${unicode2Emoji(ial.icon || window.scribli.storage[Constants.LOCAL_IMAGES].file, "b3-list-item__graphic", true)}`;
                if (ial.icon === Constants.ZWSP && docTitleElement.firstElementChild) {
                    iconHTML = docTitleElement.firstElementChild.outerHTML;
                }
                const title = getDocDisplayName(ial.title, ial[Constants.CUSTOM_SY_TITLE_EMPTY] === "true");
                docTitleElement.innerHTML = `${iconHTML}<span class="b3-list-item__text">${escapeHtml(title)}</span>${docTitleElement.querySelector(".counter")?.outerHTML || ""}`;
                docTitleElement.setAttribute("title", title);
                docTitleElement.classList.remove("fn__none");
            }
            if (typeof count === "number" && count !== -1) {
                const counterElement = docTitleElement.querySelector(".counter") as HTMLElement;
                if (count > 0) {
                    if (counterElement) {
                        counterElement.textContent = count.toString();
                    } else {
                        docTitleElement.insertAdjacentHTML("beforeend", `<span class="counter">${count.toString()}</span>`);
                    }
                } else {
                    counterElement?.remove();
                }
            }
        } else {
            docTitleElement.classList.add("fn__none");
        }
    }

    private onTransaction(data: IWebSocketData) {
        if (data.data.rootID !== this.blockId) {
            return;
        }
        let needReload = false;
        const ops = data.data.sources[0];
        ops.doOperations.find((item: IOperation) => {
            if (item.action === "update" &&
                (this.element.querySelector(`.b3-list-item[data-node-id="${item.id}"]`) || item.data.indexOf('data-type="NodeHeading"') > -1)) {
                needReload = true;
                return true;
            } else if (item.action === "insert" && item.data.indexOf('data-type="NodeHeading"') > -1) {
                needReload = true;
                return true;
            } else if (item.action === "delete" || item.action === "move") {
                needReload = true;
                return true;
            }
        });
        if (!needReload && ops.undoOperations) {
            ops.undoOperations.find((item: IOperation) => {
                if (item.action === "update" && item.data?.indexOf('data-type="NodeHeading"') > -1) {
                    needReload = true;
                    return true;
                }
            });
        }
        if (needReload) {
            const outlineParam: IObject = {
                id: this.blockId,
                preview: this.isPreview
            };
            let notebookId: string;
            getAllModels().editor.some(item => {
                if (item.editor.protyle.block.rootID === this.blockId) {
                    notebookId = item.editor.protyle.notebookId;
                    return true;
                }
            });
            if (isEncryptedBox(notebookId)) {
                outlineParam.notebook = notebookId;
            }
            fetchPost("/api/outline/getDocOutline", outlineParam, response => {
                if (data.data.rootID !== this.blockId) {
                    return;
                }
                this.update(response);
                this.updateDocTitle(null, response.data?.length || 0);
                // 
                if (getSelection().rangeCount > 0) {
                    const blockElement = hasClosestBlock(getSelection().getRangeAt(0).startContainer);
                    if (blockElement && blockElement.getAttribute("data-type") === "NodeHeading") {
                        this.setCurrent(blockElement);
                    }
                }
            });
        }
    }

    public setCurrent(nodeElement: HTMLElement) {
        if (!nodeElement) {
            return;
        }
        if (nodeElement.getAttribute("data-type") === "NodeHeading" &&
            !hasClosestByClassName(nodeElement, "bq") &&
            !hasClosestByClassName(nodeElement, "callout-content")) {
            this.setCurrentById(nodeElement.getAttribute("data-node-id"));
        } else {
            let previousElement = getPreviousBlock(nodeElement);
            while (previousElement) {
                if (previousElement.getAttribute("data-type") === "NodeHeading" &&
                    !hasClosestByClassName(previousElement, "bq") &&
                    !hasClosestByClassName(previousElement, "callout-content")) {
                    break;
                } else {
                    previousElement = getPreviousBlock(previousElement);
                }
            }
            if (previousElement) {
                this.setCurrentById(previousElement.getAttribute("data-node-id"));
            } else {
                const breadcrumbParam: Record<string, any> = {
                    id: nodeElement.getAttribute("data-node-id"),
                    excludeTypes: []
                };
                let notebookId: string;
                getAllModels().editor.some(editorItem => {
                    if (editorItem.editor.protyle.block.rootID === this.blockId) {
                        notebookId = editorItem.editor.protyle.notebookId;
                        return true;
                    }
                });
                if (isEncryptedBox(notebookId)) {
                    breadcrumbParam.notebook = notebookId;
                }
                fetchPost("/api/block/getBlockBreadcrumb", breadcrumbParam, (response) => {
                    response.data.reverse().find((item: IBreadcrumb) => {
                        if (item.type === "NodeHeading") {
                            this.setCurrentById(item.id);
                            return true;
                        }
                    });
                });
            }
        }
    }

    public setCurrentByPreview(nodeElement: Element) {
        if (!nodeElement) {
            return;
        }
        let previousElement = nodeElement;
        while (previousElement && !previousElement.classList.contains("b3-typography")) {
            if (["H1", "H2", "H3", "H4", "H5", "H6"].includes(previousElement.tagName)) {
                break;
            } else {
                previousElement = previousElement.previousElementSibling || previousElement.parentElement;
            }
        }
        if (previousElement && previousElement.id) {
            this.setCurrentById(previousElement.id);
        }
    }

    private setCurrentById(id: string, scroll = true) {
        this.element.querySelectorAll(".b3-list-item.b3-list-item--focus").forEach(item => {
            item.classList.remove("b3-list-item--focus");
        });
        let currentElement = this.element.querySelector(`.b3-list-item[data-node-id="${id}"]`) as HTMLElement;
        if (!currentElement) {
            return;
        }
        if (window.scribli.storage[Constants.LOCAL_OUTLINE].keepCurrentExpand) {
            let ulElement = currentElement.parentElement;
            while (ulElement && !ulElement.classList.contains("b3-list") && ulElement.tagName === "UL") {
                ulElement.classList.remove("fn__none");
                ulElement.previousElementSibling.querySelector(".b3-list-item__arrow").classList.add("b3-list-item__arrow--open");
                ulElement = ulElement.parentElement;
            }
            this.saveExpendIds();
        } else {
            while (currentElement && currentElement.clientHeight === 0) {
                currentElement = currentElement.parentElement.previousElementSibling as HTMLElement;
            }
        }
        if (currentElement) {
            currentElement.classList.add("b3-list-item--focus");
            if (scroll) {
                const elementRect = this.element.getBoundingClientRect();
                this.element.scrollTop = this.element.scrollTop + (currentElement.getBoundingClientRect().top - (elementRect.top + elementRect.height / 2));
            }
        }
    }

    public update(data: IWebSocketData, callbackId?: string) {
        let currentElement = this.element.querySelector(".b3-list-item--focus");
        let currentId;
        if (currentElement) {
            currentId = currentElement.getAttribute("data-node-id");
        }
        const scrollTop = this.element.scrollTop;
        if (typeof callbackId !== "undefined") {
            if (this.blockId !== callbackId) this.preFilterExpandIds = null;
            this.blockId = callbackId;
        }
        const focused = (document.activeElement as HTMLElement)?.closest<HTMLElement>(".sy__outline li[data-node-id]");
        const focusID = this.element.contains(focused) && focused?.dataset.nodeId;
        this.tree.updateData(data.data);
        this.element.querySelectorAll<HTMLElement>("li[data-node-id]").forEach(row => {
            row.tabIndex = 0;
            row.onkeydown = event => {
                if (event.key === "Enter" && !event.altKey && !event.ctrlKey && !event.metaKey) {
                    event.preventDefault();
                    event.stopPropagation();
                    row.querySelector<HTMLElement>(".b3-list-item__text")?.click();
                }
            };
            row.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
            if (row.dataset.nodeId === focusID) row.focus({preventScroll: true});
        });

        if (this.isPreview) {
            this.tree.element.querySelectorAll(".popover__block").forEach(item => {
                item.classList.remove("popover__block");
            });
            this.element.scrollTop = scrollTop;
        } else if (this.blockId) {
            if ((this.headerElement.querySelector("input.b3-text-field.search__label") as HTMLInputElement).value) {
                this.setFilter();
            }
            this.element.scrollTop = scrollTop;
        }
        if (currentId) {
            currentElement = this.element.querySelector(`[data-node-id="${currentId}"]`);
            if (currentElement) {
                currentElement.classList.add("b3-list-item--focus");
            }
        }
        this.element.removeAttribute("data-loading");
    }

    public saveExpendIds() {
        if (this.preFilterExpandIds || window.scribli.config.readonly || window.scribli.isPublish) {
            return;
        }

        if (!this.isPreview && this.type === "pin") {
            fetchPost("/api/storage/setOutlineStorage", {
                docID: this.blockId,
                val: {
                    expandIds: this.tree.getExpandIds()
                }
            });
        }
    }

    /**
     */
    private setFilter() {
        this.element.querySelector("[data-filter-empty]")?.remove();
        this.element.querySelectorAll('li.b3-list-item[style$="display: none;"]').forEach((item: HTMLElement) => {
            item.style.display = "";
        });
        this.element.querySelectorAll("ul.fn__none").forEach((item) => {
            item.previousElementSibling.querySelector(".b3-list-item__toggle").classList.remove("fn__hidden");
        });
        const keyword = (this.headerElement.querySelector("input.b3-text-field.search__label") as HTMLInputElement).value.toLowerCase();
        if (keyword) {
            if (!this.preFilterExpandIds) {
                this.preFilterExpandIds = this.tree.getExpandIds();
            }
            const processUL = (ul: Element) => {
                let hasMatch = false;
                let hasChildMatch = false;
                const children = ul.querySelectorAll(":scope > li.b3-list-item");

                children.forEach((liItem: HTMLElement) => {
                    const nextUlElement = (liItem.nextElementSibling && liItem.nextElementSibling.tagName === "UL") ? liItem.nextElementSibling as HTMLElement : undefined;

                    let childResult = {hasMatch: false, hasChildMatch: false};
                    if (nextUlElement) {
                        childResult = processUL(nextUlElement);
                    }

                    const arrowElement = liItem.querySelector(".b3-list-item__arrow");
                    if ((liItem.querySelector(".b3-list-item__text")?.textContent || "").trim().toLowerCase().includes(keyword)) {
                        liItem.style.display = "";
                        hasMatch = true;

                        if (nextUlElement) {
                            nextUlElement.classList.remove("fn__none");
                            if (childResult.hasMatch || childResult.hasChildMatch) {
                                arrowElement.classList.add("b3-list-item__arrow--open");
                                nextUlElement.classList.remove("fn__none");
                            } else {
                                arrowElement.classList.remove("b3-list-item__arrow--open");
                                arrowElement.parentElement.classList.add("fn__hidden");
                                nextUlElement.classList.add("fn__none");
                            }
                        }
                    } else if (childResult.hasMatch || childResult.hasChildMatch) {
                        liItem.style.display = "";
                        hasChildMatch = true;

                        if (nextUlElement) {
                            nextUlElement.classList.remove("fn__none");
                            arrowElement.classList.add("b3-list-item__arrow--open");
                        }
                    } else {
                        liItem.style.display = "none";
                        if (nextUlElement) {
                            nextUlElement.classList.add("fn__none");
                        }
                    }
                });
                return {hasMatch, hasChildMatch};
            };

            const result = processUL(this.element.firstElementChild);
            if (!result.hasMatch && !result.hasChildMatch && this.element.querySelector("li.b3-list-item")) {
                const empty = document.createElement("div");
                empty.dataset.filterEmpty = "";
                empty.className = "b3-list--empty";
                empty.setAttribute("role", "status");
                empty.textContent = window.scribli.languages.emptyContent;
                this.element.append(empty);
            }
            return;
        }
        this.tree.setExpandIds(this.preFilterExpandIds);
        this.preFilterExpandIds = null;
    }

    /**
     */
    private getHeadingLevel(element: HTMLElement) {
        return parseInt(element.getAttribute("data-subtype")?.replace("h", "") || "0");
    }

    /**
     */
    private expandToLevel(targetLevel: number) {
        if (targetLevel >= 6) {
            this.tree.expandAll();
        } else {
            this.element.querySelectorAll("li.b3-list-item").forEach(item => {
                const headingLevel = this.getHeadingLevel(item as HTMLElement);
                const arrowElement = item.querySelector(".b3-list-item__arrow");
                if (item.nextElementSibling && item.nextElementSibling.tagName === "UL" && arrowElement) {
                    if (headingLevel > 0 && headingLevel < targetLevel) {
                        arrowElement.classList.add("b3-list-item__arrow--open");
                        item.nextElementSibling.classList.remove("fn__none");
                    } else if (headingLevel >= targetLevel) {
                        arrowElement.classList.remove("b3-list-item__arrow--open");
                        item.nextElementSibling.classList.add("fn__none");
                    }
                }
            });
        }
        this.saveExpendIds();
    }

    /**
     */
    private showExpandLevelMenu(target: HTMLElement) {
        window.scribli.menus.menu.remove();
        window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_OUTLINE_EXPAND_LEVEL);
        for (let i = 1; i <= 6; i++) {
            window.scribli.menus.menu.append(new MenuItem({
                id: `heading${i}`,
                icon: `iconH${i}`,
                label: window.scribli.languages[`heading${i}`],
                click: () => this.expandToLevel(i)
            }).element);
        }
        const rect = target.getBoundingClientRect();
        window.scribli.menus.menu.popup({
            x: rect.left,
            y: rect.bottom,
            h: rect.height
        });
        return window.scribli.menus.menu;
    }

    /**
     */
    private collapseSameLevel(element: HTMLElement, expand?: boolean) {
        this.element.querySelectorAll(`li.b3-list-item[data-subtype="${element.getAttribute("data-subtype")}"]`).forEach(item => {
            const arrowElement = item.querySelector(".b3-list-item__arrow");
            if (typeof expand === "undefined") {
                expand = !element.querySelector(".b3-list-item__arrow").classList.contains("b3-list-item__arrow--open");
            }
            if (expand) {
                if (item.nextElementSibling && item.nextElementSibling.tagName === "UL") {
                    item.nextElementSibling.classList.remove("fn__none");
                    arrowElement.classList.add("b3-list-item__arrow--open");
                }
                let ulElement = item.parentElement;
                while (ulElement && !ulElement.classList.contains("b3-list") && ulElement.tagName === "UL") {
                    ulElement.classList.remove("fn__none");
                    ulElement.previousElementSibling.querySelector(".b3-list-item__arrow").classList.add("b3-list-item__arrow--open");
                    ulElement = ulElement.parentElement;
                }
            } else {
                if (item.nextElementSibling && item.nextElementSibling.tagName === "UL") {
                    item.nextElementSibling.classList.add("fn__none");
                    arrowElement.classList.remove("b3-list-item__arrow--open");
                }
            }
        });
        this.saveExpendIds();
    }

    private collapseChildren(element: HTMLElement, expand?: boolean) {
        const nextElement = element.nextElementSibling;
        if (!nextElement || nextElement.tagName !== "UL") {
            return;
        }
        const arrowElement = element.querySelector(".b3-list-item__arrow");
        if (typeof expand === "undefined") {
            expand = !arrowElement.classList.contains("b3-list-item__arrow--open");
        }
        if (expand) {
            arrowElement.classList.add("b3-list-item__arrow--open");
            nextElement.classList.remove("fn__none");
            nextElement.querySelectorAll("ul").forEach(item => {
                item.previousElementSibling.querySelector(".b3-list-item__arrow").classList.add("b3-list-item__arrow--open");
                item.classList.remove("fn__none");
            });
        } else {
            arrowElement.classList.remove("b3-list-item__arrow--open");
            nextElement.classList.add("fn__none");
        }
        this.saveExpendIds();
    }

    /**
     */
    private showContextMenu(element: HTMLElement, event: MouseEvent) {
        if (this.isPreview) {
            return;
        }
        const currentLevel = this.getHeadingLevel(element);
        window.scribli.menus.menu.remove();
        window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_OUTLINE_CONTEXT);
        const id = element.getAttribute("data-node-id");
        if (!window.scribli.config.readonly) {
            if (currentLevel > 1) {
                window.scribli.menus.menu.append(new MenuItem({
                    id: "upgrade",
                    icon: "iconUp",
                    label: window.scribli.languages.upgrade,
                    click: () => {
                        const data = this.getProtyleAndBlockElement(element);
                        if (data) {
                            turnsIntoTransaction({
                                protyle: data.protyle,
                                selectsElement: [data.blockElement],
                                type: "Blocks2Hs",
                                level: currentLevel - 1
                            });
                        }
                    }
                }).element);
            }

            if (currentLevel < 6) {
                window.scribli.menus.menu.append(new MenuItem({
                    id: "downgrade",
                    icon: "iconDown",
                    label: window.scribli.languages.downgrade,
                    click: () => {
                        const data = this.getProtyleAndBlockElement(element);
                        if (data) {
                            turnsIntoTransaction({
                                protyle: data.protyle,
                                selectsElement: [data.blockElement],
                                type: "Blocks2Hs",
                                level: currentLevel + 1
                            });
                        }
                    }
                }).element);
            }

            checkFold(id, (zoomIn) => {
                openFileById({
                    app: this.app,
                    id,
                    scrollPosition: "start",
                    action: zoomIn ? [Constants.CB_GET_FOCUS, Constants.CB_GET_ALL, Constants.CB_GET_HTML, Constants.CB_GET_OUTLINE] : [Constants.CB_GET_FOCUS, Constants.CB_GET_OUTLINE, Constants.CB_GET_SETID, Constants.CB_GET_CONTEXT, Constants.CB_GET_HTML],
                });
            });
            this.setCurrentById(id, false);
            const headingSubMenu = [];
            if (currentLevel !== 1) {
                headingSubMenu.push(this.genHeadingTransform(id, 1));
            }
            if (currentLevel !== 2) {
                headingSubMenu.push(this.genHeadingTransform(id, 2));
            }
            if (currentLevel !== 3) {
                headingSubMenu.push(this.genHeadingTransform(id, 3));
            }
            if (currentLevel !== 4) {
                headingSubMenu.push(this.genHeadingTransform(id, 4));
            }
            if (currentLevel !== 5) {
                headingSubMenu.push(this.genHeadingTransform(id, 5));
            }
            if (currentLevel !== 6) {
                headingSubMenu.push(this.genHeadingTransform(id, 6));
            }

            if (headingSubMenu.length > 0) {
                window.scribli.menus.menu.append(new MenuItem({
                    id: "tWithSubtitle",
                    type: "submenu",
                    icon: "iconRefresh",
                    label: window.scribli.languages.tWithSubtitle,
                    submenu: headingSubMenu
                }).element);
            }

            window.scribli.menus.menu.append(new MenuItem({id: "separator_1", type: "separator"}).element);

            window.scribli.menus.menu.append(new MenuItem({
                id: "insertSameLevelHeadingBefore",
                icon: "iconBefore",
                label: window.scribli.languages.insertSameLevelHeadingBefore,
                click: () => {
                    const data = this.getProtyleAndBlockElement(element);
                    if (!data) {
                        return;
                    }
                    const newId = Lute.NewNodeID();
                    const html = `<div data-subtype="h${currentLevel}" data-node-id="${newId}" data-type="NodeHeading" class="h${currentLevel}"><div contenteditable="true" spellcheck="false"><wbr></div><div class="protyle-attr" contenteditable="false">${Constants.ZWSP}</div></div>`;
                    const previousID = data.blockElement.previousElementSibling?.getAttribute("data-node-id");
                    data.blockElement.insertAdjacentHTML("beforebegin", html);
                    const newElement = data.blockElement.previousElementSibling;
                    newElement.scrollIntoView();
                    focusByWbr(newElement, document.createRange());
                    transaction(data.protyle, [{
                        action: "insert",
                        data: html,
                        id: newId,
                        previousID,
                        parentID: data.blockElement.parentElement.getAttribute("data-node-id") || data.protyle.block.parentID,
                    }], [{
                        action: "delete",
                        id: newId
                    }]);
                }
            }).element);

            window.scribli.menus.menu.append(new MenuItem({
                id: "insertSameLevelHeadingAfter",
                icon: "iconAfter",
                label: window.scribli.languages.insertSameLevelHeadingAfter,
                click: () => {
                    fetchPost("/api/block/getHeadingDeleteTransaction", {
                        id,
                    }, (deleteResponse) => {
                        const data = this.getProtyleAndBlockElement(element);
                        if (!data || !deleteResponse.data?.doOperations?.length) {
                            return;
                        }
                        const previousID = deleteResponse.data.doOperations[deleteResponse.data.doOperations.length - 1].id;

                        const newId = Lute.NewNodeID();
                        const html = `<div data-subtype="h${currentLevel}" data-node-id="${newId}" data-type="NodeHeading" class="h${currentLevel}"><div contenteditable="true" spellcheck="false"><wbr></div><div class="protyle-attr" contenteditable="false">${Constants.ZWSP}</div></div>`;
                        const previousElement = data.protyle.wysiwyg.element.querySelector(`[data-node-id="${previousID}"]`);
                        if (previousElement) {
                            previousElement.insertAdjacentHTML("afterend", html);
                            const newElement = previousElement.nextElementSibling;
                            newElement.scrollIntoView();
                            focusByWbr(newElement, document.createRange());
                        }
                        transaction(data.protyle, [{
                            action: "insert",
                            data: html,
                            id: newId,
                            previousID,
                        }], [{
                            action: "delete",
                            id: newId
                        }]);
                    });
                }
            }).element);

            if (currentLevel < 6) {
                window.scribli.menus.menu.append(new MenuItem({
                    id: "addChildHeading",
                    icon: "iconAdd",
                    label: window.scribli.languages.addChildHeading,
                    click: () => {
                        fetchPost("/api/block/getHeadingDeleteTransaction", {
                            id,
                        }, (deleteResponse) => {
                            if (!deleteResponse.data?.doOperations?.length || !deleteResponse.data?.undoOperations) {
                                return;
                            }
                            let previousID = deleteResponse.data.doOperations[deleteResponse.data.doOperations.length - 1].id;
                            deleteResponse.data.undoOperations.find((operationsItem: IOperation, index: number) => {
                                const startIndex = operationsItem.data.indexOf(' data-subtype="h');
                                if (index > 0 && startIndex > -1 && startIndex < 260 && parseInt(operationsItem.data.substring(startIndex + 16, startIndex + 17)) === currentLevel + 1) {
                                    previousID = deleteResponse.data.undoOperations[index - 1].id;
                                    return true;
                                }
                            });


                            const data = this.getProtyleAndBlockElement(element);
                            if (!data) {
                                return;
                            }
                            const newId = Lute.NewNodeID();
                            const html = `<div data-subtype="h${currentLevel + 1}" data-node-id="${newId}" data-type="NodeHeading" class="h${currentLevel + 1}"><div contenteditable="true" spellcheck="false"><wbr></div><div class="protyle-attr" contenteditable="false">${Constants.ZWSP}</div></div>`;
                            const previousElement = data.protyle.wysiwyg.element.querySelector(`[data-node-id="${previousID}"]`);
                            if (previousElement) {
                                previousElement.insertAdjacentHTML("afterend", html);
                                const newElement = previousElement.nextElementSibling;
                                newElement.scrollIntoView();
                                focusByWbr(newElement, document.createRange());
                            }
                            transaction(data.protyle, [{
                                action: "insert",
                                data: html,
                                id: newId,
                                previousID,
                            }], [{
                                action: "delete",
                                id: newId
                            }]);
                        });
                    }
                }).element);
            }

            window.scribli.menus.menu.append(new MenuItem({id: "separator_2", type: "separator"}).element);
        }

        window.scribli.menus.menu.append(new MenuItem({
            id: "copyHeadings1",
            icon: "iconCopy",
            label: `${window.scribli.languages.copy} ${window.scribli.languages.headings1}`,
            click: () => {
                const data = this.getProtyleAndBlockElement(element);
                fetchPost("/api/block/getHeadingChildrenDOM", {
                    id,
                    removeFoldAttr: data.blockElement.getAttribute("fold") !== "1"
                }, (response) => {
                    writeText(response.data + Constants.ZWSP);
                });
            }
        }).element);

        if (!window.scribli.config.readonly) {
            window.scribli.menus.menu.append(new MenuItem({
                id: "cutHeadings1",
                icon: "iconCut",
                label: `${window.scribli.languages.cut} ${window.scribli.languages.headings1}`,
                click: () => {
                    const data = this.getProtyleAndBlockElement(element);
                fetchPost("/api/block/getHeadingChildrenDOM", {
                    id,
                    removeFoldAttr: data.blockElement.getAttribute("fold") !== "1"
                }, (response) => {
                    writeText(response.data + Constants.ZWSP);
                    fetchPost("/api/block/getHeadingDeleteTransaction", {
                            id,
                        }, (deleteResponse) => {
                            deleteResponse.data.doOperations.forEach((operation: IOperation) => {
                                data.protyle.wysiwyg.element.querySelectorAll(`[data-node-id="${operation.id}"]`).forEach((itemElement: HTMLElement) => {
                                    itemElement.remove();
                                });
                            });
                            if (data.protyle.wysiwyg.element.childElementCount === 0) {
                                const newID = Lute.NewNodeID();
                                const emptyElement = genEmptyElement(false, false, newID);
                                data.protyle.wysiwyg.element.insertAdjacentElement("afterbegin", emptyElement);
                                deleteResponse.data.doOperations.push({
                                    action: "insert",
                                    data: emptyElement.outerHTML,
                                    id: newID,
                                    parentID: data.protyle.block.parentID
                                });
                                deleteResponse.data.undoOperations.push({
                                    action: "delete",
                                    id: newID,
                                });
                                focusBlock(emptyElement);
                            }
                            transaction(data.protyle, deleteResponse.data.doOperations, deleteResponse.data.undoOperations);
                        });
                    });
                }
            }).element);

            window.scribli.menus.menu.append(new MenuItem({
                id: "deleteHeadings1",
                icon: "iconTrashcan",
                label: `${window.scribli.languages.delete} ${window.scribli.languages.headings1}`,
                click: () => {
                    const data = this.getProtyleAndBlockElement(element);
                    fetchPost("/api/block/getHeadingDeleteTransaction", {
                        id,
                    }, (response) => {
                        response.data.doOperations.forEach((operation: IOperation) => {
                            data.protyle.wysiwyg.element.querySelectorAll(`[data-node-id="${operation.id}"]`).forEach((itemElement: HTMLElement) => {
                                itemElement.remove();
                            });
                        });
                        if (data.protyle.wysiwyg.element.childElementCount === 0) {
                            const newID = Lute.NewNodeID();
                            const emptyElement = genEmptyElement(false, false, newID);
                            data.protyle.wysiwyg.element.insertAdjacentElement("afterbegin", emptyElement);
                            response.data.doOperations.push({
                                action: "insert",
                                data: emptyElement.outerHTML,
                                id: newID,
                                parentID: data.protyle.block.parentID
                            });
                            response.data.undoOperations.push({
                                action: "delete",
                                id: newID,
                            });
                            focusBlock(emptyElement);
                        }
                        transaction(data.protyle, response.data.doOperations, response.data.undoOperations);
                    });
                }
            }).element);
        }
        window.scribli.menus.menu.append(new MenuItem({id: "separator_3", type: "separator"}).element);

        window.scribli.menus.menu.append(new MenuItem({
            id: "expandChildHeading",
            icon: "iconExpand",
            label: window.scribli.languages.expandChildHeading,
            accelerator: "⌘" + window.scribli.languages.clickArrow,
            click: () => this.collapseChildren(element, true)
        }).element);

        window.scribli.menus.menu.append(new MenuItem({
            id: "foldChildHeading",
            icon: "iconContract",
            label: window.scribli.languages.foldChildHeading,
            accelerator: "⌘" + window.scribli.languages.clickArrow,
            click: () => this.collapseChildren(element, false)
        }).element);

        window.scribli.menus.menu.append(new MenuItem({
            id: "expandSameLevelHeading",
            icon: "iconExpand",
            label: window.scribli.languages.expandSameLevelHeading,
            accelerator: "⌥" + window.scribli.languages.clickArrow,
            click: () => this.collapseSameLevel(element, true)
        }).element);

        window.scribli.menus.menu.append(new MenuItem({
            id: "foldSameLevelHeading",
            icon: "iconContract",
            label: window.scribli.languages.foldSameLevelHeading,
            accelerator: "⌥" + window.scribli.languages.clickArrow,
            click: () => this.collapseSameLevel(element, false)
        }).element);

        window.scribli.menus.menu.append(new MenuItem({
            id: "expandAll",
            icon: "iconExpand",
            label: window.scribli.languages.expandAll,
            click: () => {
                this.tree.expandAll();
                this.saveExpendIds();
            }
        }).element);

        window.scribli.menus.menu.append(new MenuItem({
            id: "foldAll",
            icon: "iconContract",
            label: window.scribli.languages.foldAll,
            click: () => {
                this.tree.collapseAll();
                this.saveExpendIds();
            }
        }).element);

        window.scribli.menus.menu.popup({
            x: event.clientX,
            y: event.clientY
        });
    }

    private getProtyleAndBlockElement(element: HTMLElement) {
        const id = element.getAttribute("data-node-id");
        let protyle: IProtyle;
        let blockElement: HTMLElement;
        getAllModels().editor.find(editItem => {
            if (editItem.editor.protyle.block.rootID === this.blockId) {
                protyle = editItem.editor.protyle;
                blockElement = protyle.wysiwyg.element.querySelector(`[data-node-id="${id}"]`);
                return true;
            }
        });

        if (!protyle || !blockElement) {
            return;
        }
        return {
            protyle, blockElement
        };
    }

    /**
     */
    private genHeadingTransform(id: string, level: number) {
        return {
            id: "heading" + level,
            iconHTML: "",
            icon: "iconHeading" + level,
            label: window.scribli.languages["heading" + level],
            click: () => {
                let protyle: IProtyle;
                getAllModels().editor.find(editItem => {
                    if (editItem.editor.protyle.block.rootID === this.blockId) {
                        protyle = editItem.editor.protyle;
                        return true;
                    }
                });

                if (!protyle) {
                    return;
                }

                fetchPost("/api/block/getHeadingLevelTransaction", {
                    id,
                    level
                }, (response) => {
                    response.data.doOperations.forEach((operation: any, index: number) => {
                        protyle.wysiwyg.element.querySelectorAll(`[data-node-id="${operation.id}"]`).forEach((itemElement: HTMLElement) => {
                            itemElement.outerHTML = operation.data;
                        });
                        protyle.wysiwyg.element.querySelectorAll(`[data-node-id="${operation.id}"]`).forEach((itemElement: HTMLElement) => {
                            mathRender(itemElement);
                        });
                        if (index === 0) {
                            const focusElement = protyle.wysiwyg.element.querySelector(`[data-node-id="${operation.id}"]`);
                            if (focusElement) {
                                focusElement.scrollIntoView({behavior: "smooth", block: "center"});
                            }
                        }
                    });
                    transaction(protyle, response.data.doOperations, response.data.undoOperations);
                });
            }
        };
    }
}
