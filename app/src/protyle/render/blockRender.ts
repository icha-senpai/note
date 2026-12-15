import {hasClosestByAttribute} from "../util/hasClosest";
import {fetchSyncPost} from "../../util/fetch";
import {processRender} from "../util/processCode";
import {highlightRender} from "./highlightRender";
import {genBreadcrumb, improveBreadcrumbAppearance} from "../wysiwyg/renderBacklink";
import {avRender} from "./av/render";
import {genRenderFrame} from "./util";
import {isEncryptedBox} from "../../util/pathName";
import {renderReusableEmbed} from "./reusableEmbed";

const requests = new WeakMap<HTMLElement, symbol>();

const enableEmbedActions = (container: Element) => {
    container.querySelectorAll<HTMLElement>(":scope > .protyle-icons > .protyle-icon").forEach(button => {
        button.tabIndex = 0;
        button.contentEditable = "false";
        button.setAttribute("role", "button");
        button.onkeydown = event => {
            if (event.key === "Escape") {
                const panel = window.scribli.blockPanels.find(item => item.targetElement === button && item.element.dataset.pin === "false");
                if (!panel) return;
                event.stopPropagation();
                event.preventDefault();
                panel.destroy();
                button.focus({preventScroll: true});
                return;
            }
            event.stopPropagation();
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                if (!event.repeat) button.click();
            }
        };
        button.onkeyup = event => event.stopPropagation();
    });
};

export const blockRender = (protyle: IProtyle, element: Element, top?: number, onEmbedRender?: () => void) => {
    let blockElements: Element[] = [];
    if (element.getAttribute("data-type") === "NodeBlockQueryEmbed" && element.getAttribute("data-render") !== "true") {
        blockElements = [element];
    } else {
        blockElements = Array.from(element.querySelectorAll('[data-type="NodeBlockQueryEmbed"]:not([data-render="true"])'));
    }
    if (blockElements.length === 0) {
        return;
    }
    blockElements.forEach((item: HTMLElement) => {
        const token = Symbol();
        requests.set(item, token);
        item.setAttribute("data-render", "true");
        genRenderFrame(item);
        if (item.childElementCount > 3) {
            item.style.height = (item.clientHeight - 4) + "px";
            for (let i = 1; i < item.children.length - 1; i++) {
                if (!item.children[i].classList.contains("protyle-cursor")) {
                    item.children[i].remove();
                    i--;
                }
            }
        }
        const content = Lute.UnEscapeHTMLStr(item.getAttribute("data-content"));
        if (content.startsWith("/*scribli-embed-v1*/")) {
            renderReusableEmbed(protyle, item, onEmbedRender);
            return;
        }
        enableEmbedActions(item);
        item.querySelector(":scope > .protyle-icons .protyle-action__edit")?.classList.toggle("fn__none", !!protyle.disabled);
        item.querySelector(":scope > .protyle-icons .protyle-action__reload svg")?.classList.add("fn__rotate");
        const popover = item.querySelector(':scope > .protyle-icons [data-action="openFloat"]');
        popover?.removeAttribute("data-id");
        popover?.classList.add("fn__none");
        const finish = (blocks: Parameters<typeof renderEmbed>[0], error?: string) => {
            if (requests.get(item) !== token) return;
            renderEmbed(blocks, protyle, item, top, error, onEmbedRender);
        };
        const query = async (url: string, args: object) => {
            if (requests.get(item) !== token) return;
            let response: IWebSocketData;
            try {
                response = await fetchSyncPost(url, args);
            } catch {
                finish([], window.scribli.languages.embedQueryFailed);
                return;
            }
            if (response?.code !== 0 || !(response.data?.blocks === null || Array.isArray(response.data?.blocks))) {
                finish([], response?.msg || window.scribli.languages.embedQueryFailed);
            } else {
                finish(response.data.blocks || []);
            }
        };
        let breadcrumb: boolean | string = item.getAttribute("breadcrumb");
        if (breadcrumb) {
            breadcrumb = breadcrumb === "true";
        } else {
            breadcrumb = window.scribli.config.editor.embedBlockBreadcrumb;
        }

        if (content.startsWith("//!js")) {
            try {
                const includeIDs = new Function(
                    "fetchSyncPost",
                    "item",
                    "protyle",
                    "top",
                    content)(fetchSyncPost, item, protyle, top);
                const resolve = (ids: unknown) => {
                    if (!Array.isArray(ids)) return;
                    void query("/api/search/getEmbedBlock", {
                        embedBlockID: item.getAttribute("data-node-id"),
                        includeIDs: ids,
                        headingMode: ["0", "1", "2"].includes(item.getAttribute("custom-heading-mode")) ? parseInt(item.getAttribute("custom-heading-mode")) : window.scribli.config.editor.headingEmbedMode,
                        breadcrumb
                    });
                };
                if (includeIDs instanceof Promise) includeIDs.then(resolve, error => finish([], String(error)));
                else resolve(includeIDs);
            } catch (e) {
                finish([], String(e));
            }
        } else {
            void query("/api/search/searchEmbedBlock", {
                embedBlockID: item.getAttribute("data-node-id"),
                stmt: content,
                headingMode: ["0", "1", "2"].includes(item.getAttribute("custom-heading-mode")) ? parseInt(item.getAttribute("custom-heading-mode")) : window.scribli.config.editor.headingEmbedMode,
                excludeIDs: [item.getAttribute("data-node-id"), protyle.block.rootID],
                breadcrumb,
                notebook: isEncryptedBox(protyle.notebookId) ? protyle.notebookId : ""
            });
        }
    });
};

const renderEmbed = (blocks: {
    block: IBlock,
    blockPaths: IBreadcrumb[],
    allowChildOperation: boolean
}[], protyle: IProtyle, item: HTMLElement, top?: number, errorTip?: string, onEmbedRender?: () => void) => {
    const rotateElement = item.querySelector(".fn__rotate");
    if (rotateElement) {
        rotateElement.classList.remove("fn__rotate");
    }
    let html = "";
    blocks.forEach((blocksItem, index) => {
        let breadcrumbHTML = "";
        if (blocksItem.blockPaths.length !== 0) {
            breadcrumbHTML = genBreadcrumb(blocksItem.blockPaths, true);
        }
        let popover = "";
        if (index !== 0) {
            popover = `<div class="protyle-icons"><span data-id="${blocksItem.block.id}" data-action="openFloat" aria-label="${window.scribli.languages.refPopover}" data-position="4north" class="ariaLabel protyle-icon protyle-icon--last protyle-icon--first"><svg><use xlink:href="#iconPictureInPicture"></use></svg></span></div>`;
        } else {
            const popoverElement = item.querySelector(':scope > .protyle-icons [data-action="openFloat"]');
            if (popoverElement) {
                popoverElement.setAttribute("data-id", blocksItem.block.id);
                popoverElement.classList.remove("fn__none");
            }
        }
        const childOperationAttr = blocksItem.allowChildOperation ? " data-allow-child-operation=\"true\"" : "";
        html += `<div class="protyle-wysiwyg__embed" data-id="${blocksItem.block.id}"${childOperationAttr}>
${popover}${breadcrumbHTML}${blocksItem.block.content}
</div>`;
    });
    if (blocks.length > 0) {
        item.firstElementChild.insertAdjacentHTML("afterend", html);
        item.querySelectorAll(":scope > .protyle-wysiwyg__embed").forEach(enableEmbedActions);
        improveBreadcrumbAppearance(item.querySelector(".protyle-wysiwyg__embed"));
    } else {
        const status = document.createElement("div");
        status.className = "protyle-wysiwyg__embed ft__smaller ft__secondary b3-form__space--small";
        status.contentEditable = "false";
        status.setAttribute("role", errorTip ? "alert" : "status");
        status.textContent = errorTip || window.scribli.languages.executableBlockNoResults;
        if (errorTip) {
            const retry = document.createElement("button");
            retry.className = "b3-button b3-button--text";
            retry.textContent = window.scribli.languages.retry;
            retry.onkeydown = event => event.stopPropagation();
            retry.onclick = event => {
                event.stopPropagation();
                item.querySelector<HTMLElement>(":scope > .protyle-icons .protyle-action__reload")?.focus();
                item.removeAttribute("data-render");
                blockRender(protyle, item);
            };
            status.append(" ", retry);
        }
        item.firstElementChild.after(status);
    }

    processRender(item);
    highlightRender(item);
    avRender(item, protyle);
    if (top) {
        protyle.contentElement.scrollTop = top;
    }
    let maxDeep = 0;
    let deepEmbedElement: false | HTMLElement = item;
    while (maxDeep < 4 && deepEmbedElement) {
        deepEmbedElement = hasClosestByAttribute(deepEmbedElement.parentElement, "data-type", "NodeBlockQueryEmbed");
        maxDeep++;
    }
    if (maxDeep < 4) {
        item.querySelectorAll('[data-type="NodeBlockQueryEmbed"]').forEach(embedElement => {
            blockRender(protyle, embedElement, undefined, onEmbedRender);
        });
    }
    item.style.height = "";
    onEmbedRender?.();
};
