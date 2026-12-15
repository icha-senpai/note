import {Dialog} from "../dialog";
import {isMobile, objEquals} from "../util/functions";
import {MenuItem} from "../menus/Menu";
import {Constants} from "../constants";
import {fetchSyncPost} from "../util/fetch";
import {showSearchRetry} from "./panel";
import {escapeHtml} from "../util/escape";
import {setStorageVal} from "../protyle/util/compatibility";
import {confirmDialog} from "../dialog/confirmDialog";
import {getDefaultSubType} from "./getDefault";

export const filterMenu = (config: Config.IUILayoutTabSearchConfig, cb: () => void) => {
    const filterDialog = new Dialog({
        title: window.scribli.languages.searchType,
        content: `<div class="b3-dialog__content">
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconMath"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.math}
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="mathBlock" type="checkbox"${config.types.mathBlock ? " checked" : ""}>
    </label>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconTable"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.table}
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="table" type="checkbox"${config.types.table ? " checked" : ""}>
    </label>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconParagraph"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.paragraph}
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="paragraph" type="checkbox"${config.types.paragraph ? " checked" : ""}>
    </label>
    <div class="fn__flex b3-label">
        <span style="margin:0 4px 0 -20px" class="b3-list-item__toggle b3-list-item__toggle--hl fn__pointer">
            <svg class="b3-list-item__arrow"><use xlink:href="#iconRight"></use></svg>
        </span>
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconHeadings"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.headings}
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="heading" type="checkbox"${config.types.heading ? " checked" : ""}>
    </div>
    <div class="fn__none" style="padding-left: 20px">
        ${(["h1", "h2", "h3", "h4", "h5", "h6"] as const).map((h) => `
        <label class="fn__flex b3-label">
            <div class="fn__flex-1 fn__flex-center">
                ${window.scribli.languages["heading" + h.charAt(1)]}
            </div>
            <span class="fn__space"></span>
            <input class="b3-switch fn__flex-center" data-subtype="${h}" type="checkbox"${config.subTypes?.[h] ? " checked" : ""}>
        </label>`).join("")}<div></div>
    </div>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconCode"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.code}
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="codeBlock" type="checkbox"${config.types.codeBlock ? " checked" : ""}>
    </label>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconHTML5"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            HTML
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="htmlBlock" type="checkbox"${config.types.htmlBlock ? " checked" : ""}>
    </label>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconDatabase"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.database}
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="databaseBlock" type="checkbox"${config.types.databaseBlock ? " checked" : ""}>
    </label>    
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconSQL"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.embedBlock}
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="embedBlock" type="checkbox"${config.types.embedBlock ? " checked" : ""}>
    </label>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconVideo"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.video}
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="videoBlock" type="checkbox"${config.types.videoBlock ? " checked" : ""}>
    </label>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconRecord"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.audio}
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="audioBlock" type="checkbox"${config.types.audioBlock ? " checked" : ""}>
    </label>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconGlobe"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            IFrame
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="iframeBlock" type="checkbox"${config.types.iframeBlock ? " checked" : ""}>
    </label>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconBoth"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.widget}
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="widgetBlock" type="checkbox"${config.types.widgetBlock ? " checked" : ""}>
    </label>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconQuote"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.quote} <sup>[1]</sup>
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="blockquote" type="checkbox"${config.types.blockquote ? " checked" : ""}>
    </label>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconCallout"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.callout} <sup>[1]</sup>
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="callout" type="checkbox"${config.types.callout ? " checked" : ""}>
    </label>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconSuper"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.superBlock} <sup>[1]</sup>
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="superBlock" type="checkbox"${config.types.superBlock ? " checked" : ""}>
    </label>
    <div class="fn__flex b3-label">
        <span style="margin:0 4px 0 -20px" class="b3-list-item__toggle b3-list-item__toggle--hl fn__pointer" data-toggle-subtype="list">
            <svg class="b3-list-item__arrow"><use xlink:href="#iconRight"></use></svg>
        </span>
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconList"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.list1} <sup>[1] [2]</sup>
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="list" type="checkbox"${config.types.list ? " checked" : ""}>
    </div>
    <div class="fn__none" style="padding-left: 20px;">
        <label class="fn__flex b3-label">
            <div class="fn__flex-1 fn__flex-center">${window.scribli.languages["ordered-list"]}</div>
            <span class="fn__space"></span>
            <input class="b3-switch fn__flex-center" data-subtype="o" type="checkbox"${config.subTypes?.o ? " checked" : ""}>
        </label>
        <label class="fn__flex b3-label">
            <div class="fn__flex-1 fn__flex-center">${window.scribli.languages.unorderedList}</div>
            <span class="fn__space"></span>
            <input class="b3-switch fn__flex-center" data-subtype="u" type="checkbox"${config.subTypes?.u ? " checked" : ""}>
        </label>
        <label class="fn__flex b3-label">
            <div class="fn__flex-1 fn__flex-center">${window.scribli.languages.check}</div>
            <span class="fn__space"></span>
            <input class="b3-switch fn__flex-center" data-subtype="t" type="checkbox"${config.subTypes?.t ? " checked" : ""}>
        </label>
        <div></div>
    </div>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconListItem"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.listItem} <sup>[1]</sup>
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="listItem" type="checkbox"${config.types.listItem ? " checked" : ""}>
    </label>
    <label class="fn__flex b3-label">
        <svg class="ft__on-surface svg fn__flex-center"><use xlink:href="#iconFile"></use></svg>
        <span class="fn__space"></span>
        <div class="fn__flex-1 fn__flex-center">
            ${window.scribli.languages.doc}
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="document" type="checkbox"${config.types.document ? " checked" : ""}>
    </label>
    <span class="fn__space"></span>
    <div class="fn__flex-1">
        <div class="b3-label__text">[1] ${window.scribli.languages.containerBlockTip1}</div>
        <div class="b3-label__text">[2] ${window.scribli.languages.searchSubTypeListTip}</div>
    </div>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text">${window.scribli.languages.confirm}</button>
</div>`,
        width: isMobile() ? "92vw" : "600px",
        height: "70vh",
    });
    filterDialog.element.setAttribute("data-key", Constants.DIALOG_SEARCHTYPE);
    filterDialog.element.querySelectorAll(".b3-list-item__toggle--hl").forEach((item: HTMLElement) => {
        item.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            item.parentElement.nextElementSibling.classList.toggle("fn__none");
            item.firstElementChild.classList.toggle("b3-list-item__arrow--open");
        });
    });
    // Keep parent and subtype toggles in sync.
    filterDialog.element.querySelectorAll("input[data-subtype]").forEach((item: HTMLInputElement) => {
        item.addEventListener("change", () => {
            if (!item.checked) {
                return;
            }
            ({
                h1: ["heading"], h2: ["heading"], h3: ["heading"],
                h4: ["heading"], h5: ["heading"], h6: ["heading"],
                o: ["list", "listItem"],
                u: ["list", "listItem"],
                t: ["list", "listItem"],
            })[item.getAttribute("data-subtype")].forEach((parentType) => {
                const parentElement = filterDialog.element.querySelector(`input[data-type="${parentType}"]`) as HTMLInputElement;
                if (parentElement && !parentElement.checked) {
                    parentElement.checked = true;
                }
            });
        });
    });
    const parentSubtypes: Record<string, string[]> = {
        heading: ["h1", "h2", "h3", "h4", "h5", "h6"],
        list: ["o", "u", "t"],
        listItem: ["o", "u", "t"],
    };
    Object.keys(parentSubtypes).forEach((key) => {
        const parentElement = filterDialog.element.querySelector(`input[data-type="${key}"]`) as HTMLInputElement;
        parentElement.addEventListener("change", () => {
            if (parentElement.checked) {
                return;
            }
            parentSubtypes[key].forEach((subtype) => {
                const subtypeBox = filterDialog.element.querySelector(`input[data-subtype="${subtype}"]`) as HTMLInputElement;
                if (subtypeBox && subtypeBox.checked) {
                    subtypeBox.checked = false;
                }
            });
        });
    });
    const btnsElement = filterDialog.element.querySelectorAll(".b3-button");
    btnsElement[0].addEventListener("click", () => {
        filterDialog.destroy();
    });
    btnsElement[1].addEventListener("click", () => {
        if (!config.subTypes) {
            config.subTypes = getDefaultSubType();
        }
        filterDialog.element.querySelectorAll(".b3-switch").forEach((item: HTMLInputElement) => {
            const subtype = item.getAttribute("data-subtype");
            if (subtype) {
                config.subTypes[subtype as keyof Config.IUILayoutTabSearchConfigSubTypes] = item.checked;
            } else {
                config.types[item.getAttribute("data-type") as keyof (typeof config.types)] = item.checked;
            }
        });
        cb();
        window.scribli.storage[Constants.LOCAL_SEARCHDATA] = Object.assign({}, config);
        setStorageVal(Constants.LOCAL_SEARCHDATA, window.scribli.storage[Constants.LOCAL_SEARCHDATA]);
        filterDialog.destroy();
    });
};

export const replaceFilterMenu = (config: Config.IUILayoutTabSearchConfig) => {
    let html = "";
    Object.keys(Constants.SCRIBLI_DEFAULT_REPLACETYPES).forEach((key: keyof Config.IUILayoutTabSearchConfigReplaceTypes) => {
        html += `<label class="fn__flex b3-label">
    <span class="fn__space"></span>
    <div class="fn__flex-1 fn__flex-center">
        ${window.scribli.languages.replaceTypes[key]}
    </div>
    <span class="fn__space"></span>
    <input class="b3-switch fn__flex-center" data-type="${key}" type="checkbox"${config.replaceTypes[key] ? " checked" : ""}>
</label>`;
    });
    const filterDialog = new Dialog({
        title: window.scribli.languages.replaceType,
        content: `<div class="b3-dialog__content">${html}</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text">${window.scribli.languages.confirm}</button>
</div>`,
        width: isMobile() ? "92vw" : "520px",
        height: "70vh",
    });
    filterDialog.element.setAttribute("data-key", Constants.DIALOG_REPLACETYPE);
    const btnsElement = filterDialog.element.querySelectorAll(".b3-button");
    btnsElement[0].addEventListener("click", () => {
        filterDialog.destroy();
    });
    btnsElement[1].addEventListener("click", () => {
        filterDialog.element.querySelectorAll(".b3-switch").forEach((item: HTMLInputElement) => {
            config.replaceTypes[item.getAttribute("data-type") as keyof (typeof config.replaceTypes)] = item.checked;
        });
        window.scribli.storage[Constants.LOCAL_SEARCHDATA] = Object.assign({}, config);
        setStorageVal(Constants.LOCAL_SEARCHDATA, window.scribli.storage[Constants.LOCAL_SEARCHDATA]);
        filterDialog.destroy();
    });
};

export const queryMenu = (config: Config.IUILayoutTabSearchConfig, cb: () => void) => {
    if (!window.scribli.menus.menu.element.classList.contains("fn__none") &&
        window.scribli.menus.menu.element.getAttribute("data-name") === Constants.MENU_SEARCH_METHOD) {
        window.scribli.menus.menu.remove();
        return;
    }
    window.scribli.menus.menu.remove();
    window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_SEARCH_METHOD);
    window.scribli.menus.menu.append(new MenuItem({
        icon: "iconExact",
        label: window.scribli.languages.keyword,
        current: config.method === 0,
        click() {
            config.method = 0;
            cb();
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        icon: "iconQuote",
        label: window.scribli.languages.querySyntax,
        current: config.method === 1,
        click() {
            config.method = 1;
            cb();
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        icon: "iconDatabase",
        label: "SQL",
        current: config.method === 2,
        click() {
            config.method = 2;
            cb();
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        icon: "iconRegex",
        label: window.scribli.languages.regex,
        current: config.method === 3,
        click() {
            config.method = 3;
            cb();
        }
    }).element);
    if (window.scribli.config.ai.embedding.enabled) {
        window.scribli.menus.menu.append(new MenuItem({
            icon: "iconSparkles",
            label: window.scribli.languages.semanticSearch,
            current: config.method === 4,
            click() {
                config.method = 4;
                cb();
            }
        }).element);
    }
};

export const saveCriterion = (config: Config.IUILayoutTabSearchConfig,
                              criteriaData: Config.IUILayoutTabSearchConfig[],
                              element: Element) => {
    const panel = element.querySelector<HTMLElement>("#criteria");
    if (!panel.querySelector(".b3-chips") || panel.hasAttribute("aria-busy")) return;
    let saving = false;
    const saveDialog = new Dialog({
        title: window.scribli.languages.saveCriterion,
        beforeDismiss: () => !saving,
        content: `<div class="b3-dialog__content">
        <input class="b3-text-field fn__block" aria-label="${window.scribli.languages.saveCriterion}" placeholder="${window.scribli.languages.memo}">
        <div role="alert" class="ft__error ft__breakword"></div>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text">${window.scribli.languages.confirm}</button>
</div>`,
        width: "min(520px, 92vw)",
    });
    saveDialog.element.setAttribute("data-key", Constants.DIALOG_SAVECRITERION);
    const btnsElement = saveDialog.element.querySelectorAll<HTMLButtonElement>(".b3-button");
    const error = saveDialog.element.querySelector('[role="alert"]');
    const inputElement = saveDialog.element.querySelector("input");
    inputElement.focus();
    inputElement.addEventListener("keydown", event => {
        if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
        event.stopPropagation();
        event.preventDefault();
        if (!event.repeat) btnsElement[event.key === "Enter" ? 1 : 0].click();
    });
    btnsElement[0].addEventListener("click", () => {
        saveDialog.destroy();
    });
    btnsElement[1].addEventListener("click", () => {
        if (btnsElement[1].disabled) return;
        error.textContent = "";
        const value = inputElement.value.trim();
        if (!value) {
            error.textContent = window.scribli.languages["_kernel"]["142"];
            inputElement.focus();
            return;
        }
        const criterion = JSON.parse(JSON.stringify(config)) as Config.IUILayoutTabSearchConfig;
        criterion.name = value;
        criterion.removed = false;
        criterion.k = (isMobile() ? document.querySelector<HTMLInputElement>("#toolbarSearch") : element.querySelector<HTMLInputElement>("#searchInput")).value;
        criterion.r = element.querySelector<HTMLInputElement>(isMobile() ? "#toolbarReplace" : "#replaceInput").value;
        const named = criteriaData.find(item => item.name === value);
        const previousName = criteriaData.find(item => configIsSame(item, criterion))?.name;
        if (named && configIsSame(named, criterion)) {
            saveDialog.destroy();
            return;
        }
        const save = async () => {
            if (btnsElement[1].disabled || !element.isConnected) return;
            saving = true;
            btnsElement.forEach(button => button.disabled = true);
            inputElement.readOnly = true;
            try {
                const response = await fetchSyncPost("/api/storage/setCriterion", {
                    criterion, previousName, expected: criteriaData,
                }, undefined, true);
                if (response.code !== 0) throw new Error(response.msg);
                if (!element.isConnected) return;
                if (previousName) criteriaData.splice(criteriaData.findIndex(item => item.name === previousName), 1);
                if (named) criteriaData[criteriaData.indexOf(named)] = criterion;
                else criteriaData.push(criterion);
                Object.assign(config, {name: value, k: criterion.k, r: criterion.r, removed: false});
                window.scribli.storage[Constants.LOCAL_SEARCHDATA] = JSON.parse(JSON.stringify(criterion));
                setStorageVal(Constants.LOCAL_SEARCHDATA, window.scribli.storage[Constants.LOCAL_SEARCHDATA]);
                renderCriteria(panel, criteriaData, config);
                if (saveDialog.element.isConnected) saveDialog.destroy();
            } catch (reason) {
                saving = false;
                error.textContent = reason instanceof Error && reason.message || window.scribli.languages.criterionSaveFailed;
                btnsElement.forEach(button => button.disabled = false);
                inputElement.readOnly = false;
                inputElement.focus();
            }
        };
        if (!named && !previousName) {
            void save();
            return;
        }
        const message = previousName ? (named ? window.scribli.languages.searchRemoveName : window.scribli.languages.searchUpdateName)
            .replace("${x}", () => escapeHtml(previousName)).replace("${y}", () => escapeHtml(value)) : window.scribli.languages.searchOverwrite;
        confirmDialog(window.scribli.languages.confirm, message, save);
    });
};

export const moreMenu = async (config: Config.IUILayoutTabSearchConfig,
                               criteriaData: Config.IUILayoutTabSearchConfig[],
                               element: Element,
                               cb: () => void,
                               removeCriterion: () => void,
                               layoutMenu?: () => void) => {
    if (!window.scribli.menus.menu.element.classList.contains("fn__none") &&
        window.scribli.menus.menu.element.getAttribute("data-name") === Constants.MENU_SEARCH_MORE) {
        window.scribli.menus.menu.remove();
        return;
    }
    window.scribli.menus.menu.remove();
    window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_SEARCH_MORE);
    const sortMenu = [{
        iconHTML: "",
        label: window.scribli.languages.type,
        current: config.sort === 0,
        click() {
            config.sort = 0;
            cb();
        }
    }, {
        iconHTML: "",
        label: window.scribli.languages.createdASC,
        current: config.sort === 1,
        click() {
            config.sort = 1;
            cb();
        }
    }, {
        iconHTML: "",
        label: window.scribli.languages.createdDESC,
        current: config.sort === 2,
        click() {
            config.sort = 2;
            cb();
        }
    }, {
        iconHTML: "",
        label: window.scribli.languages.modifiedASC,
        current: config.sort === 3,
        click() {
            config.sort = 3;
            cb();
        }
    }, {
        iconHTML: "",
        label: window.scribli.languages.modifiedDESC,
        current: config.sort === 4,
        click() {
            config.sort = 4;
            cb();
        }
    }, {
        iconHTML: "",
        label: window.scribli.languages.sortByRankAsc,
        current: config.sort === 6,
        click() {
            config.sort = 6;
            cb();
        }
    }, {
        iconHTML: "",
        label: window.scribli.languages.sortByRankDesc,
        current: config.sort === 7,
        click() {
            config.sort = 7;
            cb();
        }
    }];
    if (config.group === 1) {
        sortMenu.push({
            iconHTML: "",
            label: window.scribli.languages.sortByContent,
            current: config.sort === 5,
            click() {
                config.sort = 5;
                cb();
            }
        });
    }
    window.scribli.menus.menu.append(new MenuItem({
        iconHTML: "",
        label: window.scribli.languages.sort,
        type: "submenu",
        submenu: sortMenu,
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        iconHTML: "",
        label: window.scribli.languages.group,
        type: "submenu",
        submenu: [{
            iconHTML: "",
            label: window.scribli.languages.noGroupBy,
            current: config.group === 0,
            click() {
                if (isMobile()) {
                    element.querySelector('[data-type="expand"]').classList.add("fn__none");
                    element.querySelector('[data-type="contract"]').classList.add("fn__none");
                } else {
                    element.querySelector("#searchCollapse").parentElement.classList.add("fn__none");
                }
                config.group = 0;
                if (config.sort === 5) {
                    config.sort = 0;
                }
                cb();
            }
        }, {
            iconHTML: "",
            label: window.scribli.languages.groupByDoc,
            current: config.group === 1,
            click() {
                if (isMobile()) {
                    element.querySelector('[data-type="expand"]').classList.remove("fn__none");
                    element.querySelector('[data-type="contract"]').classList.remove("fn__none");
                } else {
                    element.querySelector("#searchCollapse").parentElement.classList.remove("fn__none");
                }
                config.group = 1;
                cb();
            }
        }]
    }).element);
    if (layoutMenu) {
        layoutMenu();
    }
    window.scribli.menus.menu.append(new MenuItem({type: "separator"}).element);
    window.scribli.menus.menu.append(new MenuItem({
        label: window.scribli.languages.saveCriterion,
        iconHTML: "",
        click() {
            saveCriterion(config, criteriaData, element);
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        iconHTML: "",
        label: window.scribli.languages.removeCriterion,
        click() {
            removeCriterion();
        }
    }).element);
};

const configIsSame = (config: Config.IUILayoutTabSearchConfig, config2: Config.IUILayoutTabSearchConfig) => {
    if (config2.group === config.group && config2.hPath === config.hPath && config2.hasReplace === config.hasReplace &&
        config2.k === config.k && config2.method === config.method && config2.r === config.r &&
        config2.sort === config.sort && objEquals(config2.types, config.types) &&
        objEquals(config2.subTypes || getDefaultSubType(), config.subTypes || getDefaultSubType()) &&
        objEquals(config2.replaceTypes, config.replaceTypes) && objEquals(config2.idPath, config.idPath)) {
        return true;
    }
    return false;
};

export const initCriteriaMenu = (element: HTMLElement, data: Config.IUILayoutTabSearchConfig[], config: Config.IUILayoutTabSearchConfig) => {
    element.replaceChildren();
    void fetchSyncPost("/api/storage/getCriteria", {}, undefined, true).then(response => {
        if (!element.isConnected) return;
        if (response.code || !Array.isArray(response.data)) throw new Error(response.msg);
        data.splice(0, data.length, ...response.data);
        renderCriteria(element, data, config);
    }).catch(error => showSearchRetry(element, error.message, () => initCriteriaMenu(element, data, config)));
};

const renderCriteria = (element: HTMLElement, data: Config.IUILayoutTabSearchConfig[], config: Config.IUILayoutTabSearchConfig) => {
    const html = data.map(item =>
        `<div tabindex="0" role="button" aria-keyshortcuts="Delete" data-type="set-criteria" class="${configIsSame(item, config) ? "b3-chip--current " : ""}b3-chip b3-chip--middle b3-chip--pointer">${escapeHtml(item.name)}<svg class="b3-chip__close" data-type="remove-criteria"><use xlink:href="#iconClose"></use></svg></div>`).join("");
    element.innerHTML = `<div class="b3-chips${html ? "" : " fn__none"}">
    ${html}
</div>
<span class="fn__flex-1"></span>
<button data-type="saveCriterion" class="b3-button b3-button--small b3-button--outline fn__flex-center">${window.scribli.languages.saveCriterion}</button>
<span class="fn__space"></span>
<button data-type="removeCriterion" aria-label="${window.scribli.languages.useCriterion}" class="ariaLabel b3-button b3-button--small b3-button--outline fn__flex-center fn__flex-shrink" data-position="9south">${window.scribli.languages.removeCriterion}</button>
<span class="fn__space"></span>`;
    element.querySelectorAll<HTMLElement>('[data-type="set-criteria"]').forEach(chip => {
        chip.onkeydown = event => {
            if (!["Enter", " ", "Delete"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.repeat) return;
            if (event.key === "Delete") chip.querySelector("svg").dispatchEvent(new MouseEvent("click", {bubbles: true}));
            else chip.click();
        };
    });
};

export const getKeyByLiElement = (element: HTMLElement) => {
    const keys: string[] = [];
    element.querySelectorAll(".b3-list-item__text mark").forEach(item => {
        keys.push(item.textContent);
    });
    if (keys.length === 0) {
        element.querySelectorAll(".b3-list-item__meta mark").forEach(item => {
            keys.push(item.textContent);
        });
    }
    return [...new Set(keys)].join(" ");
};
