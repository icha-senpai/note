import {hideElements} from "../ui/hideElements";
import {getPadding, setPadding} from "../ui/initUI";
import {hasClosestBlock, hasClosestByClassName} from "./hasClosest";
import {Constants} from "../../constants";
import {lineNumberRender} from "../render/highlightRender";
import {getAllModels} from "../../layout/getAll";
import {stickyRow} from "../render/av/row";

let pendingPadding = 0;
export const scheduleEditorPadding = () => {
    if (pendingPadding) return;
    pendingPadding = requestAnimationFrame(() => {
        pendingPadding = 0;
        getAllModels().editor.forEach(item => {
            const protyle = item.editor?.protyle;
            if (!protyle?.wysiwyg || !protyle.element.clientWidth) return;
            const panel = protyle.toolbar?.subElement;
            if (panel?.offsetWidth && panel.querySelector(".protyle-util__scroll textarea")) {
                const rect = panel.getBoundingClientRect();
                if (rect.width > window.innerWidth - 16) {
                    panel.style.width = `${window.innerWidth - 16}px`;
                    protyle.toolbar.subElementResizeCB?.();
                }
                if (rect.right > window.innerWidth) panel.style.left = `${Math.max(0, window.innerWidth - panel.offsetWidth - 8)}px`;
                if (rect.bottom > window.innerHeight) panel.style.top = `${Math.max(0, window.innerHeight - panel.offsetHeight - 8)}px`;
            }
            const padding = getPadding(protyle);
            const style = protyle.wysiwyg.element.style;
            if (parseFloat(style.paddingLeft) > padding.left || parseFloat(style.paddingRight) > padding.right) {
                // Keep the old measured width for chart and code layout after resizing settles.
                setPadding(protyle, true);
            }
        });
    });
};

export const clearBeforeResizeTop = () => {
    getAllModels().editor.forEach((item) => {
        if (item.editor && item.editor.protyle &&
            item.element.parentElement && !item.element.classList.contains("fn__none")) {
            item.editor.protyle.wysiwyg.element.querySelector("[data-resize-top]")?.removeAttribute("data-resize-top");
        }
    });
};

export const recordBeforeResizeTop = () => {
    getAllModels().editor.forEach((item) => {
        if (item.editor && item.editor.protyle &&
            item.element.parentElement && !item.element.classList.contains("fn__none")) {
            item.editor.protyle.wysiwyg.element.querySelector("[data-resize-top]")?.removeAttribute("data-resize-top");
            const contentRect = item.editor.protyle.contentElement.getBoundingClientRect();
            let topElement = document.elementFromPoint(contentRect.left + (contentRect.width / 2), contentRect.top);
            if (hasClosestByClassName(topElement, "b3-menu")) {
                window.scribli.menus.menu.remove();
                topElement = document.elementFromPoint(contentRect.left + (contentRect.width / 2), contentRect.top);
            }
            if (!topElement) {
                topElement = document.elementFromPoint(contentRect.left + (contentRect.width / 2), contentRect.top + 17);
            }
            if (!topElement) {
                return;
            }
            topElement = hasClosestBlock(topElement) as HTMLElement;
            if (!topElement) {
                return;
            }
            topElement.setAttribute("data-resize-top", (contentRect.top - topElement.getBoundingClientRect().top).toString());
        }
    });
};

export const resize = (protyle: IProtyle) => {
    hideElements(["gutterOnly"], protyle);
    const abs = setPadding(protyle);
    const MIN_ABS = 4;
    setTimeout(() => {
        if (protyle.scroll && protyle.scroll.element.parentElement.getAttribute("style")) {
            protyle.scroll.element.parentElement.setAttribute("style", `--b3-dynamicscroll-width:${Math.min(protyle.contentElement.clientHeight - 49, 200)}px`);
        }
        if (!protyle.disabled) {
            protyle.wysiwyg.element.querySelectorAll(".av").forEach((item: HTMLElement) => {
                if (item.querySelector(".av__scroll")) {
                    stickyRow(item, protyle.contentElement, "all");
                }
            });
        }
        if (abs.width > MIN_ABS || isNaN(abs.width)) {
            if (typeof window.echarts !== "undefined") {
                protyle.wysiwyg.element.querySelectorAll('[data-subtype="echarts"], [data-subtype="mindmap"]').forEach((chartItem: HTMLElement) => {
                    const chartInstance = window.echarts.getInstanceById(chartItem.querySelector("[_echarts_instance_]").getAttribute("_echarts_instance_"));
                    if (chartInstance) {
                        chartInstance.resize();
                    }
                });
            }
        }
        protyle.wysiwyg.element.querySelectorAll(".code-block .protyle-linenumber__rows").forEach((item: HTMLElement) => {
            if ((item.nextElementSibling as HTMLElement).style.wordBreak === "break-word") {
                lineNumberRender(item.parentElement);
            }
        });
        const topElement = protyle.wysiwyg.element.querySelector("[data-resize-top]");
        if (topElement) {
            topElement.scrollIntoView();
            protyle.contentElement.scrollTop += parseInt(topElement.getAttribute("data-resize-top"));
            topElement.removeAttribute("data-resize-top");
        }
    }, Constants.TIMEOUT_TRANSITION + 100);
};
