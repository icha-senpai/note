import {Divider} from "./Divider";
import {Font, hasSameTextStyle, setFontStyle} from "./Font";
import {ToolbarItem} from "./ToolbarItem";
import {
    fixTableRange,
    focusBlock,
    focusByRange,
    focusByWbr,
    getEditorRange,
    getSelectionPosition,
    selectAll,
    setFirstNodeRange,
    setLastNodeRange
} from "../util/selection";
import {hasClosestBlock, hasClosestByClassName, hasClosestByTag} from "../util/hasClosest";
import {Link} from "./Link";
import {setPosition} from "../../util/setPosition";
import {transaction, updateTransaction} from "../wysiwyg/transaction";
import {Constants} from "../../constants";
import {
    copyPlainText,
    readClipboard,
    saveExportFile,
    setStorageVal
} from "../util/compatibility";
import {upDownHint} from "../../util/upDownHint";
import {highlightRender} from "../render/highlightRender";
import {getContenteditableElement, hasNextSibling, hasPreviousSibling} from "../wysiwyg/getBlock";
import {processRender} from "../util/processCode";
import {BlockRef} from "./BlockRef";
import {hintRenderTemplate, hintRenderWidget} from "../hint/extend";
import {blockRender} from "../render/blockRender";
/// #if !BROWSER
import {openBy} from "../../editor/util";
/// #endif
import {fetchPost, fetchSyncPost} from "../../util/fetch";
import {isArrayEqual, isMobile} from "../../util/functions";
import * as dayjs from "dayjs";
import {insertEmptyBlock} from "../../block/util";
import {matchHotKey} from "../util/hotKey";
import {hideElements} from "../ui/hideElements";
import {electronUndo} from "../undo";
import {previewTemplate, toolbarKeyToMenu} from "./util";
import {hideMessage, showMessage} from "../../dialog/message";
import {InlineMath} from "./InlineMath";
import {InlineMemo} from "./InlineMemo";
import {mathRender} from "../render/mathRender";
import {linkMenu} from "../../menus/protyle";
import {addScript} from "../util/addScript";
import {confirmDialog} from "../../dialog/confirmDialog";
import {paste, pasteAsPlainText, pasteEscaped} from "../util/paste";
import {escapeAttr, escapeHtml} from "../../util/escape";
import {resizeSide} from "../../history/resizeSide";

const filterPluginToolbar = (toolbar: Array<string | IMenuItem>, lite: boolean) => {
    if (!lite) {
        return toolbar;
    }
    const filtered = toolbar.filter(item => typeof item === "string" ||
        Constants.INLINE_TYPE.concat("|").includes(item.name) || item.showInLite);
    return filtered.filter((item, index) => {
        const name = typeof item === "string" ? item : item.name;
        if (name !== "|") {
            return true;
        }
        const previous = filtered[index - 1];
        const next = filtered[index + 1];
        return previous && next && (typeof previous === "string" ? previous : previous.name) !== "|";
    });
};

export class Toolbar {
    public element: HTMLElement;
    public subElement: HTMLElement;
    public subElementCloseCB: () => void;
    public subElementResizeCB: () => void;
    public range: Range;
    public toolbarHeight: number;
    private readonly LINE_HEIGHT = 32;

    constructor(protyle: IProtyle) {
        const options = protyle.options;
        const element = document.createElement("div");
        element.className = "protyle-toolbar fn__none";
        this.element = element;
        this.subElement = document.createElement("div");
        this.subElement.className = "protyle-util fn__none";
        this.toolbarHeight = 29;
        const inlineToolbarElement = document.querySelector('#keyboardToolbar .keyboard__action[data-type="inline-memo"]')?.parentElement;
        protyle.app.plugins.forEach(item => {
            const pluginToolbar = filterPluginToolbar(item.updateProtyleToolbar(options.toolbar), protyle.lite);
            pluginToolbar.forEach(toolbarItem => {
                if (typeof toolbarItem === "string" || Constants.INLINE_TYPE.concat("|").includes(toolbarItem.name)) {
                    return;
                }
                if (typeof toolbarItem.hotkey !== "string") {
                    toolbarItem.hotkey = "";
                }
                if (window.scribli.config.keymap.plugin && window.scribli.config.keymap.plugin[item.name] && window.scribli.config.keymap.plugin[item.name][toolbarItem.name]) {
                    toolbarItem.hotkey = window.scribli.config.keymap.plugin[item.name][toolbarItem.name].custom;
                }
            });
            options.toolbar = toolbarKeyToMenu(pluginToolbar);
        });
        options.toolbar.forEach((menuItem: IMenuItem) => {
            const itemElement = this.genItem(protyle, menuItem);
            this.element.appendChild(itemElement);
        });
    }

    public update(protyle: IProtyle) {
        this.element.innerHTML = "";
        protyle.options.toolbar = toolbarKeyToMenu(isMobile() ? [
            "block-ref",
            "a",
            "|",
            "text",
            "strong",
            "em",
            "u",
            "clear",
            "|",
            "code",
            "tag",
            "inline-math",
            "inline-memo",
        ] : [
            "block-ref",
            "a",
            "|",
            "text",
            "strong",
            "em",
            "u",
            "s",
            "mark",
            "sup",
            "sub",
            "clear",
            "|",
            "code",
            "kbd",
            "tag",
            "inline-math",
            "inline-memo",
        ]);
        protyle.app.plugins.forEach(item => {
            const pluginToolbar = filterPluginToolbar(item.updateProtyleToolbar(protyle.options.toolbar), protyle.lite);
            pluginToolbar.forEach(toolbarItem => {
                if (typeof toolbarItem === "string" || Constants.INLINE_TYPE.concat("|").includes(toolbarItem.name)) {
                    return;
                }
                if (typeof toolbarItem.hotkey !== "string") {
                    toolbarItem.hotkey = "";
                }
                if (window.scribli.config.keymap.plugin && window.scribli.config.keymap.plugin[item.name] && window.scribli.config.keymap.plugin[item.name][toolbarItem.name]) {
                    toolbarItem.hotkey = window.scribli.config.keymap.plugin[item.name][toolbarItem.name].custom;
                }
            });
            protyle.options.toolbar = toolbarKeyToMenu(pluginToolbar);
        });
        protyle.options.toolbar.forEach((menuItem: IMenuItem) => {
            const itemElement = this.genItem(protyle, menuItem);
            this.element.appendChild(itemElement);
        });
    }

    public render(protyle: IProtyle, range: Range, event?: KeyboardEvent) {
        this.range = range;
        let nodeElement = hasClosestBlock(range.startContainer);
        if (isMobile() || !nodeElement || protyle.disabled || nodeElement.classList.contains("av") ||
            hasClosestByTag(range.startContainer, "CAPTION")) {
            this.element.classList.add("fn__none");
            return;
        }
        // 
        let hasText = false;
        Array.from(range.cloneContents().childNodes).find(item => {
            if (item.textContent.length > 0 && item.textContent !== Constants.ZWSP) {
                if (item.nodeType === 1 && (item as HTMLElement).classList.contains("img")) {
                    // Intentionally empty.
                } else {
                    hasText = true;
                    return true;
                }
            }
        });
        if (!hasText ||
            (range.commonAncestorContainer.nodeType !== 3 && (range.commonAncestorContainer as HTMLElement).classList.contains("img"))) {
            this.element.classList.add("fn__none");
            return;
        }
        const startElement = hasClosestBlock(range.startContainer);
        const endElement = hasClosestBlock(range.endContainer);
        if (startElement && endElement && startElement !== endElement) {
            if (event) {
                if (event.key === "ArrowLeft") {
                    this.range = setLastNodeRange(getContenteditableElement(startElement), range, false);
                } else if (event.key === "ArrowRight") {
                    this.range = setFirstNodeRange(getContenteditableElement(endElement), range);
                    this.range.collapse(false);
                } else if (event.key === "ArrowUp") {
                    this.range = setFirstNodeRange(getContenteditableElement(endElement), range);
                    nodeElement = hasClosestBlock(endElement);
                    if (!nodeElement) {
                        return;
                    }
                } else if (event.key === "ArrowDown") {
                    this.range = setLastNodeRange(getContenteditableElement(startElement), range, false);
                }
            } else {
                this.range = setLastNodeRange(getContenteditableElement(nodeElement), range, false);
            }
            focusByRange(this.range);
            if (this.range.toString() === "") {
                this.element.classList.add("fn__none");
                return;
            }
        }
        if (nodeElement.getAttribute("data-type") === "NodeCodeBlock") {
            this.element.classList.add("fn__none");
            return;
        }
        const rangePosition = getSelectionPosition(nodeElement, range, true);
        this.element.classList.remove("fn__none");
        this.toolbarHeight = this.element.clientHeight;
        const y = rangePosition.isBottom ?
            Math.min(rangePosition.top + 4, protyle.element.getBoundingClientRect().bottom - this.toolbarHeight) :
            Math.max(rangePosition.top - this.toolbarHeight - 4, protyle.element.getBoundingClientRect().top + 30);
        this.element.setAttribute("data-inity", y + Constants.ZWSP + protyle.contentElement.scrollTop.toString());
        setPosition(this.element, rangePosition.left - this.element.clientWidth / 4, y);

        this.element.querySelectorAll(".protyle-toolbar__item--current").forEach(item => {
            item.classList.remove("protyle-toolbar__item--current");
        });
        const types = this.getCurrentType();
        types.forEach(item => {
            if (["search-mark", "a", "block-ref", "virtual-block-ref", "text", "file-annotation-ref", "inline-math",
                "inline-memo", "", "backslash"].includes(item)) {
                return;
            }
            const itemElement = this.element.querySelector(`[data-type="${item}"]`);
            if (itemElement) {
                itemElement.classList.add("protyle-toolbar__item--current");
            }
        });
    }

    public getCurrentType(range = this.range) {
        let types: string[] = [];
        let startElement = range.startContainer as HTMLElement;
        if (startElement.nodeType === 3) {
            startElement = startElement.parentElement;
        } else if (startElement.childElementCount > 0 && startElement.childNodes[range.startOffset]?.nodeType !== 3) {
            startElement = startElement.childNodes[range.startOffset] as HTMLElement;
            if (startElement?.tagName === "WBR") {
                startElement = startElement.parentElement;
            }
        }
        if (!startElement || startElement.nodeType === 3) {
            return [];
        }
        if (!["DIV", "TD", "TH", "TR"].includes(startElement.tagName)) {
            types = (startElement.getAttribute("data-type") || "").split(" ");
        }
        let endElement = range.endContainer as HTMLElement;
        if (endElement.nodeType === 3) {
            endElement = endElement.parentElement;
        } else if (endElement.childElementCount > 0 && endElement.childNodes[range.endOffset]?.nodeType !== 3) {
            endElement = endElement.childNodes[range.endOffset] as HTMLElement;
        }
        if (types.length === 0 && (!endElement || endElement.nodeType === 3)) {
            return [];
        }
        if (endElement && !["DIV", "TD", "TH", "TR"].includes(endElement.tagName) && startElement !== endElement) {
            types = types.concat((endElement.getAttribute("data-type") || "").split(" "));
        }
        range.cloneContents().childNodes.forEach((item: HTMLElement) => {
            if (item.nodeType !== 3) {
                types = types.concat((item.getAttribute("data-type") || "").split(" "));
            }
        });
        types = [...new Set(types)];
        types.find((item, index) => {
            if (item === "") {
                types.splice(index, 1);
                return true;
            }
        });
        return types;
    }

    public setInlineMark(protyle: IProtyle, type: string, action: "range" | "toolbar", textObj?: ITextOption) {
        const nodeElement = hasClosestBlock(this.range.startContainer);
        if (!nodeElement || nodeElement.getAttribute("data-type") === "NodeCodeBlock") {
            return;
        }
        const endElement = hasClosestBlock(this.range.endContainer);
        if (!endElement) {
            return;
        }
        if (nodeElement !== endElement) {
            this.range = setLastNodeRange(getContenteditableElement(nodeElement), this.range, false);
        }

        let rangeTypes: string[] = [];
        this.range.cloneContents().childNodes.forEach((item: HTMLElement) => {
            if (item.nodeType !== 3) {
                rangeTypes = rangeTypes.concat((item.getAttribute("data-type") || "").split(" "));
            }
        });
        let rangeStartNextSibling = hasNextSibling(this.range.startContainer);
        while (rangeStartNextSibling && rangeStartNextSibling.nodeType === 1 && (rangeStartNextSibling as HTMLElement).tagName === "BR") {
            rangeStartNextSibling = hasNextSibling(rangeStartNextSibling);
        }
        const isSameNode = this.range.startContainer === this.range.endContainer ||
            (rangeStartNextSibling && rangeStartNextSibling === this.range.endContainer &&
                this.range.startContainer.parentElement === this.range.endContainer.parentElement);
        if (this.range.startContainer.nodeType === 3 && this.range.startContainer.parentElement.tagName === "SPAN" &&
            isSameNode &&
            this.range.startOffset > -1 && this.range.endOffset <= this.range.endContainer.textContent.length) {
            rangeTypes = rangeTypes.concat((this.range.startContainer.parentElement.getAttribute("data-type") || "").split(" "));
        }
        const selectText = this.range.toString();
        let keepZWPS = false;
        // ctrl+b/u/i  
        if (!selectText && this.range.startOffset === 1 && this.range.startContainer.textContent === Constants.ZWSP) {
            let newElement;
            if (this.range.startContainer.nodeType === 1) {
                newElement = this.range.startContainer as HTMLElement;
            } else {
                newElement = this.range.startContainer.parentElement;
            }
            if (newElement.tagName === "SPAN") {
                rangeTypes = rangeTypes.concat((newElement.getAttribute("data-type") || "").split(" "));
                this.range.setStart(newElement.firstChild, 0);
                this.range.setEnd(newElement.lastChild, newElement.lastChild.textContent.length || 0);
                keepZWPS = true;
            }
        }
        if (rangeTypes.length === 1) {
            // 
            // 
            if (["block-ref", "virtual-block-ref", "file-annotation-ref", "a", "inline-memo", "inline-math", "tag"].includes(rangeTypes[0]) && type === "clear") {
                return;
            }
        }
        // 
        if (rangeTypes.includes("text") && type === "text" && textObj && this.range.startContainer.nodeType === 3 && this.range.startContainer === this.range.endContainer) {
            const selectParentElement = this.range.startContainer.parentElement;
            if (selectParentElement && hasSameTextStyle(null, selectParentElement, textObj)) {
                return;
            }
        }
        fixTableRange(this.range);

        let contents;
        let html;
        let needWrapTarget;
        if (this.range.startContainer.nodeType === 3 && this.range.startContainer.parentElement.tagName === "SPAN" &&
            isSameNode) {
            if (this.range.startOffset > -1 && this.range.endOffset <= this.range.endContainer.textContent.length) {
                needWrapTarget = this.range.startContainer.parentElement;
            }
            const startPreviousSibling = hasPreviousSibling(this.range.startContainer);
            const endNextSibling = hasNextSibling(this.range.endContainer);
            if ((
                    this.range.startOffset !== 0 ||
                    // 
                    (this.range.startOffset === 0 && startPreviousSibling &&
                        (startPreviousSibling.nodeType === 3 || (startPreviousSibling as HTMLElement).tagName === "BR") &&
                        this.range.startContainer.previousSibling.parentElement === this.range.startContainer.parentElement)
                ) && (
                    this.range.endOffset !== this.range.endContainer.textContent.length ||
                    // 
                    (
                        this.range.endOffset === this.range.endContainer.textContent.length && endNextSibling &&
                        (endNextSibling.nodeType === 3 || (endNextSibling as HTMLElement).tagName === "BR") &&
                        this.range.endContainer.nextSibling.parentElement === this.range.endContainer.parentElement
                    )
                ) &&
                !(this.range.startOffset === 1 && this.range.startContainer.textContent.startsWith(Constants.ZWSP))) {
                const parentElement = this.range.startContainer.parentElement;
                const afterElement = document.createElement("span");
                const attributes = parentElement.attributes;
                for (let i = 0; i < attributes.length; i++) {
                    afterElement.setAttribute(attributes[i].name, attributes[i].value);
                }
                this.range.insertNode(document.createElement("wbr"));
                html = nodeElement.outerHTML;
                contents = this.range.extractContents();
                this.range.setEnd(parentElement.lastChild, parentElement.lastChild.textContent.length);
                afterElement.append(this.range.extractContents());
                parentElement.after(afterElement);
                this.range.setStartBefore(afterElement);
                this.range.collapse(true);
            }
        }
        let isEndSpan = false;
        // 
        if (this.range.endOffset === this.range.endContainer.textContent.length &&
            !["DIV", "TD", "TH", "TR"].includes(this.range.endContainer.parentElement.tagName) &&
            !hasNextSibling(this.range.endContainer)) {
            this.range.setEndAfter(this.range.endContainer.parentElement);
            isEndSpan = true;
        }
        if (this.range.startOffset === 0 &&
            !["DIV", "TD", "TH", "TR"].includes(this.range.startContainer.parentElement.tagName) &&
            !hasPreviousSibling(this.range.startContainer)) {
            this.range.setStartBefore(this.range.startContainer.parentElement);
        }
        if (!html) {
            this.range.insertNode(document.createElement("wbr"));
            html = nodeElement.outerHTML;
            contents = this.range.extractContents();
        }
        this.mergeNode(contents.childNodes);
        contents.childNodes.forEach((item: HTMLElement) => {
            if (item.nodeType === 3 && item.textContent === Constants.ZWSP) {
                item.remove();
            }
            if (item.nodeType === 1 && item.textContent === "" && item.tagName === "SPAN") {
                item.remove();
            }
        });
        if (selectText && this.range.startContainer.nodeType !== 3) {
            let emptyNode: Element = this.range.startContainer.childNodes[this.range.startOffset] as HTMLElement;
            if (!emptyNode) {
                emptyNode = this.range.startContainer.childNodes[this.range.startOffset - 1] as HTMLElement;
            }
            if (emptyNode && emptyNode.nodeType === 3) {
                if ((this.range.startContainer as HTMLElement).tagName === "DIV") {
                    emptyNode = emptyNode.previousSibling as HTMLElement;
                } else {
                    emptyNode = this.range.startContainer as HTMLElement;
                }
            }
            if (emptyNode && emptyNode.nodeType !== 3 && emptyNode.textContent.replace(Constants.ZWSP, "") === "" &&
                !["TD", "TH", "BR"].includes(emptyNode.tagName)) {
                emptyNode.remove();
            }
        }
        if (needWrapTarget) {
            const attributes = needWrapTarget.attributes;
            contents.childNodes.forEach(item => {
                if (item.nodeType === 3) {
                    const spanElement = document.createElement("span");
                    for (let i = 0; i < attributes.length; i++) {
                        spanElement.setAttribute(attributes[i].name, attributes[i].value);
                    }
                    spanElement.innerHTML = item.textContent;
                    item.replaceWith(spanElement);
                }
            });
        }
        const toolbarElement = isMobile() ? document.querySelector("#keyboardToolbar .keyboard__dynamic").nextElementSibling : this.element;
        const actionBtn = action === "toolbar" ? toolbarElement.querySelector(`[data-type="${type}"]`) : undefined;
        const newNodes: Node[] = [];
        let startContainer: Node;
        let endContainer: Node;
        let startOffset: number;
        let endOffset: number;
        if (type === "clear" || actionBtn?.classList.contains("protyle-toolbar__item--current") || (
            action === "range" && rangeTypes.length > 0 && rangeTypes.includes(type) && !textObj
        )) {
            if (type === "clear") {
                toolbarElement.querySelectorAll('[data-type="strong"],[data-type="em"],[data-type="u"],[data-type="s"],[data-type="mark"],[data-type="sup"],[data-type="sub"],[data-type="kbd"],[data-type="mark"],[data-type="code"]').forEach(item => {
                    item.classList.remove("protyle-toolbar__item--current");
                });
            } else if (actionBtn) {
                actionBtn.classList.remove("protyle-toolbar__item--current");
            }
            if (contents.childNodes.length === 0) {
                rangeTypes.find((itemType, index) => {
                    if (type === itemType) {
                        rangeTypes.splice(index, 1);
                        return true;
                    }
                });
                if (rangeTypes.length === 0 || type === "clear") {
                    newNodes.push(document.createTextNode(Constants.ZWSP));
                    startContainer = newNodes[0];
                } else {
                    let removeIndex = 0;
                    while (removeIndex < rangeTypes.length) {
                        if (["inline-memo", "text", "block-ref", "virtual-block-ref", "file-annotation-ref", "a"].includes(rangeTypes[removeIndex])) {
                            rangeTypes.splice(removeIndex, 1);
                        } else {
                            ++removeIndex;
                        }
                    }
                    const inlineElement = document.createElement("span");
                    inlineElement.setAttribute("data-type", rangeTypes.join(" "));
                    inlineElement.textContent = Constants.ZWSP;
                    newNodes.push(inlineElement);
                    startContainer = newNodes[0].firstChild;
                }
                keepZWPS = true;
                startOffset = 1;
            }
            contents.childNodes.forEach((item: HTMLElement) => {
                if (item.nodeType !== 3 && item.tagName !== "BR" && item.tagName !== "IMG" && !item.classList.contains("img")) {
                    const types = (item.getAttribute("data-type") || "").split(" ");
                    if (type === "clear") {
                        for (let i = 0; i < types.length; i++) {
                            if (textObj && textObj.type === "text") {
                                if ("text" === types[i]) {
                                    types.splice(i, 1);
                                    i--;
                                }
                            } else {
                                if (["kbd", "text", "strong", "em", "u", "s", "mark", "sup", "sub", "code"].includes(types[i])) {
                                    types.splice(i, 1);
                                    i--;
                                }
                            }
                        }
                    } else {
                        types.find((itemType, typeIndex) => {
                            if (type === itemType) {
                                types.splice(typeIndex, 1);
                                return true;
                            }
                        });
                    }
                    if (types.length === 0) {
                        newNodes.push(document.createTextNode(item.textContent));
                    } else {
                        if (type === "clear") {
                            item.style.color = "";
                            item.style.webkitTextFillColor = "";
                            item.style.webkitTextStroke = "";
                            item.style.textShadow = "";
                            item.style.backgroundColor = "";
                            item.style.fontSize = "";
                        }
                        item.setAttribute("data-type", types.join(" "));
                        newNodes.push(item);
                    }
                } else {
                    newNodes.push(item);
                }
            });
        } else {
            if (!this.element.classList.contains("fn__none") && type !== "text" && actionBtn) {
                actionBtn.classList.add("protyle-toolbar__item--current");
            }
            if (selectText === "") {
                const inlineElement = document.createElement("span");
                rangeTypes.push(type);

                if (isEndSpan) {
                    let removeIndex = 0;
                    while (removeIndex < rangeTypes.length) {
                        if (["inline-memo", "text", "block-ref", "virtual-block-ref", "file-annotation-ref", "a"].includes(rangeTypes[removeIndex])) {
                            rangeTypes.splice(removeIndex, 1);
                        } else {
                            ++removeIndex;
                        }
                    }
                    // 
                    if (rangeTypes.length === 0) {
                        rangeTypes.push(type);
                    }
                }
                inlineElement.setAttribute("data-type", [...new Set(rangeTypes)].join(" "));
                inlineElement.textContent = Constants.ZWSP;
                setFontStyle(inlineElement, textObj);
                newNodes.push(inlineElement);
                keepZWPS = true;
            } else {
                // 
                // 
                if (type === "block-ref") {
                    while (contents.childNodes.length > 1) {
                        contents.childNodes[0].remove();
                    }
                }
                contents.childNodes.forEach((item: HTMLElement) => {
                    let removeText = "";
                    if (item.nodeType === 3 && item.textContent) {
                        // 
                        while (item.textContent.endsWith("\n")) {
                            item.textContent = item.textContent.substring(0, item.textContent.length - 1);
                            removeText += "\n";
                        }
                        if (item.textContent) {
                            const inlineElement = document.createElement("span");
                            inlineElement.setAttribute("data-type", type);
                            inlineElement.textContent = item.textContent;
                            if (type === "a") {
                                if (!inlineElement.textContent) {
                                    inlineElement.textContent = "*";
                                }
                                textObj.color = textObj.color.split(Constants.ZWSP)[0];
                            }
                            setFontStyle(inlineElement, textObj);

                            if (type === "text" && !inlineElement.getAttribute("style")) {
                                newNodes.push(item);
                            } else {
                                newNodes.push(inlineElement);
                            }
                        }
                    } else if (item.nodeType === 1) {
                        let types = (item.getAttribute("data-type") || "").split(" ");
                        for (let i = 0; i < types.length; i++) {
                            if (["backslash", "virtual-block-ref", "search-mark"].includes(types[i])) {
                                types.splice(i, 1);
                                i--;
                            }
                        }
                        if (!types.includes("img")) {
                            types.push(type);
                        }
                        if (type === "sub" && types.includes("sup")) {
                            types.find((item, index) => {
                                if (item === "sup") {
                                    types.splice(index, 1);
                                    toolbarElement.querySelector('[data-type="sup"]').classList.remove("protyle-toolbar__item--current");
                                    return true;
                                }
                            });
                        } else if (type === "sup" && types.includes("sub")) {
                            types.find((item, index) => {
                                if (item === "sub") {
                                    types.splice(index, 1);
                                    toolbarElement.querySelector('[data-type="sub"]').classList.remove("protyle-toolbar__item--current");
                                    return true;
                                }
                            });
                        } else if (type === "block-ref" && (types.includes("a") || types.includes("file-annotation-ref"))) {
                            types.find((item, index) => {
                                if (item === "a" || item === "file-annotation-ref") {
                                    types.splice(index, 1);
                                    return true;
                                }
                            });
                        } else if (type === "a" && (types.includes("block-ref") || types.includes("file-annotation-ref"))) {
                            types.find((item, index) => {
                                if (item === "block-ref" || item === "file-annotation-ref") {
                                    types.splice(index, 1);
                                    return true;
                                }
                            });
                        } else if (type === "file-annotation-ref" && (types.includes("block-ref") || types.includes("a"))) {
                            types.find((item, index) => {
                                if (item === "block-ref" || item === "a") {
                                    types.splice(index, 1);
                                    return true;
                                }
                            });
                        } else if (type === "inline-memo" && types.includes("inline-math")) {
                            types.find((item, index) => {
                                if (item === "inline-math") {
                                    types.splice(index, 1);
                                    return true;
                                }
                            });
                            if (item.querySelector(".katex")) {
                                item.textContent = item.getAttribute("data-content");
                            }
                        } else if (type === "inline-math" && types.includes("inline-memo")) {
                            types.find((item, index) => {
                                if (item === "inline-memo") {
                                    types.splice(index, 1);
                                    return true;
                                }
                            });
                        }
                        types = [...new Set(types)];
                        if (item.tagName !== "BR" && item.tagName !== "IMG" && !types.includes("img")) {
                            item.setAttribute("data-type", types.join(" "));
                            if (type === "a") {
                                if (!item.textContent) {
                                    item.textContent = "*";
                                }
                                textObj.color = textObj.color.split(Constants.ZWSP)[0];
                            }
                            setFontStyle(item, textObj);
                            if (types.includes("text") && !item.getAttribute("style")) {
                                if (types.length === 1) {
                                    const tempText = document.createTextNode(item.textContent);
                                    newNodes.push(tempText);
                                } else {
                                    types.splice(types.indexOf("text"), 1);
                                    item.setAttribute("data-type", types.join(" "));
                                    newNodes.push(item);
                                }
                            } else {
                                newNodes.push(item);
                            }
                        } else {
                            newNodes.push(item);
                        }
                    }
                    if (removeText) {
                        newNodes.push(document.createTextNode(removeText));
                    }
                });
            }
        }
        for (let i = newNodes.length - 1; i > -1; i--) {
            this.range.insertNode(newNodes[i]);
        }
        if (newNodes.length === 1 && newNodes[0].textContent === Constants.ZWSP) {
            this.range.setStart(newNodes[0], 1);
            this.range.collapse(true);
            if (newNodes[0].nodeType !== 3) {
                const currentType = ((newNodes[0] as HTMLElement).getAttribute("data-type") || "").split(" ");
                if (currentType.includes("code") || currentType.includes("tag") || currentType.includes("kbd")) {
                    keepZWPS = false;
                }
            }
        }
        if (!keepZWPS) {
            for (let i = 0; i <= newNodes.length; i++) {
                let previousElement = i === newNodes.length ? newNodes[i - 1] as HTMLElement : hasPreviousSibling(newNodes[i]) as HTMLElement;
                if (previousElement.nodeType === 3 && previousElement.textContent === Constants.ZWSP) {
                    previousElement = hasPreviousSibling(previousElement) as HTMLElement;
                    if (previousElement) {
                        previousElement.nextSibling.remove();
                    }
                }
                let currentNode = newNodes[i] as HTMLElement;
                if (!currentNode) {
                    currentNode = hasNextSibling(newNodes[i - 1]) as HTMLElement;
                    if (currentNode && currentNode.nodeType === 3 && currentNode.textContent === Constants.ZWSP) {
                        currentNode = hasNextSibling(currentNode) as HTMLElement;
                        if (currentNode) {
                            currentNode.previousSibling.remove();
                        }
                    }
                }
                if (currentNode && currentNode.nodeType !== 3) {
                    const currentType = (currentNode.getAttribute("data-type") || "").split(" ");
                    if (currentNode.tagName !== "BR" && !currentNode.classList.contains("img") &&
                        previousElement && previousElement.nodeType !== 3 &&
                        currentNode.nodeType !== 3 &&
                        isArrayEqual(currentType, (previousElement.getAttribute("data-type") || "").split(" ")) &&
                        hasSameTextStyle(currentNode, previousElement)) {
                        if (currentType.includes("code") || currentType.includes("tag") || currentType.includes("kbd")) {
                            if (currentNode.textContent.startsWith(Constants.ZWSP)) {
                                currentNode.textContent = currentNode.textContent.substring(1);
                            }
                        }
                        if (currentType.includes("inline-math")) {
                            currentNode.setAttribute("data-content", previousElement.getAttribute("data-content") + currentNode.getAttribute("data-content"));
                        } else if (currentType.includes("block-ref") && previousElement.getAttribute("data-id") === currentNode.getAttribute("data-id")) {
                            if (previousElement.dataset.subtype !== "d" || previousElement.dataset.subtype !== "d") {
                                currentNode.setAttribute("data-subtype", "s");
                                currentNode.textContent = previousElement.textContent + currentNode.textContent;
                            }
                        } else {
                            currentNode.textContent = previousElement.innerText + currentNode.innerText;
                            if (currentType.includes("inline-memo")) {
                                currentNode.setAttribute("data-inline-memo-content", (previousElement.getAttribute("data-inline-memo-content") || "") +
                                    (currentNode.getAttribute("data-inline-memo-content") || ""));
                            }
                        }
                        if (!currentType.includes("inline-math")) {
                            if (i === 0) {
                                startContainer = currentNode;
                                startOffset = previousElement.textContent.length;
                            } else if (i === newNodes.length) {
                                endContainer = currentNode;
                                endOffset = previousElement.textContent.length;
                                if (!startContainer) {
                                    startContainer = currentNode;
                                } else if (startContainer === previousElement) {
                                    startContainer = currentNode;
                                }
                            }
                        }
                        previousElement.remove();
                        if (i > 0) {
                            newNodes.splice(i - 1, 1);
                            i--;
                        }
                        if (newNodes.length === 0) {
                            newNodes.push(currentNode);
                            break;
                        }
                    }
                }
            }
            for (let i = 0; i <= newNodes.length; i++) {
                const previousElement = i === newNodes.length ? newNodes[i - 1] as HTMLElement : hasPreviousSibling(newNodes[i]) as HTMLElement;
                let currentNode = newNodes[i] as HTMLElement;
                if (!currentNode) {
                    currentNode = hasNextSibling(newNodes[i - 1]) as HTMLElement;
                }
                if (!currentNode) {
                    if (previousElement.nodeType !== 3) {
                        const currentType = (previousElement.getAttribute("data-type") || "").split(" ");
                        if (currentType.includes("code") || currentType.includes("tag") || currentType.includes("kbd")) {
                            previousElement.insertAdjacentText("afterend", Constants.ZWSP);
                        }
                    }
                    break;
                }
                if (currentNode.nodeType === 3) {
                    if (previousElement && previousElement.nodeType === 3) {
                        if (currentNode.textContent.startsWith(Constants.ZWSP)) {
                            currentNode.textContent = currentNode.textContent.substring(1);
                        }
                        if (previousElement.textContent.endsWith(Constants.ZWSP)) {
                            previousElement.textContent = previousElement.textContent.substring(0, previousElement.textContent.length - 1);
                        }
                    } else {
                        const previousType = previousElement ? (previousElement.getAttribute("data-type") || "").split(" ") : [];
                        if (previousType.includes("code") || previousType.includes("tag") || previousType.includes("kbd")) {
                            if (!currentNode.textContent.startsWith(Constants.ZWSP)) {
                                currentNode.textContent = Constants.ZWSP + currentNode.textContent;
                            }
                        } else if (currentNode.textContent.startsWith(Constants.ZWSP)) {
                            currentNode.textContent = currentNode.textContent.substring(1);
                        }
                    }
                } else {
                    const currentType = currentNode.nodeType === 3 ? [] : (currentNode.getAttribute("data-type") || "").split(" ");
                    if (currentType.includes("code") || currentType.includes("tag") || currentType.includes("kbd")) {
                        if (!currentNode.textContent.startsWith(Constants.ZWSP)) {
                            currentNode.insertAdjacentText("afterbegin", Constants.ZWSP);
                        }
                        if (!previousElement || (previousElement.nodeType === 3 && previousElement.textContent.endsWith("\n"))) {
                            currentNode.insertAdjacentText("beforebegin", Constants.ZWSP);
                        }
                    } else if (currentNode.textContent.startsWith(Constants.ZWSP)) {
                        currentNode.textContent = currentNode.textContent.substring(1);
                    }
                    if (previousElement && previousElement.nodeType !== 3) {
                        const previousType = (previousElement.getAttribute("data-type") || "").split(" ");
                        if (previousType.includes("code") || previousType.includes("tag") || previousType.includes("kbd")) {
                            currentNode.insertAdjacentText("beforebegin", Constants.ZWSP);
                        }
                    }
                }
            }
        }
        const showMenuElement = newNodes[0] as HTMLElement;
        const showMenuTypes = (showMenuElement?.getAttribute?.("data-type") || "").split(" ");
        const pendingMemo = type === "inline-memo" && showMenuTypes.includes(type) &&
            !showMenuElement.getAttribute("data-inline-memo-content");
        const pendingMath = type === "inline-math" && selectText === "" && showMenuTypes.includes(type);
        const pendingLink = type === "a" && showMenuTypes.includes(type) && !showMenuElement.getAttribute("data-href");
        if (!pendingMemo && !pendingMath && !pendingLink) {
            nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
            updateTransaction(protyle, nodeElement, html);
        }
        nodeElement.querySelectorAll("wbr").forEach(item => {
            item.remove();
        });
        if (startContainer && typeof startOffset === "number") {
            if (startContainer.nodeType === 3) {
                this.range.setStart(startContainer, startOffset);
            } else {
                this.range.setStart(startContainer.firstChild, startOffset);
            }
        }

        if (endContainer && typeof endOffset === "number") {
            if (endContainer.nodeType === 3) {
                this.range.setEnd(endContainer, endOffset);
            } else {
                this.range.setEnd(endContainer.firstChild, endOffset);
            }
        }
        focusByRange(this.range);

        if (showMenuElement && showMenuElement.nodeType !== 3) {
            if (type === "inline-math") {
                mathRender(nodeElement);
                if (pendingMath) {
                    protyle.toolbar.showRender(protyle, showMenuElement, undefined, html);
                }
            } else if (type === "inline-memo") {
                if (pendingMemo) {
                    protyle.toolbar.showRender(protyle, showMenuElement, newNodes as Element[], html);
                }
            } else if (type === "a") {
                if (showMenuTypes.includes("a") &&
                    (showMenuElement.textContent.replace(Constants.ZWSP, "") === "" || !showMenuElement.getAttribute("data-href"))) {
                    linkMenu(protyle, showMenuElement, !!showMenuElement.getAttribute("data-href"),
                        pendingLink ? {html, links: newNodes.filter(item => item.nodeType === 1 &&
                            (item as Element).matches('[data-type~="a"]')) as HTMLElement[]} : undefined);
                }
            }
        }
        return newNodes;
    }

    public showRender(protyle: IProtyle, renderElement: Element, updateElements?: Element[], oldHTML?: string) {
        const nodeElement = hasClosestBlock(renderElement);
        if (!nodeElement) {
            return;
        }
        // 
        nodeElement.setAttribute(Constants.ATTRIBUTE_EDITING, "true");
        hideElements(["hint", "select"], protyle);
        window.scribli.menus.menu.remove();
        const id = nodeElement.getAttribute("data-node-id");
        const types = (renderElement.getAttribute("data-type") || "").split(" ");
        const html = oldHTML || nodeElement.outerHTML;
        let title = "HTML";
        let placeholder = "";
        const isInlineMemo = types.includes("inline-memo");
        const pendingInline = !!oldHTML && (isInlineMemo || types.includes("inline-math"));
        switch (renderElement.getAttribute("data-subtype")) {
            case "abc":
                title = window.scribli.languages.staff;
                break;
            case "echarts":
                title = window.scribli.languages.chart;
                break;
            case "flowchart":
                title = "Flow Chart";
                break;
            case "graphviz":
                title = "Graphviz";
                break;
            case "mermaid":
                title = "Mermaid";
                break;
            case "mindmap":
                placeholder = `- foo
  - bar
- baz`;
                title = window.scribli.languages.mindmap;
                break;
            case "plantuml":
                title = "UML";
                break;
            case "math":
                if (types.includes("NodeMathBlock")) {
                    title = window.scribli.languages.math;
                } else {
                    title = window.scribli.languages["inline-math"];
                }
                break;
        }
        if (types.includes("NodeBlockQueryEmbed")) {
            title = window.scribli.languages.blockEmbed;
        } else if (isInlineMemo) {
            title = window.scribli.languages.memo;
        }
        this.clearSubElement();
        this.subElement.style.padding = "0";
        this.subElement.style.display = "flex";
        this.subElement.style.flexDirection = "column";
        if (!isMobile()) {
            this.subElement.style.width = Math.min(window.innerWidth - 16, Math.max(480, renderElement.clientWidth * 0.7)) + "px";
        }
        this.subElement.innerHTML = `<div class="fn__flex-column"><div class="block__icons block__icons--menu fn__flex" style="border-radius: var(--b3-border-radius-b) var(--b3-border-radius-b) 0 0;">
    <span class="fn__flex-1 resize__move" style="line-height: 24px;">
        ${title}
    </span>
    <span class="fn__space"></span>
    <button data-type="refresh" class="block__icon block__icon--show b3-tooltips b3-tooltips__nw block__icon--active${types.includes("NodeBlockQueryEmbed") ? " fn__none" : ""}" aria-label="${window.scribli.languages.refresh}"><svg><use xlink:href="#iconRefresh"></use></svg></button>
    <span class="fn__space"></span>
    <button data-type="before" class="block__icon block__icon--show b3-tooltips b3-tooltips__nw${protyle.disabled ? " fn__none" : ""}" aria-label="${window.scribli.languages.insertBefore}"><svg><use xlink:href="#iconBefore"></use></svg></button>
    <span class="fn__space${protyle.disabled ? " fn__none" : ""}"></span>
    <button data-type="after" class="block__icon block__icon--show b3-tooltips b3-tooltips__nw${protyle.disabled ? " fn__none" : ""}" aria-label="${window.scribli.languages.insertAfter}"><svg><use xlink:href="#iconAfter"></use></svg></button>
    <span class="fn__space${protyle.disabled ? " fn__none" : ""}"></span>
    <button data-type="export" class="block__icon block__icon--show b3-tooltips b3-tooltips__nw" aria-label="${window.scribli.languages.export} ${window.scribli.languages.image}"><svg><use xlink:href="#iconImage"></use></svg></button>
    <span class="fn__space"></span>
    <button data-type="pin" class="block__icon block__icon--show b3-tooltips b3-tooltips__nw" aria-label="${window.scribli.languages.pin}"><svg><use xlink:href="#iconPin"></use></svg></button>
    <span class="fn__space"></span>
    <button data-type="close" class="block__icon block__icon--show b3-tooltips b3-tooltips__nw" aria-label="${window.scribli.languages.close}"><svg><use xlink:href="#iconClose"></use></svg></button>
</div>
<div class="protyle-util__scroll"><div class="fn__flex"><div class="protyle-linenumber__rows"></div><textarea ${protyle.disabled ? " readonly" : ""} spellcheck="false" class="b3-text-field b3-text-field--text fn__flex-1" placeholder="${placeholder}" style="overflow:hidden;resize:none;font-family: var(--b3-font-family-code);"></textarea></div></div></div>
<div class="resize__rd"></div><div class="resize__ld"></div><div class="resize__lt"></div><div class="resize__rt"></div><div class="resize__r"></div><div class="resize__d"></div><div class="resize__t"></div><div class="resize__l"></div>`;
        const gutter = this.subElement.querySelector(".protyle-linenumber__rows") as HTMLElement;
        const renderTextareaLineNumber = () => {
            const lineList = textElement.value.split(/\r\n|\r|\n/);
            const textCs = window.getComputedStyle(textElement);
            const mirror = document.createElement("div");
            mirror.style.position = "absolute";
            mirror.style.visibility = "hidden";
            mirror.style.whiteSpace = "pre-wrap";
            mirror.style.overflowWrap = "break-word";
            mirror.style.wordBreak = "normal";
            mirror.style.tabSize = textCs.tabSize;
            mirror.style.fontFamily = textCs.fontFamily;
            mirror.style.fontSize = textCs.fontSize;
            mirror.style.lineHeight = textCs.lineHeight;
            mirror.style.fontWeight = textCs.fontWeight;
            mirror.style.fontVariantLigatures = textCs.fontVariantLigatures;
            mirror.style.letterSpacing = textCs.letterSpacing;
            mirror.style.width = textElement.getBoundingClientRect().width + "px";
            mirror.style.boxSizing = "border-box";
            mirror.style.padding = "4px 8px";
            mirror.innerHTML = lineList.map(line => `<div>${line.trim() ? escapeHtml(line) : "&nbsp;"}</div>`).join("");
            (gutter.parentElement || document.body).appendChild(mirror);
            let spansHTML = "";
            for (let i = 0; i < lineList.length; i++) {
                spansHTML += `<span style="height:${mirror.children[i].clientHeight}px"></span>`;
            }
            mirror.remove();
            gutter.innerHTML = spansHTML;
        };
        const autoHeight = () => {
            renderTextareaLineNumber();
            if (isMobile()) {
                setPosition(this.subElement, 0, 0);
                return;
            }
            if (this.subElement.firstElementChild.getAttribute("data-drag") === "true") {
                if (textElement.getBoundingClientRect().bottom > window.innerHeight) {
                    this.subElement.style.top = window.innerHeight - this.subElement.clientHeight + "px";
                }
                return;
            }
            const bottom = nodeRect.bottom === nodeRect.top ? nodeRect.bottom + 26 : nodeRect.bottom;
            if (this.subElement.clientHeight <= window.innerHeight - bottom || this.subElement.clientHeight <= nodeRect.top) {
                if (types.includes("inline-math") || isInlineMemo) {
                    setPosition(this.subElement, nodeRect.left, bottom, nodeRect.height || 26);
                } else {
                    setPosition(this.subElement, nodeRect.left + (nodeRect.width - this.subElement.clientWidth) / 2, bottom, nodeRect.height || 26);
                }
            } else {
                setPosition(this.subElement, nodeRect.right, bottom);
            }
        };
        const headerElement = this.subElement.querySelector(".block__icons");
        const live = headerElement.querySelector<HTMLButtonElement>('[data-type="refresh"]');
        if (isInlineMemo) live.classList.add("fn__none");
        const renderedSource = types.includes("NodeMathBlock") || types.includes("NodeCodeBlock") || types.includes("inline-math");
        const trigger = renderElement.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
        let cancelled = false;
        live.setAttribute("aria-pressed", "true");
        if (renderedSource) live.setAttribute("aria-label", window.scribli.languages.renderLivePreview);
        const pin = headerElement.querySelector<HTMLButtonElement>('[data-type="pin"]');
        const togglePin = () => {
            const pinned = pin.getAttribute("aria-pressed") !== "true";
            pin.setAttribute("aria-pressed", String(pinned));
            pin.setAttribute("aria-label", pinned ? window.scribli.languages.unpin : window.scribli.languages.pin);
            pin.querySelector("use").setAttribute("xlink:href", pinned ? "#iconUnpin" : "#iconPin");
        };
        pin.setAttribute("aria-pressed", "false");
        headerElement.addEventListener("click", (event: MouseEvent) => {
            const target = event.target as HTMLElement;
            const btnElement = hasClosestByClassName(target, "b3-tooltips");
            if (!btnElement) {
                if (event.detail === 2) {
                    togglePin();
                    event.preventDefault();
                    event.stopPropagation();
                }
                return;
            }
            event.stopPropagation();
            switch (btnElement.getAttribute("data-type")) {
                case "close":
                    this.subElement.querySelector('[data-type="pin"]').setAttribute("aria-label", window.scribli.languages.pin);
                    hideElements(["util"], protyle);
                    break;
                case "pin":
                    togglePin();
                    break;
                case "refresh":
                    live.setAttribute("aria-pressed", String(live.classList.toggle("block__icon--active")));
                    if (renderedSource && live.getAttribute("aria-pressed") === "true") preview();
                    break;
                case "before":
                case "after":
                    if (protyle.disabled) return;
                    hideElements(["util"], protyle, true);
                    void insertEmptyBlock(protyle, btnElement.getAttribute("data-type") === "before" ? "beforebegin" : "afterend", id);
                    break;
                case "export":
                    void exportImg();
                    break;
            }
        });
        const exportImg = async () => {
            const control = headerElement.querySelector<HTMLButtonElement>('[data-type="export"]');
            if (control.disabled) return;
            control.disabled = true;
            const msgId = showMessage(window.scribli.languages.exporting, 0);
            const failed = window.scribli.languages._kernel[290];
            try {
                const svg = renderElement.getAttribute("data-subtype") === "plantuml";
                let blob: Blob;
                if (svg) {
                    const url = renderElement.querySelector("object")?.getAttribute("data");
                    if (!url) throw new Error(failed);
                    const response = await fetch(url);
                    if (!response.ok) throw new Error(failed);
                    blob = await response.blob();
                } else {
                    await addScript(`${Constants.PROTYLE_CDN}/js/html-to-image.min.js?v=1.11.13`, "protyleHtml2image", failed);
                    if (!renderElement.isConnected || !control.isConnected) return;
                    const style = (renderElement as HTMLElement).style;
                    const display = style.display;
                    try {
                        style.display = "inline-block";
                        blob = await window.htmlToImage.toBlob(renderElement);
                    } finally {
                        style.display = display;
                    }
                }
                if (!blob?.size) throw new Error(failed);
                const formData = new FormData();
                formData.append("file", blob);
                formData.append("type", svg ? "image/svg+xml" : "image/png");
                const response = await fetchSyncPost("/api/export/exportAsFile", formData, undefined, true);
                if (response.code || !response.data?.file) throw new Error(response.msg || failed);
                await saveExportFile(response.data.file);
            } catch (error) {
                showMessage(error.message || failed, 5000, "error");
            } finally {
                hideMessage(msgId);
                control.disabled = false;
            }
        };
        const textElement = this.subElement.querySelector(".b3-text-field") as HTMLTextAreaElement;
        const queryEmbed = types.includes("NodeBlockQueryEmbed");
        textElement.setAttribute("aria-label", title);
        if (types.includes("NodeHTMLBlock")) {
            textElement.value = Lute.UnEscapeHTMLStr(renderElement.querySelector("protyle-html").getAttribute("data-content") || "");
        } else if (isInlineMemo) {
            textElement.value = Lute.UnEscapeHTMLStr(renderElement.getAttribute("data-inline-memo-content") || "");
        } else {
            textElement.value = Lute.UnEscapeHTMLStr(renderElement.getAttribute("data-content") || "");
        }
        const oldTextValue = textElement.value;
        const closeSource = (cancel: boolean) => {
            cancelled = cancel;
            if (cancelled) textElement.value = oldTextValue;
            hideElements(["util"], protyle, true);
            if (cancelled && renderedSource && trigger?.isConnected) trigger.focus({preventScroll: true});
        };
        headerElement.addEventListener("keydown", (event: KeyboardEvent) => {
            if (event.key !== "Escape" || !(queryEmbed || renderedSource || isInlineMemo)) return;
            event.preventDefault();
            event.stopPropagation();
            closeSource(true);
        });
        const originalContent = renderElement.getAttribute("data-content");
        const preview = () => {
            if (protyle.disabled || !renderElement.isConnected) return;
            renderElement.setAttribute("data-content", Lute.EscapeHTMLStr(textElement.value));
            renderElement.removeAttribute("data-render");
            processRender(renderElement);
        };
        textElement.addEventListener("input", (event) => {
            if (!renderElement.parentElement || protyle.disabled) {
                return;
            }
            autoHeight();
            if (queryEmbed || isInlineMemo) return;
            if (!this.subElement.querySelector('[data-type="refresh"]').classList.contains("block__icon--active")) {
                return;
            }
            if (renderedSource) {
                preview();
                event.stopPropagation();
                return;
            }
            if (types.includes("NodeHTMLBlock")) {
                renderElement.querySelector("protyle-html").setAttribute("data-content", Lute.EscapeHTMLStr(textElement.value));
            } else {
                renderElement.setAttribute("data-content", Lute.EscapeHTMLStr(textElement.value));
                renderElement.removeAttribute("data-render");
            }
            processRender(renderElement);
            event.stopPropagation();
        });
        textElement.addEventListener("keydown", (event: KeyboardEvent) => {
            event.stopPropagation();
            if (matchHotKey(window.scribli.config.keymap.editor.insert["inline-math"].custom, event)) {
                event.preventDefault();
                return;
            }
            if (event.isComposing) {
                return;
            }
            if (event.key === "Escape" || matchHotKey("⌘↩", event)) {
                if (queryEmbed || renderedSource || isInlineMemo) {
                    event.preventDefault();
                    closeSource(event.key === "Escape");
                    return;
                }
                this.subElement.querySelector('[data-type="pin"]').setAttribute("aria-label", window.scribli.languages.pin);
                hideElements(["util"], protyle);
            } else if (event.key === "Tab") {
                if ((queryEmbed || renderedSource || isInlineMemo) && event.shiftKey) {
                    event.preventDefault();
                    this.subElement.querySelector<HTMLButtonElement>('[data-type="close"]').focus();
                    return;
                }
                // 
                document.execCommand("insertText", false, "\t");
                event.preventDefault();
            } else if (electronUndo(event)) {
                return;
            }
        });
        this.subElementResizeCB = renderTextareaLineNumber;
        this.subElementCloseCB = () => {
            if (pendingInline && (cancelled || !textElement.value || protyle.disabled)) {
                if (!renderElement.isConnected || !nodeElement.contains(renderElement)) return;
                // Undo only the provisional marks, not edits elsewhere in the paragraph.
                const caret = document.createElement("wbr");
                renderElement.before(caret);
                if (isInlineMemo) {
                    (updateElements || [renderElement]).forEach(item => {
                        if (item.nodeType !== 1 || !nodeElement.contains(item)) return;
                        const marks = (item.getAttribute("data-type") || "").split(" ").filter(mark => mark && mark !== "inline-memo");
                        if (marks.length) item.setAttribute("data-type", marks.join(" "));
                        else item.replaceWith(...Array.from(item.childNodes));
                    });
                } else {
                    renderElement.remove();
                }
                if (!protyle.disabled) focusByWbr(nodeElement, this.range);
                caret.remove();
                return;
            }
            const noChange = cancelled || !renderElement.isConnected || protyle.disabled ||
                (renderedSource && oldTextValue === textElement.value && !oldHTML) ||
                (textElement.value && oldTextValue === textElement.value);
            if (renderedSource && noChange && renderElement.isConnected && renderElement.getAttribute("data-content") !== originalContent) {
                if (originalContent === null) renderElement.removeAttribute("data-content");
                else renderElement.setAttribute("data-content", originalContent);
                renderElement.removeAttribute("data-render");
                processRender(renderElement);
            }
            let inlineLastNode: Element;
            if (types.includes("NodeHTMLBlock") && !noChange) {
                let htmlText = textElement.value;
                if (htmlText) {
                    htmlText = htmlText.trim().replace(/\n+/g, "\n");
                    if (!(htmlText.startsWith("<div>") && htmlText.endsWith("</div>"))) {
                        htmlText = `<div>\n${htmlText}\n</div>`;
                    }
                }
                renderElement.querySelector("protyle-html").setAttribute("data-content", Lute.EscapeHTMLStr(htmlText));
                const tempElement = document.createElement("template");
                tempElement.innerHTML = protyle.lute.SpinBlockDOM(nodeElement.outerHTML);
                if (tempElement.content.childElementCount > 1) {
                    showMessage(window.scribli.languages.htmlBlockTip);
                }
            } else if (isInlineMemo && !noChange) {
                let inlineMemoElements;
                if (updateElements) {
                    inlineMemoElements = updateElements;
                } else {
                    inlineMemoElements = [renderElement];
                }
                inlineMemoElements.forEach((item, index) => {
                    if (!textElement.value) {
                        // 
                        const currentTypes = item.getAttribute("data-type").split(" ");
                        if (currentTypes.length === 1 && currentTypes[0] === "inline-memo") {
                            item.outerHTML = item.innerHTML + (index === inlineMemoElements.length - 1 ? "<wbr>" : "");
                        } else {
                            currentTypes.find((typeItem, index) => {
                                if (typeItem === "inline-memo") {
                                    currentTypes.splice(index, 1);
                                    return true;
                                }
                            });
                            item.setAttribute("data-type", currentTypes.join(" "));
                            item.removeAttribute("data-inline-memo-content");
                        }
                        if (index === inlineMemoElements.length - 1) {
                            inlineLastNode = item;
                        }
                    } else if (item.nodeType !== 3) {
                        item.setAttribute("data-inline-memo-content", window.DOMPurify.sanitize(textElement.value));
                    }
                });
            } else if (types.includes("inline-math") && !noChange) {
                if (textElement.value) {
                    renderElement.setAttribute("data-content", Lute.EscapeHTMLStr(textElement.value));
                    renderElement.removeAttribute("data-render");
                    processRender(renderElement);
                } else {
                    inlineLastNode = renderElement;
                    renderElement.outerHTML = "<wbr>";
                }
            } else if (!noChange) {
                renderElement.setAttribute("data-content", Lute.EscapeHTMLStr(textElement.value));
                renderElement.removeAttribute("data-render");
                if (types.includes("NodeBlockQueryEmbed")) {
                    blockRender(protyle, renderElement);
                    (renderElement as HTMLElement).style.height = "";
                } else {
                    processRender(renderElement);
                }
            }
            if (getSelection().rangeCount === 0 ||
                (getSelection().rangeCount > 0 && hasClosestByClassName(getSelection().getRangeAt(0).startContainer, "protyle-util"))
            ) {  // 
                if (renderElement.tagName === "SPAN") {
                    if (inlineLastNode) {
                        if (inlineLastNode.parentElement) {
                            this.range.setStartAfter(inlineLastNode);
                            this.range.collapse(true);
                            focusByRange(this.range);
                        } else {
                            focusByWbr(nodeElement, this.range);
                        }
                    } else if (renderElement.parentElement) {
                        this.range.setStartAfter(renderElement);
                        this.range.collapse(true);
                        focusByRange(this.range);
                    }
                } else {
                    protyle.wysiwyg.element.focus({preventScroll: true});
                    focusBlock(renderElement);
                    renderElement.classList.add("protyle-wysiwyg--select");
                }
            } else {
                nodeElement.querySelector("wbr")?.remove();
            }

            if (!noChange && nodeElement.outerHTML !== html) {
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                updateTransaction(protyle, nodeElement, html);
            }
        };
        this.subElement.style.zIndex = (++window.scribli.zIndex).toString();
        this.subElement.classList.remove("fn__none");
        const nodeRect = renderElement.getBoundingClientRect();
        this.element.classList.add("fn__none");
        autoHeight();
        if (!protyle.disabled) {
            textElement.select();
        }
        protyle.app.plugins.forEach(item => {
            item.eventBus.emit("open-noneditableblock", {
                protyle,
                toolbar: this,
                blockElement: nodeElement,
                renderElement,
            });
        });
    }

    public showCodeLanguage(protyle: IProtyle, languageElements: HTMLElement[]) {
        const nodeElement = hasClosestBlock(languageElements[0]);
        if (!nodeElement || protyle.disabled) {
            return;
        }
        const trigger = languageElements.find(item => item === document.activeElement);
        const original = languageElements.map(item => item.textContent);
        hideElements(["hint"], protyle);
        window.scribli.menus.menu.remove();
        this.range = getEditorRange(nodeElement);
        this.clearSubElement();
        this.subElement.innerHTML = `<div data-id="codeLanguage" class="fn__flex-column" style="max-height:50vh">
    <input role="combobox" aria-expanded="true" aria-autocomplete="list" aria-label="${window.scribli.languages.language}" placeholder="${window.scribli.languages.search}" style="margin: 0 8px 4px 8px" class="b3-text-field"/>
    <div role="listbox" class="b3-list fn__flex-1 b3-list--background" style="position: relative"></div>
</div>`;
        const listElement = this.subElement.lastElementChild.lastElementChild as HTMLElement;

        let hljsLanguages = Constants.ALIAS_CODE_LANGUAGES.concat(window.hljs?.listLanguages() ?? []).sort();

        const eventDetail = {languages: hljsLanguages, type: "init", listElement};
        if (protyle.app && protyle.app.plugins) {
            protyle.app.plugins.forEach((plugin: any) => {
                plugin.eventBus.emit("code-language-update", eventDetail);
            });
        }

        hljsLanguages = Array.from(new Set(eventDetail.languages));
        if (original[0] && !hljsLanguages.includes(original[0])) hljsLanguages.unshift(original[0]);
        const inputElement = this.subElement.querySelector("input");
        listElement.id = `languages-${Lute.NewNodeID()}`;
        inputElement.setAttribute("aria-controls", listElement.id);
        const select = (item: HTMLElement) => {
            listElement.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
            listElement.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            item.classList.add("b3-list-item--focus");
            item.setAttribute("aria-selected", "true");
            inputElement.setAttribute("aria-activedescendant", item.id);
            item.scrollIntoView({block: "nearest"});
        };
        const finish = (item?: HTMLElement) => {
            this.subElement.classList.add("fn__none");
            if (item && !protyle.disabled && languageElements.every((el, i) => el.isConnected && el.textContent === original[i])) {
                const language = item === listElement.firstElementChild ? "" : item.textContent;
                const changed = languageElements.filter(el => el.textContent !== language);
                if (changed.length) this.updateLanguage(changed, protyle, language);
            }
            if (trigger?.isConnected) trigger.focus({preventScroll: true});
            else if (this.range.startContainer.isConnected) focusByRange(this.range);
        };
        inputElement.addEventListener("keydown", (event: KeyboardEvent) => {
            event.stopPropagation();
            if (event.isComposing) {
                return;
            }
            const moved = upDownHint(listElement, event);
            if (moved) select(moved);
            if (event.key === "Enter") {
                finish(listElement.querySelector(".b3-list-item--focus"));
                event.preventDefault();
                return;
            }
            if (event.key === "Escape") {
                event.preventDefault();
                finish();
            }
        });

        const highlightText = (text: string, search: string) => {
            const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const regex = new RegExp(escapedSearch, "gi");
            return text.replace(regex, match =>
                `<b>${match}</b>`
            );
        };

        const renderLanguages = (event?: Event) => {
            const value = inputElement.value.trim();
            let matchLanguages;
            let html = `<div data-id="clearLanguage" class="b3-list-item">${window.scribli.languages.clear}</div>`;
            let isMatchLanguages = false;
            // Sort
            if (value) {
                const lowerCaseValue = value.toLowerCase();
                matchLanguages = hljsLanguages.filter(
                    item => item.toLowerCase().includes(lowerCaseValue)
                ).sort((a, b) => {
                    const aStartsWith = a.toLowerCase().startsWith(lowerCaseValue);
                    const bStartsWith = b.toLowerCase().startsWith(lowerCaseValue);

                    if (aStartsWith && bStartsWith) return a.length - b.length;
                    if (aStartsWith) return -1;
                    if (bStartsWith) return 1;

                    return 0;
                });

                if (window.hljs?.getLanguage(value)) {
                    // Default languages and their aliases
                    matchLanguages = [value].concat(matchLanguages.filter(item => item !== value));
                }
            }

            const eventDetail = {languages: value ? matchLanguages : hljsLanguages, type: "match", value, listElement};
            if (event && protyle.app && protyle.app.plugins) {
                protyle.app.plugins.forEach((plugin: any) => {
                    plugin.eventBus.emit("code-language-update", eventDetail);
                });
            }

            matchLanguages = eventDetail.languages;
            if (value) {
                matchLanguages.forEach((item) => {
                    if (value === item) {
                        isMatchLanguages = true;
                        html += `<div data-id="${escapeAttr(escapeHtml(item))}" class="b3-list-item"><b>${escapeHtml(item)}</b></div>`;
                    } else {
                        html += `<div data-id="${escapeAttr(escapeHtml(item))}" class="b3-list-item">${highlightText(escapeHtml(item), value)}</div>`;
                    }
                });
            } else {
                matchLanguages.forEach((item) => {
                    html += `<div data-id="${escapeAttr(escapeHtml(item))}" class="b3-list-item">${escapeHtml(item)}</div>`;
                });
            }
            if (value && !isMatchLanguages) {
                html += `<div data-id="customLanguage" class="b3-list-item"><b>${escapeHtml(value.replace(/`| /g, "_"))}</b></div>`;
            }
            listElement.innerHTML = html;
            const options = Array.from(listElement.querySelectorAll<HTMLElement>(".b3-list-item"));
            options.forEach((item, index) => {
                item.id = `${listElement.id}-${index}`;
                item.setAttribute("role", "option");
                item.setAttribute("aria-selected", "false");
            });
            select(value ? options[1] || options[0] : options.find((option, i) => i > 0 && option.dataset.id === original[0]) || options[0]);
            event?.stopPropagation();
        };
        inputElement.addEventListener("input", renderLanguages);
        listElement.addEventListener("click", (event) => {
            const target = event.target as HTMLElement;
            const listElement = hasClosestByClassName(target, "b3-list-item");
            if (!listElement) {
                return;
            }
            finish(listElement);
        });
        this.subElement.style.zIndex = (++window.scribli.zIndex).toString();
        this.subElement.classList.remove("fn__none");
        renderLanguages();
        const nodeRect = languageElements[0].getBoundingClientRect();
        setPosition(this.subElement, nodeRect.left, nodeRect.bottom, nodeRect.height);
        this.element.classList.add("fn__none");
        inputElement.select();
    }

    public showMultiSelectMode(protyle: IProtyle, blockElement: HTMLElement) {
        blockElement.classList.add("protyle-wysiwyg--select");
        window.scribli.menus.menu.remove();
        this.clearSubElement();
        this.subElement.style.width = window.innerWidth - 16 + "px";
        this.subElement.style.padding = "0";
        this.subElement.innerHTML = `<div class="block__icons">
    <div class="block__logo">
        <svg class="block__logoicon"><use xlink:href="#iconCheck"></use></svg> 
        <span class="multiSelectCount">${protyle.wysiwyg.element.querySelectorAll(".protyle-wysiwyg--select").length}</span>
    </div>
    <span class="fn__flex-1"></span>
    <button class="block__icon block__icon--show" data-type="menu" data-menu="true"><svg><use xlink:href="#iconMore"></use></svg></button>
    <span class="fn__space"></span>
    <button class="block__icon block__icon--show" data-type="exitMultiSelectMode"><svg><use xlink:href="#iconClose"></use></svg></button>
</div>`;
        this.subElement.style.zIndex = (++window.scribli.zIndex).toString();
        this.subElement.classList.remove("fn__none");
        this.subElement.firstElementChild.addEventListener("click", (event) => {
            let target = event.target as HTMLElement;
            while (target && target !== this.subElement) {
                if (target.dataset.type === "exitMultiSelectMode") {
                    this.subElement.classList.add("fn__none");
                    this.subElement.innerHTML = "";
                    hideElements(["select"], protyle);
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (target.dataset.type === "menu") {
                    protyle.gutter.renderMenu(protyle, protyle.wysiwyg.element.querySelector(".protyle-wysiwyg--select"));
                    window.scribli.menus.menu.fullscreen();
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                }
                target = target.parentElement;
            }
        });
        setPosition(this.subElement, 8, 8);
        this.element.classList.add("fn__none");
        if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
        }
    }

    public showTpl(protyle: IProtyle, nodeElement: HTMLElement, range: Range) {
        if (protyle.disabled) return;
        this.range = range;
        hideElements(["hint"], protyle);
        window.scribli.menus.menu.remove();
        this.clearSubElement();
        this.subElement.innerHTML = `<div style="height:min(400px,50vh)" class="fn__flex">
<div class="fn__flex-column" style="${isMobile() ? "width: 100%" : "width: 256px"}">
    <div class="fn__flex" style="margin: 0 8px 4px 8px">
        <input aria-label="${window.scribli.languages.template}" class="b3-text-field fn__flex-1"/>
        <span class="fn__space"></span>
        <button aria-label="${window.scribli.languages.previous}" data-type="previous" class="block__icon block__icon--show"><svg><use xlink:href="#iconLeft"></use></svg></button>
        <span class="fn__space"></span>
        <button aria-label="${window.scribli.languages.next}" data-type="next" class="block__icon block__icon--show"><svg><use xlink:href="#iconRight"></use></svg></button>
    </div>
    <div role="alert" class="ft__error ft__breakword"></div>
    <div class="b3-list fn__flex-1 b3-list--background" style="position: relative"><img style="margin: 0 auto;display: block;width: 64px;height: 64px" src="/stage/loading-pure.svg"></div>
</div>
<div class="toolbarResize" style="    cursor: col-resize;
    box-shadow: 2px 0 0 0 var(--b3-theme-surface) inset, 3px 0 0 0 var(--b3-border-color) inset;
    width: 5px;
    margin-left: -2px;"></div>
<div style="width: min(520px, calc(100vw - 300px));${isMobile() || window.innerWidth < 600 ? "display:none;" : ""}overflow: auto;"></div>
</div>`;
        const listElement = this.subElement.querySelector(".b3-list");
        resizeSide(this.subElement.querySelector(".toolbarResize"), listElement.parentElement);
        const previewElement = this.subElement.firstElementChild.lastElementChild;
        const inputElement = this.subElement.querySelector("input");
        const error = this.subElement.querySelector('[role="alert"]');
        const active = () => inputElement.isConnected && !this.subElement.classList.contains("fn__none");
        const positionPicker = () => {
            if (!active() || !nodeElement.isConnected) return;
            const position = getSelectionPosition(nodeElement, range);
            setPosition(this.subElement, position.left, position.top + 18, this.LINE_HEIGHT);
        };
        let search = 0;
        let inserting = false;
        const insert = async (item: Element) => {
            if (!active() || inserting || !item || !listElement.contains(item) || protyle.disabled) return;
            inputElement.readOnly = inserting = true;
            inputElement.setAttribute("aria-busy", "true");
            error.textContent = "";
            inputElement.focus();
            try {
                await hintRenderTemplate(item.getAttribute("data-value"), protyle, nodeElement, active);
            } catch (e) {
                if (active()) error.textContent = e.message || window.scribli.languages.templateInsertFailed;
            } finally {
                inputElement.readOnly = inserting = false;
                inputElement.removeAttribute("aria-busy");
            }
        };
        let previewPath: string;
        listElement.addEventListener("mousemove", (event) => {
            const target = event.target as HTMLElement;
            const hoverItemElement = hasClosestByClassName(target, "b3-list-item");
            if (!hoverItemElement || inserting) {
                return;
            }
            listElement.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            hoverItemElement.classList.add("b3-list-item--focus");
            const currentPath = hoverItemElement.getAttribute("data-value");
            if (previewPath === currentPath) {
                return;
            }
            previewPath = currentPath;
            previewTemplate(previewPath, previewElement, protyle.block.parentID);
            event.stopPropagation();
        });
        inputElement.addEventListener("keydown", (event: KeyboardEvent) => {
            event.stopPropagation();
            if (event.isComposing) {
                return;
            }
            if (inserting && event.key !== "Escape") {
                event.preventDefault();
                return;
            }
            const isEmpty = !listElement.querySelector(".b3-list-item");
            if (!isEmpty && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                const currentElement = upDownHint(listElement, event);
                if (currentElement) {
                    const currentPath = currentElement.getAttribute("data-value");
                    if (previewPath === currentPath) {
                        return;
                    }
                    previewPath = currentPath;
                    previewTemplate(previewPath, previewElement, protyle.block.parentID);
                }
            }
            if (event.key === "Enter") {
                if (!event.repeat) void insert(listElement.querySelector(".b3-list-item--focus"));
                event.preventDefault();
            } else if (event.key === "Escape") {
                this.subElement.classList.add("fn__none");
                if (range.startContainer.isConnected) focusByRange(range);
            }
        });
        const genList = () => {
            const request = ++search;
            error.textContent = "";
            listElement.textContent = window.scribli.languages.loading;
            previewPath = "";
            previewTemplate("", previewElement, protyle.block.parentID);
            void fetchSyncPost("/api/search/searchTemplate", {
                k: inputElement.value,
            }, undefined, true).then(response => {
                if (!active() || request !== search) return;
                if (response.code || !response.data) throw new Error(response.msg);
                let searchHTML = "";
                response.data.templates.forEach((item: { path: string, content: string }, index: number) => {
                    searchHTML += `<div data-value="${escapeAttr(escapeHtml(item.path))}" class="b3-list-item--hide-action b3-list-item${index === 0 ? " b3-list-item--focus" : ""}">
<span class="b3-list-item__text">${item.content}</span>`;
                    /// #if !BROWSER
                    searchHTML += `<span data-type="open" class="b3-list-item__action b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.showInFolder}">
    <svg><use xlink:href="#iconFolder"></use></svg>
</span>`;
                    /// #endif
                    searchHTML += `<span data-type="remove" class="b3-list-item__action b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.remove}">
    <svg><use xlink:href="#iconTrashcan"></use></svg>
</span></div>`;
                });
                listElement.innerHTML = searchHTML || `<li class="b3-list--empty">${window.scribli.languages.emptyContent}</li>`;

                previewPath = response.data.templates[0]?.path;
                previewTemplate(previewPath, previewElement, protyle.block.parentID);
            }).catch(() => {
                if (!active() || request !== search) return;
                error.textContent = window.scribli.languages.templateSearchFailed;
                const retry = document.createElement("button");
                retry.className = "b3-button b3-button--text";
                retry.textContent = window.scribli.languages.retry;
                retry.onclick = event => {
                    event.stopPropagation();
                    inputElement.focus();
                    genList();
                };
                listElement.replaceChildren(retry);
            }).finally(() => {
                if (!active() || request !== search) return;
                positionPicker();
            });
        };
        inputElement.addEventListener("compositionend", () => {
            genList();
        });
        inputElement.addEventListener("input", (event: KeyboardEvent) => {
            event.stopPropagation();
            if (event.isComposing) {
                return;
            }
            genList();
        });
        this.subElement.lastElementChild.addEventListener("click", (event) => {
            const target = event.target as HTMLElement;
            if (inserting || previewElement.contains(target)) {
                event.stopPropagation();
                return;
            }
            const iconElement = hasClosestByClassName(target, "b3-list-item__action");
            /// #if !BROWSER
            if (iconElement && iconElement.getAttribute("data-type") === "open") {
                openBy(iconElement.parentElement.getAttribute("data-value"), "folder");
                event.stopPropagation();
                return;
            }
            /// #endif
            if (iconElement && iconElement.getAttribute("data-type") === "remove") {
                confirmDialog(window.scribli.languages.remove, window.scribli.languages.confirmDelete + "?", () => {
                    if (!active() || !listElement.contains(iconElement) || protyle.disabled) return;
                    fetchPost("/api/search/removeTemplate", {path: iconElement.parentElement.getAttribute("data-value")}, () => {
                        if (active()) genList();
                    });
                });
                event.stopPropagation();
                return;
            }
            const direction = target.closest<HTMLButtonElement>("button[data-type]");
            if (direction) {
                inputElement.focus();
                inputElement.dispatchEvent(new KeyboardEvent("keydown", {key: direction.dataset.type === "next" ? "ArrowDown" : "ArrowUp"}));
                event.stopPropagation();
                return;
            }
            const item = hasClosestByClassName(target, "b3-list-item");
            if (item) {
                void insert(item);
                event.stopPropagation();
            }
        });
        this.subElement.style.zIndex = (++window.scribli.zIndex).toString();
        this.subElement.classList.remove("fn__none");
        this.element.classList.add("fn__none");
        inputElement.select();
        positionPicker();
        genList();
    }

    public showWidget(protyle: IProtyle, nodeElement: HTMLElement, range: Range) {
        if (protyle.disabled) return;
        this.range = range.cloneRange();
        const original = nodeElement.textContent;
        hideElements(["hint"], protyle);
        window.scribli.menus.menu.remove();
        this.clearSubElement();
        const lang = window.scribli.languages;
        const listID = `widgets-${Lute.NewNodeID()}`;
        this.subElement.innerHTML = `<div class="fn__flex-column" style="max-height:50vh;width:min(340px, 90vw)">
    <input role="combobox" aria-label="${lang.widget}" aria-controls="${listID}" aria-expanded="false" aria-autocomplete="list" style="margin: 0 8px 4px" class="b3-text-field"/>
    <div role="status" class="ft__breakword" style="margin:0 8px"></div>
    <button class="b3-button b3-button--text fn__none">${lang.retry}</button>
    <div id="${listID}" role="listbox" aria-label="${lang.widget}" class="b3-list fn__flex-1 b3-list--background" style="position:relative;overflow:auto"></div>
</div>`;
        const listElement = this.subElement.lastElementChild.lastElementChild as HTMLElement;
        const inputElement = this.subElement.querySelector("input");
        const retry = this.subElement.querySelector("button");
        const status = this.subElement.querySelector('[role="status"]');
        const active = () => inputElement.isConnected && !this.subElement.classList.contains("fn__none");
        const position = getSelectionPosition(nodeElement, range);
        const place = () => setPosition(this.subElement, position.left, position.top + 18, this.LINE_HEIGHT);
        let request = 0;
        let selected: HTMLElement;
        const select = (item?: HTMLElement) => {
            selected?.classList.remove("b3-list-item--focus");
            selected?.setAttribute("aria-selected", "false");
            selected = item;
            inputElement.setAttribute("aria-expanded", String(!!item));
            if (!item) return inputElement.removeAttribute("aria-activedescendant");
            item.classList.add("b3-list-item--focus");
            item.setAttribute("aria-selected", "true");
            inputElement.setAttribute("aria-activedescendant", item.id);
            item.scrollIntoView({block: "nearest"});
        };
        const insert = (item: HTMLElement) => {
            if (!active() || !item?.dataset.content || !listElement.contains(item)) return;
            if (protyle.disabled || !nodeElement.isConnected || nodeElement.textContent !== original ||
                !nodeElement.contains(range.startContainer) || !nodeElement.contains(range.endContainer)) {
                status.textContent = lang.widgetTargetChanged;
                place();
                return;
            }
            this.range = range.cloneRange();
            hintRenderWidget(item.dataset.content, protyle);
        };
        const search = async () => {
            const token = ++request;
            select();
            retry.classList.add("fn__none");
            listElement.replaceChildren();
            listElement.setAttribute("aria-busy", "true");
            status.textContent = lang.loading;
            place();
            try {
                const result = await fetchSyncPost("/api/search/searchWidget", {k: inputElement.value}, undefined, true);
                if (!active() || request !== token) return;
                if (result.code || !Array.isArray(result.data?.widgets)) throw new Error(result.msg);
                const rows = result.data.widgets.map((widget: {name: string, content: string}, index: number) => {
                    const item = document.createElement("div");
                    item.className = "b3-list-item";
                    item.id = `${listID}-${index}`;
                    item.setAttribute("role", "option");
                    item.setAttribute("aria-selected", "false");
                    item.dataset.content = widget.content;
                    item.innerHTML = '<span class="b3-list-item__text"></span><span class="b3-list-item__meta"></span>';
                    item.firstElementChild.textContent = widget.name;
                    item.lastElementChild.textContent = widget.content;
                    item.onclick = () => insert(item);
                    item.onmousemove = () => { if (item !== selected) select(item); };
                    return item;
                });
                listElement.replaceChildren(...rows);
                status.textContent = rows.length ? "" : lang.emptyContent;
                select(rows[0]);
            } catch {
                if (!active() || request !== token) return;
                status.textContent = lang.widgetSearchFailed;
                retry.classList.remove("fn__none");
            } finally {
                if (active() && request === token) {
                    listElement.removeAttribute("aria-busy");
                    place();
                }
            }
        };
        retry.onclick = () => {
            inputElement.focus();
            void search();
        };
        this.subElement.firstElementChild.addEventListener("keydown", (event: KeyboardEvent) => {
            event.stopPropagation();
            if (event.isComposing) return;
            if (event.key === "Escape") {
                event.preventDefault();
                this.subElement.classList.add("fn__none");
                if (nodeElement.isConnected && nodeElement.contains(range.startContainer)) focusByRange(range);
            } else if (event.target === inputElement && event.key === "Enter") {
                event.preventDefault();
                if (event.repeat) return;
                if (!retry.classList.contains("fn__none")) retry.click();
                else insert(selected);
            } else if (selected && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                const next = event.key === "ArrowDown" ? selected.nextElementSibling || listElement.firstElementChild :
                    event.key === "ArrowUp" ? selected.previousElementSibling || listElement.lastElementChild :
                        event.key === "Home" ? listElement.firstElementChild : listElement.lastElementChild;
                select(next as HTMLElement);
            }
        });
        inputElement.addEventListener("compositionend", search);
        inputElement.oninput = (event: InputEvent) => {
            event.stopPropagation();
            if (!event.isComposing) void search();
        };
        this.subElement.style.zIndex = (++window.scribli.zIndex).toString();
        this.subElement.classList.remove("fn__none");
        this.element.classList.add("fn__none");
        inputElement.select();
        void search();
    }

    public showContent(protyle: IProtyle, range: Range, nodeElement: Element) {
        this.range = range;
        hideElements(["hint"], protyle);
        this.clearSubElement();
        this.subElement.style.width = "auto";
        this.subElement.style.padding = "0 8px";
        let html = "";
        const hasCopy = range.toString() !== "" || (range.cloneContents().childNodes[0] as HTMLElement)?.classList?.contains("emoji");
        if (hasCopy) {
            html += '<button class="keyboard__action" data-action="copy"><svg><use xlink:href="#iconCopy"></use></svg></button>';
            if (!protyle.disabled) {
                html += `<button class="keyboard__action" data-action="cut"><svg><use xlink:href="#iconCut"></use></svg></button>
<button class="keyboard__action" data-action="delete"><svg><use xlink:href="#iconTrashcan"></use></svg></button>`;
            }
        }
        if (!protyle.disabled) {
            html += `<button class="keyboard__action" data-action="paste"><svg><use xlink:href="#iconPaste"></use></svg></button>
<button class="keyboard__action" data-action="select"><svg><use xlink:href="#iconSelect"></use></svg></button>`;
        }
        if (hasCopy || !protyle.disabled) {
            html += '<button class="keyboard__action" data-action="more"><svg><use xlink:href="#iconMore"></use></svg></button>';
        }
        this.subElement.innerHTML = `<div class="fn__flex">${html}</div>`;
        this.subElement.lastElementChild.addEventListener("click", async (event) => {
            const btnElemen = hasClosestByClassName(event.target as HTMLElement, "keyboard__action");
            if (!btnElemen) {
                return;
            }
            const action = btnElemen.getAttribute("data-action");
            if (action === "copy") {
                focusByRange(getEditorRange(nodeElement));
                document.execCommand("copy");
                this.subElement.classList.add("fn__none");
            } else if (action === "cut") {
                focusByRange(getEditorRange(nodeElement));
                document.execCommand("cut");
                this.subElement.classList.add("fn__none");
            } else if (action === "delete") {
                const currentRange = getEditorRange(nodeElement);
                currentRange.insertNode(document.createElement("wbr"));
                const oldHTML = nodeElement.outerHTML;
                currentRange.extractContents();
                focusByWbr(nodeElement, currentRange);
                focusByRange(currentRange);
                updateTransaction(protyle, nodeElement, oldHTML);
                this.subElement.classList.add("fn__none");
            } else if (action === "paste") {
                focusByRange(getEditorRange(nodeElement));
                if (document.queryCommandSupported("paste")) {
                    document.execCommand("paste");
                } else {
                    try {
                        const text = await readClipboard();
                        paste(protyle, Object.assign(text, {target: nodeElement as HTMLElement}));
                    } catch (e) {
                        console.log(e);
                    }
                }
                this.subElement.classList.add("fn__none");
            } else if (action === "select") {
                selectAll(protyle, nodeElement, range);
                this.subElement.classList.add("fn__none");
            } else if (action === "copyPlainText") {
                focusByRange(getEditorRange(nodeElement));
                copyPlainText(getSelection().getRangeAt(0).toString());
                this.subElement.classList.add("fn__none");
            } else if (action === "pasteAsPlainText") {
                focusByRange(getEditorRange(nodeElement));
                pasteAsPlainText(protyle);
                this.subElement.classList.add("fn__none");
            } else if (action === "pasteEscaped") {
                focusByRange(getEditorRange(nodeElement));
                pasteEscaped(protyle, nodeElement);
                this.subElement.classList.add("fn__none");
            } else if (action === "back") {
                this.subElement.lastElementChild.innerHTML = html;
            } else if (action === "more") {
                this.subElement.lastElementChild.innerHTML = `<button class="keyboard__action${hasCopy ? "" : " fn__none"}" data-action="copyPlainText"><span>${window.scribli.languages.copyPlainText}</span></button>
<div class="keyboard__split${hasCopy ? "" : " fn__none"}"></div>
<button class="keyboard__action${protyle.disabled ? " fn__none" : ""}" data-action="pasteAsPlainText"><span>${window.scribli.languages.pasteAsPlainText}</span></button>
<div class="keyboard__split${protyle.disabled ? " fn__none" : ""}"></div>
<button class="keyboard__action${protyle.disabled ? " fn__none" : ""}" data-action="pasteEscaped"><span>${window.scribli.languages.pasteEscaped}</span></button>
<div class="keyboard__split${protyle.disabled ? " fn__none" : ""}"></div>
<button class="keyboard__action" data-action="back"><svg><use xlink:href="#iconBack"></use></svg></button>`;
                setPosition(this.subElement, rangePosition.left, rangePosition.top + 28, this.LINE_HEIGHT);
            }
        });
        this.subElement.style.zIndex = (++window.scribli.zIndex).toString();
        this.subElement.classList.remove("fn__none");
        this.element.classList.add("fn__none");
        const rangePosition = getSelectionPosition(nodeElement, range);
        setPosition(this.subElement, rangePosition.left, rangePosition.top - 48, this.LINE_HEIGHT);
    }

    public isMultiSelectMode() {
        const result = false;
        return result;
    }

    private genItem(protyle: IProtyle, menuItem: IMenuItem) {
        let menuItemObj;
        switch (menuItem.name) {
            case "strong":
            case "em":
            case "s":
            case "code":
            case "mark":
            case "tag":
            case "u":
            case "sup":
            case "clear":
            case "sub":
            case "kbd":
                menuItemObj = new ToolbarItem(protyle, menuItem);
                break;
            case "block-ref":
                menuItemObj = new BlockRef(protyle, menuItem);
                break;
            case "inline-math":
                menuItemObj = new InlineMath(protyle, menuItem);
                break;
            case "inline-memo":
                menuItemObj = new InlineMemo(protyle, menuItem);
                break;
            case "|":
                menuItemObj = new Divider();
                break;
            case "text":
                menuItemObj = new Font(protyle, menuItem);
                break;
            case "a":
                menuItemObj = new Link(protyle, menuItem);
                break;
            default:
                menuItemObj = new ToolbarItem(protyle, menuItem);
                break;
        }
        if (!menuItemObj) {
            return;
        }
        return menuItemObj.element;
    }

    private mergeNode(nodes: NodeListOf<ChildNode>) {
        for (let i = 0; i < nodes.length; i++) {
            if (nodes[i].nodeType !== 3 && (nodes[i] as HTMLElement).tagName === "WBR") {
                nodes[i].remove();
                i--;
            }
        }
        for (let i = 0; i < nodes.length; i++) {
            if (nodes[i].nodeType === 3) {
                if (nodes[i].textContent === "") {
                    nodes[i].remove();
                    i--;
                } else if (nodes[i + 1] && nodes[i + 1].nodeType === 3) {
                    nodes[i].textContent = nodes[i].textContent + nodes[i + 1].textContent;
                    nodes[i + 1].remove();
                    i--;
                }
            }
        }
    }

    private updateLanguage(languageElements: HTMLElement[], protyle: IProtyle, selectedLang: string) {
        const currentLang = selectedLang;

        if (protyle.app && protyle.app.plugins) {
            protyle.app.plugins.forEach((plugin: any) => {
                plugin.eventBus.emit("code-language-change", {
                    language: currentLang,
                    languageElements,
                    protyle: protyle
                });
            });
        }

        if (!Constants.SCRIBLI_RENDER_CODE_LANGUAGES.includes(currentLang)) {
            window.scribli.storage[Constants.LOCAL_CODELANG] = currentLang;
            setStorageVal(Constants.LOCAL_CODELANG, window.scribli.storage[Constants.LOCAL_CODELANG]);
        }
        const doOperations: IOperation[] = [];
        const undoOperations: IOperation[] = [];
        languageElements.forEach(item => {
            const nodeElement = hasClosestBlock(item);
            if (nodeElement) {
                const id = nodeElement.getAttribute("data-node-id");
                undoOperations.push({
                    id,
                    data: nodeElement.outerHTML,
                    action: "update"
                });
                item.textContent = selectedLang;
                const editElement = getContenteditableElement(nodeElement);
                if (Constants.SCRIBLI_RENDER_CODE_LANGUAGES.includes(currentLang)) {
                    nodeElement.dataset.content = editElement.textContent.trim();
                    nodeElement.dataset.subtype = currentLang;
                    nodeElement.className = "render-node";
                    nodeElement.innerHTML = `<div spin="1"></div><div class="protyle-attr" contenteditable="false">${Constants.ZWSP}</div>`;
                    processRender(nodeElement);
                } else {
                    (editElement as HTMLElement).textContent = editElement.textContent;
                    editElement.parentElement.removeAttribute("data-render");
                    highlightRender(nodeElement);
                }
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                nodeElement.setAttribute(Constants.ATTRIBUTE_EDITING, "true");
                doOperations.push({
                    id,
                    data: nodeElement.outerHTML,
                    action: "update"
                });
            }
        });
        transaction(protyle, doOperations, undoOperations);
    }

    private clearSubElement() {
        this.subElement.removeAttribute("style");
        this.subElementCloseCB = null;
        this.subElementResizeCB = null;
    }
}
