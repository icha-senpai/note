import {selectColorStyle} from "../../../util/color";
import {unicode2Emoji} from "../../../emoji";
import {getColIconByType} from "./col";
import {escapeAttr, escapeHtml} from "../../../util/escape";
import {transaction} from "../../wysiwyg/transaction";
import * as dayjs from "dayjs";
import {setPosition} from "../../../util/setPosition";
import {getFieldsByData} from "./view";
import {fetchSyncPost} from "../../../util/fetch";
import {Menu} from "../../../plugin/Menu";
import {objEquals} from "../../../util/functions";
import {Constants} from "../../../constants";

export interface PageRequest {
    body: HTMLElement;
    size: number;
}

export const getPageSize = (blockElement: Element, request?: PageRequest) => {
    const groupPageSize: {
        [key: string]: {
            pageSize: number
        }
    } = {};
    let unGroupPageSize: number;
    blockElement.querySelectorAll(".av__body").forEach((item: HTMLElement) => {
        const id = item.dataset.groupId;
        // Only the initiating request consumes the proposed size. A concurrent
        // render must continue using the last successful page.
        const pageSize = item === request?.body ? request.size : parseInt(item.dataset.pageSize);
        if (id) {
            groupPageSize[id] = {pageSize};
        } else if (!unGroupPageSize) {
            unGroupPageSize = pageSize;
        }
    });
    return {groupPageSize, unGroupPageSize};
};

interface GroupOptions {
    protyle: IProtyle;
    menuElement: HTMLElement;
    blockElement: Element;
    data: IAV;
}

const offerGroupRefresh = (options: GroupOptions, status: HTMLElement) => {
    const {menuElement, blockElement, data} = options;
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "b3-button b3-button--outline";
    refresh.textContent = window.scribli.languages.refresh;
    status.append(" ", refresh);
    refresh.addEventListener("click", async event => {
        event.stopPropagation();
        if (menuElement.inert || !blockElement.isConnected) return;
        menuElement.inert = true;
        menuElement.setAttribute("aria-busy", "true");
        try {
            const response = await fetchSyncPost("/api/av/renderAttributeView", {
                id: data.id, blockID: blockElement.getAttribute("data-node-id"),
                viewID: blockElement.getAttribute(Constants.CUSTOM_SY_AV_VIEW),
                query: blockElement.querySelector('[data-type="av-search"]')?.textContent.trim() || "",
                ignoreRows: true, createIfNotExist: false,
            });
            if (!refresh.isConnected || !blockElement.isConnected) return;
            if (response.code || !response.data?.view || response.data.viewID !== data.viewID) {
                throw new Error(response.msg || window.scribli.languages.branchUnavailable);
            }
            data.view = response.data.view;
            menuElement.innerHTML = getGroupsHTML(getFieldsByData(data), data.view, data.viewType);
            bindGroupsEvent(options);
            fitGroupPanel(menuElement);
        } catch (e) {
            status.replaceChildren(e.message || window.scribli.languages.branchUnavailable, " ", refresh);
        } finally {
            menuElement.inert = false;
            menuElement.removeAttribute("aria-busy");
            if (refresh.isConnected) refresh.focus();
            else menuElement.querySelector<HTMLElement>('[data-type="goGroupsMethod"]')?.focus();
        }
    });
};

const saveGroup = async (options: GroupOptions, group: IAVGroup) => {
    const {menuElement, blockElement, protyle} = options;
    const page = menuElement.firstElementChild;
    if (!page?.isConnected || !blockElement.isConnected || protyle.disabled || protyle.options.history || menuElement.inert) return false;
    const error = (message: string) => {
        if (!page.isConnected) return false;
        let status = page.querySelector<HTMLElement>("[role=alert]");
        if (!status) {
            status = document.createElement("div");
            status.className = "ft__error fn__hr--b";
            status.setAttribute("role", "alert");
            page.prepend(status);
        }
        status.textContent = message || window.scribli.languages.branchUnavailable;
        if (message?.includes("reload before saving")) offerGroupRefresh(options, status);
        return false;
    };
    menuElement.inert = true;
    menuElement.setAttribute("aria-busy", "true");
    try {
        const response = await fetchSyncPost("/api/av/setAttrViewGroup", {
            blockID: blockElement.getAttribute("data-node-id"), avID: blockElement.getAttribute("data-av-id"), group,
            expectedViewID: options.data.viewID, expectedGroup: options.data.view.group || null,
            query: blockElement.querySelector('[data-type="av-search"]')?.textContent.trim() || "",
        });
        if (response.code || !response.data?.view) return error(response.msg);
        options.data.view = response.data.view;
        return page.isConnected;
    } catch (e) {
        return error(e.message);
    } finally {
        menuElement.inert = false;
        menuElement.removeAttribute("aria-busy");
    }
};

export const setGroupMethod = async (options: {
    protyle: IProtyle;
    fieldId: string;
    data: IAV;
    menuElement: HTMLElement,
    blockElement: Element,
}) => {
    const column: IAVColumn = getFieldsByData(options.data).find(item => item.id === options.fieldId);
    if (!column && options.data.view.group?.field) {
        const none = options.menuElement.querySelector<HTMLElement>('[data-type="setGroupMethod"]:not([data-id])');
        if (none && !options.fieldId) changeGroup(options, none);
        return;
    }
    const data = column ? {
        field: options.fieldId,
        method: column.type === "number" ? 1 : (["date", "updated", "created"].includes(column.type) ? 2 : 0),
        order: 0,
        range: column.type === "number" ? {
            numStart: 0,
            numEnd: 1000,
            numStep: 100,
        } : null,
        hideEmpty: true,
    } : {field: null, method: null, order: null, range: null, hideEmpty: null};
    if (column?.id !== options.data.view.group?.field && !await saveGroup(options, data)) return;
    options.menuElement.innerHTML = getGroupsHTML(getFieldsByData(options.data), options.data.view, options.data.viewType);
    bindGroupsEvent({
        protyle: options.protyle,
        menuElement: options.menuElement,
        blockElement: options.blockElement,
        data: options.data
    });
    const tabRect = options.blockElement.querySelector(".av__views").getBoundingClientRect();
    setPosition(options.menuElement, tabRect.right - options.menuElement.clientWidth, tabRect.bottom, tabRect.height, 0, true);
};

export const getGroupsMethodHTML = (columns: IAVColumn[], group: IAVGroup, viewType: TAVView) => {
    const selectHTML = '<svg class="b3-menu__checked"><use xlink:href="#iconSelect"></use></svg>';
    let html = viewType === "kanban" ? "" : `<button class="b3-menu__item" data-type="setGroupMethod">
    <div class="b3-menu__label">${window.scribli.languages.calcOperatorNone}</div>
    ${(!group || !group.field) ? selectHTML : ""}
</button>`;
    columns.forEach(item => {
        if (["rollup", "mAsset", "lineNumber"].includes(item.type)) {
            return;
        }
        html += `<button class="b3-menu__item" data-id="${item.id}" data-type="setGroupMethod">
    <div class="b3-menu__label fn__flex">
        ${item.icon ? unicode2Emoji(item.icon, "b3-menu__icon", true) : `<svg class="b3-menu__icon"><use xlink:href="#${getColIconByType(item.type)}"></use></svg>`}
        ${escapeHtml(item.name) || "&nbsp;"}
    </div>
    ${group?.field === item.id ? selectHTML : ""}
</button>`;
    });
    return `<div class="b3-menu__items">
<button class="b3-menu__item" data-type="nobg">
    <span class="block__icon" style="padding: 8px;margin-left: -4px;" data-type="${(!group || !group.field) ? "go-config" : "goGroups"}">
        <svg><use xlink:href="#iconLeft"></use></svg>
    </span>
    <span class="b3-menu__label ft__center">${window.scribli.languages.groupMethod}</span>
</button>
<button class="b3-menu__separator"></button>
${html}
</div>`;
};

export const getLanguageByIndex = (index: number, type: "sort" | "date") => {
    if (type === "sort") {
        switch (index) {
            case 0:
                return window.scribli.languages.asc;
            case 1:
                return window.scribli.languages.desc;
            case 2:
                return window.scribli.languages.customSort;
            case 3:
                return window.scribli.languages.sortBySelectOption;
            default:
                return "";
        }
    } else if (type === "date") {
        switch (index) {
            case 2:
                return window.scribli.languages.groupMethodDateRelative;
            case 3:
                return window.scribli.languages.groupMethodDateDay;
            case 4:
                return window.scribli.languages.groupMethodDateWeek;
            case 5:
                return window.scribli.languages.groupMethodDateMonth;
            case 6:
                return window.scribli.languages.groupMethodDateYear;
            default:
                return "";
        }
    }
};

export const getGroupsNumberHTML = (group: IAVGroup) => {
    return `<div class="b3-menu__items">
    <button type="button" class="b3-menu__item" data-type="goGroups" aria-label="${window.scribli.languages.back}">
        <span class="block__icon" style="padding: 8px;margin-left: -4px;">
            <svg><use xlink:href="#iconLeft"></use></svg>
        </span>
        <span class="b3-menu__label ft__center">${window.scribli.languages.numberFormatNone}</span>
    </button>
    <button class="b3-menu__separator"></button>
    <div class="b3-menu__item" data-type="nobg">
        <div class="fn__block">
            <div class="ft__error" role="alert" style="white-space:normal;overflow-wrap:anywhere;max-width:260px"></div>
            <div class="b3-menu__labels">${window.scribli.languages.groupRange}</div>
            <div class="fn__flex">
                <input data-type="avGroupRange" aria-label="${window.scribli.languages.groupRangeStart}" class="b3-text-field fn__flex-1" value="${group?.range?.numStart ?? 0}">
                <span class="fn__space"></span>-<span class="fn__space"></span>
                <input aria-label="${window.scribli.languages.groupRangeEnd}" class="b3-text-field fn__flex-1" value="${group?.range?.numEnd ?? 1000}">
            </div>
            <div class="fn__hr"></div>
            <div class="b3-menu__labels">${window.scribli.languages.groupStep}</div>
            <input aria-label="${window.scribli.languages.groupStep}" class="b3-text-field fn__block" value="${group?.range?.numStep ?? 100}">
            <div class="fn__hr--small"></div>
            <button type="button" class="b3-button" data-type="applyGroupRange">${window.scribli.languages.apply}</button>
        </div>
    </div>
</div>`;
};

export const bindGroupsNumber = (options: {
    protyle: IProtyle;
    menuElement: HTMLElement;
    blockElement: Element;
    data: IAV;
}) => {
    const inputs = Array.from(options.menuElement.querySelectorAll("input"));
    const apply = options.menuElement.querySelector<HTMLButtonElement>('[data-type="applyGroupRange"]');
    const back = options.menuElement.querySelector<HTMLElement>('[data-type="goGroups"]');
    const status = options.menuElement.querySelector<HTMLElement>("[role=alert]");
    const fit = () => {
        const rect = options.menuElement.getBoundingClientRect();
        const overflow = rect.bottom - window.innerHeight + 96;
        if (overflow > 0) options.menuElement.style.top = `${Math.max(8, rect.top - overflow)}px`;
    };
    fit();
    apply.addEventListener("click", async event => {
        event.stopPropagation();
        const values = inputs.map(input => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(input.value.trim()) ? Number(input.value) : NaN);
        const [numStart, numEnd, numStep] = values;
        const range = {numStart, numEnd, numStep};
        const invalid = values.findIndex(value => !Number.isFinite(value));
        if (invalid !== -1 || !(numEnd > numStart) || !Number.isFinite(numEnd - numStart) ||
            !(numStart + numStep > numStart && numEnd - numStep < numEnd)) {
            status.textContent = window.scribli.languages.groupRangeInvalid;
            fit();
            inputs[invalid !== -1 ? invalid : numEnd <= numStart ? 1 : 2].select();
            return;
        }
        if (objEquals(options.data.view.group.range, range) || await saveGroup(options, {...options.data.view.group, range})) {
            back.click();
            options.menuElement.querySelector<HTMLElement>('[data-type="getGroupsNumber"]')?.focus();
        } else {
            fit();
            apply.focus();
        }
    });
    inputs.forEach(input => {
        input.addEventListener("keydown", event => {
            if (event.isComposing || event.key !== "Enter") return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) apply.click();
        });
    });
    inputs[0].select();
};

export const fitGroupPanel = (menu: HTMLElement) => {
    const rect = menu.getBoundingClientRect();
    const overflow = rect.bottom - window.innerHeight + 40;
    if (overflow > 0) menu.style.top = `${Math.max(8, rect.top - overflow)}px`;
};

export const changeGroup = (options: GroupOptions, target: HTMLElement, to?: number) => {
    const {protyle, blockElement, data, menuElement} = options;
    if (!target.isConnected || menuElement.inert || protyle.disabled || protyle.lite || protyle.options.history ||
        !blockElement.isConnected || !data.view.group?.field) return;
    const type = target.dataset.type;
    const remove = type === "removeGroups" || type === "setGroupMethod";
    const all = type === "hideGroups";
    const group = type === "hideGroup" ? data.view.groups?.find(item => item.id === target.dataset.id) : undefined;
    if (remove ? data.viewType === "kanban" : !all && !group) return;
    const moving = typeof to === "number";
    const from = moving ? data.view.groups.indexOf(group) : -1;
    if (moving && (!target.draggable || from < 0 || from === to || to < 0 || to >= data.view.groups.length)) return;
    const hide = all ? data.view.groups.some(item => item.groupHidden === 0) : group?.groupHidden === 0;
    const blockID = blockElement.getAttribute("data-node-id");
    const op: IOperation = {
        action: remove ? "removeAttrViewGroup" : all ? "hideAttrViewAllGroups" : "hideAttrViewGroup",
        avID: data.id, blockID, viewID: data.viewID, id: group?.id, keyID: data.view.group.field,
        data: remove ? undefined : all ? hide : hide ? 2 : 0,
    };
    const inverse: IOperation = remove ? {...op, action: "setAttrViewGroup", data: data.view.group} :
        {...op, data: all ? !hide : group.groupHidden};
    op.context = {expectedGroup: JSON.stringify(data.view.group)};
    if (moving) {
        const others = data.view.groups.filter(item => item !== group);
        op.action = inverse.action = "sortAttrViewGroup";
        op.previousID = others[to - 1]?.id || "";
        inverse.previousID = others[from - 1]?.id || "";
        delete op.data;
        delete inverse.data;
    }
    const updated = dayjs().format("YYYYMMDDHHmmss");
    const stamp: IOperation = {action: "doUpdateUpdated", id: blockID, data: updated};
    const finish = () => {
        menuElement.inert = false;
        menuElement.removeAttribute("aria-busy");
    };
    menuElement.inert = true;
    menuElement.setAttribute("aria-busy", "true");
    transaction(protyle, [op, stamp], [inverse, {...stamp, data: blockElement.getAttribute("updated") || updated}], {
        onError: (error) => {
            finish();
            if (!target.isConnected) return;
            let status = menuElement.querySelector<HTMLElement>("[role=alert]");
            if (!status) {
                status = document.createElement("div");
                status.className = "ft__error";
                status.setAttribute("role", "alert");
                target.before(status);
            }
            status.textContent = window.scribli.languages.groupChangeFailed;
            if (error instanceof Error && error.message.includes("reload before saving")) offerGroupRefresh(options, status);
            fitGroupPanel(menuElement);
            target.focus();
        },
        callback: () => {
            finish();
            if (moving) {
                data.view.groups.splice(from, 1);
                data.view.groups.splice(to, 0, group);
                data.view.group.order = 2;
            } else if (remove) {
                data.view.group = null;
                delete data.view.groups;
            } else {
                for (const item of data.view.groups) {
                    if (all || item === group) item.groupHidden = hide ? 2 : 0;
                }
            }
            if (!target.isConnected) return;
            const top = menuElement.firstElementChild.scrollTop;
            menuElement.innerHTML = getGroupsHTML(getFieldsByData(data), data.view, data.viewType);
            bindGroupsEvent(options);
            fitGroupPanel(menuElement);
            menuElement.firstElementChild.scrollTop = top;
            const selector = group ? `[data-type="hideGroup"][data-id="${CSS.escape(group.id)}"]` :
                `[data-type="${remove ? "goGroupsMethod" : "hideGroups"}"]`;
            menuElement.querySelector<HTMLElement>(selector)?.focus();
        },
    });
};

export const getGroupsHTML = (columns: IAVColumn[], view: IAVView, layout = view.type) => {
    let html = "";
    let column: IAVColumn;
    if (view.group && view.group.field) {
        let groupHTML = "";
        column = columns.find(item => item.id === view.group.field);
        if (view.groups?.length > 0) {
            const disabledDrag = ["created", "date", "created", "updated"].includes(column.type);
            let showCount = 0;
            view.groups.forEach(item => {
                if (item.groupHidden === 0) {
                    showCount++;
                }
                let titleHTML = `<div class="b3-menu__label fn__flex-1 fn__ellipsis">${escapeHtml(item.name || "")}</div>`;
                if (item.groupValue?.mSelect?.length > 0) {
                    titleHTML = `<div class="fn__flex-1">
        <span class="b3-chip" style="${selectColorStyle(item.groupValue.mSelect[0].color)}">
            <span class="fn__ellipsis">${escapeHtml(item.groupValue.mSelect[0].content)}</span>
        </span>
    </div>`;
                } else if (item.groupValue?.type == "checkbox") {
                    titleHTML = `<div class="b3-menu__label fn__flex">
<svg class="b3-menu__icon"><use xlink:href="#icon${item.groupValue.checkbox.checked ? "Check" : "Uncheck"}"></use></svg> ${escapeHtml(column.name || "")}
</div>`;
                }
                const name = item.groupValue?.type === "checkbox" ? window.scribli.languages[item.groupValue.checkbox.checked ? "checked" : "unchecked"] : item.name;
                const keys = disabledDrag ? "" : `aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" title="${window.scribli.languages.moveUp}: Alt+Up / ${window.scribli.languages.moveDown}: Alt+Down"`;
                groupHTML += `<button type="button" data-type="hideGroup" ${keys} aria-pressed="${item.groupHidden === 0}" aria-label="${escapeAttr(escapeHtml(name || ""))}" class="b3-menu__item${item.groupHidden === 0 ? "" : " b3-menu__item--hidden"}" draggable="${disabledDrag ? "false" : "true"}" data-id="${item.id}">
    ${disabledDrag ? "" : '<svg class="b3-menu__icon fn__grab"><use xlink:href="#iconDrag"></use></svg>'}
    ${titleHTML}
    <svg class="b3-menu__action b3-menu__action--show"><use xlink:href="#iconEye${item.groupHidden === 0 ? "" : "off"}"></use></svg>
</button>`;
            });
            groupHTML = `<button class="b3-menu__separator"></button>
<button type="button" class="b3-menu__item" data-type="hideGroups">
    <span class="b3-menu__label"></span>
    <span class="block__icon">
        ${window.scribli.languages[showCount === 0 ? "showAll" : "hideAll"]}
        <span class="fn__space"></span>
        <svg><use xlink:href="#iconEye${showCount === 0 ? "" : "off"}"></use></svg>
    </span>
</button>` + groupHTML;
        }
        html = `<button class="b3-menu__item${["date", "updated", "created"].includes(column.type) ? "" : " fn__none"}" data-type="goGroupsDate">
    <span class="b3-menu__label">${window.scribli.languages.date}</span>
    <span class="b3-menu__accelerator">${getLanguageByIndex(view.group.method, "date")}</span>
    <svg class="b3-menu__icon b3-menu__icon--small"><use xlink:href="#iconRight"></use></svg>
</button>
<button class="b3-menu__item${column.type === "number" ? "" : " fn__none"}" data-type="getGroupsNumber">
    <span class="b3-menu__label">${window.scribli.languages.numberFormatNone}</span>
    <span class="b3-menu__accelerator">${(view.group.range && typeof view.group.range.numStart === "number") ? `${view.group.range.numStart} - ${view.group.range.numEnd}` : ""}</span>
    <svg class="b3-menu__icon b3-menu__icon--small"><use xlink:href="#iconRight"></use></svg>
</button>
<button class="b3-menu__item${["checkbox", "rollup", "mAsset"].includes(column.type) ? " fn__none" : ""}" data-type="goGroupsSort">
    <span class="b3-menu__label">${window.scribli.languages.sort}</span>
    <span class="b3-menu__accelerator">${getLanguageByIndex(view.group.order, "sort")}</span>
    <svg class="b3-menu__icon b3-menu__icon--small"><use xlink:href="#iconRight"></use></svg>
</button>
<label class="b3-menu__item">
    <span class="fn__flex-center">${window.scribli.languages.hideEmptyGroup}</span>
    <span class="fn__space fn__flex-1"></span>
    <input type="checkbox" class="b3-switch b3-switch--menu"${view.group.hideEmpty ? " checked" : ""}>
</label>
${groupHTML}
${layout === "kanban" ? "" : `
<button class="b3-menu__separator"></button>
<button class="b3-menu__item b3-menu__item--warning" data-type="removeGroups">
    <svg class="b3-menu__icon"><use xlink:href="#iconTrashcan"></use></svg>
    <span class="b3-menu__label">${window.scribli.languages.removeGroup}</span>
</button>`}`;
    }
    return `<div class="b3-menu__items">
<button class="b3-menu__item" data-type="nobg">
    <span class="block__icon" style="padding: 8px;margin-left: -4px;" data-type="go-config">
        <svg><use xlink:href="#iconLeft"></use></svg>
    </span>
    <span class="b3-menu__label ft__center">${window.scribli.languages.group}</span>
</button>
<button class="b3-menu__separator"></button>
<button class="b3-menu__item" data-type="goGroupsMethod">
    <span class="b3-menu__label">${window.scribli.languages.groupMethod}</span>
    <span class="b3-menu__accelerator">${escapeHtml(column?.name || "")}</span>
    <svg class="b3-menu__icon b3-menu__icon--small"><use xlink:href="#iconRight"></use></svg>
</button>
${html}
</div>`;
};

export const bindGroupsEvent = (options: {
    protyle: IProtyle;
    menuElement: HTMLElement;
    blockElement: Element;
    data: IAV;
}) => {
    options.menuElement.querySelectorAll<HTMLElement>('[data-type="hideGroup"][draggable=true]').forEach(button => {
        button.addEventListener("keydown", event => {
            if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            const index = options.data.view.groups.findIndex(group => group.id === button.dataset.id);
            changeGroup(options, button, index + (event.key === "ArrowUp" ? -1 : 1));
        });
    });
    const checkElement = options.menuElement.querySelector("input");
    if (!checkElement) {
        return;
    }
    checkElement.addEventListener("change", async () => {
        if (!await saveGroup(options, {...options.data.view.group, hideEmpty: checkElement.checked})) {
            checkElement.checked = options.data.view.group.hideEmpty;
            return;
        }
        options.menuElement.innerHTML = getGroupsHTML(getFieldsByData(options.data), options.data.view, options.data.viewType);
        bindGroupsEvent({
            protyle: options.protyle,
            menuElement: options.menuElement,
            blockElement: options.blockElement,
            data: options.data
        });
        const tabRect = options.blockElement.querySelector(".av__views").getBoundingClientRect();
        setPosition(options.menuElement, tabRect.right - options.menuElement.clientWidth, tabRect.bottom, tabRect.height, 0, true);
    });
};

export const goGroupsDate = (options: {
    protyle: IProtyle;
    target: Element;
    menuElement: HTMLElement;
    data: IAV;
    blockElement: Element;
}) => {
    const menu = new Menu(Constants.MENU_AV_GROUP_DATE);
    if (menu.isOpen) {
        return;
    }
    [2, 3, 4, 5, 6].forEach((item) => {
        const label = getLanguageByIndex(item, "date");
        menu.addItem({
            iconHTML: "",
            checked: options.data.view.group.method === item,
            label,
            async click() {
                if (options.data.view.group.method === item || !await saveGroup(options, {...options.data.view.group, method: item})) return;
                options.menuElement.innerHTML = getGroupsHTML(getFieldsByData(options.data), options.data.view, options.data.viewType);
                bindGroupsEvent({
                    protyle: options.protyle,
                    menuElement: options.menuElement,
                    blockElement: options.blockElement,
                    data: options.data
                });
                const tabRect = options.blockElement.querySelector(".av__views").getBoundingClientRect();
                setPosition(options.menuElement, tabRect.right - options.menuElement.clientWidth, tabRect.bottom, tabRect.height, 0, true);
            }
        });
    });
    const rect = options.target.getBoundingClientRect();
    menu.open({
        isLeft: true,
        x: rect.right,
        y: rect.bottom
    });
};

export const goGroupsSort = (options: {
    protyle: IProtyle;
    target: Element;
    data: IAV;
    menuElement: HTMLElement;
    blockElement: Element;
}) => {
    const menu = new Menu(Constants.MENU_AV_GROUP_SORT);
    if (menu.isOpen) {
        return;
    }
    const column = getFieldsByData(options.data).find(item => item.id === options.data.view.group.field);
    (["created", "date", "created", "updated"].includes(column.type) ? [0, 1] : (
        ["mSelect", "select"].includes(column.type) ? [3, 2, 0, 1] : [2, 0, 1]
    )).forEach((item) => {
        const label = getLanguageByIndex(item, "sort");
        menu.addItem({
            iconHTML: "",
            checked: options.data.view.group.order === item,
            label,
            async click() {
                if (options.data.view.group.order === item || !await saveGroup(options, {...options.data.view.group, order: item})) return;
                options.menuElement.innerHTML = getGroupsHTML(getFieldsByData(options.data), options.data.view, options.data.viewType);
                bindGroupsEvent({
                    protyle: options.protyle,
                    menuElement: options.menuElement,
                    blockElement: options.blockElement,
                    data: options.data
                });
                const tabRect = options.blockElement.querySelector(".av__views").getBoundingClientRect();
                setPosition(options.menuElement, tabRect.right - options.menuElement.clientWidth, tabRect.bottom, tabRect.height, 0, true);
            }
        });
    });
    const rect = options.target.getBoundingClientRect();
    menu.open({
        isLeft: true,
        x: rect.right,
        y: rect.bottom
    });
};
