import {Menu} from "../../../plugin/Menu";
import {getColIconByType} from "./col";
import {transaction} from "../../wysiwyg/transaction";
import {setPosition} from "../../../util/setPosition";
import {unicode2Emoji} from "../../../emoji";
import {getFieldsByData} from "./view";
import {Constants} from "../../../constants";
import {escapeHtml} from "../../../util/escape";

export const addSort = (options: {
    data: IAV,
    rect: DOMRect,
    menuElement: HTMLElement,
    tabRect: DOMRect,
    avId: string,
    protyle: IProtyle,
    blockID: string,
}) => {
    const menu = new Menu(Constants.MENU_AV_ADD_SORT);
    const fields = getFieldsByData(options.data);
    fields.forEach((column) => {
        let hasSort = false;

        if (column.type === "lineNumber") {
            hasSort = true;
        } else {
            options.data.view.sorts.find((sort) => {
                if (sort.column === column.id) {
                    hasSort = true;
                    return true;
                }
            });
        }

        if (!hasSort) {
            menu.addItem({
                label: escapeHtml(column.name),
                iconHTML: column.icon ? unicode2Emoji(column.icon, "b3-menu__icon", true) : `<svg class="b3-menu__icon"><use xlink:href="#${getColIconByType(column.type)}"></use></svg>`,
                click: () => {
                    const oldSorts = options.data.view.sorts;
                    options.data.view.sorts = [...oldSorts, {
                        column: column.id,
                        order: "ASC",
                    }];
                    transaction(options.protyle, [{
                        action: "setAttrViewSorts",
                        avID: options.data.id,
                        data: options.data.view.sorts,
                        blockID: options.blockID,
                    }], [{
                        action: "setAttrViewSorts",
                        avID: options.data.id,
                        data: oldSorts,
                        blockID: options.blockID,
                    }]);
                    options.menuElement.innerHTML = getSortsHTML(fields, options.data.view.sorts);
                    bindSortsEvent(options.protyle, options.menuElement, options.data, options.blockID);
                    setPosition(options.menuElement, options.tabRect.right - options.menuElement.clientWidth, options.tabRect.bottom, options.tabRect.height, 0, true);
                }
            });
        }
    });
    menu.open({
        x: options.rect.left,
        y: options.rect.bottom,
        h: options.rect.height,
    });
};

export const bindSortsEvent = (protyle: IProtyle, menuElement: HTMLElement, data: IAV, blockID: string) => {
    const fields = menuElement.querySelectorAll<HTMLSelectElement>("select[data-sort-field]");
    const updateChoices = () => {
        fields.forEach(field => {
            Array.from(field.options).forEach(option => {
                option.disabled = field.value !== option.value && data.view.sorts.some(sort => sort.column === option.value);
            });
        });
    };
    updateChoices();
    menuElement.querySelectorAll("select").forEach((item: HTMLSelectElement) => {
        item.addEventListener("change", () => {
            const colId = item.parentElement.getAttribute("data-id");
            const oldSort = data.view.sorts;
            const index = oldSort.findIndex(sort => sort.column === colId);
            if (index < 0) return;
            const changeField = item.hasAttribute("data-sort-field");
            if (changeField && oldSort.some(sort => sort.column === item.value)) {
                item.value = colId;
                return;
            }
            const next = oldSort.slice();
            next[index] = changeField ? {...next[index], column: item.value} :
                {...next[index], order: item.value as "ASC" | "DESC"};
            data.view.sorts = next;
            item.parentElement.dataset.id = next[index].column;
            updateChoices();
            transaction(protyle, [{
                action: "setAttrViewSorts",
                avID: data.id,
                data: data.view.sorts,
                blockID
            }], [{
                action: "setAttrViewSorts",
                avID: data.id,
                data: oldSort,
                blockID
            }]);
        });
    });
};

export const getSortsHTML = (columns: IAVColumn[], sorts: IAVSort[]) => {
    const sortable = columns.filter(column => column.type !== "lineNumber");
    let html = "";
    const genSortItem = (id: string) => {
        let sortHTML = "";
        sortable.forEach((item) => {
            sortHTML += `<option value="${item.id}" ${item.id === id ? "selected" : ""}>${item.icon ? unicode2Emoji(item.icon) : ""}${escapeHtml(item.name)}</option>`;
        });
        return sortHTML;
    };
    sorts.forEach((item: IAVSort, index) => {
        html += `<div draggable="true" class="b3-menu__item" data-id="${item.column}">
    <svg class="b3-menu__icon fn__grab"><use xlink:href="#iconDrag"></use></svg>
    <select data-sort-field aria-label="${window.scribli.languages.sortField}" class="b3-select fn__flex-1" style="margin: 4px 0;min-width:0">
        ${genSortItem(item.column)}
    </select>
    <span class="fn__space"></span>
    <select aria-label="${window.scribli.languages.sortDirection}" class="b3-select" style="margin: 4px 0">
        <option value="ASC" ${item.order === "ASC" ? "selected" : ""}>${window.scribli.languages.asc}</option>
        <option value="DESC" ${item.order === "DESC" ? "selected" : ""}>${window.scribli.languages.desc}</option>
    </select>
    ${sorts.length > 1 ? `<button class="block__icon block__icon--show" data-type="sortUp" aria-label="${window.scribli.languages.moveToUp}" ${index === 0 ? "disabled" : ""}><svg><use xlink:href="#iconUp"></use></svg></button>
    <button class="block__icon block__icon--show" data-type="sortDown" aria-label="${window.scribli.languages.moveToDown}" ${index === sorts.length - 1 ? "disabled" : ""}><svg><use xlink:href="#iconDown"></use></svg></button>` : ""}
    <button class="block__icon block__icon--show" aria-label="${window.scribli.languages.removeSort}" data-type="removeSort"><svg><use xlink:href="#iconTrashcan"></use></svg></button>
</div>`;
    });
    return `<div class="b3-menu__items">
<button class="b3-menu__item" data-type="go-config">
    <span class="block__icon" style="padding: 8px;margin-left: -4px;" data-type="go-config">
        <svg><use xlink:href="#iconLeft"></use></svg>
    </span>
    <span class="b3-menu__label ft__center">${window.scribli.languages.sort}</span>
</button>
<button class="b3-menu__separator"></button>
${html}
<button class="b3-menu__item${sortable.some(field => !sorts.some(sort => sort.column === field.id)) ? "" : " fn__none"}" data-type="addSort">
    <svg class="b3-menu__icon"><use xlink:href="#iconAdd"></use></svg>
    <span class="b3-menu__label">${window.scribli.languages.addSort}</span>
</button>
<button class="b3-menu__item b3-menu__item--warning${html ? "" : " fn__none"}" data-type="removeSorts">
    <svg class="b3-menu__icon"><use xlink:href="#iconTrashcan"></use></svg>
    <span class="b3-menu__label">${window.scribli.languages.removeSorts}</span>
</button>
</div>`;
};
