import {beforePaste, enableLuteMarkdownSyntax, getTextStar, paste, restoreLuteMarkdownSyntax} from "../util/paste";
import {
    hasClosestBlock,
    hasClosestByAttribute,
    hasClosestByClassName,
    hasClosestByTag,
    hasTopClosestByClassName,
    isInEmbedBlock,
} from "../util/hasClosest";
import {
    focusBlock,
    focusByOffset,
    focusByRange,
    focusByWbr,
    focusSideBlock,
    getEditorRange,
    getSelectionOffset,
    setFirstNodeRange,
    setInsertWbrHTML,
    setLastNodeRange,
} from "../util/selection";
import {Constants} from "../../constants";
import {isMobile} from "../../util/functions";
import {previewDocImage} from "../preview/image";
import {getDiagramBlock, previewDiagram} from "../preview/diagram";
import {
    contentMenu,
    enterBack,
    fileAnnotationRefMenu,
    imgMenu,
    inlineMathMenu,
    linkMenu,
    refMenu,
    tagMenu,
    zoomOut
} from "../../menus/protyle";
import * as dayjs from "dayjs";
import {dropEvent} from "../util/editorCommonEvent";
import {input} from "./input";
import {
    getContenteditableElement,
    getNextBlock,
    getTopAloneElement,
    hasNextSibling,
    hasPreviousSibling,
    isEndOfBlock,
    isNotEditBlock
} from "./getBlock";
import {transaction, updateTransaction} from "./transaction";
import {toggleTaskListItem} from "./list";
import {hideElements} from "../ui/hideElements";
/// #if !BROWSER
import {ipcRenderer} from "electron";
/// #endif
import {getEnableHTML, removeEmbed} from "./removeEmbed";
import {keydown} from "./keydown";
import {removeBlock} from "./remove";
import {highlightRender} from "../render/highlightRender";
import {openAttr} from "../../menus/commonMenuItem";
import {blockRender} from "../render/blockRender";
import {getAllModels} from "../../layout/getAll";
import {pushBack} from "../../util/backForward";
import {openFileById} from "../../editor/util";
import {openGlobalSearch} from "../../search/util";
import {copyPlainText, encodeBase64, isMac, isOnlyMeta, readClipboard} from "../util/compatibility";
import {MenuItem} from "../../menus/Menu";
import {fetchPost, fetchSyncPost} from "../../util/fetch";
import {onGet} from "../util/onGet";
import {clearTableCell, getTableRangeCells, getTableRangeHTML, isIncludeCell, selectedTableCells, setTableAlign, updateTableTitle} from "../util/table";
import {countBlockWord, countSelectWord} from "../../layout/status";
import {showMessage} from "../../dialog/message";
import {getBacklinkHeadingMore, loadBreadcrumb} from "./renderBacklink";
import {removeSearchMark} from "../toolbar/util";
import {commonClick} from "./commonClick";
import {avClick, avContextmenu, updateAVName} from "../render/av/action";
import {selectRow, stickyRow, updateHeader} from "../render/av/row";
import {updateAVRowSelect} from "../render/av/virtualScroll";
import {showColMenu} from "../render/av/col";
import {openViewMenu} from "../render/av/view";
import {checkFold, checkReferenceFold} from "../../util/noRelyPCFunction";
import {
    addDragFill,
    dragFillCellsValue,
    genCellValueByElement,
    getCellText,
    getPositionByCellElement,
    getTypeByCellElement,
    updateCellsValue
} from "../render/av/cell";
import {openEmojiPanel, unicode2Emoji} from "../../emoji";
import {openLink} from "../../editor/openLink";
import {mathRender} from "../render/mathRender";
import {editAssetItem} from "../render/av/asset";
import {img3115} from "../../boot/compatibleVersion";
import {setMediaPlaying} from "./commonHotkey";
import {globalClickHideMenu} from "../../boot/globalEvent/click";
import {hideTooltip} from "../../dialog/tooltip";
import {openGalleryItemMenu} from "../render/av/gallery/util";
import {clearSelect} from "../util/clear";
import {chartRender} from "../render/chartRender";
import {reloadProtyle} from "../util/reload";
import {updateCalloutType} from "./callout";
import {nbsp2space, removeZWJ} from "../util/normalizeText";
import {setFold} from "../util/blockFold";
import {BlockPanel} from "../../block/Panel";
import {cancelPendingPopoverHide} from "../../block/popover";
import {isEncryptedBox, parseScribliUriInfo} from "../../util/pathName";
import {processScribliUri} from "../../util/uri";
import {initColumnHandle} from "../../block/util";

const foldedClipboardHTML = async (item: Element, notebook: string) => {
    const id = item.getAttribute("data-node-id");
    const heading = item.matches('[data-type="NodeHeading"][fold="1"]');
    try {
        const response = heading ?
            await fetchSyncPost("/api/block/getHeadingChildrenDOM", {id, removeFoldAttr: false}) :
            await fetchSyncPost("/api/block/getBlockDOM", {id, notebook});
        const html = heading ? response.data : response.data?.dom;
        if (response.code === 0 && typeof html === "string" && html.trim()) return html;
    } catch {
        // A failed read must never turn a folded cut into a partial copy.
    }
    showMessage(window.scribli.languages.clipboardSectionFailed, 6000, "error");
    return "";
};

const needsFoldedHTML = (item: Element) => item.matches('[data-type="NodeHeading"][fold="1"]') ||
    (!item.matches('[data-type="NodeBlockQueryEmbed"]') && !!item.querySelector('[data-type="NodeHeading"][fold="1"]'));

const saveColumnWidths = (protyle: IProtyle, handle: HTMLElement, left: number, right: number,
                          oldHTMLs: {prev: string, next: string}) => {
    const previous = handle.previousElementSibling as HTMLElement;
    const next = handle.nextElementSibling as HTMLElement;
    const style = getComputedStyle(handle);
    const count = handle.parentElement.querySelectorAll(":scope > [data-node-id]").length;
    const gaps = (handle.offsetWidth + parseFloat(style.marginLeft) + parseFloat(style.marginRight)) * (count - 1);
    const width = handle.parentElement.getBoundingClientRect().width - gaps;
    if (width <= 0) return;
    const updated = dayjs().format("YYYYMMDDHHmmss");
    const children = [previous, next];
    children.forEach((item, index) => {
        const pct = Math.round((index ? right : left) / width * 100000) / 1000;
        item.style.width = `calc(${pct}% - ${gaps * pct / 100}px)`;
        item.style.flex = "none";
        item.setAttribute("updated", updated);
    });
    handle.parentElement.querySelectorAll<HTMLElement>(":scope > .sb__resize").forEach(initColumnHandle);
    transaction(protyle, children.map(item => ({action: "update", id: item.dataset.nodeId, data: item.outerHTML})),
        children.map((item, index) => ({action: "update", id: item.dataset.nodeId, data: index ? oldHTMLs.next : oldHTMLs.prev})));
};

const resetColumnWidths = (protyle: IProtyle, handle: HTMLElement) => {
    if (protyle.disabled) return;
    const updates: IOperation[] = [];
    const undo: IOperation[] = [];
    handle.parentElement.querySelectorAll<HTMLElement>(":scope > [data-node-id]").forEach(item => {
        if (!item.style.width && !item.style.flex) return;
        const id = item.dataset.nodeId;
        undo.push({action: "update", id, data: item.outerHTML});
        item.style.width = "";
        item.style.flex = "";
        updates.push({action: "update", id, data: item.outerHTML});
    });
    if (updates.length) {
        handle.parentElement.querySelectorAll<HTMLElement>(":scope > .sb__resize").forEach(initColumnHandle);
        transaction(protyle, updates, undo);
    }
};

export class WYSIWYG {
    public lastHTMLs: { [key: string]: string } = {};
    public element: HTMLDivElement;
    public preventKeyup: boolean;

    private preventClick: boolean;
    private preventInput: boolean;
    private inputTimeout: number;
    private pendingInputTimeouts = new Map<number, () => void>();

    private scheduleInput(callback: () => void, delay = 0, replace = true) {
        if (replace && this.inputTimeout) {
            clearTimeout(this.inputTimeout);
            this.pendingInputTimeouts.delete(this.inputTimeout);
        }
        const timeout = window.setTimeout(() => {
            this.pendingInputTimeouts.delete(timeout);
            if (this.inputTimeout === timeout) {
                this.inputTimeout = undefined;
            }
            callback();
        }, delay);
        this.pendingInputTimeouts.set(timeout, callback);
        if (replace) {
            this.inputTimeout = timeout;
        }
    }

    public flushPendingInput() {
        const callbacks = Array.from(this.pendingInputTimeouts.values());
        this.pendingInputTimeouts.forEach((callback, timeout) => clearTimeout(timeout));
        this.pendingInputTimeouts.clear();
        this.inputTimeout = undefined;
        callbacks.forEach(callback => callback());
    }

    constructor(protyle: IProtyle) {
        this.element = document.createElement("div");
        this.element.className = "protyle-wysiwyg";
        this.element.setAttribute("spellcheck", "false");
        if (isMobile()) {
            this.element.setAttribute("contenteditable", "false");
        } else {
            this.element.setAttribute("contenteditable", "true");
        }
        if (window.scribli.config.editor.displayBookmarkIcon) {
            this.element.classList.add("protyle-wysiwyg--attr");
        }
        this.bindCommonEvent(protyle);
        this.bindEvent(protyle);
        if (protyle.options.action.includes(Constants.CB_GET_HISTORY)) {
            return;
        }
        keydown(protyle, this.element);
        dropEvent(protyle, this.element);
    }

    public renderCustom(ial: Record<string, string>) {
        let isFullWidth = ial[Constants.CUSTOM_SY_FULLWIDTH];
        if (!isFullWidth) {
            isFullWidth = window.scribli.config.editor.fullWidth ? "true" : "false";
        }
        if (isFullWidth === "true") {
            this.element.parentElement.setAttribute("data-fullwidth", "true");
        } else {
            this.element.parentElement.removeAttribute("data-fullwidth");
        }
        const ialKeys = Object.keys(ial);
        for (let i = 0; i < this.element.attributes.length; i++) {
            const oldKey = this.element.attributes[i].nodeName;
            if (!["type", "class", "spellcheck", "contenteditable", "data-doc-type", "style", "data-realwidth", "data-readonly"].includes(oldKey) &&
                !ialKeys.includes(oldKey)) {
                this.element.removeAttribute(oldKey);
                i--;
            }
        }
        ialKeys.forEach((key: string) => {
            if (!["title-img", "title", "updated", "icon", "id", "type", "class", "spellcheck", "contenteditable", "data-doc-type", "style", "data-realwidth", "data-readonly", "av-names"].includes(key)) {
                this.element.setAttribute(key, ial[key]);
            }
        });
    }

    private escapeInline(protyle: IProtyle, range: Range, event: InputEvent) {
        if (!event.data && event.inputType !== "insertLineBreak") {
            return;
        }

        const inputData = event.data;
        protyle.toolbar.range = range;
        const inlineElement = range.startContainer.parentElement;
        const currentTypes = protyle.toolbar.getCurrentType();

        // 
        if (event.inputType === "insertLineBreak") {
            if (currentTypes.length > 0 && range.toString() === "" && inlineElement.tagName === "SPAN" &&
                inlineElement.textContent.startsWith("\n") &&
                range.startContainer.previousSibling && range.startContainer.previousSibling.textContent === "\n") {
                inlineElement.before(range.startContainer.previousSibling);
            }
            return;
        }

        let dataLength = inputData.length;
        if (inputData === "<" || inputData === ">") {
            dataLength = 4;
        } else if (inputData === "&") {
            // 
            dataLength = 5;
        }
        // 
        if (currentTypes.length > 0 && range.toString() === "" && range.startOffset === inputData.length &&
            inlineElement.tagName === "SPAN" &&
            inlineElement.textContent.replace(Constants.ZWSP, "") !== inputData &&
            inlineElement.textContent.replace(Constants.ZWSP, "").length >= inputData.length &&
            !hasPreviousSibling(range.startContainer) && !hasPreviousSibling(inlineElement)) {
            const html = inlineElement.innerHTML.replace(Constants.ZWSP, "");
            inlineElement.innerHTML = html.substr(dataLength);
            const textNode = document.createTextNode(inputData);
            inlineElement.before(textNode);
            range.selectNodeContents(textNode);
            range.collapse(false);
            return;
        }
        if (
            inlineElement.tagName === "SPAN" &&
            inlineElement.textContent !== inputData &&
            !currentTypes.includes("search-mark") &&    // 
            !currentTypes.includes("code") &&   // 
            !currentTypes.includes("kbd") &&
            !currentTypes.includes("tag") &&
            range.toString() === "" && range.startContainer.nodeType === 3 &&
            (currentTypes.includes("inline-memo") || currentTypes.includes("block-ref") || currentTypes.includes("file-annotation-ref") || currentTypes.includes("a")) &&
            !hasNextSibling(range.startContainer) && range.startContainer.textContent.length === range.startOffset &&
            inlineElement.textContent.length > inputData.length
        ) {
            const position = getSelectionOffset(inlineElement, protyle.wysiwyg.element, range);
            const html = inlineElement.innerHTML;
            if (position.start === inlineElement.textContent.length) {
                inlineElement.innerHTML = html.substr(0, html.length - dataLength);
                const textNode = document.createTextNode(inputData);
                inlineElement.after(textNode);
                range.selectNodeContents(textNode);
                range.collapse(false);
            }
        }
    }

    private setEmptyOutline(protyle: IProtyle, element: HTMLElement) {
        let nodeElement = element;
        if (!element.getAttribute("data-node-id")) {
            const tempElement = hasClosestBlock(element);
            if (!tempElement) {
                return;
            }
            nodeElement = tempElement;
        }
        if (protyle.model) {
            getAllModels().outline.forEach(item => {
                if (item.blockId === protyle.block.rootID) {
                    item.setCurrent(nodeElement);
                }
            });
        }
    }

    private emojiToMd(element: HTMLElement) {
        element.querySelectorAll(".emoji").forEach((item: HTMLElement) => {
            item.outerHTML = `:${item.getAttribute("alt")}:`;
        });
    }

    private bindCommonEvent(protyle: IProtyle) {
        this.element.addEventListener("keydown", event => {
            const handle = event.target as HTMLElement;
            if (handle instanceof HTMLMediaElement && !event.ctrlKey && !event.metaKey && !event.altKey && event.key !== "Escape") {
                // Inside contenteditable, Chromium may treat Space as text rather than playback.
                event.stopImmediatePropagation();
                if (event.defaultPrevented || !handle.controls) return;
                if (event.key === " ") {
                    event.preventDefault();
                    if (event.repeat) return;
                    setMediaPlaying(handle, handle.paused);
                } else if (["ArrowLeft", "ArrowRight"].includes(event.key) && Number.isFinite(handle.duration)) {
                    event.preventDefault();
                    const delta = event.key === "ArrowLeft" ? -5 : 5;
                    handle.currentTime = Math.max(0, Math.min(handle.duration, handle.currentTime + delta));
                }
                return;
            }
            if (handle.matches('[data-type="NodeMathBlock"], .render-node:not([data-type="NodeBlockQueryEmbed"]) > .protyle-icons > [role="button"]')) {
                if (event.ctrlKey || event.metaKey || event.altKey || event.key === "Escape") return;
                event.stopImmediatePropagation();
                if (event.key === "Tab") return;
                event.preventDefault();
                if (!event.repeat && ["Enter", " "].includes(event.key)) {
                    if (handle.classList.contains("protyle-action__menu")) handle.click();
                    else if (!protyle.disabled) protyle.toolbar.showRender(protyle, handle.closest(".render-node"));
                }
                return;
            }
            if (handle.matches(".code-block > .protyle-action > [role=button]")) {
                if (event.ctrlKey || event.metaKey || event.altKey || event.key === "Escape") return;
                event.stopImmediatePropagation();
                if (event.key === "Tab") return;
                event.preventDefault();
                if (!event.repeat && ["Enter", " "].includes(event.key) && handle.getAttribute("aria-disabled") !== "true") {
                    if (handle.classList.contains("protyle-action__language")) protyle.toolbar.showCodeLanguage(protyle, [handle]);
                    else handle.click();
                }
                return;
            }
            if (!handle.classList.contains("sb__resize")) return;
            if (event.ctrlKey || event.metaKey || event.altKey || event.key === "Escape") return;
            event.stopImmediatePropagation();
            if (event.key === "Tab") return;
            event.preventDefault();
            if (protyle.disabled || !handle.parentElement.clientWidth) return;
            if (event.key === "Enter") {
                resetColumnWidths(protyle, handle);
                return;
            }
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            const prev = handle.previousElementSibling;
            const next = handle.nextElementSibling;
            const left = prev.getBoundingClientRect().width;
            const total = left + next.getBoundingClientRect().width;
            if (total <= 40) return;
            const rtl = getComputedStyle(handle.parentElement).direction === "rtl";
            const delta = ((event.key === "ArrowRight") !== rtl ? 1 : -1) * (event.shiftKey ? 1 : 10);
            const adjusted = Math.min(total - 20, Math.max(20, left + delta));
            if (adjusted !== left) saveColumnWidths(protyle, handle, adjusted, total - adjusted, {prev: prev.outerHTML, next: next.outerHTML});
        }, true);
        this.element.addEventListener("copy", async (event: ClipboardEvent & { target: HTMLElement }) => {
            window.scribli.ctrlIsPressed = false; // 
            // 
            if (event.target.tagName === "PROTYLE-HTML" || event.target.localName === "input") {
                event.stopPropagation();
                return;
            }
            event.stopPropagation();
            event.preventDefault();
            const range = getEditorRange(protyle.wysiwyg.element);
            const nodeElement = hasClosestBlock(range.startContainer);
            if (!nodeElement) {
                return;
            }
            const selectImgElement = nodeElement.querySelector(".img--select");
            const selectAVElement = nodeElement.querySelector(".av__row--select, .av__cell--select");
            const selectTableElement = nodeElement.querySelector(".table__select")?.clientWidth > 0;
            let selectTableRange = false;
            let tableRangeElement: HTMLElement = null;
            let tableRangeStartCell: HTMLElement = null;
            let tableRangeEndCell: HTMLElement = null;
            if (!selectTableElement) {
                const startCell = hasClosestByTag(range.startContainer, "TD") || hasClosestByTag(range.startContainer, "TH");
                const endCell = hasClosestByTag(range.endContainer, "TD") || hasClosestByTag(range.endContainer, "TH");
                if (startCell && endCell && startCell !== endCell) {
                    const startTable = (startCell as HTMLElement).closest("table");
                    if (startTable && startTable === (endCell as HTMLElement).closest("table")) {
                        selectTableRange = true;
                        tableRangeElement = (startCell as HTMLElement).closest('[data-type="NodeTable"]') as HTMLElement;
                        tableRangeStartCell = startCell as HTMLElement;
                        tableRangeEndCell = endCell as HTMLElement;
                    }
                }
            }
            let selectElements = Array.from(protyle.wysiwyg.element.querySelectorAll(".protyle-wysiwyg--select"));
            if (selectElements.length === 0 && range.toString() === "" && !range.cloneContents().querySelector("img") &&
                !selectImgElement && !selectAVElement && !selectTableElement && !selectTableRange) {
                nodeElement.classList.add("protyle-wysiwyg--select");
                countBlockWord([nodeElement.getAttribute("data-node-id")]);
                selectElements = [nodeElement];
            }
            let html = "";
            let textPlain = "";
            let isInCodeBlock = false;
            let needClipboardWrite = false;
            if (selectElements.length > 0) {
                const isRefText = selectElements[0].getAttribute("data-reftext") === "true";
                if (selectElements[0].getAttribute("data-type") === "NodeListItem" &&
                    selectElements[0].parentElement.classList.contains("list") &&
                    selectElements[0].parentElement.childElementCount - 1 === selectElements.length) {
                    const hasNoLiElement = selectElements.find(item => {
                        if (!selectElements[0].parentElement.contains(item)) {
                            return true;
                        }
                    });
                    if (!hasNoLiElement) {
                        selectElements = [selectElements[0].parentElement];
                    }
                }
                let listHTML = "";
                for (let i = 0; i < selectElements.length; i++) {
                    const item = selectElements[i] as HTMLElement;
                    if (isRefText) {
                        html += getTextStar(item) + "\n\n";
                    } else {
                        let itemHTML = "";
                        if (needsFoldedHTML(item)) {
                            needClipboardWrite = true;
                            itemHTML = await foldedClipboardHTML(item, protyle.notebookId);
                            if (!itemHTML) return;
                        } else {
                            itemHTML = removeEmbed(item);
                        }
                        if (item.getAttribute("data-type") === "NodeListItem") {
                            if (!listHTML) {
                                listHTML = `<div data-subtype="${item.getAttribute("data-subtype")}" data-node-id="${Lute.NewNodeID()}" data-type="NodeList" class="list">`;
                            }
                            listHTML += itemHTML;
                            if (i === selectElements.length - 1 ||
                                selectElements[i + 1].getAttribute("data-type") !== "NodeListItem" ||
                                selectElements[i + 1].getAttribute("data-subtype") !== item.getAttribute("data-subtype")
                            ) {
                                html += `${listHTML}<div class="protyle-attr" contenteditable="false">${Constants.ZWSP}</div></div>`;
                                listHTML = "";
                            }
                        } else {
                            html += itemHTML;
                        }
                    }
                }
                if (isRefText) {
                    html = html.slice(0, -2);
                    selectElements[0].removeAttribute("data-reftext");
                }
            } else if (selectAVElement) {
                const cellElements: Element[] = Array.from(nodeElement.querySelectorAll(".av__cell--active, .av__cell--select")) || [];
                if (cellElements.length === 0) {
                    nodeElement.querySelectorAll(".av__row--select:not(.av__row--header)").forEach(rowElement => {
                        rowElement.querySelectorAll(".av__cell").forEach(cellElement => {
                            cellElements.push(cellElement);
                        });
                    });
                }
                if (cellElements.length > 0) {
                    html = "[";
                    cellElements.forEach((item: HTMLElement, index) => {
                        const cellText = getCellText(item);
                        if (index === 0 || (
                            cellElements[index - 1] !== item.previousElementSibling &&
                            !(item.previousElementSibling?.classList.contains("av__colsticky") && !cellElements[index - 1].nextElementSibling &&
                                cellElements[index - 1].parentElement === item.previousElementSibling)
                        )) {
                            html += "[";
                        }
                        html += JSON.stringify(genCellValueByElement(getTypeByCellElement(item), item)) + ",";
                        if (index === cellElements.length - 1 || (
                            cellElements[index + 1] !== item.nextElementSibling &&
                            !(!item.nextElementSibling && item.parentElement.nextElementSibling === cellElements[index + 1])
                        )) {
                            html = html.substring(0, html.length - 1) + "],";
                            textPlain += cellText + "\n";
                        } else {
                            textPlain += cellText + "\t";
                        }
                    });
                    textPlain = textPlain.substring(0, textPlain.length - 1);
                    html = html.substring(0, html.length - 1) + "]";
                }
            } else if (selectTableElement) {
                const tableElement = nodeElement.querySelector("table");
                const cells = selectedTableCells(nodeElement);
                if (!cells.length) return;
                html = getTableRangeHTML(tableElement, cells[0], cells[cells.length - 1], cells);
                textPlain = protyle.lute.HTML2Md(html);
            } else if (selectTableRange) {
                const tableElement = tableRangeElement.querySelector("table");
                html = getTableRangeHTML(tableElement, tableRangeStartCell, tableRangeEndCell);
                textPlain = protyle.lute.HTML2Md(html);
            } else {
                const tempElement = document.createElement("div");
                // 
                const selectTypes = protyle.toolbar.getCurrentType(range);
                const spanElement = hasClosestByTag(range.startContainer, "SPAN");
                const headingElement = hasClosestByAttribute(range.startContainer, "data-type", "NodeHeading");
                const matchHeading = headingElement && headingElement.textContent.replace(Constants.ZWSP, "") === range.toString();
                if ((selectTypes.length > 0 && spanElement && spanElement.textContent.replace(Constants.ZWSP, "") === range.toString()) ||
                    matchHeading) {
                    if (matchHeading) {
                        tempElement.append(headingElement.cloneNode(true));
                        // 
                        headingElement.removeAttribute("fold");
                    } else if (!["DIV", "TD", "TH", "TR"].includes(range.startContainer.parentElement.tagName)) {
                        tempElement.append(range.startContainer.parentElement.cloneNode(true));
                        this.emojiToMd(tempElement);
                    } else {
                        tempElement.append(range.cloneContents());
                        this.emojiToMd(tempElement);
                    }
                    html = tempElement.innerHTML;
                    textPlain = range.toString();
                } else if (selectImgElement) {
                    html = selectImgElement.outerHTML;
                    textPlain = protyle.lute.BlockDOM2StdMd(html).replace(/%20/g, " ");
                } else if (selectTypes.length > 0 && range.startContainer.nodeType === 3 &&
                    range.startContainer.parentElement.tagName === "SPAN" &&
                    range.startContainer.parentElement === range.endContainer.parentElement) {
                    const attributes = range.startContainer.parentElement.attributes;
                    const spanElement = document.createElement("span");
                    for (let i = 0; i < attributes.length; i++) {
                        spanElement.setAttribute(attributes[i].name, attributes[i].value);
                    }
                    if (spanElement.getAttribute("data-type").indexOf("block-ref") > -1 &&
                        spanElement.getAttribute("data-subtype") === "d") {
                        spanElement.setAttribute("data-subtype", "s");
                    }
                    spanElement.textContent = range.toString();
                    html = spanElement.outerHTML;
                    textPlain = range.toString();
                } else {
                    tempElement.append(range.cloneContents());
                    this.emojiToMd(tempElement);
                    const inlineMathElement = hasClosestByAttribute(range.commonAncestorContainer, "data-type", "inline-math");
                    if (inlineMathElement) {
                        html = inlineMathElement.outerHTML;
                    } else {
                        html = tempElement.innerHTML;
                    }
                    textPlain = tempElement.textContent;
                    if (hasClosestByAttribute(range.startContainer, "data-type", "NodeCodeBlock")) {
                        if (isEndOfBlock(range)) {
                            textPlain = textPlain.replace(/\n$/, "");
                        }
                        isInCodeBlock = true;
                    } else if (hasClosestByTag(range.startContainer, "TD") || hasClosestByTag(range.startContainer, "TH")) {
                        tempElement.innerHTML = tempElement.innerHTML.replace(/<br>/g, "\n").replace(/<br\/>/g, "\n");
                        textPlain = tempElement.textContent.endsWith("\n") ? tempElement.textContent.replace(/\n$/, "") : tempElement.textContent;
                    } else if (tempElement.querySelector('.img, [data-type~="inline-math"]')) {
                        textPlain = "";
                        tempElement.childNodes.forEach((item: Element) => {
                            if (item.nodeType === 3) {
                                textPlain += item.textContent;
                            } else if (item.nodeType === 1 &&
                                (item.classList.contains("img") || item.getAttribute("data-type").includes("inline-math"))) {
                                if (!item.classList.contains("img")) {
                                    item.setAttribute("data-type", "inline-math");
                                }
                                textPlain += protyle.lute.BlockDOM2StdMd(item.outerHTML).trimEnd();
                            } else {
                                textPlain += item.textContent;
                            }
                        });
                    } else if (!hasClosestByTag(range.startContainer, "CODE")) {
                        textPlain = range.toString();
                    }
                }
            }
            if (protyle.disabled) {
                html = getEnableHTML(html);
            }
            textPlain = textPlain || protyle.lute.BlockDOM2StdMd(html).trimEnd();
            textPlain = removeZWJ(nbsp2space(textPlain)) // Replace non-breaking spaces with normal spaces when copying 
                // Remove ZWSP when copying inline elements 
                .replace(new RegExp(Constants.ZWSP, "g"), "");
            event.clipboardData.setData("text/plain", textPlain);

            if (!isInCodeBlock) {
                enableLuteMarkdownSyntax(protyle);
                let textScribli: string;
                if (selectTableElement || selectTableRange) {
                    const newId = Lute.NewNodeID();
                    textScribli = `<div data-node-id="${newId}" data-type="NodeTable" class="table"><div contenteditable="true" spellcheck="false">${html}<div class="protyle-action__table"><div class="table__resize"></div><div class="table__select"></div></div></div><div class="protyle-attr" contenteditable="false">\u200b</div></div>`;
                    html = textScribli;
                } else {
                    textScribli = html;
                }
                event.clipboardData.setData("text/scribli", textScribli);
                restoreLuteMarkdownSyntax(protyle);
                const textHTML = `<!--data-scribli='${encodeBase64(textScribli)}'-->` + removeZWJ((selectTableElement || selectTableRange) ? html : protyle.lute.BlockDOM2HTML(selectAVElement ? textPlain : html));
                event.clipboardData.setData("text/html", textHTML);
                if (needClipboardWrite) {
                    try {
                        await navigator.clipboard.write([new ClipboardItem({
                            ["text/plain"]: textPlain,
                            ["text/html"]: textHTML,
                        })]);
                    } catch (e) {
                        showMessage(window.scribli.languages.clipboardWriteFailed, 6000, "error");
                    }
                }
            }
        });

        this.element.addEventListener("mousedown", (event: MouseEvent) => {
            if (protyle.toolbar.isMultiSelectMode()) {
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            protyle.wysiwyg.element.classList.remove("protyle-wysiwyg--hiderange");
            if (event.button === 2) {
                return;
            }
            const documentSelf = document;
            documentSelf.onmouseup = null;
            let target = event.target as HTMLElement;
            let nodeElement = hasClosestBlock(target) as HTMLElement;
            const hasSelectClassElement = this.element.querySelector(".protyle-wysiwyg--select");
            const galleryItemElement = hasClosestByClassName(target, "av__gallery-item");
            if (event.shiftKey) {
                let startElement;
                let endElement = nodeElement;
                if (getSelection().rangeCount > 0) {
                    startElement = hasClosestBlock(getSelection().getRangeAt(0).startContainer) as HTMLElement;
                }
                if (!hasSelectClassElement && galleryItemElement) {
                    galleryItemElement.classList.add("av__gallery-item--select");
                    let sideElement = galleryItemElement.previousElementSibling;
                    let previousList: Element[] = [];
                    while (sideElement) {
                        if (sideElement.classList.contains("av__gallery-item--select")) {
                            break;
                        } else {
                            previousList.push(sideElement);
                        }
                        sideElement = sideElement.previousElementSibling;
                        if (!sideElement) {
                            previousList = [];
                            break;
                        }
                    }
                    sideElement = galleryItemElement.nextElementSibling;
                    let nextList: Element[] = [];
                    while (sideElement) {
                        if (sideElement.classList.contains("av__gallery-item--select")) {
                            break;
                        } else {
                            nextList.push(sideElement);
                        }
                        sideElement = sideElement.nextElementSibling as HTMLElement;
                        if (!sideElement || sideElement.classList.contains("av__gallery-add")) {
                            nextList = [];
                            break;
                        }
                    }
                    const shiftSelectItems = [galleryItemElement].concat(previousList as HTMLElement[]).concat(nextList as HTMLElement[]);
                    shiftSelectItems.forEach(item => {
                        item.classList.add("av__gallery-item--select");
                        const galleryBodyElement = hasClosestByClassName(item, "av__body") as HTMLElement;
                        const galleryRowId = item.getAttribute("data-id");
                        if (galleryBodyElement && galleryRowId) {
                            updateAVRowSelect(galleryBodyElement, galleryRowId, true);
                        }
                    });
                    updateHeader(galleryItemElement);
                    event.preventDefault();
                } else if (startElement && endElement && startElement !== endElement) {
                    let toDown = true;
                    const startRect = startElement.getBoundingClientRect();
                    const endRect = endElement.getBoundingClientRect();
                    let startTop = startRect.top;
                    let endTop = endRect.top;
                    if (startTop === endTop) {
                        startTop = startRect.left;
                        endTop = endRect.left;
                    }
                    if (startTop > endTop) {
                        const tempElement = endElement;
                        endElement = startElement;
                        startElement = tempElement;
                        const tempTop = endTop;
                        endTop = startTop;
                        startTop = tempTop;
                        toDown = false;
                    }
                    let selectElements: Element[] = [];
                    let currentElement: HTMLElement = startElement;
                    let hasJump = false;
                    while (currentElement) {
                        if (currentElement.classList.contains("protyle-breadcrumb__bar")) {
                            currentElement = currentElement.nextElementSibling as HTMLElement;
                        }
                        if (currentElement && !currentElement.classList.contains("protyle-attr")) {
                            const currentRect = currentElement.getBoundingClientRect();
                            if (startRect.top === endRect.top ? (currentRect.left <= endTop) : (currentRect.top <= endTop)) {
                                if (hasJump) {
                                    if (currentElement.nextElementSibling && !currentElement.nextElementSibling.classList.contains("protyle-attr")) {
                                        const currentNextRect = currentElement.nextElementSibling.getBoundingClientRect();
                                        if (startRect.top === endRect.top ?
                                            (currentNextRect.left <= endTop && currentNextRect.bottom <= endRect.bottom) :
                                            (currentNextRect.top <= endTop)) {
                                            selectElements = [currentElement];
                                            currentElement = currentElement.nextElementSibling as HTMLElement;
                                            hasJump = false;
                                        } else if (currentElement.parentElement.classList.contains("sb")) {
                                            currentElement = hasClosestBlock(currentElement.parentElement) as HTMLElement;
                                            hasJump = true;
                                        } else {
                                            break;
                                        }
                                    } else {
                                        currentElement = hasClosestBlock(currentElement.parentElement) as HTMLElement;
                                        hasJump = true;
                                    }
                                } else {
                                    if (!currentElement.classList.contains("sb__resize")) {
                                        selectElements.push(currentElement);
                                    }
                                    currentElement = currentElement.nextElementSibling as HTMLElement;
                                }
                            } else if (currentElement.parentElement.classList.contains("sb")) {
                                currentElement = hasClosestBlock(currentElement.parentElement) as HTMLElement;
                                hasJump = true;
                            } else {
                                break;
                            }
                        } else {
                            currentElement = hasClosestBlock(currentElement.parentElement) as HTMLElement;
                            hasJump = true;
                        }
                    }
                    if (selectElements.length === 1 && !selectElements[0].classList.contains("list") &&
                        !selectElements[0].classList.contains("bq") && !selectElements[0].classList.contains("callout") &&
                        !selectElements[0].classList.contains("sb")) {
                        // Intentionally empty.
                    } else {
                        const ids: string[] = [];
                        if (!hasSelectClassElement && protyle.scroll && !protyle.scroll.element.classList.contains("fn__none") && !protyle.scroll.keepLazyLoad &&
                            (startElement.getBoundingClientRect().top < -protyle.contentElement.clientHeight * 2 || endElement.getBoundingClientRect().bottom > protyle.contentElement.clientHeight * 2)) {
                            showMessage(window.scribli.languages.crossKeepLazyLoad);
                        }
                        selectElements.forEach(item => {
                            if (!hasClosestByClassName(item, "protyle-wysiwyg--select")) {
                                item.classList.add("protyle-wysiwyg--select");
                                ids.push(item.getAttribute("data-node-id"));
                                item.querySelectorAll(".protyle-wysiwyg--select").forEach(subItem => {
                                    subItem.classList.remove("protyle-wysiwyg--select");
                                });
                            }
                        });
                        countBlockWord(ids);
                        if (toDown) {
                            focusBlock(selectElements[selectElements.length - 1], protyle.wysiwyg.element, false);
                        } else {
                            focusBlock(selectElements[0], protyle.wysiwyg.element, false);
                        }
                    }
                    event.preventDefault();
                }
                return;
            }
            if (isOnlyMeta(event) && !event.shiftKey && !event.altKey) {
                let ctrlElement = nodeElement;
                const rowElement = hasClosestByClassName(target, "av__row");
                if (!hasSelectClassElement && (galleryItemElement || (rowElement && !rowElement.classList.contains("av__row--header")))) {
                    if (galleryItemElement) {
                        const galleryBodyElement = hasClosestByClassName(galleryItemElement, "av__body") as HTMLElement;
                        const galleryRowId = galleryItemElement.getAttribute("data-id");
                        if (galleryBodyElement && galleryRowId) {
                            updateAVRowSelect(galleryBodyElement, galleryRowId,
                                galleryItemElement.classList.toggle("av__gallery-item--select"));
                        }
                        updateHeader(galleryItemElement);
                    } else if (rowElement) {
                        selectRow(rowElement.querySelector(".av__firstcol"), "toggle");
                    }
                } else if (ctrlElement) {
                    clearSelect(["row", "galleryItem"], this.element);
                    const embedBlockElement = isInEmbedBlock(ctrlElement);
                    if (embedBlockElement) {
                        ctrlElement = embedBlockElement;
                    }
                    ctrlElement = getTopAloneElement(ctrlElement) as HTMLElement;
                    if (ctrlElement.classList.contains("protyle-wysiwyg--select")) {
                        ctrlElement.classList.remove("protyle-wysiwyg--select");
                        ctrlElement.removeAttribute("select-start");
                        ctrlElement.removeAttribute("select-end");
                    } else {
                        ctrlElement.classList.add("protyle-wysiwyg--select");
                    }
                    ctrlElement.querySelectorAll(".protyle-wysiwyg--select").forEach(item => {
                        item.classList.remove("protyle-wysiwyg--select");
                        item.removeAttribute("select-start");
                        item.removeAttribute("select-end");
                    });
                    const ctrlParentElement = hasClosestByClassName(ctrlElement.parentElement, "protyle-wysiwyg--select");
                    if (ctrlParentElement) {
                        ctrlParentElement.classList.remove("protyle-wysiwyg--select");
                        ctrlParentElement.removeAttribute("select-start");
                        ctrlParentElement.removeAttribute("select-end");
                    }
                    const ids: string[] = [];
                    protyle.wysiwyg.element.querySelectorAll(".protyle-wysiwyg--select").forEach(item => {
                        ids.push(item.getAttribute("data-node-id"));
                    });
                    countBlockWord(ids);
                }
                return;
            }

            // 
            if (galleryItemElement && !hasClosestByAttribute(target, "data-type", "av-gallery-more")) {
                documentSelf.onmouseup = () => {
                    documentSelf.onmousemove = null;
                    documentSelf.onmouseup = null;
                    documentSelf.ondragstart = null;
                    documentSelf.onselectstart = null;
                    documentSelf.onselect = null;
                    clearSelect(["galleryItem"], protyle.wysiwyg.element);
                    return false;
                };
                return;
            }
            const avDragFillElement = hasClosestByClassName(target, "av__drag-fill");
            // 
            hideElements(["select"], protyle);
            if (hasClosestByAttribute(target, "data-type", "av-gallery-more")) {
                clearSelect(["img", "row", "cell"], protyle.wysiwyg.element);
            } else if (!hasClosestByClassName(target, "av__firstcol") && !avDragFillElement) {
                clearSelect(["img", "av"], protyle.wysiwyg.element);
            }

            if ((hasClosestByClassName(target, "protyle-action") && !hasClosestByClassName(target, "code-block")) ||
                (hasClosestByClassName(target, "av__cell--header") && !hasClosestByClassName(target, "av__widthdrag"))) {
                return;
            }
            const wysiwygRect = protyle.wysiwyg.element.getBoundingClientRect();
            const wysiwygStyle = window.getComputedStyle(protyle.wysiwyg.element);
            const mostLeft = wysiwygRect.left + (parseInt(wysiwygStyle.paddingLeft) || 24) + 1;
            const mostRight = wysiwygRect.right - (parseInt(wysiwygStyle.paddingRight) || 16) - 2;

            const protyleRect = protyle.element.getBoundingClientRect();
            const mostBottom = protyleRect.bottom;
            const y = event.clientY;
            const contentRect = protyle.contentElement.getBoundingClientRect();
            if (!protyle.disabled && target.classList.contains("sb__resize")) {
                const sbElement = target.parentElement;
                const previousElement = target.previousElementSibling as HTMLElement;
                let nextElement = target.nextElementSibling as HTMLElement;
                while (nextElement && !nextElement.hasAttribute("data-node-id")) {
                    nextElement = nextElement.nextElementSibling as HTMLElement;
                }
                if (!sbElement || !previousElement || !previousElement.hasAttribute("data-node-id") ||
                    !nextElement || sbElement.getAttribute("data-sb-layout") !== "col") {
                    return;
                }
                const oldHTMLs = {
                    prev: previousElement.outerHTML,
                    next: nextElement.outerHTML,
                };
                const x = event.clientX;
                const sbWidth = sbElement.clientWidth;
                const oldLeftWidth = previousElement.getBoundingClientRect().width;
                const oldRightWidth = nextElement.getBoundingClientRect().width;
                const minWidth = 20;
                if (oldLeftWidth + oldRightWidth <= minWidth * 2) return;
                const direction = getComputedStyle(sbElement).direction === "rtl" ? -1 : 1;
                const previousStyle = previousElement.getAttribute("style");
                const nextStyle = nextElement.getAttribute("style");
                // @ts-ignore
                previousElement.style.webkitUserModify = "read-only";
                // @ts-ignore
                nextElement.style.webkitUserModify = "read-only";
                const sbChildren = Array.from(sbElement.querySelectorAll(":scope > [data-node-id]")) as HTMLElement[];
                const tips: { el: HTMLElement, child: HTMLElement, position: string }[] = [];
                sbChildren.forEach(child => {
                    const position = child.style.position;
                    child.style.position = "relative";
                    const tip = document.createElement("span");
                    tip.className = "sb__resize-tip protyle-icon protyle-icon--first protyle-icon--last";
                    child.appendChild(tip);
                    tips.push({el: tip, child, position});
                });
                const rawPcts = sbChildren.map(child => child.getBoundingClientRect().width);
                const totalWidth = rawPcts.reduce((s, w) => s + w, 0) || 1;
                const scaled = rawPcts.map(w => w / totalWidth * 1000);
                const shares = scaled.map(p => Math.floor(p));
                const deficit = 1000 - shares.reduce((s, p) => s + p, 0);
                const remainders = scaled
                    .map((p, i) => ({i, frac: p - Math.floor(p)}))
                    .sort((a, b) => b.frac - a.frac);
                for (let k = 0; k < deficit && k < remainders.length; k++) {
                    shares[remainders[k].i]++;
                }
                const leftIdx = sbChildren.indexOf(previousElement);
                const rightIdx = sbChildren.indexOf(nextElement);
                const updateTips = () => {
                    tips.forEach(({el}, i) => {
                        el.textContent = `${(shares[i] / 10).toFixed(1)}%`;
                    });
                };
                let finalLeft = oldLeftWidth;
                let finalRight = oldRightWidth;
                updateTips();
                documentSelf.onmousemove = (moveEvent: MouseEvent) => {
                    const delta = (moveEvent.clientX - x) * direction;
                    let newLeftWidth = oldLeftWidth + delta;
                    let newRightWidth = oldRightWidth - delta;
                    if (newLeftWidth < minWidth) {
                        newLeftWidth = minWidth;
                        newRightWidth = oldLeftWidth + oldRightWidth - minWidth;
                    }
                    if (newRightWidth < minWidth) {
                        newRightWidth = minWidth;
                        newLeftWidth = oldLeftWidth + oldRightWidth - minWidth;
                    }
                    finalLeft = newLeftWidth;
                    finalRight = newRightWidth;
                    previousElement.style.width = newLeftWidth + "px";
                    previousElement.style.flex = "none";
                    nextElement.style.width = newRightWidth + "px";
                    nextElement.style.flex = "none";
                    const newLeftShare = Math.max(1, Math.round(newLeftWidth / totalWidth * 1000));
                    const othersSum = shares.reduce((s, p, i) => i === leftIdx || i === rightIdx ? s : s + p, 0);
                    shares[leftIdx] = newLeftShare;
                    shares[rightIdx] = Math.max(1, 1000 - othersSum - newLeftShare);
                    updateTips();
                };
                const cancel = () => finish(false);
                const escape = (key: KeyboardEvent) => {
                    if (key.key !== "Escape") return;
                    key.preventDefault();
                    key.stopPropagation();
                    cancel();
                };
                const finish = (commit: boolean) => {
                    window.removeEventListener("keydown", escape, true);
                    window.removeEventListener("blur", cancel);
                    tips.forEach(({child, el, position}) => {
                        el.remove();
                        child.style.position = position;
                    });
                    // @ts-ignore
                    previousElement.style.webkitUserModify = "";
                    // @ts-ignore
                    nextElement.style.webkitUserModify = "";
                    documentSelf.onmousemove = null;
                    documentSelf.onmouseup = null;
                    documentSelf.ondragstart = null;
                    documentSelf.onselectstart = null;
                    documentSelf.onselect = null;
                    if (!commit || !target.isConnected || protyle.disabled || !sbWidth || finalLeft === oldLeftWidth) {
                        [previousElement, nextElement].forEach((child, index) => {
                            const style = index ? nextStyle : previousStyle;
                            if (style === null) child.removeAttribute("style");
                            else child.setAttribute("style", style);
                        });
                        this.preventClick = false;
                        return;
                    }
                    saveColumnWidths(protyle, target, finalLeft, finalRight, oldHTMLs);
                };
                window.addEventListener("keydown", escape, true);
                window.addEventListener("blur", cancel);
                documentSelf.onmouseup = mouseupEvent => finish(mouseupEvent.clientX !== x);
                this.preventClick = true;
                event.preventDefault();
                return;
            }
            // av col resize
            if (!protyle.disabled && target.classList.contains("av__widthdrag")) {
                if (!nodeElement) {
                    return;
                }
                const avId = nodeElement.getAttribute("data-av-id");
                const blockID = nodeElement.dataset.nodeId;
                const dragElement = target.parentElement;
                const oldWidth = dragElement.clientWidth;
                const dragColId = dragElement.getAttribute("data-col-id");
                let newWidth: number;
                const scrollElement = nodeElement.querySelector(".av__scroll");
                documentSelf.onmousemove = (moveEvent: MouseEvent) => {
                    newWidth = Math.max(oldWidth + (moveEvent.clientX - event.clientX), 25);
                    scrollElement.querySelectorAll(".av__row, .av__row--footer").forEach(item => {
                        (item.querySelector(`[data-col-id="${dragColId}"]`) as HTMLElement).style.width = newWidth + "px";
                    });
                    stickyRow(nodeElement, protyle.contentElement, "bottom");
                };

                documentSelf.onmouseup = () => {
                    documentSelf.onmousemove = null;
                    documentSelf.onmouseup = null;
                    documentSelf.ondragstart = null;
                    documentSelf.onselectstart = null;
                    documentSelf.onselect = null;
                    if (!newWidth || newWidth === oldWidth) {
                        return;
                    }
                    const viewID = nodeElement.getAttribute(Constants.CUSTOM_SY_AV_VIEW);
                    transaction(protyle, [{
                        action: "setAttrViewColWidth",
                        id: dragColId,
                        avID: avId,
                        data: newWidth + "px",
                        blockID,
                        viewID // 
                    }], [{
                        action: "setAttrViewColWidth",
                        id: dragColId,
                        avID: avId,
                        data: oldWidth + "px",
                        blockID,
                        viewID
                    }]);
                };
                this.preventClick = true;
                event.preventDefault();
                return;
            }
            // av drag fill
            if (!protyle.disabled && avDragFillElement) {
                if (!nodeElement) {
                    return;
                }
                const bodyElement = hasClosestByClassName(avDragFillElement, "av__body") as HTMLElement;
                if (!bodyElement) {
                    return;
                }
                const originData: { [key: string]: IAVCellValue[] } = {};
                let lastOriginCellElement: HTMLElement;
                const originCellIds: string[] = [];
                bodyElement.querySelectorAll(".av__cell--active").forEach((item: HTMLElement) => {
                    const rowElement = hasClosestByClassName(item, "av__row");
                    if (rowElement) {
                        if (!originData[rowElement.dataset.id]) {
                            originData[rowElement.dataset.id] = [];
                        }
                        originData[rowElement.dataset.id].push(genCellValueByElement(getTypeByCellElement(item), item));
                        lastOriginCellElement = item;
                        originCellIds.push(item.dataset.id);
                    }
                });
                const dragFillCellIndex = getPositionByCellElement(lastOriginCellElement);
                const firstCellIndex = getPositionByCellElement(bodyElement.querySelector(".av__cell--active"));
                let moveAVCellElement: HTMLElement;
                let lastCellElement: HTMLElement;
                documentSelf.onmousemove = (moveEvent: MouseEvent) => {
                    const tempCellElement = hasClosestByClassName(moveEvent.target as HTMLElement, "av__cell") as HTMLElement;
                    if (moveAVCellElement && tempCellElement && (tempCellElement === moveAVCellElement)) {
                        return;
                    }
                    moveAVCellElement = tempCellElement;
                    if (moveAVCellElement && moveAVCellElement.dataset.id) {
                        const newIndex = getPositionByCellElement(moveAVCellElement);
                        bodyElement.querySelectorAll(".av__cell--active").forEach((item: HTMLElement) => {
                            if (!originCellIds.includes(item.dataset.id)) {
                                item.classList.remove("av__cell--active");
                            }
                        });
                        if (newIndex.celIndex !== dragFillCellIndex.celIndex) {
                            lastCellElement = undefined;
                            return;
                        }
                        bodyElement.querySelectorAll(".av__row").forEach((rowElement: HTMLElement, index: number) => {
                            if ((newIndex.rowIndex < firstCellIndex.rowIndex && index >= newIndex.rowIndex && index < firstCellIndex.rowIndex) ||
                                (newIndex.rowIndex > dragFillCellIndex.rowIndex && index <= newIndex.rowIndex && index > dragFillCellIndex.rowIndex)) {
                                rowElement.querySelectorAll(".av__cell").forEach((cellElement: HTMLElement, cellIndex: number) => {
                                    if (cellIndex >= firstCellIndex.celIndex && cellIndex <= newIndex.celIndex) {
                                        cellElement.classList.add("av__cell--active");
                                        lastCellElement = cellElement;
                                    }
                                });
                            }
                        });
                    }
                };

                documentSelf.onmouseup = () => {
                    documentSelf.onmousemove = null;
                    documentSelf.onmouseup = null;
                    documentSelf.ondragstart = null;
                    documentSelf.onselectstart = null;
                    documentSelf.onselect = null;
                    if (lastCellElement) {
                        dragFillCellsValue(protyle, nodeElement, originData, originCellIds, lastOriginCellElement);
                        const allActiveCellsElement = bodyElement.querySelectorAll(".av__cell--active");
                        addDragFill(allActiveCellsElement[allActiveCellsElement.length - 1]);
                    }
                    return false;
                };
                this.preventClick = true;
                return false;
            }
            // av cell select
            const avCellElement = hasClosestByClassName(target, "av__cell");
            if (!protyle.disabled && avCellElement && avCellElement.dataset.id && !isInEmbedBlock(avCellElement)) {
                if (!nodeElement || nodeElement.dataset.avType !== "table") {
                    return;
                }
                nodeElement.querySelectorAll(".av__cell--select").forEach(item => {
                    item.classList.remove("av__cell--select");
                });
                nodeElement.querySelectorAll(".av__drag-fill").forEach(item => {
                    item.remove();
                });
                avCellElement.classList.add("av__cell--select");
                const originIndex = getPositionByCellElement(avCellElement);
                let moveSelectCellElement: HTMLElement;
                let lastCellElement: HTMLElement;
                const nodeRect = nodeElement.getBoundingClientRect();
                const scrollElement = nodeElement.querySelector(".av__scroll");
                const bodyElement = hasClosestByClassName(avCellElement, "av__body") as HTMLElement;
                documentSelf.onmousemove = (moveEvent: MouseEvent) => {
                    const tempCellElement = hasClosestByClassName(moveEvent.target as HTMLElement, "av__cell") as HTMLElement;
                    if (scrollElement.scrollWidth > scrollElement.clientWidth + 2) {
                        if (moveEvent.clientX > nodeRect.right - 10) {
                            scrollElement.scrollLeft += 10;
                        } else if (moveEvent.clientX < nodeRect.left + 34) {
                            scrollElement.scrollLeft -= 10;
                        }
                        if (moveEvent.clientY < contentRect.top + 48) {
                            protyle.contentElement.scrollTop -= 5;
                        } else if (moveEvent.clientY > contentRect.bottom - 48) {
                            protyle.contentElement.scrollTop += 5;
                        }
                    }
                    if (bodyElement !== hasClosestByClassName(tempCellElement, "av__body") ||
                        (moveSelectCellElement && tempCellElement && tempCellElement === moveSelectCellElement)) {
                        return;
                    }
                    if (tempCellElement && tempCellElement.dataset.id && (event.clientX !== moveEvent.clientX || event.clientY !== moveEvent.clientY)) {
                        const newIndex = getPositionByCellElement(tempCellElement);
                        nodeElement.querySelectorAll(".av__cell--active").forEach((item: HTMLElement) => {
                            item.classList.remove("av__cell--active");
                        });
                        bodyElement.querySelectorAll(".av__row").forEach((rowElement: HTMLElement, index: number) => {
                            if (index >= Math.min(originIndex.rowIndex, newIndex.rowIndex) && index <= Math.max(originIndex.rowIndex, newIndex.rowIndex)) {
                                rowElement.querySelectorAll(".av__cell").forEach((cellElement: HTMLElement, cellIndex: number) => {
                                    if (cellIndex >= Math.min(originIndex.celIndex, newIndex.celIndex) && cellIndex <= Math.max(originIndex.celIndex, newIndex.celIndex)) {
                                        cellElement.classList.add("av__cell--active");
                                        lastCellElement = cellElement;
                                    }
                                });
                            }
                        });
                        moveSelectCellElement = tempCellElement;
                    }
                };

                documentSelf.onmouseup = () => {
                    documentSelf.onmousemove = null;
                    documentSelf.onmouseup = null;
                    documentSelf.ondragstart = null;
                    documentSelf.onselectstart = null;
                    documentSelf.onselect = null;
                    if (lastCellElement) {
                        selectRow(nodeElement.querySelector(".av__firstcol"), "unselectAll");
                        focusBlock(nodeElement);
                        addDragFill(lastCellElement);
                        this.preventClick = true;
                    }
                    return false;
                };
                return false;
            }
            if (!protyle.disabled && target.classList.contains("protyle-action__drag")) {
                if (!nodeElement || event.button !== 0) {
                    return;
                }
                event.preventDefault();
                const html = nodeElement.outerHTML;
                const dragElement = target.previousElementSibling as HTMLElement;
                const imgElement = dragElement.parentElement.parentElement;
                const styles = new Map([nodeElement, imgElement, dragElement.parentElement, dragElement]
                    .map(el => [el, el.getAttribute("style")] as const));
                const restore = () => styles.forEach((style, el) => {
                    if (style === null) el.removeAttribute("style");
                    else el.setAttribute("style", style);
                });
                let isCenter = true;
                if ("NodeVideo" === nodeElement.dataset.type) {
                    nodeElement.classList.add("iframe--drag");
                    if (["left", "right", ""].includes(nodeElement.style.textAlign)) {
                        isCenter = false;
                    }
                } else if (["NodeIFrame", "NodeWidget"].includes(nodeElement.dataset.type)) {
                    nodeElement.classList.add("iframe--drag");
                    if (!nodeElement.style.margin) {
                        isCenter = false;
                    }
                } else if (target.parentElement.parentElement.getAttribute("data-type") === "img") {
                    target.parentElement.parentElement.classList.add("img--drag");
                }

                const x = event.clientX;
                const dragWidth = dragElement.clientWidth;
                const dragHeight = dragElement.clientHeight;
                let moved = false;
                documentSelf.onmousemove = (moveEvent: MouseEvent) => {
                    if (protyle.disabled || !dragElement.isConnected) return cancel();
                    if (moved) restore();
                    moved = false;
                    if (moveEvent.clientX !== x && moveEvent.clientX > x - dragWidth + 8 && moveEvent.clientX < mostRight) {
                        moved = true;
                        const multiple = ((dragElement.tagName === "IMG" && !imgElement.style.minWidth && nodeElement.style.textAlign !== "center") || !isCenter) ? 1 : 2;
                        if (dragElement.tagName === "IMG") {
                            img3115(imgElement);
                            dragElement.style.height = "";
                            dragElement.parentElement.style.width = Math.max(17, dragWidth + (moveEvent.clientX - x) * multiple) + "px";
                        } else if (dragElement.tagName === "IFRAME") {
                            dragElement.style.width = "";
                            nodeElement.style.width = Math.max(17, dragWidth + (moveEvent.clientX - x) * multiple) + "px";
                        } else {
                            dragElement.style.width = Math.max(17, dragWidth + (moveEvent.clientX - x) * multiple) + "px";
                        }
                    }
                    if (dragElement.tagName !== "IMG") {
                        if (moveEvent.clientY !== y && moveEvent.clientY > y - dragHeight + 8 && moveEvent.clientY < mostBottom) {
                            moved = true;
                            if (dragElement.tagName === "IFRAME") {
                                dragElement.style.height = "";
                                nodeElement.style.height = (dragHeight + (moveEvent.clientY - y)) + "px";
                            } else {
                                dragElement.style.height = (dragHeight + (moveEvent.clientY - y)) + "px";
                            }
                        }
                    }
                };

                const escape = (key: KeyboardEvent) => {
                    if (key.key !== "Escape") return;
                    key.stopImmediatePropagation();
                    key.preventDefault();
                    cancel();
                };
                const cancel = () => finish(false);
                const finish = (apply: boolean) => {
                    window.removeEventListener("keydown", escape, true);
                    window.removeEventListener("blur", cancel);
                    protyle.wysiwyg.element.removeEventListener("cancel-media-resize", cancel);
                    lock.disconnect();
                    documentSelf.onmousemove = null;
                    documentSelf.onmouseup = null;
                    documentSelf.ondragstart = null;
                    documentSelf.onselectstart = null;
                    documentSelf.onselect = null;
                    nodeElement.classList.remove("iframe--drag");
                    imgElement.classList.remove("img--drag");
                    if (!moved) return;
                    if (!apply || protyle.disabled || !dragElement.isConnected || !nodeElement.contains(dragElement)) {
                        restore();
                        return;
                    }
                    updateTransaction(protyle, nodeElement, html);
                    focusBlock(nodeElement);
                };
                const lock = new MutationObserver(() => {
                    if (protyle.disabled || protyle.wysiwyg.element.dataset.readonly === "true") cancel();
                });
                lock.observe(protyle.wysiwyg.element, {attributeFilter: ["data-readonly"]});
                protyle.wysiwyg.element.addEventListener("cancel-media-resize", cancel);
                window.addEventListener("keydown", escape, true);
                window.addEventListener("blur", cancel);
                documentSelf.onmouseup = () => finish(true);
                return;
            }
            // table cell select
            let tableBlockElement: HTMLElement | false;
            const targetCellElement = hasClosestByTag(target, "TH") || hasClosestByTag(target, "TD");
            if (targetCellElement) {
                target = targetCellElement;
            }
            if (target.tagName === "TH" || target.tagName === "TD" || target.firstElementChild?.tagName === "TABLE" ||
                target.classList.contains("table__resize") || target.classList.contains("table__select")) {
                tableBlockElement = nodeElement;
                if (tableBlockElement) {
                    tableBlockElement.querySelector(".table__select").removeAttribute("style");
                    tableBlockElement.querySelector(".table__resize")?.removeAttribute("style");
                    window.scribli.menus.menu.remove();
                    hideElements(["toolbar"], protyle);
                    if (target.classList.contains("table__select")) {
                        target = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement;
                        nodeElement = hasClosestBlock(target) as HTMLElement;
                    }
                    event.stopPropagation();
                }
            }
            // table col resize
            if (target.classList.contains("table__resize")) {
                if (!nodeElement || protyle.disabled || window.scribli.config.readonly || event.button !== 0) {
                    return;
                }
                const colIndex = Number(target.dataset.colIndex);
                const table = nodeElement.querySelector("table");
                const colElement = table?.querySelectorAll("col")[colIndex];
                if (!colElement || table.contentEditable !== "true") return;
                event.preventDefault();
                target.removeAttribute("style");
                const html = nodeElement.outerHTML;
                // 
                if (getSelection().rangeCount > 0) {
                    getSelection().getRangeAt(0).collapse(false);
                }
                // @ts-ignore
                nodeElement.firstElementChild.style.webkitUserModify = "read-only";
                nodeElement.style.cursor = "col-resize";
                protyle.wysiwyg.element.classList.add("protyle-wysiwyg--hiderange");
                const x = event.clientX;
                const oldWidth = colElement.getBoundingClientRect().width;
                const widths = [colElement, ...Array.from(table.rows, row => row.cells[colIndex])]
                    .filter(item => item && (item === colElement || item.style.width))
                    .map(item => ({item, style: item.getAttribute("style")}));
                const hasScroll = nodeElement.firstElementChild.clientWidth < nodeElement.firstElementChild.scrollWidth;
                let changed = false;
                const restore = () => widths.forEach(({item, style}) => {
                    if (style === null) item.removeAttribute("style");
                    else item.setAttribute("style", style);
                });
                documentSelf.onmousemove = (moveEvent: MouseEvent) => {
                    const delta = (moveEvent.clientX - x) * (nodeElement.style.textAlign === "center" && !hasScroll ? 2 : 1);
                    changed = delta !== 0;
                    if (!changed) {
                        restore();
                        return;
                    }
                    widths.forEach(({item}) => item.style.width = "");
                    colElement.style.minWidth = "";
                    colElement.style.width = `${Math.max(24, Math.round(oldWidth + delta))}px`;
                };
                const cancel = () => finish(false);
                const escape = (key: KeyboardEvent) => {
                    if (key.key !== "Escape") return;
                    key.preventDefault();
                    key.stopImmediatePropagation();
                    cancel();
                };
                const finish = (commit: boolean) => {
                    window.removeEventListener("keydown", escape, true);
                    window.removeEventListener("blur", cancel);
                    // @ts-ignore
                    nodeElement.firstElementChild.style.webkitUserModify = "";
                    nodeElement.style.cursor = "";
                    protyle.wysiwyg.element.classList.remove("protyle-wysiwyg--hiderange");
                    documentSelf.onmousemove = null;
                    documentSelf.onmouseup = null;
                    documentSelf.ondragstart = null;
                    documentSelf.onselectstart = null;
                    documentSelf.onselect = null;
                    if (commit && changed && !protyle.disabled && !window.scribli.config.readonly &&
                        protyle.wysiwyg.element.contains(colElement)) {
                        updateTransaction(protyle, nodeElement, html);
                    } else restore();
                };
                window.addEventListener("keydown", escape, true);
                window.addEventListener("blur", cancel);
                documentSelf.onmouseup = () => finish(true);
                return;
            }

            let fromOutsideX: number;
            if (event.clientX > mostRight) {
                fromOutsideX = mostRight - 10;
            } else if (event.clientX < mostLeft) {
                fromOutsideX = mostLeft + 10;
            }
            const lastRect = protyle.wysiwyg.element.lastElementChild.getBoundingClientRect();
            if (fromOutsideX !== undefined || target.classList.contains("protyle-wysiwyg")) {
                const startX = fromOutsideX !== undefined ? fromOutsideX : event.clientX;
                nodeElement = hasClosestBlock(document.elementFromPoint(startX, event.clientY)) as HTMLElement;
                if (!nodeElement) {
                    const probe = (step: number, limit: number) => {
                        let probeY = event.clientY;
                        while (!nodeElement && (step > 0 ? probeY < limit : probeY > limit)) {
                            probeY += step;
                            const probeElement = document.elementFromPoint(startX, probeY);
                            if (probeElement && !probeElement.classList.contains("protyle-wysiwyg")) {
                                nodeElement = hasClosestBlock(probeElement) as HTMLElement;
                            }
                        }
                    };
                    if (event.clientY > lastRect.bottom) {
                        probe(-8, wysiwygRect.top);
                    } else {
                        probe(8, lastRect.bottom);
                    }
                }
            }
            const startOutsideBlock = fromOutsideX !== undefined || target.classList.contains("protyle-wysiwyg");
            if (!nodeElement) {
                const breadElement = hasClosestByClassName(target, "protyle-breadcrumb__item");
                if (breadElement) {
                    nodeElement = breadElement.nextElementSibling as HTMLElement;
                }
            }
            const mostTop = protyleRect.top + (protyle.options.render.breadcrumb ? protyle.breadcrumb.element.parentElement.clientHeight : 0);
            let mouseElement: Element;
            let moveCellElement: HTMLElement;
            this.element.querySelectorAll("iframe").forEach(item => {
                item.style.pointerEvents = "none";
            });
            const needScroll = ["IMG", "VIDEO", "AUDIO"].includes(target.tagName) || target.classList.contains("img");
            const isContainer = (el: Element) => el.classList.contains("protyle-wysiwyg") || el.classList.contains("list") ||
                el.classList.contains("li") || el.classList.contains("sb") ||
                el.classList.contains("callout") || el.classList.contains("bq");
            documentSelf.onmousemove = (moveEvent: MouseEvent) => {
                let moveTarget: boolean | HTMLElement = moveEvent.target as HTMLElement;
                // table cell select
                if (tableBlockElement &&
                    !hasClosestByClassName(tableBlockElement, "protyle-wysiwyg__embed")) {
                    if (tableBlockElement.contains(moveTarget)) {
                        if (moveTarget.classList.contains("table__select")) {
                            moveTarget.classList.add("fn__none");
                            const pointElement = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
                            moveTarget.classList.remove("fn__none");
                            moveTarget = hasClosestByTag(pointElement, "TH") || hasClosestByTag(pointElement, "TD");
                        }
                        if (moveTarget && moveTarget === target) {
                            tableBlockElement.querySelector(".table__select").removeAttribute("style");
                            protyle.wysiwyg.element.classList.remove("protyle-wysiwyg--hiderange");
                            moveCellElement = moveTarget;
                            return false;
                        }
                        if (moveTarget && (moveTarget.tagName === "TH" || moveTarget.tagName === "TD") &&
                            (!moveCellElement || moveCellElement !== moveTarget)) {
                            // @ts-ignore
                            tableBlockElement.firstElementChild.style.webkitUserModify = "read-only";
                            let width = target.offsetLeft + target.clientWidth - moveTarget.offsetLeft;
                            let left = moveTarget.offsetLeft;
                            if (target.offsetLeft === moveTarget.offsetLeft) {
                                width = Math.max(target.clientWidth, moveTarget.clientWidth);
                            } else if (target.offsetLeft < moveTarget.offsetLeft) {
                                width = moveTarget.offsetLeft + moveTarget.clientWidth - target.offsetLeft;
                                left = target.offsetLeft;
                            }
                            let height = target.offsetTop + target.clientHeight - moveTarget.offsetTop;
                            let top = moveTarget.offsetTop;
                            if (target.offsetTop === moveTarget.offsetTop) {
                                height = Math.max(target.clientHeight, moveTarget.clientHeight);
                            } else if (target.offsetTop < moveTarget.offsetTop) {
                                height = moveTarget.offsetTop + moveTarget.clientHeight - target.offsetTop;
                                top = target.offsetTop;
                            }
                            // 
                            Array.from(tableBlockElement.querySelectorAll("th, td")).find((item: HTMLElement) => {
                                const updateWidth = item.offsetLeft < left + width && item.offsetLeft + item.clientWidth > left + width;
                                const updateWidth2 = item.offsetLeft < left && item.offsetLeft + item.clientWidth > left;
                                if (item.offsetTop < top && item.offsetTop + item.clientHeight > top) {
                                    if ((item.offsetLeft + 6 > left && item.offsetLeft + item.clientWidth - 6 < left + width) || updateWidth || updateWidth2) {
                                        height = top + height - item.offsetTop;
                                        top = item.offsetTop;
                                    }
                                    if (updateWidth) {
                                        width = item.offsetLeft + item.clientWidth - left;
                                    }
                                    if (updateWidth2) {
                                        width = left + width - item.offsetLeft;
                                        left = item.offsetLeft;
                                    }
                                } else if (item.offsetTop < top + height && item.offsetTop + item.clientHeight > top + height) {
                                    if ((item.offsetLeft + 6 > left && item.offsetLeft + item.clientWidth - 6 < left + width) || updateWidth || updateWidth2) {
                                        height = item.clientHeight + item.offsetTop - top;
                                    }
                                    if (updateWidth) {
                                        width = item.offsetLeft + item.clientWidth - left;
                                    }
                                    if (updateWidth2) {
                                        width = left + width - item.offsetLeft;
                                        left = item.offsetLeft;
                                    }
                                } else if (updateWidth2 && item.offsetTop + 6 > top && item.offsetTop + item.clientHeight - 6 < top + height) {
                                    width = left + width - item.offsetLeft;
                                    left = item.offsetLeft;
                                } else if (updateWidth && item.offsetTop + 6 > top && item.offsetTop + item.clientHeight - 6 < top + height) {
                                    width = item.offsetLeft + item.clientWidth - left;
                                }
                            });
                            protyle.wysiwyg.element.classList.add("protyle-wysiwyg--hiderange");
                            tableBlockElement.querySelector(".table__select").setAttribute("style", `left:${left - tableBlockElement.firstElementChild.scrollLeft}px;top:${top - tableBlockElement.querySelector("table").scrollTop}px;height:${height}px;width:${width + 1}px;`);
                            moveCellElement = moveTarget;
                        }
                        return;
                    } else {
                        tableBlockElement.querySelector(".table__select").removeAttribute("style");
                        moveCellElement = undefined;
                    }
                }
                if (needScroll) {
                    if (moveEvent.clientY < contentRect.top + Constants.SIZE_SCROLL_TB || moveEvent.clientY > contentRect.bottom - Constants.SIZE_SCROLL_TB) {
                        protyle.contentElement.scroll({
                            top: protyle.contentElement.scrollTop + (moveEvent.clientY < contentRect.top + Constants.SIZE_SCROLL_TB ? -Constants.SIZE_SCROLL_STEP : Constants.SIZE_SCROLL_STEP),
                            behavior: "smooth"
                        });
                    }
                }
                if (!nodeElement) {
                    return;
                }
                protyle.selectElement.classList.remove("fn__none");
                hideElements(["gutter"], protyle);
                const selectStartY = nodeElement.getBoundingClientRect().top;
                let newTop = 0;
                let newLeft = 0;
                let newWidth = 0;
                let newHeight = 0;
                if (moveEvent.clientX < event.clientX) {
                    newLeft = Math.max(moveEvent.clientX, wysiwygRect.left);
                    newWidth = Math.min(event.clientX, wysiwygRect.right) - newLeft;
                } else {
                    newLeft = Math.max(event.clientX, wysiwygRect.left);
                    newWidth = Math.min(moveEvent.clientX, wysiwygRect.right) - newLeft;
                }

                if (moveEvent.clientY > y) {
                    if (moveEvent.clientY > mostBottom) {
                        newTop = y;
                        newHeight = mostBottom - y;
                    } else {
                        newTop = y;
                        newHeight = moveEvent.clientY - y;
                    }
                } else {
                    if (moveEvent.clientY < mostTop) {
                        newTop = mostTop;
                    } else {
                        newTop = moveEvent.clientY;
                    }
                    newHeight = y - newTop;
                }
                if (newHeight < 4) {
                    return;
                }
                protyle.selectElement.setAttribute("style", `top:${newTop}px;height:${newHeight}px;left:${newLeft + 2}px;width:${newWidth - 2}px;`);
                const newMouseElement = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
                if (mouseElement && mouseElement === newMouseElement && !mouseElement.classList.contains("protyle-wysiwyg") &&
                    !mouseElement.classList.contains("list") && !mouseElement.classList.contains("bq") &&
                    !mouseElement.classList.contains("sb") && !mouseElement.classList.contains("callout")) {
                    return;
                } else {
                    mouseElement = newMouseElement;
                }
                hideElements(["select"], protyle);
                const selectRight = Math.max(newLeft + newWidth, mostLeft);
                const startBlockRect = nodeElement.getBoundingClientRect();
                const selectBottom = moveEvent.clientY <= selectStartY
                    ? (startOutsideBlock ? y : startBlockRect.bottom)
                    : (newTop + newHeight);
                const detectX = Math.max(mostLeft, Math.min(newLeft, mostRight));
                let firstElement;
                if (moveEvent.clientY > selectStartY) {
                    firstElement = nodeElement;
                } else {
                    firstElement = document.elementFromPoint(detectX, newTop);
                }
                if (!firstElement) {
                    return;
                }
                if (moveEvent.clientY <= selectStartY && isContainer(firstElement)) {
                    let probeY = newTop;
                    while (probeY < selectBottom) {
                        probeY += 8;
                        const probeElement = document.elementFromPoint(detectX, probeY);
                        if (probeElement && (!isContainer(probeElement) || hasClosestBlock(probeElement))) {
                            firstElement = probeElement;
                            break;
                        }
                    }
                }
                if (!firstElement) {
                    return;
                }
                let firstBlockElement = hasClosestBlock(firstElement);
                if (!firstBlockElement && firstElement.classList.contains("protyle-breadcrumb__bar")) {
                    firstBlockElement = firstElement.nextElementSibling as HTMLElement;
                }
                if (moveEvent.clientY <= selectStartY && !firstBlockElement &&
                    // 
                    moveEvent.clientY < lastRect.bottom) {
                    firstBlockElement = protyle.wysiwyg.element.firstElementChild as HTMLElement;
                    if (firstBlockElement.classList.contains("protyle-breadcrumb__bar")) {
                        firstBlockElement = firstBlockElement.nextElementSibling as HTMLElement;
                    }
                }
                let selectElements: Element[] = [];
                let currentElement: Element | boolean = firstBlockElement;

                if (currentElement) {
                    const embedElement = isInEmbedBlock(currentElement);
                    if (embedElement) {
                        currentElement = embedElement;
                    }
                }

                let hasJump = false;
                while (currentElement) {
                    if (currentElement && !currentElement.classList.contains("protyle-attr")) {
                        const currentRect = currentElement.getBoundingClientRect();
                        if (currentRect.height > 0 && currentRect.top < selectBottom && currentRect.left < selectRight) {
                            if (hasJump) {
                                if (currentElement.nextElementSibling && !currentElement.nextElementSibling.classList.contains("protyle-attr")) {
                                    const nextRect = currentElement.nextElementSibling.getBoundingClientRect();
                                    if (nextRect.top < selectBottom && nextRect.left < selectRight) {
                                        selectElements = [currentElement];
                                        currentElement = currentElement.nextElementSibling;
                                        hasJump = false;
                                    } else if (currentElement.parentElement.classList.contains("sb")) {
                                        currentElement = hasClosestBlock(currentElement.parentElement);
                                        hasJump = true;
                                    } else {
                                        break;
                                    }
                                } else {
                                    currentElement = hasClosestBlock(currentElement.parentElement);
                                    hasJump = true;
                                }
                            } else {
                                if (!currentElement.classList.contains("protyle-breadcrumb__bar") &&
                                    !currentElement.classList.contains("protyle-breadcrumb__item") &&
                                    !currentElement.classList.contains("sb__resize")) {
                                    selectElements.push(currentElement);
                                }
                                if (!currentElement.nextElementSibling && currentElement.parentElement.classList.contains("callout-content")) {
                                    currentElement = currentElement.parentElement.nextElementSibling;
                                } else {
                                    currentElement = currentElement.nextElementSibling;
                                }
                            }
                        } else if (currentElement.parentElement.classList.contains("sb")) {
                            currentElement = hasClosestBlock(currentElement.parentElement);
                            hasJump = true;
                        } else if (currentRect.height === 0 && currentRect.width === 0 && currentElement.parentElement.getAttribute("fold") === "1") {
                            currentElement = currentElement.parentElement;
                            selectElements = [];
                        } else {
                            break;
                        }
                    } else {
                        currentElement = hasClosestBlock(currentElement.parentElement);
                        hasJump = true;
                    }
                }
                if (selectElements.length === 1 && !selectElements[0].classList.contains("list") &&
                    !selectElements[0].classList.contains("bq") && !selectElements[0].classList.contains("callout") &&
                    !selectElements[0].classList.contains("sb")) {
                    protyle.selectElement.setAttribute("data-empty", "true");
                    protyle.wysiwyg.element.classList.remove("protyle-wysiwyg--hiderange");
                } else {
                    protyle.wysiwyg.element.classList.add("protyle-wysiwyg--hiderange");
                    selectElements.forEach(item => {
                        if (!hasClosestByClassName(item, "protyle-wysiwyg__embed")) {
                            item.classList.add("protyle-wysiwyg--select");
                        }
                    });
                    protyle.selectElement.removeAttribute("data-empty");
                }
            };

            documentSelf.onmouseup = (mouseUpEvent) => {
                documentSelf.onmousemove = null;
                documentSelf.onmouseup = null;
                documentSelf.ondragstart = null;
                documentSelf.onselectstart = null;
                documentSelf.onselect = null;
                protyle.wysiwyg.element.classList.remove("protyle-wysiwyg--hiderange");
                this.element.querySelectorAll("iframe").forEach(item => {
                    item.style.pointerEvents = "";
                });
                protyle.selectElement.classList.add("fn__none");
                protyle.selectElement.removeAttribute("style");
                protyle.selectElement.removeAttribute("data-empty");
                if (tableBlockElement) {
                    // @ts-ignore
                    tableBlockElement.firstElementChild.style.webkitUserModify = "";
                    const tableSelectElement = tableBlockElement.querySelector(".table__select") as HTMLElement;
                    if (tableSelectElement.getAttribute("style")) {
                        if (getSelection().rangeCount > 0) {
                            getSelection().getRangeAt(0).collapse(false);
                        }
                        window.scribli.menus.menu.remove();
                        if (!protyle.disabled) {
                            window.scribli.menus.menu.append(new MenuItem({
                                id: "mergeCell",
                                label: window.scribli.languages.mergeCell,
                                click: () => {
                                    if (tableBlockElement && !protyle.disabled && !window.scribli.config.readonly &&
                                        this.element.contains(tableBlockElement)) {
                                        const selectCellElements: HTMLTableCellElement[] = [];
                                        const colIndexList: number[] = [];
                                        const colCount = tableBlockElement.querySelector("table").rows[0].cells.length;
                                        let fnNoneMax = 0;
                                        const scrollLeft = tableBlockElement.firstElementChild.scrollLeft;
                                        const scrollTop = tableBlockElement.querySelector("table").scrollTop;
                                        let isTHead = false;
                                        let isTBody = false;
                                        tableBlockElement.querySelectorAll("th, td").forEach((item: HTMLTableCellElement, index: number) => {
                                            if (item.classList.contains("fn__none")) {
                                                if (item.previousElementSibling && item.previousElementSibling === selectCellElements[selectCellElements.length - 1]) {
                                                    selectCellElements.push(item);
                                                    if (!isTHead && item.parentElement.parentElement.tagName === "THEAD") {
                                                        isTHead = true;
                                                    } else if (!isTBody && item.parentElement.parentElement.tagName === "TBODY") {
                                                        isTBody = true;
                                                    }
                                                } else {
                                                    if (index < fnNoneMax && colIndexList.includes((index + 1) % colCount)) {
                                                        selectCellElements.push(item);
                                                        if (!isTHead && item.parentElement.parentElement.tagName === "THEAD") {
                                                            isTHead = true;
                                                        } else if (!isTBody && item.parentElement.parentElement.tagName === "TBODY") {
                                                            isTBody = true;
                                                        }
                                                    }
                                                }
                                            } else {
                                                if (isIncludeCell({
                                                    tableSelectElement,
                                                    scrollLeft,
                                                    scrollTop,
                                                    item,
                                                })) {
                                                    selectCellElements.push(item);
                                                    if (!isTHead && item.parentElement.parentElement.tagName === "THEAD") {
                                                        isTHead = true;
                                                    } else if (!isTBody && item.parentElement.parentElement.tagName === "TBODY") {
                                                        isTBody = true;
                                                    }
                                                    colIndexList.push((index + 1) % colCount);
                                                    // 
                                                    fnNoneMax = Math.max((item.rowSpan - 1) * colCount + index + 1, fnNoneMax);
                                                }
                                            }
                                        });
                                        tableSelectElement.removeAttribute("style");
                                        if (selectCellElements.length < 2) return;
                                        const oldHTML = tableBlockElement.outerHTML;
                                        let cellElement = selectCellElements[0];
                                        let colSpan = cellElement.colSpan;
                                        let index = 1;
                                        while (cellElement.nextElementSibling && cellElement.nextElementSibling === selectCellElements[index]) {
                                            cellElement = cellElement.nextElementSibling as HTMLTableCellElement;
                                            if (!cellElement.classList.contains("fn__none")) { // 
                                                colSpan += cellElement.colSpan;
                                            }
                                            index++;
                                        }
                                        let html = "";
                                        let rowElement: Element = selectCellElements[0].parentElement;
                                        let rowSpan = selectCellElements[0].rowSpan;
                                        selectCellElements.forEach((item, index) => {
                                            let cellHTML = item.innerHTML.trim();
                                            if (cellHTML.endsWith("<br>")) {
                                                cellHTML = cellHTML.substr(0, cellHTML.length - 4);
                                            }
                                            html += cellHTML + ((!cellHTML || index === selectCellElements.length - 1) ? "" : "<br>");
                                            if (index !== 0) {
                                                if (rowElement !== item.parentElement) {
                                                    if (!item.classList.contains("fn__none")) { // 
                                                        rowSpan += item.rowSpan;
                                                    }
                                                    rowElement = item.parentElement;
                                                    if (selectCellElements[0].parentElement.parentElement.tagName === "THEAD" && item.parentElement.parentElement.tagName !== "THEAD") {
                                                        selectCellElements[0].parentElement.parentElement.insertAdjacentElement("beforeend", item.parentElement);
                                                    }
                                                }
                                                item.classList.add("fn__none");
                                                item.innerHTML = "";
                                            }
                                        });

                                        // 
                                        if (isTHead && isTBody) {
                                            rowElement = rowElement.parentElement.nextElementSibling.firstElementChild;
                                            while (rowElement && rowElement.parentElement.tagName !== "THEAD") {
                                                let colSpanCount = 0;
                                                let noneCount = 0;
                                                Array.from(rowElement.children).forEach((item: HTMLTableCellElement) => {
                                                    colSpanCount += item.colSpan - 1;
                                                    if (item.classList.contains("fn__none")) {
                                                        noneCount++;
                                                    }
                                                });
                                                if (colSpanCount !== noneCount) {
                                                    selectCellElements[0].parentElement.parentElement.insertAdjacentElement("beforeend", rowElement);
                                                    rowElement = rowElement.parentElement.nextElementSibling.firstElementChild;
                                                } else {
                                                    break;
                                                }
                                            }
                                        }

                                        setTimeout(() => {
                                            if (tableBlockElement) {
                                                selectCellElements[0].innerHTML = (html.replace(/<br>$/, "") || "<br>") + "<wbr>";
                                                selectCellElements[0].colSpan = colSpan;
                                                selectCellElements[0].rowSpan = rowSpan;
                                                focusByWbr(selectCellElements[0], document.createRange());
                                                this.preventInput = true;
                                                try {
                                                    document.execCommand("insertHTML", false, "");
                                                } finally {
                                                    this.preventInput = false;
                                                }
                                                updateTransaction(protyle, tableBlockElement, oldHTML);
                                            }
                                        });
                                    }
                                }
                            }).element);
                            window.scribli.menus.menu.append(new MenuItem({
                                id: "separator_1",
                                type: "separator"
                            }).element);
                            window.scribli.menus.menu.append(new MenuItem({
                                id: "alignLeft",
                                icon: "iconAlignLeft",
                                accelerator: window.scribli.config.keymap.editor.general.alignLeft.custom,
                                label: window.scribli.languages.alignLeft,
                                click: () => {
                                    if (tableBlockElement) {
                                        const selectCellElements: HTMLTableCellElement[] = [];
                                        const scrollLeft = tableBlockElement.firstElementChild.scrollLeft;
                                        const scrollTop = tableBlockElement.querySelector("table").scrollTop;
                                        tableBlockElement.querySelectorAll("th, td").forEach((item: HTMLTableCellElement) => {
                                            if (!item.classList.contains("fn__none") &&
                                                isIncludeCell({
                                                    tableSelectElement,
                                                    scrollLeft,
                                                    scrollTop,
                                                    item,
                                                }) && (selectCellElements.length === 0 || (selectCellElements.length > 0 && item.offsetTop === selectCellElements[0].offsetTop))) {
                                                selectCellElements.push(item);
                                            }
                                        });
                                        tableSelectElement.removeAttribute("style");
                                        setTableAlign(protyle, selectCellElements, tableBlockElement, "left", getEditorRange(tableBlockElement));
                                    }
                                }
                            }).element);
                            window.scribli.menus.menu.append(new MenuItem({
                                id: "alignCenter",
                                icon: "iconAlignCenter",
                                accelerator: window.scribli.config.keymap.editor.general.alignCenter.custom,
                                label: window.scribli.languages.alignCenter,
                                click: () => {
                                    if (tableBlockElement) {
                                        const selectCellElements: HTMLTableCellElement[] = [];
                                        const scrollLeft = tableBlockElement.firstElementChild.scrollLeft;
                                        const scrollTop = tableBlockElement.querySelector("table").scrollTop;
                                        tableBlockElement.querySelectorAll("th, td").forEach((item: HTMLTableCellElement) => {
                                            if (!item.classList.contains("fn__none") && isIncludeCell({
                                                    tableSelectElement,
                                                    scrollLeft,
                                                    scrollTop,
                                                    item,
                                                }) &&
                                                (selectCellElements.length === 0 || (selectCellElements.length > 0 && item.offsetTop === selectCellElements[0].offsetTop))) {
                                                selectCellElements.push(item);
                                            }
                                        });
                                        tableSelectElement.removeAttribute("style");
                                        setTableAlign(protyle, selectCellElements, tableBlockElement, "center", getEditorRange(tableBlockElement));
                                    }
                                }
                            }).element);
                            window.scribli.menus.menu.append(new MenuItem({
                                id: "alignRight",
                                icon: "iconAlignRight",
                                accelerator: window.scribli.config.keymap.editor.general.alignRight.custom,
                                label: window.scribli.languages.alignRight,
                                click: () => {
                                    if (tableBlockElement) {
                                        const selectCellElements: HTMLTableCellElement[] = [];
                                        const scrollLeft = tableBlockElement.firstElementChild.scrollLeft;
                                        const scrollTop = tableBlockElement.querySelector("table").scrollTop;
                                        tableBlockElement.querySelectorAll("th, td").forEach((item: HTMLTableCellElement) => {
                                            if (!item.classList.contains("fn__none") && isIncludeCell({
                                                tableSelectElement,
                                                scrollLeft,
                                                scrollTop,
                                                item,
                                            }) && (selectCellElements.length === 0 || (selectCellElements.length > 0 && item.offsetTop === selectCellElements[0].offsetTop))) {
                                                selectCellElements.push(item);
                                            }
                                        });
                                        tableSelectElement.removeAttribute("style");
                                        setTableAlign(protyle, selectCellElements, tableBlockElement, "right", getEditorRange(tableBlockElement));
                                    }
                                }
                            }).element);
                            window.scribli.menus.menu.append(new MenuItem({
                                id: "useDefaultAlign",
                                icon: "",
                                label: window.scribli.languages.useDefaultAlign,
                                click: () => {
                                    if (tableBlockElement) {
                                        const selectCellElements: HTMLTableCellElement[] = [];
                                        const scrollLeft = tableBlockElement.firstElementChild.scrollLeft;
                                        const scrollTop = tableBlockElement.querySelector("table").scrollTop;
                                        tableBlockElement.querySelectorAll("th, td").forEach((item: HTMLTableCellElement) => {
                                            if (!item.classList.contains("fn__none") && isIncludeCell({
                                                    tableSelectElement,
                                                    scrollLeft,
                                                    scrollTop,
                                                    item,
                                                }) &&
                                                (selectCellElements.length === 0 || (selectCellElements.length > 0 && item.offsetTop === selectCellElements[0].offsetTop))) {
                                                selectCellElements.push(item);
                                            }
                                        });
                                        tableSelectElement.removeAttribute("style");
                                        setTableAlign(protyle, selectCellElements, tableBlockElement, "", getEditorRange(tableBlockElement));
                                    }
                                }
                            }).element);
                            window.scribli.menus.menu.append(new MenuItem({
                                id: "separator_2",
                                type: "separator"
                            }).element);
                        }
                        window.scribli.menus.menu.append(new MenuItem({
                            id: "copyPlainText",
                            label: window.scribli.languages.copyPlainText,
                            click() {
                                if (tableBlockElement) {
                                    const selectCellElements: HTMLTableCellElement[] = [];
                                    const scrollLeft = tableBlockElement.firstElementChild.scrollLeft;
                                    const scrollTop = tableBlockElement.querySelector("table").scrollTop;
                                    const tableSelectElement = tableBlockElement.querySelector(".table__select") as HTMLElement;
                                    tableBlockElement.querySelectorAll("th, td").forEach((item: HTMLTableCellElement) => {
                                        if (!item.classList.contains("fn__none") && isIncludeCell({
                                            tableSelectElement,
                                            scrollLeft,
                                            scrollTop,
                                            item,
                                        })) {
                                            selectCellElements.push(item);
                                        }
                                    });
                                    let textPlain = "";
                                    selectCellElements.forEach((item, index) => {
                                        textPlain += item.textContent.trim() + "\t";
                                        if (!item.nextElementSibling || !selectCellElements[index + 1] ||
                                            item.nextElementSibling !== selectCellElements[index + 1]) {
                                            textPlain = textPlain.slice(0, -1) + "\n";
                                        }
                                    });
                                    copyPlainText(textPlain.slice(0, -1));
                                    focusBlock(tableBlockElement);
                                }
                            }
                        }).element);
                        window.scribli.menus.menu.append(new MenuItem({
                            id: "copy",
                            icon: "iconCopy",
                            accelerator: "⌘C",
                            label: window.scribli.languages.copy,
                            click() {
                                if (tableBlockElement) {
                                    focusByRange(getEditorRange(tableBlockElement));
                                    document.execCommand("copy");
                                }
                            }
                        }).element);
                        if (!protyle.disabled) {
                            window.scribli.menus.menu.append(new MenuItem({
                                id: "cut",
                                icon: "iconCut",
                                accelerator: "⌘X",
                                label: window.scribli.languages.cut,
                                click() {
                                    if (tableBlockElement) {
                                        focusByRange(getEditorRange(tableBlockElement));
                                        document.execCommand("cut");
                                    }
                                }
                            }).element);
                            window.scribli.menus.menu.append(new MenuItem({
                                id: "clear",
                                label: window.scribli.languages.clear,
                                icon: "iconTrashcan",
                                accelerator: "⌦",
                                click() {
                                    clearTableCell(protyle, tableBlockElement as HTMLElement);
                                }
                            }).element);
                            window.scribli.menus.menu.append(new MenuItem({
                                id: "paste",
                                label: window.scribli.languages.paste,
                                icon: "iconPaste",
                                accelerator: "⌘V",
                                async click() {
                                    if (document.queryCommandSupported("paste")) {
                                        document.execCommand("paste");
                                    } else if (tableBlockElement) {
                                        try {
                                            const text = await readClipboard();
                                            paste(protyle, Object.assign(text, {target: tableBlockElement as HTMLElement}));
                                        } catch (e) {
                                            console.log(e);
                                        }
                                    }
                                }
                            }).element);
                        }
                        window.scribli.menus.menu.popup({x: mouseUpEvent.clientX - 8, y: mouseUpEvent.clientY - 16});
                    }
                }

                const ids: string[] = [];
                const selectElement = protyle.wysiwyg.element.querySelectorAll(".protyle-wysiwyg--select");
                selectElement.forEach(item => {
                    ids.push(item.getAttribute("data-node-id"));
                });
                countBlockWord(ids);
                if (getSelection().rangeCount > 0) {
                    const range = getSelection().getRangeAt(0);
                    if (range.toString() === "" ||
                        window.scribli.shiftIsPressed  // 
                    ) {
                        if (event.detail > 2) {
                            let cursorElement = hasClosestBlock(range.startContainer) as Element;
                            if (cursorElement) {
                                if (cursorElement.nextElementSibling?.classList.contains("table")) {
                                    setLastNodeRange(getContenteditableElement(cursorElement), range, false);
                                } else if (cursorElement.classList.contains("table")) {
                                    const cellElements = cursorElement.querySelectorAll("th, td");
                                    cursorElement = cellElements[cellElements.length - 1];
                                    if (cursorElement.contains(range.startContainer)) {
                                        setLastNodeRange(cursorElement, range, false);
                                    }
                                }
                            }
                            return;
                        }
                    }
                    if (selectElement.length > 0) {
                        range.collapse(true);
                        //  & 
                        const endElement = hasClosestBlock(mouseUpEvent.target as HTMLElement);
                        if (endElement && document.activeElement.classList.contains("protyle-wysiwyg")) {
                            focusBlock(endElement);
                        }
                        return;
                    }
                    const startBlockElement = hasClosestBlock(range.startContainer);
                    let endBlockElement: false | HTMLElement;
                    if (mouseUpEvent.detail > 2 && range.endContainer.nodeType !== 3 && ["DIV", "TD", "TH"].includes((range.endContainer as HTMLElement).tagName) && range.endOffset === 0) {
                        if ((range.endContainer as HTMLElement).classList.contains("protyle-attr") && startBlockElement) {
                            setLastNodeRange(getContenteditableElement(startBlockElement), range, false);
                        } else if (["TD", "TH"].includes((range.endContainer as HTMLElement).tagName)) {
                            const cellElement = hasClosestByTag(range.startContainer, "TH") || hasClosestByTag(range.startContainer, "TD");
                            if (cellElement) {
                                setLastNodeRange(cellElement, range, false);
                            }
                        }
                    } else {
                        endBlockElement = hasClosestBlock(range.endContainer);
                    }
                    if (startBlockElement && endBlockElement && endBlockElement !== startBlockElement) {
                        if ((range.startContainer.nodeType === 1 && (range.startContainer as HTMLElement).tagName === "DIV" && (range.startContainer as HTMLElement).classList.contains("protyle-attr")) ||
                            event.clientY > mouseUpEvent.clientY) {
                            setFirstNodeRange(getContenteditableElement(endBlockElement), range);
                        } else if (range.endOffset === 0 && range.endContainer.nodeType === 1 && (range.endContainer as HTMLElement).tagName === "DIV") {
                            setLastNodeRange(getContenteditableElement(startBlockElement), range, false);
                        } else {
                            range.collapse(true);
                        }
                    }
                }
            };
        });
    }

    private bindEvent(protyle: IProtyle) {
        protyle.observer = new ResizeObserver(() => {
            protyle.wysiwyg.element.querySelectorAll(".av").forEach((item: HTMLElement) => {
                if (item.querySelector(".av__scroll")) {
                    stickyRow(item, protyle.contentElement, "all");
                }
            });
        });

        this.element.addEventListener("focusout", () => {
            if (getSelection().rangeCount === 0) {
                return;
            }
            const range = getSelection().getRangeAt(0);
            if (this.element === range.startContainer || this.element.contains(range.startContainer)) {
                protyle.toolbar.range = range.cloneRange();
            }
        });

        this.element.addEventListener("cut", async (event: ClipboardEvent & { target: HTMLElement }) => {
            window.scribli.ctrlIsPressed = false; // 
            if (protyle.disabled) {
                return;
            }
            if (event.target.tagName === "PROTYLE-HTML" || event.target.localName === "input") {
                event.stopPropagation();
                return;
            }

            if (protyle.options.render.breadcrumb) {
                protyle.breadcrumb.hide();
            }
            const range = getEditorRange(protyle.wysiwyg.element);
            let nodeElement = hasClosestBlock(range.startContainer);
            if (!nodeElement) {
                event.stopPropagation();
                event.preventDefault();
                return;
            }
            const embedElement = isInEmbedBlock(nodeElement);
            if (embedElement && !embedElement.classList.contains("protyle-wysiwyg--select")) {
                event.stopPropagation();
                event.preventDefault();
                return;
            }
            event.stopPropagation();
            event.preventDefault();
            const selectImgElement = nodeElement.querySelector(".img--select");
            const selectAVElement = nodeElement.querySelector(".av__row--select, .av__cell--select");
            const selectTableElement = nodeElement.querySelector(".table__select")?.clientWidth > 0;
            let selectTableRange = false;
            let tableRangeElement: HTMLElement = null;
            let tableRangeStartCell: HTMLElement = null;
            let tableRangeEndCell: HTMLElement = null;
            if (!selectTableElement) {
                const startCell = hasClosestByTag(range.startContainer, "TD") || hasClosestByTag(range.startContainer, "TH");
                const endCell = hasClosestByTag(range.endContainer, "TD") || hasClosestByTag(range.endContainer, "TH");
                if (startCell && endCell && startCell !== endCell) {
                    const startTable = (startCell as HTMLElement).closest("table");
                    if (startTable && startTable === (endCell as HTMLElement).closest("table")) {
                        selectTableRange = true;
                        tableRangeElement = (startCell as HTMLElement).closest('[data-type="NodeTable"]') as HTMLElement;
                        tableRangeStartCell = startCell as HTMLElement;
                        tableRangeEndCell = endCell as HTMLElement;
                    }
                }
            }
            let selectElements = Array.from(protyle.wysiwyg.element.querySelectorAll(".protyle-wysiwyg--select"));
            const cloneElement = range.cloneContents();
            if (selectElements.length === 0 && range.toString() === "" && !cloneElement.querySelector("img") &&
                !selectImgElement && !selectAVElement && !selectTableElement && !selectTableRange) {
                nodeElement.classList.add("protyle-wysiwyg--select");
                selectElements = [nodeElement];
            }
            let html = "";
            let textPlain = "";
            let isInCodeBlock = false;
            let needClipboardWrite = false;
            const cutSelection = selectElements;
            let finishTableCut: () => void;
            const cutFocus = document.activeElement;
            const canCut = () => {
                const selected = this.element.querySelectorAll(".protyle-wysiwyg--select");
                if (!protyle.disabled && this.element.isConnected && document.activeElement === cutFocus &&
                    selected.length === cutSelection.length && cutSelection.every((item, index) => item === selected[index])) return true;
                showMessage(window.scribli.languages.cutSelectionChanged);
                return false;
            };
            if (selectElements.length > 0) {
                if (selectElements[0].getAttribute("data-type") === "NodeListItem" &&
                    selectElements[0].parentElement.classList.contains("list") &&
                    selectElements[0].parentElement.childElementCount - 1 === selectElements.length) {
                    const hasNoLiElement = selectElements.find(item => {
                        if (!selectElements[0].parentElement.contains(item)) {
                            return true;
                        }
                    });
                    if (!hasNoLiElement) {
                        selectElements = [selectElements[0].parentElement];
                    }
                }
                let listHTML = "";
                for (let i = 0; i < selectElements.length; i++) {
                    const item = getTopAloneElement(selectElements[i]);
                    let itemHTML = "";
                    if (needsFoldedHTML(item)) {
                        needClipboardWrite = true;
                        itemHTML = await foldedClipboardHTML(item, protyle.notebookId);
                        if (!itemHTML || !canCut()) return;
                    } else {
                        itemHTML = removeEmbed(item);
                    }
                    if (item.getAttribute("data-type") === "NodeListItem") {
                        if (!listHTML) {
                            listHTML = `<div data-subtype="${item.getAttribute("data-subtype")}" data-node-id="${Lute.NewNodeID()}" data-type="NodeList" class="list">`;
                        }
                        listHTML += itemHTML;
                        if (i === selectElements.length - 1 ||
                            selectElements[i + 1].getAttribute("data-type") !== "NodeListItem" ||
                            selectElements[i + 1].getAttribute("data-subtype") !== item.getAttribute("data-subtype")
                        ) {
                            html += `${listHTML}<div class="protyle-attr" contenteditable="false">${Constants.ZWSP}</div></div>`;
                            listHTML = "";
                        }
                    } else {
                        html += itemHTML;
                    }
                }
            } else if (selectAVElement) {
                needClipboardWrite = true;
                const cellsValue = await updateCellsValue(protyle, nodeElement);
                html = JSON.stringify(cellsValue.json);
                textPlain = cellsValue.text;
            } else if (selectTableElement || selectTableRange) {
                const block = tableRangeElement || nodeElement;
                const table = block.querySelector("table");
                const cells = selectTableElement ? selectedTableCells(block) :
                    getTableRangeCells(table, tableRangeStartCell, tableRangeEndCell).map(item => item.cell);
                if (!cells.length) return;
                html = selectTableElement ? getTableRangeHTML(table, cells[0], cells[cells.length - 1], cells) :
                    getTableRangeHTML(table, tableRangeStartCell, tableRangeEndCell);
                if (!html) return;
                textPlain = protyle.lute.HTML2Md(html);
                const before = table.innerHTML;
                const selection = range.cloneRange();
                needClipboardWrite = true;
                finishTableCut = () => {
                    if (!canCut()) return;
                    const current = getSelection();
                    const selected = selectTableElement ? selectedTableCells(block) : [];
                    const unchanged = selectTableElement ? selected.length === cells.length && cells.every((cell, i) => selected[i] === cell) :
                        current.rangeCount && current.getRangeAt(0).compareBoundaryPoints(Range.START_TO_START, selection) === 0 &&
                        current.getRangeAt(0).compareBoundaryPoints(Range.END_TO_END, selection) === 0;
                    if (!unchanged || window.scribli.config.readonly || !this.element.contains(table) || table.innerHTML !== before ||
                        cells.some(cell => !table.contains(cell))) {
                        showMessage(window.scribli.languages.cutSelectionChanged);
                        return;
                    }
                    block.querySelector(".table__select")?.removeAttribute("style");
                    if (cells.every(cell => !cell.hasChildNodes())) return;
                    const oldHTML = block.outerHTML;
                    cells.forEach(cell => cell.replaceChildren());
                    range.selectNodeContents(cells[0]);
                    range.collapse(true);
                    focusByRange(range);
                    updateTransaction(protyle, block, oldHTML);
                };
            } else {
                const id = nodeElement.getAttribute("data-node-id");
                setInsertWbrHTML(nodeElement, range, protyle);
                const oldHTML = protyle.wysiwyg.lastHTMLs[id] || nodeElement.outerHTML;
                const tempElement = document.createElement("div");
                let startContainer = range.startContainer;
                if (startContainer.nodeType === 3 && startContainer.textContent === "") {
                    const nextSibling = hasNextSibling(range.startContainer);
                    if (nextSibling) {
                        startContainer = nextSibling;
                    }
                }
                const headElement = hasClosestByAttribute(startContainer, "data-type", "NodeHeading");
                if (headElement && range.toString() === headElement.firstElementChild.textContent) {
                    tempElement.insertAdjacentHTML("afterbegin", headElement.firstElementChild.innerHTML);
                    headElement.firstElementChild.innerHTML = "";
                } else if (range.toString() !== "" && startContainer === range.endContainer &&
                    range.startContainer.nodeType === 3 &&
                    range.endOffset === (range.endContainer as Text).wholeText.length &&
                    range.startOffset === 0 &&
                    !["DIV", "TD", "TH", "TR"].includes(range.startContainer.parentElement.tagName)) {
                    tempElement.append(range.startContainer.parentElement);
                    textPlain = tempElement.textContent;
                } else if (selectImgElement) {
                    tempElement.append(selectImgElement);
                } else if (range.startContainer.nodeType === 3 && range.startContainer.parentElement.tagName === "SPAN" &&
                    range.startContainer.parentElement.getAttribute("data-type") &&
                    range.startContainer.parentElement === range.endContainer.parentElement) {
                    const spanElement = range.startContainer.parentElement;
                    const attributes = spanElement.attributes;
                    const newSpanElement = document.createElement("span");
                    for (let i = 0; i < attributes.length; i++) {
                        newSpanElement.setAttribute(attributes[i].name, attributes[i].value);
                    }
                    if (spanElement.getAttribute("data-type").indexOf("block-ref") > -1 &&
                        spanElement.getAttribute("data-subtype") === "d") {
                        newSpanElement.setAttribute("data-subtype", "s");
                        spanElement.setAttribute("data-subtype", "s");
                    }
                    newSpanElement.textContent = range.toString();
                    textPlain = range.toString();
                    range.deleteContents();
                    tempElement.append(newSpanElement);
                } else {
                    if (cloneElement.querySelectorAll("td, th").length > 0) {
                        const tableScrollLeft = nodeElement.firstElementChild.scrollLeft;
                        const tableScrollTop = nodeElement.firstElementChild.scrollTop;
                        const contentScrollTop = protyle.contentElement.scrollTop;
                        const wbrElement = document.createElement("wbr");
                        range.insertNode(wbrElement);
                        range.setStartAfter(wbrElement);
                        tempElement.append(range.extractContents());
                        nodeElement.outerHTML = protyle.lute.SpinBlockDOM(nodeElement.outerHTML);
                        nodeElement = protyle.wysiwyg.element.querySelector(`[data-node-id="${id}"]`) as HTMLElement;
                        mathRender(nodeElement);
                        focusByWbr(nodeElement, range);
                        if (tableScrollLeft > 0) {
                            nodeElement.firstElementChild.scrollLeft = tableScrollLeft;
                        }
                        if (tableScrollTop > 0) {
                            nodeElement.firstElementChild.scrollTop = tableScrollTop;
                        }
                        if (contentScrollTop > 0) {
                            protyle.contentElement.scrollTop = contentScrollTop;
                            protyle.scroll.lastScrollTop = contentScrollTop - 1;
                        }
                    } else {
                        const inlineMathElement = hasClosestByAttribute(range.commonAncestorContainer, "data-type", "inline-math");
                        if (inlineMathElement) {
                            tempElement.append(inlineMathElement);
                        } else {
                            tempElement.append(range.cloneContents());
                            let parentElement: false | Element = getContenteditableElement(nodeElement);
                            // 
                            if (nodeElement.classList.contains("av")) {
                                updateAVName(protyle, nodeElement);
                            } else if (nodeElement.classList.contains("table")) {
                                parentElement = hasClosestByTag(range.startContainer, "TD") || hasClosestByTag(range.startContainer, "TH");
                            } else if (cloneElement.querySelector('.img, [data-type="inline-math"]')) {
                                textPlain = "";
                                cloneElement.childNodes.forEach((item: Element) => {
                                    if (item.nodeType === 3) {
                                        textPlain += item.textContent;
                                    } else if (item.nodeType === 1 &&
                                        (item.classList.contains("img") || item.getAttribute("data-type") === "inline-math")) {
                                        textPlain += protyle.lute.BlockDOM2StdMd(item.outerHTML).trimEnd();
                                    } else {
                                        textPlain += item.textContent;
                                    }
                                });
                            } else if (!hasClosestByTag(range.startContainer, "CODE")) {
                                textPlain = range.toString();
                            }
                            range.deleteContents();
                            if (parentElement) {
                                Array.from(parentElement.children).forEach(item => {
                                    if (item.textContent === "" && (item.nodeType === 1 && !["BR", "IMG"].includes(item.tagName))) {
                                        item.remove();
                                    }
                                });
                            }
                        }
                    }
                }
                this.emojiToMd(tempElement);
                html = tempElement.innerHTML;
                // 
                if (hasClosestByAttribute(range.startContainer, "data-type", "NodeCodeBlock") ||
                    hasClosestByTag(range.startContainer, "CODE")) {
                    textPlain = tempElement.textContent.replace(Constants.ZWSP, "");
                    isInCodeBlock = true;
                }
                // 
                if (!nodeElement.classList.contains("table")) {
                    const editableElement = getContenteditableElement(nodeElement);
                    if (editableElement && editableElement.textContent === "") {
                        editableElement.innerHTML = "";
                    }
                }
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                if (nodeElement.getAttribute("data-type") === "NodeCodeBlock") {
                    range.insertNode(document.createElement("wbr"));
                    nodeElement.querySelector('[data-render="true"]')?.removeAttribute("data-render");
                    highlightRender(nodeElement);
                }
                if (nodeElement.parentElement.parentElement && !nodeElement.classList.contains("av")) {
                    setInsertWbrHTML(nodeElement, range, protyle);
                    updateTransaction(protyle, nodeElement, oldHTML);
                }
            }
            protyle.hint.render(protyle);
            if (!selectAVElement) {
                textPlain = textPlain || protyle.lute.BlockDOM2StdMd(html).trimEnd();
                if (nodeElement.classList.contains("table")) {
                    textPlain = textPlain.replace(/<br>/g, "\n").replace(/<br\/>/g, "\n");
                    textPlain = textPlain.endsWith("\n") ? textPlain.replace(/\n$/, "") : textPlain;
                }
            }
            textPlain = removeZWJ(nbsp2space(textPlain)); // Replace non-breaking spaces with normal spaces when copying 
            event.clipboardData.setData("text/plain", textPlain);

            if (!isInCodeBlock) {
                enableLuteMarkdownSyntax(protyle);
                let textScribli: string;
                if (selectTableElement || selectTableRange) {
                    const newId = Lute.NewNodeID();
                    textScribli = `<div data-node-id="${newId}" data-type="NodeTable" class="table"><div contenteditable="true" spellcheck="false">${html}<div class="protyle-action__table"><div class="table__resize"></div><div class="table__select"></div></div></div><div class="protyle-attr" contenteditable="false">\u200b</div></div>`;
                    html = textScribli;
                } else {
                    textScribli = html;
                }
                restoreLuteMarkdownSyntax(protyle);
                event.clipboardData.setData("text/scribli", textScribli);
                const textHTML = `<!--data-scribli='${encodeBase64(textScribli)}'-->` + removeZWJ((selectTableElement || selectTableRange) ? html : protyle.lute.BlockDOM2HTML(selectAVElement ? textPlain : html));
                event.clipboardData.setData("text/html", textHTML);
                if (needClipboardWrite) {
                    try {
                        await navigator.clipboard.write([new ClipboardItem({
                            ["text/plain"]: textPlain,
                            ["text/html"]: textHTML,
                        })]);
                    } catch (e) {
                        showMessage(window.scribli.languages.clipboardWriteFailed, 6000, "error");
                        return;
                    }
                }
            }
            finishTableCut?.();
            if (cutSelection.length && canCut()) {
                const nextElement = getNextBlock(selectElements[selectElements.length - 1]);
                await removeBlock(protyle, nodeElement, range, "remove");
                if (nextElement && !nodeElement.isConnected && nextElement.isConnected) focusBlock(nextElement);
            }
        });

        let beforeContextmenuRange: Range;
        this.element.addEventListener("contextmenu", (event: MouseEvent & { detail: any }) => {
            if (event.shiftKey || protyle.toolbar.isMultiSelectMode()) {
                return;
            }
            event.stopPropagation();
            event.preventDefault();
            const x = event.clientX || event.detail.x;
            const y = event.clientY || event.detail.y;
            const selectElements = protyle.wysiwyg.element.querySelectorAll(".protyle-wysiwyg--select");
            if (selectElements.length > 1) {
                hideElements(["util"], protyle);
                protyle.gutter.renderMenu(protyle, selectElements[0]);
                window.scribli.menus.menu.popup({x, y});
                return;
            }
            const target = event.detail.target || event.target as HTMLElement;
            const embedElement = isInEmbedBlock(target);
            if (embedElement) {
                if (getSelection().rangeCount === 0) {
                    focusSideBlock(embedElement);
                }
                protyle.gutter.renderMenu(protyle, embedElement);
                window.scribli.menus.menu.popup({x, y});
                return false;
            }

            const nodeElement = hasClosestBlock(target);
            if (!nodeElement) {
                return false;
            }
            const avGalleryItemElement = hasClosestByClassName(target, "av__gallery-item");
            if (avGalleryItemElement) {
                openGalleryItemMenu({
                    target: avGalleryItemElement.querySelector(".protyle-icon--last"),
                    protyle,
                    position: {
                        x: event.clientX,
                        y: event.clientY
                    }
                });
                event.stopPropagation();
                event.preventDefault();
                return false;
            }
            const avCellElement = hasClosestByClassName(target, "av__cell");
            if (avCellElement) {
                if (avCellElement.classList.contains("av__cell--header")) {
                    if (!protyle.disabled) {
                        showColMenu(protyle, nodeElement, avCellElement);
                    }
                    event.stopPropagation();
                    event.preventDefault();
                    return;
                }
                if (getTypeByCellElement(avCellElement) === "mAsset") {
                    const assetImgElement = hasClosestByClassName(target, "av__cellassetimg") || hasClosestByClassName(target, "av__celltext--url");
                    if (assetImgElement) {
                        let index = 0;
                        Array.from(avCellElement.children).find((item, i) => {
                            if (item === assetImgElement) {
                                index = i;
                                return true;
                            }
                        });
                        editAssetItem({
                            protyle,
                            cellElements: [avCellElement],
                            blockElement: hasClosestBlock(assetImgElement) as HTMLElement,
                            content: target.tagName === "IMG" ? target.getAttribute("src") : target.getAttribute("data-url"),
                            type: target.tagName === "IMG" ? "image" : "file",
                            name: target.tagName === "IMG" ? "" : target.getAttribute("data-name"),
                            index,
                            rect: target.getBoundingClientRect()
                        });
                        event.stopPropagation();
                        event.preventDefault();
                        return;
                    }
                }
            }
            const avRowElement = hasClosestByClassName(target, "av__row");
            if (avRowElement && avContextmenu(protyle, avRowElement, {
                x: event.clientX,
                y: avRowElement.getBoundingClientRect().bottom,
                h: avRowElement.clientHeight
            })) {
                event.stopPropagation();
                event.preventDefault();
                return;
            }

            const avTabHeaderElement = hasClosestByClassName(target, "item");
            if (nodeElement.classList.contains("av") && avTabHeaderElement) {
                if (avTabHeaderElement.classList.contains("item--focus")) {
                    openViewMenu({protyle, blockElement: nodeElement, element: avTabHeaderElement});
                } else {
                    transaction(protyle, [{
                        action: "setAttrViewBlockView",
                        blockID: nodeElement.getAttribute("data-node-id"),
                        id: avTabHeaderElement.dataset.id,
                        avID: nodeElement.getAttribute("data-av-id"),
                    }], [{
                        action: "setAttrViewBlockView",
                        blockID: nodeElement.getAttribute("data-node-id"),
                        id: avTabHeaderElement.parentElement.querySelector(".item--focus").getAttribute("data-id"),
                        avID: nodeElement.getAttribute("data-av-id"),
                    }]);
                    window.scribli.menus.menu.remove();
                    openViewMenu({
                        protyle,
                        blockElement: nodeElement,
                        element: avTabHeaderElement
                    });
                }
                event.stopPropagation();
                event.preventDefault();
                return;
            }

            protyle.toolbar.range = getEditorRange(protyle.element);

            if (target.tagName === "SPAN" && !isNotEditBlock(nodeElement)) { // 
                let types = target.getAttribute("data-type")?.split(" ") || [];
                if (types.length === 0) {
                    // 
                    types = (target.dataset.type || "").split(" ");
                }
                if (types.length > 0) {
                    removeSearchMark(target);
                }
                if (types.includes("block-ref")) {
                    refMenu(protyle, target);
                    target.setAttribute("prevent-popover", "true");
                    setTimeout(() => {
                        target.removeAttribute("prevent-popover");
                    }, 620);
                    return false;
                } else if (types.includes("file-annotation-ref") && !protyle.disabled) {
                    fileAnnotationRefMenu(protyle, target);
                    return false;
                } else if (types.includes("tag") && !protyle.disabled) {
                    tagMenu(protyle, target);
                    return false;
                } else if (types.includes("inline-memo")) {
                    protyle.toolbar.showRender(protyle, target);
                    return false;
                } else if (types.includes("a")) {
                    linkMenu(protyle, target);
                    if (window.scribli.config.editor.floatWindowMode === 0 &&
                        parseScribliUriInfo(target.getAttribute("data-href"))) {
                        target.setAttribute("prevent-popover", "true");
                        setTimeout(() => {
                            target.removeAttribute("prevent-popover");
                        }, 620);
                    }
                    return false;
                }
            }
            const inlineMathElement = hasClosestByAttribute(target, "data-type", "inline-math");
            if (inlineMathElement) {
                inlineMathMenu(protyle, inlineMathElement);
                return false;
            }
            if (target.tagName === "IMG" && hasClosestByClassName(target, "img")) {
                imgMenu(protyle, protyle.toolbar.range, target.parentElement.parentElement, {
                    clientX: x + 4,
                    clientY: y
                });
                return false;
            }
            if (!isNotEditBlock(nodeElement) && !nodeElement.classList.contains("protyle-wysiwyg--select") &&
                !hasClosestByClassName(target, "protyle-action") && // 
                (isMobile() || event.detail.target || (beforeContextmenuRange && nodeElement.contains(beforeContextmenuRange.startContainer)))
            ) {
                if ((!isMobile() || protyle.toolbar?.element.classList.contains("fn__none")) && !nodeElement.classList.contains("av")) {
                    contentMenu(protyle, nodeElement);
                    window.scribli.menus.menu.popup({x, y: y + 13, h: 26});
                    protyle.toolbar?.element.classList.add("fn__none");
                    if (nodeElement.classList.contains("table")) {
                        nodeElement.querySelector(".table__select").removeAttribute("style");
                    }
                }
            } else if (protyle.toolbar.range.toString() === "") {
                hideElements(["util"], protyle);
                if (protyle.gutter) {
                    protyle.gutter.renderMenu(protyle, nodeElement);
                }
                window.scribli.menus.menu.popup({x, y});
                protyle.toolbar?.element.classList.add("fn__none");
            }
        });

        this.element.addEventListener("pointerdown", () => {
            if (getSelection().rangeCount > 0) {
                beforeContextmenuRange = getSelection().getRangeAt(0);
            } else {
                beforeContextmenuRange = undefined;
            }
            /// #if BROWSER && !MOBILE
            if (protyle.breadcrumb) {
                const indentElement = protyle.breadcrumb.element.parentElement.querySelector('[data-type="indent"]');
                if (indentElement && getSelection().rangeCount > 0) {
                    setTimeout(() => {
                        const newRange = getSelection().getRangeAt(0);
                        const blockElement = hasClosestBlock(newRange.startContainer);
                        if (!blockElement) {
                            return;
                        }
                        const outdentElement = protyle.breadcrumb.element.parentElement.querySelector('[data-type="outdent"]');
                        if (blockElement.parentElement.classList.contains("li")) {
                            indentElement.removeAttribute("disabled");
                            outdentElement.removeAttribute("disabled");
                        } else {
                            indentElement.setAttribute("disabled", "true");
                            outdentElement.setAttribute("disabled", "true");
                        }
                    }, 520);
                }
            }
            /// #endif
        });

        let preventGetTopHTML = false;
        this.element.addEventListener("mousewheel", (event: WheelEvent) => {
            hideTooltip();
            // 
            if (!preventGetTopHTML && !protyle.scroll.element.classList.contains("fn__none")) {
                if (event.deltaY < 0 && protyle.wysiwyg.element.firstElementChild.getAttribute("data-eof") !== "1" &&
                    (protyle.contentElement.clientHeight === protyle.contentElement.scrollHeight || protyle.contentElement.scrollTop === 0)) {
                    const getDocParam: IObject = {
                        id: protyle.wysiwyg.element.firstElementChild.getAttribute("data-node-id"),
                        mode: 1,
                        size: window.scribli.config.editor.dynamicLoadBlocks,
                    };
                    if (isEncryptedBox(protyle.notebookId)) {
                        getDocParam.notebook = protyle.notebookId;
                    }
                    fetchPost("/api/filetree/getDoc", getDocParam, getResponse => {
                        preventGetTopHTML = false;
                        onGet({
                            data: getResponse,
                            protyle,
                            action: [Constants.CB_GET_BEFORE, Constants.CB_GET_UNCHANGEID],
                        });
                    });
                    preventGetTopHTML = true;
                } else if (event.deltaY > 0 && protyle.wysiwyg.element.lastElementChild.getAttribute("data-eof") !== "2" &&
                    (protyle.contentElement.clientHeight === protyle.contentElement.scrollHeight ||
                        protyle.contentElement.clientHeight + Math.ceil(protyle.contentElement.scrollTop) >= protyle.contentElement.scrollHeight)) {
                    const getDocParam: IObject = {
                        id: protyle.wysiwyg.element.lastElementChild.getAttribute("data-node-id"),
                        mode: 2,
                        size: window.scribli.config.editor.dynamicLoadBlocks,
                    };
                    if (isEncryptedBox(protyle.notebookId)) {
                        getDocParam.notebook = protyle.notebookId;
                    }
                    fetchPost("/api/filetree/getDoc", getDocParam, getResponse => {
                        preventGetTopHTML = false;
                        onGet({
                            data: getResponse,
                            protyle,
                            action: [Constants.CB_GET_APPEND, Constants.CB_GET_UNCHANGEID],
                        });
                    });
                    preventGetTopHTML = true;
                }
            }
            if (event.deltaX === 0) {
                return;
            }
            // 
            const tableElement = hasClosestByClassName(event.target as HTMLElement, "table");
            if (tableElement) {
                const tableSelectElement = tableElement.querySelector(".table__select") as HTMLElement;
                if (tableSelectElement?.style.width) {
                    tableSelectElement.removeAttribute("style");
                    window.scribli.menus.menu.remove();
                }
            }
        }, {passive: true});

        this.element.addEventListener("paste", (event: ClipboardEvent & { target: HTMLElement }) => {
            // 
            if (hasClosestByAttribute(event.target, "data-type", "av-search")) {
                return;
            }
            if (protyle.disabled) {
                event.stopPropagation();
                event.preventDefault();
                return;
            }
            window.scribli.ctrlIsPressed = false; // 
            // 
            if (event.target.tagName === "PROTYLE-HTML" || event.target.localName === "input") {
                event.stopPropagation();
                return;
            }
            // Chromium can deliver paste to the editing host rather than the paragraph.
            const target = event.target === this.element ? getSelection().anchorNode : event.target;
            if (!this.element.contains(target) || !hasClosestByAttribute(target, "contenteditable", "true")) {
                event.stopPropagation();
                event.preventDefault();
                return;
            }
            const blockElement = hasClosestBlock(target);
            if (blockElement && !getContenteditableElement(blockElement)) {
                event.stopPropagation();
                event.preventDefault();
                return;
            }
            if (!blockElement) {
                return;
            }
            beforePaste(protyle, blockElement);
            paste(protyle, event);
        });

        let isComposition = false; // for iPhone
        let compositionRange: { cell: HTMLElement; offset: number };
        this.element.addEventListener("compositionstart", (event) => {
            isComposition = true;
            const range = getEditorRange(protyle.wysiwyg.element);
            const nodeElement = hasClosestBlock(range.startContainer);
            if (nodeElement) {
                const startCell = hasClosestByTag(range.startContainer, "TD") || hasClosestByTag(range.startContainer, "TH");
                if (startCell) {
                    compositionRange = {
                        cell: startCell,
                        offset: getSelectionOffset(startCell as HTMLElement, nodeElement, range).start,
                    };
                } else {
                    compositionRange = undefined;
                }
            } else {
                compositionRange = undefined;
            }
            if (!isMac() && nodeElement) {
                setInsertWbrHTML(nodeElement, range, protyle);
            }
            event.stopPropagation();
        });

        this.element.addEventListener("compositionend", (event: InputEvent) => {
            event.stopPropagation();
            isComposition = false;
            const range = getEditorRange(this.element);
            const blockElement = hasClosestBlock(range.startContainer);
            if (!blockElement) {
                return;
            }
            if ("" !== event.data) {
                this.escapeInline(protyle, range, event);
                input(protyle, blockElement, range, true);
            } else {
                const id = blockElement.getAttribute("data-node-id");
                if (protyle.wysiwyg.lastHTMLs[id]) {
                    // 
                    updateTransaction(protyle, blockElement, protyle.wysiwyg.lastHTMLs[id]);
                }
                // 
                if (compositionRange) {
                    const selection = getSelection();
                    if (selection.rangeCount > 0) {
                        const afterRange = selection.getRangeAt(0);
                        const currentCell = hasClosestByTag(afterRange.startContainer, "TD") || hasClosestByTag(afterRange.startContainer, "TH");
                        if (!currentCell || currentCell !== compositionRange.cell) {
                            focusByOffset(compositionRange.cell, compositionRange.offset, compositionRange.offset);
                        }
                    } else {
                        focusByOffset(compositionRange.cell, compositionRange.offset, compositionRange.offset);
                    }
                }
                compositionRange = undefined;
            }
        });

        this.element.addEventListener("input", (event: InputEvent) => {
            if (this.preventInput) {
                event.stopPropagation();
                return;
            }
            const target = event.target as HTMLElement;
            if (target.tagName === "VIDEO" || target.tagName === "AUDIO" || event.inputType === "historyRedo") {
                return;
            }
            if (event.inputType === "historyUndo") {
                /// #if !BROWSER
                ipcRenderer.send(Constants.SCRIBLI_CMD, "redo");
                /// #endif
                window.scribli.menus.menu.remove();
                return;
            }
            const range = getEditorRange(this.element);
            const blockElement = hasClosestBlock(range.startContainer);
            if (!blockElement) {
                return;
            }
            if ([":", "(", "【", "（", "[", "{", "「", "『", "#", "/", "、"].includes(event.data)) {
                protyle.hint.enableExtend = true;
            }
            if (event.isComposing || isComposition ||
                event.inputType === "deleteByDrag" || event.inputType === "insertFromDrop"
            ) {
                return;
            }
            this.escapeInline(protyle, range, event);

            if ((/^\d{1}$/.test(event.data) || event.data === "‘" || event.data === "“" ||
                event.data === "”" ||
                event.data === "「")) {
                this.scheduleInput(() => {
                    input(protyle, blockElement, range, true);
                });
            } else {
                if (isMac() && event.data === "【】") {
                    this.scheduleInput(() => {
                        input(protyle, blockElement, range, true, event);
                    }, Constants.TIMEOUT_INPUT, false);
                } else {
                    this.scheduleInput(() => {
                        input(protyle, blockElement, range, true, event);
                    });
                }
            }
            event.stopPropagation();
        });

        this.element.addEventListener("keyup", (event) => {
            if (event.target instanceof HTMLMediaElement) return;
            if ((event.target as HTMLElement).matches('.code-block > .protyle-action > [role=button], [data-type="NodeMathBlock"], .render-node > .protyle-icons > [role="button"]')) return;
            const range = getEditorRange(this.element).cloneRange();
            const nodeElement = hasClosestBlock(range.startContainer);

            if (event.key !== "PageUp" && event.key !== "PageDown" && event.key !== "Home" && event.key !== "End" &&
                event.key.indexOf("Arrow") === -1 && event.key !== "Escape" && event.key !== "Shift" &&
                event.key !== "Meta" && event.key !== "Alt" && event.key !== "Control" && event.key !== "CapsLock" &&
                !event.ctrlKey && !event.shiftKey && !event.metaKey && !event.altKey &&
                !/^F\d{1,2}$/.test(event.key)) {
                if (!isMac() && nodeElement &&
                    !isComposition &&
                    (typeof protyle.wysiwyg.lastHTMLs[nodeElement.getAttribute("data-node-id")] === "undefined" || range.toString() !== "" || !this.preventKeyup)) {
                    setInsertWbrHTML(nodeElement, range, protyle);
                }
                this.preventKeyup = false;
                return;
            }

            if (this.preventKeyup) {
                this.preventKeyup = false;
                return;
            }

            if ((event.shiftKey || isOnlyMeta(event)) && !event.isComposing && range.toString() !== "") {
                protyle.toolbar.render(protyle, range, event);
                countSelectWord(range);
            }

            if (event.eventPhase !== 3 && !event.shiftKey && (event.key.indexOf("Arrow") > -1 || event.key === "Home" || event.key === "End" || event.key === "PageUp" || event.key === "PageDown") && !event.isComposing) {
                if (nodeElement && protyle.hint.element.classList.contains("fn__none") &&
                    window.scribli.menus.menu.element.classList.contains("fn__none")) {
                    clearSelect(["img", "av"], protyle.wysiwyg.element);
                    this.setEmptyOutline(protyle, nodeElement);
                    if (range.toString() === "" && !nodeElement.classList.contains("protyle-wysiwyg--select")) {
                        countSelectWord(range, protyle.block.rootID);
                    }
                    if (protyle.breadcrumb) {
                        const indentElement = protyle.breadcrumb.element.parentElement.querySelector('[data-type="indent"]');
                        if (indentElement) {
                            const outdentElement = protyle.breadcrumb.element.parentElement.querySelector('[data-type="outdent"]');
                            if (nodeElement.parentElement.classList.contains("li")) {
                                indentElement.removeAttribute("disabled");
                                outdentElement.removeAttribute("disabled");
                            } else {
                                indentElement.setAttribute("disabled", "true");
                                outdentElement.setAttribute("disabled", "true");
                            }
                        }
                    }
                }
                event.stopPropagation();
            }

            if ((event.key === "ArrowLeft" || event.key === "ArrowRight") &&
                nodeElement && !nodeElement.classList.contains("protyle-wysiwyg--select")) {
                const selectElements = Array.from(protyle.wysiwyg.element.querySelectorAll(".protyle-wysiwyg--select"));
                let containRange = false;
                selectElements.find(item => {
                    if (item.contains(range.startContainer)) {
                        containRange = true;
                        return true;
                    }
                });
                if (!containRange && selectElements.length > 0) {
                    selectElements.forEach(item => {
                        item.classList.remove("protyle-wysiwyg--select");
                    });
                    nodeElement.classList.add("protyle-wysiwyg--select");
                }
            }
        });

        this.element.addEventListener("dblclick", (event: MouseEvent) => {
            if (protyle.toolbar.isMultiSelectMode()) {
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            const target = event.target as HTMLElement;
            if (target.classList.contains("sb__resize")) {
                resetColumnWidths(protyle, target);
                event.stopPropagation();
                event.preventDefault();
                return;
            }
            if (target.tagName === "IMG" && !target.classList.contains("emoji")) {
                previewDocImage((event.target as HTMLElement).getAttribute("src"), protyle.block.rootID);
                return;
            }
            // 
            const diagramElement = getDiagramBlock(hasClosestBlock(target) as HTMLElement);
            if (diagramElement) {
                previewDiagram(diagramElement);
                event.stopPropagation();
                event.preventDefault();
            }
        });
        this.element.addEventListener("click", (event: MouseEvent & { target: HTMLElement }) => {
            if (protyle.toolbar.isMultiSelectMode()) {
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            if (this.preventClick) {
                this.preventClick = false;
                return;
            }
            protyle.app.plugins.forEach(item => {
                item.eventBus.emit("click-editorcontent", {
                    protyle,
                    event
                });
            });
            const ctrlIsPressed = isOnlyMeta(event);
            const backlinkBreadcrumbItemElement = hasClosestByClassName(event.target, "protyle-breadcrumb__item");
            if (backlinkBreadcrumbItemElement) {
                const breadcrumbId = backlinkBreadcrumbItemElement.getAttribute("data-id");
                if (breadcrumbId) {
                    if (ctrlIsPressed && !event.shiftKey && !event.altKey) {
                        checkFold(breadcrumbId, (zoomIn) => {
                            openFileById({
                                app: protyle.app,
                                id: breadcrumbId,
                                action: zoomIn ? [Constants.CB_GET_FOCUS, Constants.CB_GET_ALL] : [Constants.CB_GET_FOCUS, Constants.CB_GET_CONTEXT],
                                zoomIn
                            });
                        });
                    } else {
                        loadBreadcrumb(protyle, backlinkBreadcrumbItemElement);
                    }
                } else {
                    getBacklinkHeadingMore(backlinkBreadcrumbItemElement);
                }
                event.stopPropagation();
                return;
            }

            this.setEmptyOutline(protyle, event.target);
            const tableElement = hasClosestByClassName(event.target, "table");
            this.element.querySelectorAll(".table").forEach(item => {
                if (item.tagName !== "DIV") {
                    return;
                }
                if (!tableElement || item !== tableElement) {
                    item.querySelector(".table__select").removeAttribute("style");
                }
                if (tableElement && tableElement === item && item.querySelector(".table__select").getAttribute("style")) {
                    event.stopPropagation();
                }
            });
            if (tableElement) {
                if (hasClosestByTag(event.target, "CAPTION")) {
                    updateTableTitle(protyle, tableElement);
                    return;
                }
            }
            const range = getEditorRange(this.element);
            if (protyle.options.render.breadcrumb) {
                protyle.breadcrumb.render(protyle, false, hasClosestBlock(range.startContainer));
            }
            // 
            if (range.startContainer.nodeType !== 3 &&
                (range.startContainer as Element).classList.contains("protyle-action") &&
                range.startContainer.parentElement.classList.contains("code-block")) {
                setFirstNodeRange(range.startContainer.parentElement.querySelector(".hljs").lastElementChild, range);
            }
            const aElement = hasClosestByAttribute(event.target, "data-type", "a") ||
                hasClosestByClassName(event.target, "av__celltext--url");
            let aLink = aElement ? (aElement.getAttribute("data-href") || "") : "";
            if (aElement && !aLink && aElement.classList.contains("av__celltext--url")) {
                aLink = aElement.textContent.trim();
                if (aElement.dataset.type === "phone") {
                    aLink = "tel:" + aLink;
                } else if (aElement.dataset.type === "email") {
                    aLink = "mailto:" + aLink;
                } else if (aElement.classList.contains("b3-chip")) {
                    aLink = aElement.dataset.url;
                }
            }

            const blockRefElement = hasClosestByAttribute(event.target, "data-type", "block-ref");
            const scribliURIInfo = parseScribliUriInfo(aLink);
            if (scribliURIInfo?.avItemID && (range.toString() === "" || event.shiftKey)) {
                event.stopPropagation();
                event.preventDefault();
                hideElements(["dialog", "toolbar"], protyle);
                processScribliUri(protyle.app, aLink);
                return;
            }
            if (blockRefElement || scribliURIInfo) {
                event.stopPropagation();
                event.preventDefault();
                hideElements(["dialog", "toolbar"], protyle);
                if (range.toString() === "" || event.shiftKey) {
                    let refBlockId: string;
                    if (blockRefElement) {
                        refBlockId = blockRefElement.getAttribute("data-id");
                    } else if (scribliURIInfo) {
                        refBlockId = scribliURIInfo.id;
                    }
                    checkReferenceFold(refBlockId, (zoomIn, action, isRoot) => {
                        if (!isRoot) {
                            action.push(Constants.CB_GET_HL);
                        }
                        if (event.shiftKey) {
                            openFileById({
                                app: protyle.app,
                                id: refBlockId,
                                position: "bottom",
                                action,
                                zoomIn,
                                scrollPosition: "start"
                            });
                            window.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape"}));
                        } else if (event.altKey) {
                            openFileById({
                                app: protyle.app,
                                id: refBlockId,
                                position: "right",
                                action,
                                zoomIn,
                                scrollPosition: "start"
                            });
                        } else if (ctrlIsPressed) {
                            openFileById({
                                app: protyle.app,
                                id: refBlockId,
                                keepCursor: true,
                                action: zoomIn ? [Constants.CB_GET_HL, Constants.CB_GET_ALL] : [Constants.CB_GET_HL, Constants.CB_GET_CONTEXT, Constants.CB_GET_ROOTSCROLL],
                                zoomIn,
                                scrollPosition: "start"
                            });
                        } else {
                            openFileById({
                                app: protyle.app,
                                id: refBlockId,
                                action,
                                zoomIn,
                                scrollPosition: "start"
                            });
                        }
                    });
                    if (protyle.model) {
                        let blockElement: HTMLElement | false;
                        if (blockRefElement) {
                            blockElement = hasClosestBlock(blockRefElement);
                        } else if (aElement) {
                            blockElement = hasClosestBlock(aElement);
                        }
                        if (blockElement) {
                            pushBack(protyle, getEditorRange(this.element), blockElement);
                        }
                    }
                    return;
                }
            }
            const fileElement = hasClosestByAttribute(event.target, "data-type", "file-annotation-ref");
            if (fileElement && range.toString() === "") {
                event.stopPropagation();
                event.preventDefault();
                openLink(protyle.app, fileElement.getAttribute("data-id"), event, ctrlIsPressed);
                return;
            }

            if (aElement &&
                // 
                (event.shiftKey || range.toString() === "") &&
                aLink) {
                event.stopPropagation();
                event.preventDefault();
                openLink(protyle.app, aLink, event, ctrlIsPressed);
                return;
            }

            if (aElement && aElement.classList.contains("av__celltext--url") && !aLink) {
                let index = 0;
                Array.from(aElement.parentElement.children).find((item, i) => {
                    if (item === aElement) {
                        index = i;
                        return true;
                    }
                });
                editAssetItem({
                    protyle,
                    cellElements: [aElement.parentElement],
                    blockElement: hasClosestBlock(aElement) as HTMLElement,
                    content: aElement.getAttribute("data-url"),
                    type: "file",
                    name: aElement.getAttribute("data-name"),
                    index,
                    rect: aElement.getBoundingClientRect()
                });
                return;
            }

            const tagElement = hasClosestByAttribute(event.target, "data-type", "tag");
            if (tagElement && !event.altKey && !event.shiftKey && range.toString() === "") {
                openGlobalSearch(protyle.app, `#${tagElement.textContent}#`, !ctrlIsPressed, {method: 0});
                hideElements(["dialog"]);
                return;
            }

            if (window.scribli.isPublish) {
                const passwordButtonElement = hasClosestByClassName(event.target, "protyle-password__button");
                if (passwordButtonElement) {
                    fetchPost("/api/filetree/authFilePublishAccess", {
                        id: passwordButtonElement.parentElement.parentElement.getAttribute("data-node-id"),
                        password: passwordButtonElement.parentElement.querySelector("input").value
                    }, (response) => {
                        if (response.msg) {
                            showMessage(response.msg);
                        } else {
                            reloadProtyle(protyle, true);
                            getAllModels().outline.forEach(item => {
                                if (item.blockId === protyle.block.rootID) {
                                    const outlineParam: IObject = {
                                        id: item.blockId,
                                        preview: item.isPreview
                                    };
                                    if (isEncryptedBox(protyle.notebookId)) {
                                        outlineParam.notebook = protyle.notebookId;
                                    }
                                    fetchPost("/api/outline/getDocOutline", outlineParam, response => {
                                        item.update(response);
                                    });
                                }
                            });
                        }
                    });
                    event.stopPropagation();
                    return;
                }
            }

            const embedItemElement = hasClosestByClassName(event.target, "protyle-wysiwyg__embed");
            if (embedItemElement) {
                if (event.shiftKey || event.altKey || ctrlIsPressed) {
                    const embedId = embedItemElement.getAttribute("data-id");
                    checkFold(embedId, (zoomIn, action) => {
                        if (event.shiftKey) {
                            openFileById({
                                app: protyle.app,
                                id: embedId,
                                position: "bottom",
                                action,
                                zoomIn
                            });
                        } else if (event.altKey) {
                            openFileById({
                                app: protyle.app,
                                id: embedId,
                                position: "right",
                                action,
                                zoomIn
                            });
                        } else if (ctrlIsPressed) {
                            openFileById({
                                app: protyle.app,
                                id: embedId,
                                action: zoomIn ? [Constants.CB_GET_HL, Constants.CB_GET_ALL] : [Constants.CB_GET_HL, Constants.CB_GET_CONTEXT],
                                zoomIn,
                                keepCursor: true,
                            });
                        }
                    });
                    // 
                    if (!ctrlIsPressed) {
                        event.stopPropagation();
                        return;
                    }
                }
            }

            if (commonClick(event, protyle)) {
                return;
            }

            if (hasTopClosestByClassName(event.target, "protyle-action__copy")) {
                return;
            }

            const editElement = hasClosestByClassName(event.target, "protyle-action__edit");
            if (editElement && !protyle.disabled) {
                protyle.toolbar.showRender(protyle, editElement.parentElement.parentElement);
                event.stopPropagation();
                event.preventDefault();
                return;
            }

            const openFloatElement = hasClosestByAttribute(event.target, "data-action", "openFloat");
            if (openFloatElement) {
                const id = openFloatElement.getAttribute("data-id");
                if (!id) return;
                cancelPendingPopoverHide();
                window.scribli.blockPanels.push(new BlockPanel({
                    app: protyle.app,
                    isBacklink: false,
                    targetElement: openFloatElement,
                    refDefs: [{refID: id}]
                }));
                event.stopPropagation();
                event.preventDefault();
                return;
            }

            const menuElement = hasClosestByClassName(event.target, "protyle-action__menu");
            if (menuElement) {
                protyle.gutter.renderMenu(protyle, menuElement.parentElement.parentElement);
                const rect = menuElement.getBoundingClientRect();
                window.scribli.menus.menu.popup({
                    x: rect.left,
                    y: rect.top,
                    isLeft: true
                });
                event.stopPropagation();
                event.preventDefault();
                return;
            }

            const reloadElement = hasClosestByClassName(event.target, "protyle-action__reload");
            if (reloadElement) {
                const embedReloadElement = isInEmbedBlock(reloadElement);
                if (embedReloadElement) {
                    embedReloadElement.removeAttribute("data-render");
                    blockRender(protyle, embedReloadElement);
                } else {
                    const blockElement = hasClosestBlock(reloadElement);
                    if (blockElement && blockElement.getAttribute("data-subtype") === "echarts") {
                        blockElement.removeAttribute("data-render");
                        chartRender(blockElement);
                    }
                }
                event.stopPropagation();
                event.preventDefault();
                return;
            }

            const languageElement = hasClosestByClassName(event.target, "protyle-action__language");
            if (languageElement && !protyle.disabled && !ctrlIsPressed) {
                protyle.toolbar.showCodeLanguage(protyle, [languageElement]);
                event.stopPropagation();
                event.preventDefault();
                return;
            }

            const mathElement = hasClosestByAttribute(event.target, "data-subtype", "math");
            if (!event.shiftKey && !ctrlIsPressed && mathElement && !protyle.disabled) {
                protyle.toolbar.showRender(protyle, mathElement);
                event.stopPropagation();
                return;
            }

            const actionElement = hasClosestByClassName(event.target, "protyle-action");
            if (actionElement) {
                const type = actionElement.parentElement.parentElement.getAttribute("data-type");
                if (type === "img" && !protyle.disabled) {
                    imgMenu(protyle, range, actionElement.parentElement.parentElement, {
                        clientX: event.clientX + 4,
                        clientY: event.clientY
                    });
                    event.stopPropagation();
                    return;
                } else if (actionElement.parentElement.classList.contains("li")) {
                    const actionId = actionElement.parentElement.getAttribute("data-node-id");
                    if (event.altKey && !protyle.disabled) {
                        if (actionElement.parentElement.parentElement.classList.contains("protyle-wysiwyg")) {
                            setFold(protyle, actionElement.parentElement);
                        } else {
                            let hasFold = true;
                            const oldHTML = actionElement.parentElement.parentElement.outerHTML;
                            Array.from(actionElement.parentElement.parentElement.children).find((listItemElement) => {
                                if (listItemElement.classList.contains("li")) {
                                    if (listItemElement.getAttribute("fold") !== "1" && listItemElement.childElementCount > 3) {
                                        hasFold = false;
                                        return true;
                                    }
                                }
                            });
                            Array.from(actionElement.parentElement.parentElement.children).find((listItemElement) => {
                                if (listItemElement.classList.contains("li")) {
                                    if (hasFold) {
                                        listItemElement.removeAttribute("fold");
                                    } else if (listItemElement.childElementCount > 3) {
                                        listItemElement.setAttribute("fold", "1");
                                    }
                                }
                            });
                            updateTransaction(protyle, actionElement.parentElement.parentElement, oldHTML);
                        }
                        hideElements(["gutter"], protyle);
                    } else if (event.shiftKey && !protyle.disabled) {
                        openAttr(actionElement.parentElement, "bookmark", protyle);
                    } else if (ctrlIsPressed) {
                        zoomOut({protyle, id: actionId});
                    } else {
                        if (actionElement.classList.contains("protyle-action--task")) {
                            if (!protyle.disabled) {
                                toggleTaskListItem(protyle, actionElement.parentElement);
                            }
                        } else if (window.scribli.config.editor.listItemDotNumberClickFocus) {
                            if (protyle.block.showAll && protyle.block.id === actionId) {
                                enterBack(protyle, actionId);
                            } else {
                                zoomOut({protyle, id: actionId});
                            }
                        }
                    }
                    event.stopPropagation();
                    return;
                }
            }

            const selectElement = hasClosestByClassName(event.target, "hr") ||
                hasClosestByClassName(event.target, "iframe");
            if (!event.shiftKey && !ctrlIsPressed && selectElement) {
                selectElement.classList.add("protyle-wysiwyg--select");
                globalClickHideMenu(event.target);
                event.stopPropagation();
                return;
            }

            const imgElement = hasTopClosestByClassName(event.target, "img");
            if (!event.shiftKey && !ctrlIsPressed && imgElement) {
                imgElement.classList.add("img--select");
                const nextSibling = hasNextSibling(imgElement);
                if (nextSibling) {
                    if (nextSibling.textContent.startsWith(Constants.ZWSP)) {
                        range.setStart(nextSibling, 1);
                    } else {
                        range.setStart(nextSibling, 0);
                    }
                    range.collapse(true);
                    focusByRange(range);
                    if (protyle.options.render.breadcrumb) {
                        protyle.breadcrumb.render(protyle);
                    }
                }
                return;
            }

            const calloutTitleElement = hasTopClosestByClassName(event.target, "callout-title");
            if (!protyle.disabled && !event.shiftKey && !ctrlIsPressed && calloutTitleElement) {
                updateCalloutType([hasClosestBlock(calloutTitleElement) as HTMLElement], protyle);
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            const calloutIconElement = hasTopClosestByClassName(event.target, "callout-icon");
            if (!protyle.disabled && !event.shiftKey && !ctrlIsPressed && calloutIconElement) {
                const nodeElement = hasClosestBlock(calloutIconElement);
                if (nodeElement) {
                    const emojiRect = calloutIconElement.getBoundingClientRect();
                    openEmojiPanel("", "av", {
                        x: emojiRect.left,
                        y: emojiRect.bottom,
                        h: emojiRect.height,
                        w: emojiRect.width
                    }, (unicode) => {
                        const oldHTML = nodeElement.outerHTML;
                        let emojiHTML;
                        if (unicode.startsWith("api/icon/getDynamicIcon")) {
                            emojiHTML = `<img class="callout-img" src="${unicode}"/>`;
                        } else if (unicode.indexOf(".") > -1) {
                            emojiHTML = `<img class="callout-img" src="/emojis/${unicode}">`;
                        } else {
                            emojiHTML = unicode2Emoji(unicode);
                        }
                        if (unicode === "") {
                            const subType = nodeElement.getAttribute("data-subtype");
                            if (subType === "NOTE") {
                                emojiHTML = "✏️";
                            } else if (subType === "TIP") {
                                emojiHTML = "💡";
                            } else if (subType === "IMPORTANT") {
                                emojiHTML = "❗";
                            } else if (subType === "WARNING") {
                                emojiHTML = "⚠️";
                            } else if (subType === "CAUTION") {
                                emojiHTML = "🚨";
                            }
                        }
                        calloutIconElement.innerHTML = emojiHTML;
                        updateTransaction(protyle, nodeElement, oldHTML);
                        focusBlock(nodeElement);
                    }, calloutIconElement.querySelector("img"));
                }
                event.preventDefault();
                event.stopPropagation();
                return;
            }

            const emojiElement = hasTopClosestByClassName(event.target, "emoji");
            if (!protyle.disabled && !event.shiftKey && !ctrlIsPressed && emojiElement) {
                const nodeElement = hasClosestBlock(emojiElement);
                if (nodeElement) {
                    const emojiRect = emojiElement.getBoundingClientRect();
                    openEmojiPanel("", "av", {
                        x: emojiRect.left,
                        y: emojiRect.bottom,
                        h: emojiRect.height,
                        w: emojiRect.width
                    }, (unicode) => {
                        emojiElement.insertAdjacentHTML("afterend", "<wbr>");
                        const oldHTML = nodeElement.outerHTML;
                        let emojiHTML;
                        if (unicode.startsWith("api/icon/getDynamicIcon")) {
                            emojiHTML = `<img class="emoji" src="${unicode}"/>`;
                        } else if (unicode.indexOf(".") > -1) {
                            const emojiList = unicode.split(".");
                            emojiHTML = `<img alt="${emojiList[0]}" class="emoji" src="/emojis/${unicode}" title="${emojiList[0]}">`;
                        } else {
                            emojiHTML = unicode2Emoji(unicode);
                        }
                        emojiElement.outerHTML = emojiHTML;
                        hideElements(["dialog"]);
                        updateTransaction(protyle, nodeElement, oldHTML);
                        focusByWbr(nodeElement, range);
                    }, emojiElement);
                }
                return;
            }

            if (avClick(protyle, event)) {
                return;
            }

            setTimeout(() => {
                // A shortcut can open an inline editor before this click is processed.
                const panel = document.activeElement?.closest(".protyle-util:not(.fn__none), .b3-dialog--open");
                if (!this.element.isConnected || (panel && !panel.contains(this.element))) return;
                let newRange = getEditorRange(this.element);
                if (event.target.classList.contains("protyle-wysiwyg") || event.target.parentElement.classList.contains("table")) {
                    const rect = this.element.getBoundingClientRect();
                    let rangeElement = document.elementFromPoint(rect.left + rect.width / 2, event.clientY);
                    if (rangeElement === this.element) {
                        rangeElement = document.elementFromPoint(rect.left + rect.width / 2, event.clientY + 8);
                    }
                    let blockElement = hasClosestBlock(rangeElement);
                    if (blockElement && blockElement.classList.contains("table")) {
                        const embedElement = isInEmbedBlock(blockElement);
                        if (embedElement) {
                            blockElement = embedElement;
                        }
                        newRange = focusBlock(blockElement, undefined, event.clientX < rect.left + parseInt(this.element.style.paddingLeft)) || newRange;
                        if (protyle.options.render.breadcrumb) {
                            protyle.breadcrumb.render(protyle, false, blockElement);
                        }
                    }
                }
                // 
                const attrElement = hasClosestByClassName(newRange.endContainer, "protyle-attr");
                if (attrElement) {
                    newRange = setLastNodeRange(attrElement.previousElementSibling, newRange, false);
                }
                // 
                const inlineMathElement = hasClosestByAttribute(newRange.startContainer, "data-type", "inline-math");
                if (inlineMathElement) {
                    newRange.setEndAfter(inlineMathElement);
                    newRange.collapse(false);
                    focusByRange(newRange);
                }
                if (newRange.toString().replace(Constants.ZWSP, "") !== "") {
                    protyle.toolbar.render(protyle, newRange);
                } else {
                    // 
                    protyle.toolbar.range = newRange;
                }
                if (!protyle.wysiwyg.element.querySelector(".protyle-wysiwyg--select")) {
                    countSelectWord(newRange, protyle.block.rootID);
                }
                if (getSelection().rangeCount === 0) {
                    // 
                    // 
                    // 
                    focusByRange(newRange);
                }
                pushBack(protyle, newRange);
            }, isMobile() ? 520 : 0);

            protyle.hint.enableExtend = false;

            if (this.element.querySelector(".protyle-wysiwyg--select") && range.toString() !== "") {
                range.collapse(false);
                focusByRange(range);
            }
        });
    }
}
