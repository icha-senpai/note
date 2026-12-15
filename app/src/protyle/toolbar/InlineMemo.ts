import {ToolbarItem} from "./ToolbarItem";
import {hasClosestBlock, hasClosestByAttribute} from "../util/hasClosest";

export class InlineMemo extends ToolbarItem {
    public element: HTMLElement;

    constructor(protyle: IProtyle, menuItem: IMenuItem) {
        super(protyle, menuItem);
        this.element.addEventListener("click", async (event: MouseEvent & { changedTouches: MouseEvent[] }) => {
            protyle.toolbar.element.classList.add("fn__none");
            event.stopPropagation();

            const range = protyle.toolbar.range;
            // Windows word selection can include a separate trailing space after a formatted word.
            if (!range.toString().trim()) return;
            if (range.endContainer.nodeType === Node.TEXT_NODE) {
                const end = range.endContainer.textContent.slice(0, range.endOffset).trimEnd().length;
                if (end === 0 && range.endOffset > 0) range.setEndBefore(range.endContainer);
                else if (end < range.endOffset) range.setEnd(range.endContainer, end);
            }
            const nodeElement = hasClosestBlock(range.startContainer);
            if (!nodeElement) {
                return;
            }
            const memoElement = hasClosestByAttribute(range.startContainer, "data-type", "inline-memo");
            if (memoElement && memoElement.textContent === range.toString()) {
                // 
                protyle.toolbar.showRender(protyle, memoElement);
                return;
            }

            protyle.toolbar.setInlineMark(protyle, "inline-memo", "range", {
                type: "inline-memo",
            });
        });
    }
}
