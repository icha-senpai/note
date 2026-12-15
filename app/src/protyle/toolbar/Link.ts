import {ToolbarItem} from "./ToolbarItem";
import {linkMenu} from "../../menus/protyle";
import {hasClosestBlock, hasClosestByAttribute} from "../util/hasClosest";
import {readClipboard} from "../util/compatibility";
import {Constants} from "../../constants";
import {genLinkText, resolveLinkDest} from "./util";

export class Link extends ToolbarItem {
    public element: HTMLElement;
    private request = 0;

    constructor(protyle: IProtyle, menuItem: IMenuItem) {
        super(protyle, menuItem);
        this.element.addEventListener("click", async (event: MouseEvent & { changedTouches: MouseEvent[] }) => {
            protyle.toolbar.element.classList.add("fn__none");
            event.stopPropagation();

            const range = protyle.toolbar.range;
            const request = ++this.request;
            const nodeElement = hasClosestBlock(range.startContainer);
            if (!nodeElement || protyle.disabled) {
                return;
            }
            const selection = range.cloneRange();
            const original = nodeElement.textContent;
            const aElement = hasClosestByAttribute(range.startContainer, "data-type", "a");
            if (aElement) {
                linkMenu(protyle, aElement);
                return;
            }

            let dataHref = "";
            let dataText = range.toString().trim().replace(Constants.ZWSP, "");
            let showMenu = false;
            try {
                dataHref = protyle.lute.GetLinkDest(dataText);
                if (!dataHref) {
                    const clipObject = await readClipboard();
                    const html = clipObject.textHTML || protyle.lute.Md2BlockDOM(clipObject.textPlain);
                    if (html) {
                        const tempElement = document.createElement("template");
                        tempElement.innerHTML = html;
                        const linkElement = tempElement.content.querySelector('span[data-type~="a"], a');
                        if (linkElement) {
                            dataText = dataText || linkElement.textContent;
                            dataHref = linkElement.getAttribute("data-href") || linkElement.getAttribute("href");
                        }
                    }
                    if (!dataHref) {
                        dataHref = resolveLinkDest(clipObject.textPlain, protyle.lute);
                    }
                    if (!dataHref) {
                        // 360
                        const lastSpace = clipObject.textPlain.lastIndexOf(" ");
                        if (lastSpace > -1) {
                            dataHref = protyle.lute.GetLinkDest(clipObject.textPlain.substring(lastSpace));
                            if (dataHref && !dataText) {
                                dataText = clipObject.textPlain.substring(0, lastSpace);
                            }
                        }
                    }
                    if (dataHref && !dataText) {
                        dataText = genLinkText(dataHref, true, true);
                        showMenu = true;
                    }
                }
            } catch (e) {
                console.log(e);
            }
            const active = getSelection();
            const current = active.rangeCount ? active.getRangeAt(0) : null;
            if (request !== this.request || protyle.disabled || !nodeElement.isConnected || original !== nodeElement.textContent ||
                !current || current.compareBoundaryPoints(Range.START_TO_START, selection) !== 0 ||
                current.compareBoundaryPoints(Range.END_TO_END, selection) !== 0 ||
                document.activeElement.closest(".protyle-util, #commonMenu") ||
                document.activeElement.closest(".b3-dialog") !== nodeElement.closest(".b3-dialog")) return;
            protyle.toolbar.range = selection;
            const linkElements = protyle.toolbar.setInlineMark(protyle, "a", "range", {
                type: "a",
                color: dataHref + (dataText ? Constants.ZWSP + dataText : "")
            });
            if (showMenu && linkElements?.length) {
                linkMenu(protyle, linkElements[0] as HTMLElement, true);
            }
        });
    }
}
