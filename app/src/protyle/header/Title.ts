import {
    focusBlock,
    focusByOffset,
    focusByRange,
    focusByWbr,
    getEditorRange,
    getSelectionOffset,
} from "../util/selection";
import {fetchPost, fetchPostStrict} from "../../util/fetch";
import {replaceFileName, validateName} from "../../editor/rename";
import {MenuItem} from "../../menus/Menu";
import {openFileAttr,} from "../../menus/commonMenuItem";
import {Constants} from "../../constants";
import {matchHotKey} from "../util/hotKey";
import {readText} from "../util/compatibility";
import * as dayjs from "dayjs";
import {openFileById} from "../../editor/util";
import {getDocDisplayName, isEncryptedBox} from "../../util/pathName";
import {getContenteditableElement, getNoContainerElement} from "../wysiwyg/getBlock";
import {commonHotkey} from "../wysiwyg/commonHotkey";
import {nbsp2space} from "../util/normalizeText";
import {genEmptyElement} from "../../block/util";
import {transaction} from "../wysiwyg/transaction";
import {hideTooltip} from "../../dialog/tooltip";
import {commonClick} from "../wysiwyg/commonClick";
import {openTitleMenu} from "./openTitleMenu";
import {electronUndo} from "../undo";
import {enableLuteMarkdownSyntax, pasteTarget, restoreLuteMarkdownSyntax} from "../util/paste";
import {queueTransaction} from "../util/transactionQueue";

export class Title {
    public element: HTMLElement;
    public editElement: HTMLElement;
    private timeout: number;
    private pendingRename: () => Promise<void>;
    private renameResult = Promise.resolve();
    private failedLockRename?: {id: string, title: string, result: Promise<void>};
    private draftRoot?: string;
    private invalidRename = false;
    private pasteTimeout: number;
    private pendingPaste: () => void;

    constructor(protyle: IProtyle) {
        this.element = document.createElement("div");
        this.element.className = "protyle-title";
        // Detached windows can expose this field before the document ID and saved title arrive.
        this.element.inert = true;
        if (window.scribli.config.editor.displayBookmarkIcon) {
            this.element.classList.add("protyle-wysiwyg--attr");
        }
        if (protyle.options.render?.titleShowTop) {
            this.element.innerHTML = '<div class="protyle-attr"></div>';
        } else {
            this.element.innerHTML = `<button type="button" aria-label="${window.scribli.languages.documentMenu}" aria-description="${window.scribli.languages.documentMenuHint}" data-position="west" class="protyle-title__icon ariaLabel"><svg><use xlink:href="#iconFile"></use></svg></button>
<div contenteditable="true" spellcheck="${window.scribli.config.editor.spellcheck}" class="protyle-title__input" data-tip="${window.scribli.languages._kernel[16]}"> </div><div class="protyle-attr"></div>`;
            this.editElement = this.element.querySelector(".protyle-title__input");
            const pasteTitle = async (plain: boolean) => {
                const stillCurrent = pasteTarget(protyle, this.editElement);
                if (!stillCurrent) return;
                let text = await readText() || "";
                if (!text || !stillCurrent()) return;
                if (plain) {
                    text = text.replace(/<<assets\//g, "__@lt2assets/@__").replace(/>>/g, "__@gt2@__");
                    text = text.replace(/</g, ";;;lt;;;").replace(/>/g, ";;;gt;;;");
                    text = text.replace(/__@lt2assets\/@__/g, "<<assets/").replace(/__@gt2@__/g, ">>");
                    enableLuteMarkdownSyntax(protyle);
                    try {
                        text = protyle.lute.BlockDOM2EscapeMarkerContent(protyle.lute.Md2BlockDOM(text));
                    } finally {
                        restoreLuteMarkdownSyntax(protyle);
                    }
                    text = text.replace(/;;;lt;;;[^;]+;;;gt;;;/g, "");
                }
                const value = replaceFileName(text);
                if (value && document.execCommand("insertText", false, value)) this.rename(protyle);
            };
            this.editElement.addEventListener("paste", (event: ClipboardEvent) => {
                event.stopPropagation();
                event.preventDefault();
                const stillCurrent = pasteTarget(protyle, this.editElement);
                if (!stillCurrent) return;
                let text = event.clipboardData.getData("text/scribli") || event.clipboardData.getData("text/Scribli");
                if (text) {
                    try {
                        JSON.parse(text);
                        text = event.clipboardData.getData("text/plain");
                    } catch (e) {
                        // Intentionally empty.
                    }
                    text = protyle.lute.BlockDOM2Content(text);
                } else {
                    text = event.clipboardData.getData("text/plain");
                }
                const value = replaceFileName(text);
                if (!value) return;
                this.pendingPaste = () => {
                    this.pendingPaste = undefined;
                    if (!stillCurrent()) return;
                    document.execCommand("insertText", false, value);
                    this.rename(protyle);
                };
                this.pasteTimeout = window.setTimeout(() => this.pendingPaste?.(), 0);
            });
            this.editElement.addEventListener("click", () => {
                protyle.toolbar?.element.classList.add("fn__none");
            });
            this.editElement.addEventListener("input", (event: InputEvent) => {
                if (event.isComposing) {
                    return;
                }
                if (this.editElement.textContent === "") {
                    this.editElement.querySelectorAll("br").forEach(item => {
                        item.remove();
                    });
                }
                this.rename(protyle);
            });
            this.editElement.addEventListener("compositionend", () => {
                this.rename(protyle);
            });
            this.editElement.addEventListener("drop", (event: DragEvent) => {
                // 
                event.stopPropagation();
                event.preventDefault();
            });
            this.editElement.addEventListener("keydown", async (event: KeyboardEvent) => {
                if (event.isComposing) {
                    return;
                }

                if (commonHotkey(protyle, event)) {
                    return true;
                }
                if (matchHotKey("⇧⌘V", event)) {
                    event.preventDefault();
                    event.stopPropagation();
                    await pasteTitle(true);
                    return;
                }
                if (matchHotKey(window.scribli.config.keymap.general.enterBack.custom, event)) {
                    const ids = protyle.path.split("/");
                    if (ids.length > 2) {
                        openFileById({
                            app: protyle.app,
                            id: ids[ids.length - 2],
                            action: [Constants.CB_GET_FOCUS, Constants.CB_GET_SCROLL]
                        });
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    return;
                }
                if (electronUndo(event)) {
                    return;
                }
                if (event.key === "ArrowDown") {
                    const rects = getSelection().getRangeAt(0).getClientRects();
                    // 
                    if (rects.length === 0
                        || this.editElement.getBoundingClientRect().bottom - rects[rects.length - 1].bottom < 25) {
                        const noContainerElement = getNoContainerElement(protyle.wysiwyg.element.firstElementChild);
                        // 
                        if (noContainerElement) {
                            focusBlock(noContainerElement, protyle.wysiwyg.element);
                        }
                        event.preventDefault();
                        event.stopPropagation();
                    }
                } else if (event.key === "Enter") {
                    const firstElement = protyle.wysiwyg.element.firstElementChild;
                    const editElement = getContenteditableElement(firstElement);
                    if (editElement && editElement.textContent === "" && editElement.getAttribute("placeholder") ||
                        firstElement.classList.contains("li")) {
                        focusBlock(firstElement, protyle.wysiwyg.element);
                    } else {
                        const newId = Lute.NewNodeID();
                        const newElement = genEmptyElement(false, true, newId);
                        protyle.wysiwyg.element.insertAdjacentElement("afterbegin", newElement);
                        focusByWbr(newElement, protyle.toolbar.range || getEditorRange(newElement));
                        transaction(protyle, [{
                            action: "insert",
                            data: newElement.outerHTML,
                            id: newId,
                            parentID: protyle.block.parentID
                        }], [{
                            action: "delete",
                            id: newId,
                        }]);
                    }
                    event.preventDefault();
                    event.stopPropagation();
                } else if (matchHotKey(window.scribli.config.keymap.editor.general.attr.custom, event)) {
                    const docInfoParam: IObject = {
                        id: protyle.block.rootID
                    };
                    if (isEncryptedBox(protyle.notebookId)) {
                        docInfoParam.notebook = protyle.notebookId;
                    }
                    fetchPost("/api/block/getDocInfo", docInfoParam, (response) => {
                        openFileAttr(response.data.ial, "bookmark", protyle);
                    });
                    event.preventDefault();
                    event.stopPropagation();
                } else if (matchHotKey("⌘A", event)) {
                    getEditorRange(this.editElement).selectNodeContents(this.editElement);
                    event.preventDefault();
                    event.stopPropagation();
                }
            });
            const iconElement = this.element.querySelector(".protyle-title__icon") as HTMLElement;
            iconElement.addEventListener("click", (event) => {
                event.stopPropagation();
                event.preventDefault();
                if (event.shiftKey) {
                    const docInfoParam: IObject = {
                        id: protyle.block.rootID
                    };
                    if (isEncryptedBox(protyle.notebookId)) {
                        docInfoParam.notebook = protyle.notebookId;
                    }
                    fetchPost("/api/block/getDocInfo", docInfoParam, (response) => {
                        openFileAttr(response.data.ial, "bookmark", protyle);
                    });
                } else {
                    const iconRect = iconElement.getBoundingClientRect();
                    openTitleMenu(protyle, {x: iconRect.left, y: iconRect.bottom}, Constants.MENU_FROM_TITLE_PROTYLE);
                }
            });
            this.element.addEventListener("contextmenu", (event) => {
                if (event.shiftKey) {
                    return;
                }
                if (getSelection().rangeCount === 0 || iconElement.contains((event.target as HTMLElement))) {
                    openTitleMenu(protyle, {x: event.clientX, y: event.clientY}, Constants.MENU_FROM_TITLE_PROTYLE);
                    return;
                }
                protyle.toolbar?.element.classList.add("fn__none");
                window.scribli.menus.menu.remove();
                const range = getEditorRange(this.editElement);
                if (range.toString() !== "") {
                    window.scribli.menus.menu.append(new MenuItem({
                        id: "copy",
                        icon: "iconCopy",
                        accelerator: "⌘C",
                        label: window.scribli.languages.copy,
                        click: () => {
                            focusByRange(getEditorRange(this.editElement));
                            document.execCommand("copy");
                        }
                    }).element);
                    window.scribli.menus.menu.append(new MenuItem({
                        id: "cut",
                        icon: "iconCut",
                        accelerator: "⌘X",
                        label: window.scribli.languages.cut,
                        click: () => {
                            focusByRange(getEditorRange(this.editElement));
                            document.execCommand("cut");
                            this.rename(protyle);
                        }
                    }).element);
                    window.scribli.menus.menu.append(new MenuItem({
                        id: "delete",
                        icon: "iconTrashcan",
                        accelerator: "⌫",
                        label: window.scribli.languages.delete,
                        click: () => {
                            const range = getEditorRange(this.editElement);
                            range.extractContents();
                            focusByRange(range);
                            this.rename(protyle);
                        }
                    }).element);
                }
                window.scribli.menus.menu.append(new MenuItem({
                    id: "paste",
                    label: window.scribli.languages.paste,
                    icon: "iconPaste",
                    accelerator: "⌘V",
                    click: async () => {
                        focusByRange(getEditorRange(this.editElement));
                        if (document.queryCommandSupported("paste")) {
                            document.execCommand("paste");
                        } else {
                            await pasteTitle(false);
                        }
                    }
                }).element);
                window.scribli.menus.menu.append(new MenuItem({
                    id: "pasteAsPlainText",
                    label: window.scribli.languages.pasteAsPlainText,
                    accelerator: "⇧⌘V",
                    click: async () => {
                        focusByRange(range);
                        await pasteTitle(true);
                    }
                }).element);
                window.scribli.menus.menu.append(new MenuItem({
                    id: "selectAll",
                    label: window.scribli.languages.selectAll,
                    icon: "iconSelectAll",
                    accelerator: "⌘A",
                    click: () => {
                        range.selectNodeContents(this.editElement);
                        focusByRange(range);
                    }
                }).element);
                window.scribli.menus.menu.popup({x: event.clientX, y: event.clientY});
            });
        }
        this.element.querySelector(".protyle-attr").addEventListener("click", (event: MouseEvent & {
            target: HTMLElement
        }) => {
            const docInfoParam: IObject = {
                id: protyle.block.rootID
            };
            if (isEncryptedBox(protyle.notebookId)) {
                docInfoParam.notebook = protyle.notebookId;
            }
            fetchPost("/api/block/getDocInfo", docInfoParam, (response) => {
                commonClick(event, protyle, response.data.ial);
            });
        });
    }

    private rename(protyle: IProtyle) {
        this.failedLockRename = undefined;
        clearTimeout(this.timeout);
        this.pendingRename = undefined;
        if (!validateName(this.editElement.textContent, this.editElement)) {
            this.invalidRename = true;
            const offset = getSelectionOffset(this.editElement);
            this.setTitle(this.editElement.textContent.substring(0, Constants.SIZE_TITLE));
            focusByOffset(this.editElement, offset.start, offset.end);
            return false;
        }
        this.invalidRename = false;
        this.draftRoot = protyle.block?.rootID;
        hideTooltip();
        this.pendingRename = () => {
            const fileName = replaceFileName(this.editElement.textContent);
            if (fileName !== this.editElement.textContent) {
                const offset = getSelectionOffset(this.editElement);
                this.editElement.textContent = fileName;
                focusByOffset(this.editElement, offset.start, offset.end);
            }
            return queueTransaction(protyle, () => fetchPostStrict("/api/filetree/renameDoc", {
                notebook: protyle.notebookId,
                path: protyle.path,
                title: fileName,
            }));
        };
        this.timeout = window.setTimeout(() => {
            void this.flushPendingRename().catch(() => undefined);
        }, Constants.TIMEOUT_INPUT);
    }

    public async prepareLock(protyle: IProtyle) {
        const id = protyle.block.rootID;
        const title = this.editElement.textContent;
        const prior = this.failedLockRename;
        this.failedLockRename = undefined;
        if (!this.pendingRename && !this.invalidRename && prior?.id === id && prior.title === title && prior.result === this.renameResult) {
            this.rename(protyle);
        }
        const result = this.flushPendingRename();
        try {
            await result;
        } catch (error) {
            if (result === this.renameResult) this.failedLockRename = {id, title, result};
            throw error;
        }
    }

    public flushPendingRename(): Promise<void> {
        clearTimeout(this.pasteTimeout);
        this.pendingPaste?.();
        clearTimeout(this.timeout);
        this.timeout = undefined;
        if (this.invalidRename) {
            return Promise.reject(new Error("invalid title"));
        }
        const task = this.pendingRename;
        this.pendingRename = undefined;
        if (task) {
            this.renameResult = task();
            const result = this.renameResult;
            void result.then(() => {
                if (this.renameResult === result && !this.pendingRename) this.draftRoot = undefined;
            }, () => undefined);
        }
        return this.renameResult;
    }

    public setTitle(title: string, empty = false) {
        // A reload can return the old stored title while a rename is pending or rejected.
        if (this.draftRoot && this.draftRoot === this.element.dataset.nodeId && !this.invalidRename) return;
        if (nbsp2space(title) !== nbsp2space(this.editElement.textContent)) {
            this.editElement.textContent = empty ? "" : title;
        }
    }

    public render(protyle: IProtyle, response: IWebSocketData) {
        if (protyle.options.render.hideTitleOnZoom) {
            if (protyle.block.showAll) {
                this.element.classList.add("fn__none");
            } else {
                this.element.classList.remove("fn__none");
            }
        }
        if (this.element.getAttribute("data-render") === "true" && this.element.dataset.nodeId === protyle.block.rootID) {
            return false;
        }
        this.element.setAttribute("data-node-id", protyle.block.rootID);
        if (response.data.ial[Constants.CUSTOM_RIFF_DECKS]) {
            this.element.setAttribute(Constants.CUSTOM_RIFF_DECKS, response.data.ial[Constants.CUSTOM_RIFF_DECKS]);
        }
        protyle.background?.render(response.data.ial, protyle.block.rootID);
        protyle.wysiwyg.renderCustom(response.data.ial);
        this.element.setAttribute("data-render", "true");
        this.setTitle(response.data.ial.title, response.data.ial[Constants.CUSTOM_SY_TITLE_EMPTY] === "true");
        this.element.inert = false;
        if (protyle.model?.parent) {
            protyle.model.parent.updateTitle(getDocDisplayName(response.data.name, response.data.ial[Constants.CUSTOM_SY_TITLE_EMPTY] === "true"));
        }
        let nodeAttrHTML = "";
        if (response.data.ial.bookmark) {
            nodeAttrHTML += `<div class="protyle-attr--bookmark">${Lute.EscapeHTMLStr(response.data.ial.bookmark)}</div>`;
        }
        if (response.data.ial.name) {
            nodeAttrHTML += `<div class="protyle-attr--name"><svg><use xlink:href="#iconN"></use></svg>${Lute.EscapeHTMLStr(response.data.ial.name)}</div>`;
        }
        if (response.data.ial.alias) {
            nodeAttrHTML += `<div class="protyle-attr--alias"><svg><use xlink:href="#iconA"></use></svg>${Lute.EscapeHTMLStr(response.data.ial.alias)}</div>`;
        }
        if (response.data.ial.memo) {
            nodeAttrHTML += `<div class="protyle-attr--memo ariaLabel" aria-label="${Lute.EscapeHTMLStr(response.data.ial.memo)}" data-position="north"><svg><use xlink:href="#iconM"></use></svg></div>`;
        }
        if (response.data.ial["custom-avs"]) {
            let avTitle = "";
            response.data.attrViews.forEach((item: { id: string, name: string }) => {
                avTitle += `<span data-av-id="${item.id}" data-popover-url="/api/av/getMirrorDatabaseBlocks" class="popover__block">${Lute.EscapeHTMLStr(item.name)}</span>&nbsp;`;
            });
            if (avTitle) {
                avTitle = avTitle.substring(0, avTitle.length - 6);
            }
            nodeAttrHTML += `<div class="protyle-attr--av"><svg><use xlink:href="#iconDatabase"></use></svg>${avTitle}</div>`;
        }
        this.element.querySelector(".protyle-attr").innerHTML = nodeAttrHTML;
        if (response.data.refCount !== 0) {
            this.element.querySelector(".protyle-attr").insertAdjacentHTML("beforeend", `<div class="protyle-attr--refcount popover__block">${response.data.refCount}</div>`);
        }
        if (this.editElement && Date.now() - dayjs(response.data.id.split("-")[0]).toDate().getTime() < 2000) {
            const range = this.editElement.ownerDocument.createRange();
            range.selectNodeContents(this.editElement);
            focusByRange(range);
        }
    }
}
