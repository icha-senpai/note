import {addScript} from "../util/addScript";
import {Constants} from "../../constants";
import {focusByOffset} from "../util/selection";
import {setCodeTheme} from "./util";
import {escapeHtml} from "../../util/escape";

export const syncCodeActions = (element: Element, locked: boolean) => {
    element.querySelectorAll<HTMLElement>(".code-block > .protyle-action > span").forEach(control => {
        const language = control.classList.contains("protyle-action__language");
        const copy = control.classList.contains("protyle-action__copy");
        if (!language && !copy && !control.classList.contains("protyle-action__menu")) return;
        control.setAttribute("role", "button");
        control.tabIndex = language && locked ? -1 : 0;
        if (language) {
            control.setAttribute("aria-disabled", String(locked));
            control.setAttribute("aria-label", [window.scribli.languages.language, control.textContent].filter(Boolean).join(": "));
        } else control.setAttribute("aria-label", window.scribli.languages[copy ? "copy" : "more"]);
    });
};

export const highlightRender = (element: Element, cdn = Constants.PROTYLE_CDN, zoom = 1) => {
    let codeElements: NodeListOf<Element>;
    let isPreview = false;
    if (element.classList.contains("code-block")) {
        codeElements = element.querySelectorAll(".hljs");
    } else {
        if (element.classList.contains("item__readme")) {
            // extension README
            codeElements = element.querySelectorAll("pre code");
            codeElements.forEach(item => {
                item.parentElement.setAttribute("linenumber", "false");
            });
        } else if (element.classList.contains("b3-typography")) {
            // preview & export html markdown
            codeElements = element.querySelectorAll(".code-block code");
            isPreview = true;
        } else {
            codeElements = element.querySelectorAll(".code-block .hljs");
        }
    }
    if (codeElements.length === 0) {
        return;
    }

    const editor = element.closest(".protyle-wysiwyg");
    if (editor) syncCodeActions(element, editor.getAttribute("data-readonly") === "true");
    setCodeTheme(cdn);

    addScript(`${cdn}/js/highlight.js/highlight.min.js?v=11.11.2`, "protyleHljsScript").then(() => {
        addScript(`${cdn}/js/highlight.js/third-languages.js?v=2.0.1`, "protyleHljsThirdScript").then(() => {
            codeElements.forEach((block: HTMLElement) => {
                if (block.getAttribute("data-render") === "true") {
                    return;
                }
                block.setAttribute("data-render", "true");
                const iconElements = block.parentElement.querySelectorAll(".protyle-icon");
                if (iconElements.length === 2) {
                    iconElements[0].setAttribute("aria-label", window.scribli.languages.copy);
                    iconElements[1].setAttribute("aria-label", window.scribli.languages.more);
                }
                const wbrElement = block.querySelector("wbr");
                let startIndex = 0;
                if (wbrElement) {
                    let previousSibling = wbrElement.previousSibling;
                    while (previousSibling) {
                        startIndex += previousSibling.textContent.length;
                        while (!previousSibling.previousSibling && previousSibling.parentElement.tagName !== "DIV") {
                            previousSibling = previousSibling.parentElement;
                        }
                        previousSibling = previousSibling.previousSibling;
                    }
                    wbrElement.remove();
                }

                let language;
                if (isPreview) {
                    language = block.parentElement.getAttribute("data-language"); // preview
                } else if (block.previousElementSibling) {
                    language = block.previousElementSibling.firstElementChild.textContent;
                } else {
                    // extension README
                    language = block.className.replace("language-", "");
                }
                if (!window.hljs.getLanguage(language)) {
                    language = "plaintext";
                }
                block.classList.add("hljs");
                const autoEnter = block.parentElement.getAttribute("linewrap");
                const ligatures = block.parentElement.getAttribute("ligatures");
                const lineNumber = block.parentElement.getAttribute("linenumber");
                const hljsElement = block.lastElementChild ? block.lastElementChild as HTMLElement : block;
                if (autoEnter === "true" || (autoEnter !== "false" && window.scribli.config.editor.codeLineWrap)) {
                    hljsElement.style.setProperty("white-space", "pre-wrap");
                    hljsElement.style.setProperty("word-break", "break-word");
                } else {
                    hljsElement.style.setProperty("white-space", "pre");
                    hljsElement.style.setProperty("word-break", "initial");
                }
                if (ligatures === "true" || (ligatures !== "false" && window.scribli.config.editor.codeLigatures)) {
                    hljsElement.style.fontVariantLigatures = "normal";
                } else {
                    hljsElement.style.fontVariantLigatures = "none";
                }
                const codeText = hljsElement.textContent;
                if (block.firstElementChild) {
                    if (!isPreview && (lineNumber === "true" || (lineNumber !== "false" && window.scribli.config.editor.codeSyntaxHighlightLineNum))) {
                        block.firstElementChild.className = "protyle-linenumber__rows";
                        block.firstElementChild.setAttribute("contenteditable", "false");
                        lineNumberRender(block, zoom);
                        block.style.display = "";
                    } else {
                        block.firstElementChild.className = "fn__none";
                        block.firstElementChild.innerHTML = "";
                        hljsElement.style.paddingLeft = "";
                        block.style.display = "block";
                    }
                }
                hljsElement.innerHTML = window.hljs.highlight(
                    codeText + (codeText.endsWith("\n") ? "" : "\n"), // 
                    {
                        language,
                        ignoreIllegals: true
                    }).value;
                if (wbrElement && getSelection().rangeCount > 0) {
                    focusByOffset(block, startIndex, startIndex);
                }
            });
        });
    });
};

export const lineNumberRender = (hljsElement: HTMLElement, zoom = 1) => {
    const lineNumber = hljsElement.parentElement.getAttribute("lineNumber");
    if (lineNumber === "false") {
        return;
    }
    if (!window.scribli.config.editor.codeSyntaxHighlightLineNum && lineNumber !== "true") {
        return;
    }
    const codeElement = hljsElement.lastElementChild as HTMLElement;
    if (hljsElement.firstElementChild.clientHeight === codeElement.clientHeight && codeElement.style.wordBreak !== "break-word") {
        return;
    }
    hljsElement.parentElement.style.lineHeight = `${((parseInt(hljsElement.parentElement.style.fontSize) || window.scribli.config.editor.fontSize) * 1.625 * 0.85).toFixed(0)}px`;
    const lineList = codeElement.textContent.split(/\r\n|\r|\n|\u2028|\u2029/g);
    if (lineList[lineList.length - 1] === "" && lineList.length > 1) {
        lineList.pop();
    }
    hljsElement.firstElementChild.innerHTML = `<span>${lineList.length}</span>`;
    codeElement.style.paddingLeft = `${hljsElement.firstElementChild.clientWidth + 16}px`;
    let lineNumberHTML = "";
    if (codeElement.style.wordBreak === "break-word") {
        const codeElementStyle = window.getComputedStyle(codeElement);
        const lineNumberTemp = document.createElement("div");
        lineNumberTemp.className = "hljs";
        lineNumberTemp.innerHTML = `<div contenteditable="true" style="padding-left:${codeElement.style.paddingLeft};
width: ${codeElement.getBoundingClientRect().width / zoom}px;
white-space:${codeElementStyle.whiteSpace};
word-break:${codeElementStyle.wordBreak};
font-variant-ligatures:${codeElementStyle.fontVariantLigatures};
font-family:${codeElementStyle.fontFamily};
font-size:${codeElementStyle.fontSize};
line-height:${codeElementStyle.lineHeight};
font-weight:${codeElementStyle.fontWeight};
padding-right:0;max-height: none;box-sizing: border-box;position: absolute;padding-top:0 !important;padding-bottom:0 !important;min-height:auto !important;"></div>`;
        lineNumberTemp.firstElementChild.innerHTML = lineList.map(line =>
            `<div>${line.trim() ? escapeHtml(line) : "&nbsp;" }</div>`
        ).join("");
        hljsElement.insertAdjacentElement("afterend", lineNumberTemp);

        const childNodes = lineNumberTemp.firstElementChild.children;
        for (let i = 0; i < childNodes.length; i++) {
            lineNumberHTML += `<span style="height:${childNodes[i].clientHeight}px"></span>`;
        }
        lineNumberTemp.remove();
    } else {
        lineNumberHTML = "<span></span>".repeat(lineList.length);
    }
    hljsElement.firstElementChild.innerHTML = lineNumberHTML;
    // 
    if (hljsElement.scrollHeight > hljsElement.clientHeight) {
        if (getSelection().rangeCount > 0) {
            const range = getSelection().getRangeAt(0);
            if (hljsElement.contains(range.startContainer)) {
                const brElement = document.createElement("br");
                range.insertNode(brElement);
                brElement.scrollIntoView({block: "nearest"});
                brElement.remove();
            }
        }
    }
};
