import {selectColorStyle, selectColorBackground} from "../../../../util/color";
import {hasClosestByAttribute, hasClosestByClassName} from "../../../util/hasClosest";
import {getPageSize, PageRequest} from "../groups";
import {fetchSyncPost} from "../../../../util/fetch";
import {Constants} from "../../../../constants";
import {avRender, genTabHeaderHTML} from "../render";
import {afterRenderGallery, captureCardFocus, getExpandedCards, renderGallery} from "../gallery/render";
import {escapeAttr, escapeHtml} from "../../../../util/escape";
import {getRowHTML} from "../row";
import {getBodyVirtualData, getPagingWindow} from "../virtualScroll";
import {beginAVRender, getAVLocateParams, isCurrentAVRender, prepareAVLocate} from "../locate";
import {captureColumnEditors, getKanbanColumnActionsHTML, getKanbanColumnTitleHTML} from "./columns";
import {showAVSearchError} from "../search";

interface IIds {
    groupId: string,
    fieldId: string,
}

const isUncategorizedGroup = (group: IAVView) => ["select", "mSelect"].includes(group.groupKey.type) &&
    group.groupValue.text?.content === "_@default@_";

const getKanbanTitleHTML = (group: IAVView, counter: number, editable: boolean) => {
    let nameHTML = "";
    if (["mSelect", "select"].includes(group.groupValue.type)) {
        group.groupValue.mSelect.forEach((item) => {
            nameHTML += `<span class="b3-chip" style="${selectColorStyle(item.color)}">${escapeHtml(item.content)}</span>`;
        });
    } else if (group.groupValue.type === "checkbox") {
        nameHTML = `<svg style="width:calc(1.625em - 12px);height:calc(1.625em - 12px);margin: 4px 0;float: left;"><use xlink:href="#icon${group.groupValue.checkbox.checked ? "Check" : "Uncheck"}"></use></svg>`;
    } else {
        nameHTML = escapeHtml(isUncategorizedGroup(group) ? window.scribli.languages.kanbanUncategorized : group.name);
    }
    const column = getKanbanColumnTitleHTML(group, nameHTML, editable);
    return `<div class="av__group-title">
    ${column.title}
    ${(!counter || counter === 0) ? '<span class="fn__space"></span>' : `<span aria-label="${window.scribli.languages.entryNum}" data-position="north" class="av__group-counter ariaLabel">${counter}</span>`}
    <span class="fn__flex-1"></span>
    ${column.menu}
    <span class="av__group-icon av__group-icon--hover ariaLabel" data-type="av-add-top" data-position="north" aria-label="${window.scribli.languages.newRow}"><svg><use xlink:href="#iconAdd"></use></svg></span>
</div>`;
};

const getKanbanHTML = (data: IAVKanban, e: HTMLElement, virtualData: IAVVirtualData) => {
    let galleryHTML = "";
    // body
    data.cards.find((item: IAVGalleryItem, rowIndex: number) => {
        if (virtualData && typeof virtualData.renderedEnd === "number") {
            if (rowIndex === 0) {
                e.setAttribute(Constants.ATTRIBUTE_V_SCROLL, "true");
            }
            if (rowIndex > virtualData.renderedEnd) {
                return true;
            }
            if (rowIndex < virtualData.renderedStart) {
                return;
            }
        } else if (rowIndex > 99) {
            e.setAttribute(Constants.ATTRIBUTE_V_SCROLL, "true");
            return true;
        }
        galleryHTML += getRowHTML({data, row: item, rowIndex: rowIndex + (virtualData?.rowOffset || 0), type: "kanban"});
        return false;
    });
    galleryHTML += `<div class="av__gallery-add" data-type="av-add-bottom"><svg class="svg"><use xlink:href="#iconAdd"></use></svg><span class="fn__space"></span>${window.scribli.languages.newRow}</div>`;
    return `<div class="av__gallery av__gallery--small">
    ${virtualData?.topSpacerHeight ? `<div class="av__spacer" style="height: ${virtualData.topSpacerHeight}px;"></div>` : ""}${galleryHTML}
</div>
<div class="av__gallery-load${data.cardCount > data.cards.length ? "" : " fn__none"}">
    <button class="b3-button av__button" data-type="av-load-more">
        <svg><use xlink:href="#iconArrowDown"></use></svg>
        <span>${window.scribli.languages.loadMore}</span>
        <svg data-type="set-page-size" data-size="${data.pageSize}"><use xlink:href="#iconMore"></use></svg>
    </button>
</div>`;
};

export const renderKanban = async (options: {
    pageRequest?: PageRequest,
    blockElement: HTMLElement,
    protyle: IProtyle,
    cb?: (data: IAV) => void,
    renderAll: boolean,
    data?: IAV,
}) => {
    const renderToken = beginAVRender(options.blockElement);
    const searchInputElement = options.blockElement.querySelector('[data-type="av-search"]') as HTMLInputElement;
    const selectItemIds: IIds[] = [];
    options.blockElement.querySelectorAll(".av__gallery-item--select").forEach(galleryItem => {
        const fieldId = galleryItem.getAttribute("data-id");
        if (fieldId) {
            selectItemIds.push({
                groupId: (hasClosestByClassName(galleryItem, "av__body") as HTMLElement).dataset.groupId || "",
                fieldId
            });
        }
    });
    const pageSizes: { [key: string]: string } = {};
    const virtualData: { [key: string]: IAVVirtualData } = {};
    options.blockElement.querySelectorAll(".av__body").forEach((item: HTMLElement) => {
        pageSizes[item.dataset.groupId || "unGroup"] = item.dataset.pageSize;
        const paging = getPagingWindow(item);
        if (paging) virtualData[item.dataset.groupId] = paging;
        if (!options.renderAll || item.dataset.avLocateWindow === "true") {
            return;
        }
        if (!item.querySelector(".av__gallery-item") || options.blockElement.getAttribute(Constants.ATTRIBUTE_V_SCROLL) !== "true") {
            return;
        }
        const firstItem = item.querySelector(".av__gallery-item:not([data-type=ghost])") as HTMLElement;
        if (!firstItem) {
            return;
        }
        const firstItemIndex = parseInt(firstItem.getAttribute("data-index"));
        virtualData[item.getAttribute("data-group-id")] = getBodyVirtualData(item, ".av__gallery-add", firstItemIndex);
    });
    const resetData = {
        isSearching: searchInputElement && document.activeElement === searchInputElement,
        query: searchInputElement?.textContent || "",
        alignSelf: options.blockElement.style.alignSelf,
        oldOffset: options.protyle.contentElement.scrollTop,
        editIds: [] as IIds[],
        selectItemIds,
        pageSizes,
        left: options.blockElement.querySelector(".av__kanban")?.scrollLeft,
        virtualData
    };
    if (options.blockElement.firstElementChild.innerHTML === "") {
        options.blockElement.style.alignSelf = "";
        options.blockElement.firstElementChild.outerHTML = `<div class="av__kanban fn__flex">
    <span style="width: 260px;height: 178px;" class="av__pulse"></span>
    <span style="width: 260px;height: 178px;" class="av__pulse"></span>
    <span style="width: 260px;height: 178px;" class="av__pulse"></span>
</div>`;
    }
    const created = options.protyle.options.history?.created;
    const snapshot = options.protyle.options.history?.snapshot;

    let data: IAV = options.data;
    if (!data) {
        const avPageSize = getPageSize(options.blockElement, options.pageRequest);
        const locateParams = getAVLocateParams(options.blockElement, !created && !snapshot);
        const response = await fetchSyncPost(created ? "/api/av/renderHistoryAttributeView" : (snapshot ? "/api/av/renderSnapshotAttributeView" : "/api/av/renderAttributeView"), {
            id: options.blockElement.getAttribute("data-av-id"),
            created,
            snapshot,
            pageSize: avPageSize.unGroupPageSize,
            groupPaging: avPageSize.groupPageSize,
            viewID: locateParams?.viewID || options.blockElement.getAttribute(Constants.CUSTOM_SY_AV_VIEW) || "",
            query: resetData.query.trim(),
            blockID: options.blockElement.getAttribute("data-node-id"),
            targetItemID: locateParams?.targetItemID || "",
            targetGroupID: locateParams?.targetGroupID || "",
        });
        if (!isCurrentAVRender(options.blockElement, renderToken) ||
            (searchInputElement && searchInputElement.textContent !== resetData.query)) return;
        resetData.isSearching = searchInputElement && document.activeElement === searchInputElement;
        if (response.code || !response.data?.view) {
            if (!showAVSearchError(options.blockElement, response.msg)) {
                options.blockElement.firstElementChild.textContent = response.msg || window.scribli.languages.branchUnavailable;
            }
            return;
        }
        data = response.data;
    }
    if (!isCurrentAVRender(options.blockElement, renderToken)) {
        return;
    }
    resetData.editIds = getExpandedCards(options.blockElement);
    resetData.oldOffset = options.protyle.contentElement.scrollTop;
    options.blockElement.querySelector("[data-search-error]")?.remove();
    if (options.blockElement.querySelector<HTMLElement>(".av__views .item--focus")?.dataset.id !== data.viewID) {
        options.renderAll = true;
    }
    prepareAVLocate(options.blockElement, data, resetData);
    if ("columns" in data.view) {
        options.blockElement.setAttribute("data-av-type", data.viewType);
        avRender(options.blockElement, options.protyle, options.cb, options.renderAll, data);
        return;
    }
    if (data.viewType === "gallery") {
        options.blockElement.setAttribute("data-av-type", data.viewType);
        renderGallery({
            blockElement: options.blockElement,
            protyle: options.protyle,
            cb: options.cb,
            renderAll: options.renderAll,
            data
        });
        return;
    }
    const view = data.view as IAVKanban;
    const editable = !created && !snapshot &&
        !hasClosestByAttribute(options.blockElement, "data-type", "NodeBlockQueryEmbed");
    let bodyHTML = "";
    let isSelectGroup = false;
    view.groups.forEach((group: IAVKanban) => {
        if (group.groupHidden === 0 && (!isUncategorizedGroup(group) || group.cardCount > 0)) {
            let selectBg = "";
            if (group.fillColBackgroundColor) {
                if (["mSelect", "select"].includes(group.groupValue.type)) {
                    isSelectGroup = true;
                }
                if (isSelectGroup) {
                    if (group.groupValue.mSelect && group.groupValue.mSelect.length > 0) {
                        selectBg = `style="--b3-av-kanban-background:${selectColorBackground(group.groupValue.mSelect[0].color)};"`;
                    } else {
                        selectBg = 'style="--b3-av-kanban-background: var(--b3-border-color);"';
                    }
                }
            }
            bodyHTML += `<div class="av__kanban-group${group.cardSize === 0 ? " av__kanban-group--small" : (group.cardSize === 2 ? " av__kanban-group--big" : "")}"${selectBg}>
    ${getKanbanTitleHTML(group, group.cardCount, editable)}
    <div data-group-id="${escapeAttr(escapeHtml(group.id))}" data-page-size="${group.pageSize}" data-dtype="${escapeAttr(escapeHtml(group.groupKey.type))}" data-content="${escapeAttr(escapeHtml(group.groupValue.text?.content || ""))}"${virtualData[group.id]?.locate ? ' data-av-locate-window="true"' : ""} class="av__body">${getKanbanHTML(group, options.blockElement, virtualData[group.id])}</div>
</div>`;
        }
    });
    const restoreFocus = captureCardFocus(options.blockElement);
    const restoreEditors = captureColumnEditors(options.blockElement);
    if (options.renderAll) {
        options.blockElement.firstElementChild.outerHTML = `<div class="av__container fn__block">
    ${genTabHeaderHTML(data, resetData.isSearching || !!resetData.query, !options.protyle.disabled && !hasClosestByAttribute(options.blockElement, "data-type", "NodeBlockQueryEmbed"))}
    <div class="av__kanban-tools">${getKanbanColumnActionsHTML(data, editable)}</div>
    <div class="av__kanban${isSelectGroup ? " av__kanban--bg" : ""}">
        ${bodyHTML}
    </div>
    <div class="av__cursor" contenteditable="true">${Constants.ZWSP}</div>
</div>`;
    } else {
        const tools = options.blockElement.querySelector(".av__kanban-tools");
        if (tools) { tools.innerHTML = getKanbanColumnActionsHTML(data, editable); }
        const kanbanElement = options.blockElement.querySelector(".av__kanban");
        kanbanElement.innerHTML = bodyHTML;
        if (isSelectGroup) {
            kanbanElement.classList.add("av__kanban--bg");
        } else {
            kanbanElement.classList.remove("av__kanban--bg");
        }
    }
    afterRenderGallery({
        resetData,
        renderAll: options.renderAll,
        data,
        cb: options.cb,
        protyle: options.protyle,
        blockElement: options.blockElement,
    });
    restoreFocus?.();
    restoreEditors();
    if (view.hideAttrViewName) {
        options.blockElement.querySelector(".av__kanban").classList.add("av__gallery--top");
    }
};
