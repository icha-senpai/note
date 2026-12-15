import {Constants} from "../constants";
import {fetchSyncPost} from "../util/fetch";
import {beginSearchRead, bindSearchButtons, showSearchRetry} from "./panel";
import {escapeAriaLabel, escapeHtml} from "../util/escape";
import {setStorageVal, updateHotkeyTip} from "../protyle/util/compatibility";
import {genQueryHTML} from "./util";
import {MenuItem} from "../menus/Menu";
import {Dialog} from "../dialog";
import {addClearButton} from "../util/addClearButton";
import {saveAssetKeyList} from "./toggleHistory";

export const openSearchAsset = (element: HTMLElement, isStick: boolean) => {
    window.scribli.menus.menu.remove();
    element.previousElementSibling.classList.add("fn__none");
    element.classList.remove("fn__none");
    if (element.innerHTML) {
        (element.querySelector("#searchAssetInput") as HTMLInputElement).select();
        assetInputEvent(element);
        return;
    }
    const localSearch = window.scribli.storage[Constants.LOCAL_SEARCHASSET] as ISearchAssetOption;
    let enterTip = "";
    /// #if !BROWSER
    enterTip = `<kbd>${window.scribli.languages.enterKey}/${window.scribli.languages.doubleClick}</kbd> ${window.scribli.languages.showInFolder}`;
    element.innerHTML = `<div class="block__icons">
    <span data-type="assetPrevious" class="block__icon block__icon--show ariaLabel" data-position="9south" disabled="disabled" aria-label="${window.scribli.languages.previousLabel}"><svg><use xlink:href='#iconLeft'></use></svg></span>
    <span class="fn__space"></span>
    <span data-type="assetNext" class="block__icon block__icon--show ariaLabel" data-position="9south" disabled="disabled" aria-label="${window.scribli.languages.nextLabel}"><svg><use xlink:href='#iconRight'></use></svg></span>
    <span class="fn__space"></span>
    <span id="searchAssetResult" class="ft__selectnone"></span>
    <span class="fn__flex-1${!isStick ? " resize__move" : ""}" style="min-height: 100%"></span>
    <span class="fn__space"></span>
    <span id="assetMore" aria-label="${window.scribli.languages.more}" class="block__icon block__icon--show ariaLabel" data-position="9south">
        <svg><use xlink:href="#iconMore"></use></svg>
    </span>
    <span class="fn__space"></span>
    <span id="searchAssetClose" aria-label="${isStick ? window.scribli.languages.stickSearch : window.scribli.languages.globalSearch}" class="block__icon block__icon--show ariaLabel" data-position="9south">
        <svg><use xlink:href="#iconBack"></use></svg>
    </span>
</div>
<div class="b3-form__icon search__header">
    <div class="fn__flex-1" style="position: relative">
        <span class="search__history-icon ariaLabel" id="assetHistoryBtn" aria-label="${updateHotkeyTip("⌥↓")}">
            <svg data-menu="true" class="b3-form__icon-icon"><use xlink:href="#iconSearch"></use></svg>
            <svg class="search__arrowdown"><use xlink:href="#iconDown"></use></svg>
        </span>
        <input id="searchAssetInput" class="b3-text-field b3-text-field--text" placeholder="${window.scribli.languages.keyword}">
    </div>
    <div class="block__icons">
        <span data-type="assetRefresh" aria-label="${window.scribli.languages.refresh}" class="block__icon ariaLabel" data-position="9south">
            <svg><use xlink:href="#iconRefresh"></use></svg>
        </span>
        <span class="fn__space"></span>
        ${genQueryHTML(localSearch.method, "assetSyntaxCheck")}
        <span class="fn__space"></span>
        <span id="assetFilter" aria-label="${window.scribli.languages.type}" class="block__icon ariaLabel" data-position="9south">
            <svg><use xlink:href="#iconFilter"></use></svg>
        </span>
    </div>
</div>
<div class="search__layout${localSearch.layout === 1 ? " search__layout--row" : ""}">
    <div id="searchAssetList" class="fn__flex-1 search__list b3-list b3-list--background"></div>
    <div class="search__drag"></div>
    <div id="searchAssetPreview" class="fn__flex-1 search__preview b3-typography" style="padding: 8px;box-sizing: border-box;"></div>
</div>
<div class="search__tip${isStick ? " fn__none" : ""}">
    <kbd>↑/↓/PageUp/PageDown</kbd> ${window.scribli.languages.searchTip1}
    ${enterTip}
    <kbd>${window.scribli.languages.click}</kbd> ${window.scribli.languages.searchTip3}
    <kbd>Esc</kbd> ${window.scribli.languages.searchTip5}
</div>`;
    if (element.querySelector("#searchAssetList").innerHTML !== "") {
        return;
    }
    const previewElement = element.querySelector("#searchAssetPreview") as HTMLElement;
    if (localSearch.layout === 1) {
        if (localSearch.col) {
            previewElement.style.width = localSearch.col;
            previewElement.classList.remove("fn__flex-1");
        }
    } else {
        if (localSearch.row) {
            previewElement.classList.remove("fn__flex-1");
            previewElement.style.height = localSearch.row;
        }
    }

    const searchInputElement = element.querySelector("#searchAssetInput") as HTMLInputElement;
    bindSearchButtons(element);
    searchInputElement.value = localSearch.k || "";
    searchInputElement.select();
    searchInputElement.addEventListener("compositionend", (event: InputEvent) => {
        if (event.isComposing) {
            return;
        }
        assetInputEvent(element, localSearch);
    });
    searchInputElement.addEventListener("input", (event: InputEvent) => {
        if (event.isComposing) {
            return;
        }
        assetInputEvent(element, localSearch);
    });
    searchInputElement.addEventListener("blur", () => {
        saveAssetKeyList(searchInputElement);
    });
    assetInputEvent(element, localSearch);
    addClearButton({
        right: 8,
        height: searchInputElement.clientHeight,
        inputElement: searchInputElement,
        clearCB() {
            assetInputEvent(element, localSearch);
        }
    });

    const dragElement = element.querySelector(".search__drag");
    dragElement.addEventListener("mousedown", (event: MouseEvent) => {
        const documentSelf = document;
        const previousElement = dragElement.previousElementSibling as HTMLElement;
        const direction = localSearch.layout === 1 ? "lr" : "tb";
        const x = event[direction === "lr" ? "clientX" : "clientY"];
        const previousSize = direction === "lr" ? previousElement.offsetWidth : previousElement.offsetHeight;
        const nextSize = direction === "lr" ? previewElement.offsetWidth : previewElement.offsetHeight;

        previewElement.classList.remove("fn__flex-1");
        previewElement.style[direction === "lr" ? "width" : "height"] = nextSize + "px";
        const previousSelect = element.style.userSelect;
        element.style.userSelect = "none";
        documentSelf.onmousemove = (moveEvent: MouseEvent) => {
            moveEvent.preventDefault();
            moveEvent.stopPropagation();
            const previousNowSize = (previousSize + (moveEvent[direction === "lr" ? "clientX" : "clientY"] - x));
            const nextNowSize = (nextSize - (moveEvent[direction === "lr" ? "clientX" : "clientY"] - x));
            if (previousNowSize < 120 || nextNowSize < 120) {
                return;
            }
            previewElement.style[direction === "lr" ? "width" : "height"] = nextNowSize + "px";
        };

        documentSelf.onmouseup = () => {
            element.style.userSelect = previousSelect;
            documentSelf.onmousemove = null;
            documentSelf.onmouseup = null;
            documentSelf.ondragstart = null;
            documentSelf.onselectstart = null;
            documentSelf.onselect = null;
            window.scribli.storage[Constants.LOCAL_SEARCHASSET][direction === "lr" ? "col" : "row"] = previewElement[direction === "lr" ? "offsetWidth" : "offsetHeight"] + "px";
            setStorageVal(Constants.LOCAL_SEARCHASSET, window.scribli.storage[Constants.LOCAL_SEARCHASSET]);
        };
    });
    dragElement.addEventListener("dblclick", () => {
        previewElement.style[localSearch.layout === 1 ? "width" : "height"] = "";
        previewElement.classList.add("fn__flex-1");
        const direction = localSearch.layout === 1 ? "lr" : "tb";
        window.scribli.storage[Constants.LOCAL_SEARCHASSET][direction === "lr" ? "col" : "row"] = "";
        setStorageVal(Constants.LOCAL_SEARCHASSET, window.scribli.storage[Constants.LOCAL_SEARCHASSET]);
    });
    /// #endif
};

const timers = new WeakMap<Element, number>();
const rebuilding = new WeakSet<Element>();
export const assetInputEvent = (element: Element, localSearch?: ISearchAssetOption, page = 1) => {
    if (rebuilding.has(element)) return;
    const list = element.querySelector("#searchAssetList");
    const current = beginSearchRead(list);
    const preview = element.querySelector("#searchAssetPreview");
    preview.classList.add("fn__none");
    element.querySelector(".search__drag").classList.add("fn__none");
    element.querySelector("#searchAssetResult").replaceChildren();
    const previousElement = element.querySelector('[data-type="assetPrevious"]');
    const nextElement = element.querySelector('[data-type="assetNext"]');
    previousElement.setAttribute("disabled", "disabled");
    nextElement.setAttribute("disabled", "disabled");
    clearTimeout(timers.get(element));
    timers.set(element, window.setTimeout(() => {
        if (!current()) return;
        if (!localSearch) {
            localSearch = window.scribli.storage[Constants.LOCAL_SEARCHASSET] as ISearchAssetOption;
        }
        const searchInputElement = element.querySelector("#searchAssetInput") as HTMLInputElement;
        void fetchSyncPost("/api/search/fullTextSearchAssetContent", {
            page,
            query: searchInputElement.value,
            types: localSearch.types,
            method: localSearch.method,
            orderBy: localSearch.sort
        }, undefined, true).then(response => {
            if (!current()) return;
            if (response.code || !Array.isArray(response.data?.assetContents)) throw new Error(response.msg);
            if (page > 1 && !response.data.assetContents.length) {
                assetInputEvent(element, localSearch, Math.min(page - 1, response.data.pageCount || 1));
                return;
            }
            if (page > 1) previousElement.removeAttribute("disabled");
            if (page < response.data.pageCount) {
                nextElement.removeAttribute("disabled");
            } else {
                nextElement.setAttribute("disabled", "disabled");
            }
            let resultHTML = "";
            response.data.assetContents.forEach((item: {
                content: string
                ext: string
                id: string
                path: string
                name: string
                hSize: string
            }, index: number) => {
                resultHTML += `<div data-type="search-item" class="b3-list-item${index === 0 ? " b3-list-item--focus" : ""}" data-id="${item.id}">
<span class="ft__on-surface">${item.ext}</span>
<span class="fn__space"></span>
<span class="b3-list-item__text">${item.content}</span>
<span class="b3-list-item__meta">${item.hSize}</span>
<span class="b3-list-item__meta b3-list-item__meta--ellipsis ariaLabel" aria-label="${escapeAriaLabel(item.path)}">${escapeHtml(item.name)}</span>
</div>`;
            });
            const previewElement = element.querySelector("#searchAssetPreview");
            if (response.data.assetContents.length > 0) {
                previewElement.classList.remove("fn__none");
                element.querySelector(".search__drag")?.classList.remove("fn__none");
                renderPreview(previewElement, response.data.assetContents[0].id, searchInputElement.value, localSearch.method);
            } else {
                previewElement.classList.add("fn__none");
                element.querySelector(".search__drag")?.classList.add("fn__none");
            }
            element.querySelector("#searchAssetResult").innerHTML = `<span class="fn__flex-center">${page}/${response.data.pageCount || 1}</span><span class="fn__space"></span>
<span class="ft__on-surface">${window.scribli.languages.total} ${response.data.matchedAssetCount}</span>`;
            element.querySelector("#searchAssetList").innerHTML = resultHTML || `<div class="search__empty">
    ${window.scribli.languages.emptyContent}
</div>`;
        }).catch(error => {
            if (current()) showSearchRetry(list, error.message, () => assetInputEvent(element, localSearch, page));
        }).finally(() => {
            if (current()) list.removeAttribute("aria-busy");
        });
    }, Constants.TIMEOUT_INPUT));
};

export const renderPreview = (element: Element, id: string, query: string, queryMethod: number) => {
    const current = beginSearchRead(element);
    void fetchSyncPost("/api/search/getAssetContent", {id, query, queryMethod}, undefined, true).then(response => {
        if (!current()) return;
        if (response.code || typeof response.data?.assetContent?.content !== "string") throw new Error(response.msg);
        element.innerHTML = `<p style="white-space: pre-wrap;">${response.data.assetContent.content}</p>`;
        const matchElement = element.querySelector("mark");
        if (matchElement) {
            matchElement.classList.add("mark--hl");
            const contentRect = element.getBoundingClientRect();
            element.scrollTop = element.scrollTop + matchElement.getBoundingClientRect().top - contentRect.top - contentRect.height / 2;
        }
    }).catch(() => {
        if (current()) showSearchRetry(element, window.scribli.languages.searchPreviewFailed, () => renderPreview(element, id, query, queryMethod));
    }).finally(() => {
        if (current()) element.removeAttribute("aria-busy");
    });
};

export const renderNextAssetMark = (element: Element) => {
    let matchElement;
    const allMatchElements = Array.from(element.querySelectorAll("mark"));
    allMatchElements.find((item, itemIndex) => {
        if (item.classList.contains("mark--hl")) {
            item.classList.remove("mark--hl");
            matchElement = allMatchElements[itemIndex + 1];
            return;
        }
    });
    if (!matchElement) {
        matchElement = allMatchElements[0];
    }
    if (matchElement) {
        matchElement.classList.add("mark--hl");
        const contentRect = element.getBoundingClientRect();
        element.scrollTop = element.scrollTop + matchElement.getBoundingClientRect().top - contentRect.top - contentRect.height / 2;
    }
};

export const assetMethodMenu = (target: HTMLElement, cb: () => void) => {
    const method = window.scribli.storage[Constants.LOCAL_SEARCHASSET].method;
    if (!window.scribli.menus.menu.element.classList.contains("fn__none") &&
        window.scribli.menus.menu.element.getAttribute("data-name") === Constants.MENU_SEARCH_ASSET_METHOD) {
        window.scribli.menus.menu.remove();
        return;
    }
    window.scribli.menus.menu.remove();
    window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_SEARCH_ASSET_METHOD);
    window.scribli.menus.menu.append(new MenuItem({
        icon: "iconExact",
        label: window.scribli.languages.keyword,
        current: method === 0,
        click() {
            window.scribli.storage[Constants.LOCAL_SEARCHASSET].method = 0;
            cb();
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        icon: "iconQuote",
        label: window.scribli.languages.querySyntax,
        current: method === 1,
        click() {
            window.scribli.storage[Constants.LOCAL_SEARCHASSET].method = 1;
            cb();
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        icon: "iconRegex",
        label: window.scribli.languages.regex,
        current: method === 3,
        click() {
            window.scribli.storage[Constants.LOCAL_SEARCHASSET].method = 3;
            cb();
        }
    }).element);
    const rect = target.getBoundingClientRect();
    window.scribli.menus.menu.popup({x: rect.right, y: rect.bottom, isLeft: true});
};

const filterTypesHTML = (types: IObject) => {
    let html = "";
    Constants.SCRIBLI_ASSETS_SEARCH.slice().sort((a: string, b: string) => {
        return a.localeCompare(b);
    }).forEach((type: string) => {
        html += `<label class="fn__flex b3-label">
        <div class="fn__flex-1 fn__flex-center">
            ${type}
        </div>
        <span class="fn__space"></span>
        <input class="b3-switch fn__flex-center" data-type="${type}" type="checkbox" ${types[type] ? " checked" : ""}>
    </label>`;
    });
    return html;
};

export const assetFilterMenu = (assetsElement: Element) => {
    const localData = window.scribli.storage[Constants.LOCAL_SEARCHASSET].types;
    let saving = false;
    const filterDialog = new Dialog({
        beforeDismiss: () => !saving,
        title: window.scribli.languages.type,
        content: `<div class="b3-dialog__content">${filterTypesHTML(localData)}</div>
<div role="alert" class="ft__error ft__breakword"></div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text">${window.scribli.languages.confirm}</button>
</div>`,
        width: "min(520px, 94vw)",
        height: "70vh",
    });
    filterDialog.element.setAttribute("data-key", Constants.DIALOG_SEARCHASSETSTYPE);
    const btnsElement = filterDialog.element.querySelectorAll(".b3-button");
    btnsElement[0].addEventListener("click", () => {
        filterDialog.destroy();
    });
    btnsElement[1].addEventListener("click", async () => {
        if (btnsElement[1].hasAttribute("disabled")) return;
        const types = {...localData};
        filterDialog.element.querySelectorAll<HTMLInputElement>(".b3-switch").forEach(item => {
            types[item.dataset.type] = item.checked;
        });
        const controls = filterDialog.element.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button");
        const error = filterDialog.element.querySelector('[role="alert"]');
        error.textContent = "";
        saving = true;
        controls.forEach(control => control.disabled = true);
        try {
            if (!window.scribli.config.readonly && !window.scribli.isPublish) {
                const key = Constants.LOCAL_SEARCHASSET;
                const response = await fetchSyncPost("/api/storage/setLocalStorageVal", {
                    app: Constants.SCRIBLI_APPID, key, val: {...window.scribli.storage[key], types},
                }, undefined, true);
                if (response.code !== 0) throw new Error(response.msg);
            }
            Object.assign(localData, types);
            if (assetsElement.isConnected) assetInputEvent(assetsElement);
            filterDialog.destroy();
        } catch (reason) {
            saving = false;
            controls.forEach(control => control.disabled = false);
            error.textContent = reason instanceof Error && reason.message || window.scribli.languages.settingsSaveFailed;
        }
    });
};

export const assetMoreMenu = (target: Element, element: Element, cb: () => void) => {
    if (!window.scribli.menus.menu.element.classList.contains("fn__none") &&
        window.scribli.menus.menu.element.getAttribute("data-name") === Constants.MENU_SEARCH_ASSET_MORE) {
        window.scribli.menus.menu.remove();
        return;
    }
    window.scribli.menus.menu.remove();
    window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_SEARCH_ASSET_MORE);
    const localData = window.scribli.storage[Constants.LOCAL_SEARCHASSET];
    const sortMenu = [{
        iconHTML: "",
        label: window.scribli.languages.sortByRankAsc,
        current: localData.sort === 1,
        click() {
            localData.sort = 1;
            cb();
        }
    }, {
        iconHTML: "",
        label: window.scribli.languages.sortByRankDesc,
        current: localData.sort === 0,
        click() {
            localData.sort = 0;
            cb();
        }
    }, {
        iconHTML: "",
        label: window.scribli.languages.modifiedASC,
        current: localData.sort === 2,
        click() {
            localData.sort = 2;
            cb();
        }
    }, {
        iconHTML: "",
        label: window.scribli.languages.modifiedDESC,
        current: localData.sort === 3,
        click() {
            localData.sort = 3;
            cb();
        }
    }];
    window.scribli.menus.menu.append(new MenuItem({
        iconHTML: "",
        label: window.scribli.languages.sort,
        type: "submenu",
        submenu: sortMenu,
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        iconHTML: "",
        label: window.scribli.languages.layout,
        type: "submenu",
        submenu: [{
            iconHTML: "",
            label: window.scribli.languages.topBottomLayout,
            current: localData.layout === 0,
            click() {
                element.querySelector(".search__layout").classList.remove("search__layout--row");
                const previewElement = element.querySelector("#searchAssetPreview") as HTMLElement;
                previewElement.style.width = "";
                if (localData.row) {
                    previewElement.style.height = localData.row;
                    previewElement.classList.remove("fn__flex-1");
                } else {
                    previewElement.classList.add("fn__flex-1");
                }
                localData.layout = 0;
                setStorageVal(Constants.LOCAL_SEARCHASSET, window.scribli.storage[Constants.LOCAL_SEARCHASSET]);
            }
        }, {
            iconHTML: "",
            label: window.scribli.languages.leftRightLayout,
            current: localData.layout === 1,
            click() {
                const previewElement = element.querySelector("#searchAssetPreview") as HTMLElement;
                element.querySelector(".search__layout").classList.add("search__layout--row");
                previewElement.style.height = "";
                if (localData.col) {
                    previewElement.style.width = localData.col;
                    previewElement.classList.remove("fn__flex-1");
                } else {
                    previewElement.classList.add("fn__flex-1");
                }
                localData.layout = 1;
                setStorageVal(Constants.LOCAL_SEARCHASSET, window.scribli.storage[Constants.LOCAL_SEARCHASSET]);
            }
        }]
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        iconHTML: "",
        label: window.scribli.languages.rebuildAssetContentIndex,
        click() {
            const list = element.querySelector("#searchAssetList");
            const rebuild = async () => {
                if (rebuilding.has(element)) return;
                rebuilding.add(element);
                const current = beginSearchRead(list);
                element.querySelector("#searchAssetPreview").classList.add("fn__none");
                element.querySelector(".search__drag").classList.add("fn__none");
                element.querySelector("#searchAssetResult").replaceChildren();
                list.textContent = window.scribli.languages._kernel[216];
                element.querySelectorAll('[data-type="assetPrevious"], [data-type="assetNext"]').forEach(button => button.setAttribute("disabled", "disabled"));
                try {
                    const response = await fetchSyncPost("/api/asset/fullReindexAssetContent?wait=true", {}, undefined, true);
                    if (response.code) throw new Error(response.msg);
                } catch (error) {
                    if (current()) {
                        list.removeAttribute("aria-busy");
                        element.querySelector("#searchAssetResult").replaceChildren();
                        showSearchRetry(list, error.message, rebuild);
                    }
                    return;
                } finally {
                    rebuilding.delete(element);
                }
                if (current()) assetInputEvent(element, localData);
            };
            void rebuild();
        },
    }).element);
    const rect = target.getBoundingClientRect();
    window.scribli.menus.menu.popup({x: rect.right, y: rect.bottom, isLeft: true});
};
