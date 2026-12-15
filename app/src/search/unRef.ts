import {Constants} from "../constants";
import {fetchSyncPost} from "../util/fetch";
import {beginSearchRead, bindSearchButtons, showSearchRetry} from "./panel";
import {setStorageVal} from "../protyle/util/compatibility";
import {getArticle, getAttr} from "./util";
import {escapeAriaLabel, escapeLessThans} from "../util/escape";
import {getIconByType} from "../editor/getIcon";
import {unicode2Emoji} from "../emoji";
import {getDisplayName, getNotebookName} from "../util/pathName";
import {Protyle} from "../protyle";
import {resize} from "../protyle/util/resize";
import {Menu} from "../plugin/Menu";

export const openSearchUnRef = (element: HTMLElement, editor: Protyle) => {
    window.scribli.menus.menu.remove();
    element.previousElementSibling.previousElementSibling.classList.add("fn__none");
    element.classList.remove("fn__none");
    const list = element.querySelector<HTMLElement>("#searchUnRefList");
    list.tabIndex = 0;
    list.focus();
    if (element.dataset.initialized) return getUnRefList(element, editor);
    element.dataset.initialized = "true";
    bindSearchButtons(element.querySelector(".block__icons"));
    const localSearch = window.scribli.storage[Constants.LOCAL_SEARCHUNREF] as ISearchAssetOption;
    if (localSearch.layout === 1) {
        if (localSearch.col) {
            editor.protyle.element.style.width = localSearch.col;
            editor.protyle.element.classList.remove("fn__flex-1");
        }
    } else {
        if (localSearch.row) {
            editor.protyle.element.classList.remove("fn__flex-1");
            editor.protyle.element.style.height = localSearch.row;
        }
    }

    const dragElement = element.querySelector(".search__drag");
    dragElement.addEventListener("mousedown", (event: MouseEvent) => {
        const documentSelf = document;
        const nextElement = dragElement.nextElementSibling as HTMLElement;
        const previousElement = dragElement.previousElementSibling as HTMLElement;
        const direction = localSearch.layout === 1 ? "lr" : "tb";
        const x = event[direction === "lr" ? "clientX" : "clientY"];
        const previousSize = direction === "lr" ? previousElement.clientWidth : previousElement.clientHeight;
        const nextSize = direction === "lr" ? nextElement.clientWidth : nextElement.clientHeight;

        nextElement.classList.remove("fn__flex-1");
        nextElement.style[direction === "lr" ? "width" : "height"] = nextSize + "px";
        element.style.userSelect = "none";
        documentSelf.onmousemove = (moveEvent: MouseEvent) => {
            moveEvent.preventDefault();
            moveEvent.stopPropagation();
            const previousNowSize = (previousSize + (moveEvent[direction === "lr" ? "clientX" : "clientY"] - x));
            const nextNowSize = (nextSize - (moveEvent[direction === "lr" ? "clientX" : "clientY"] - x));
            if (previousNowSize < 120 || nextNowSize < 120) {
                return;
            }
            nextElement.style[direction === "lr" ? "width" : "height"] = nextNowSize + "px";
        };

        documentSelf.onmouseup = () => {
            element.style.userSelect = "";
            documentSelf.onmousemove = null;
            documentSelf.onmouseup = null;
            documentSelf.ondragstart = null;
            documentSelf.onselectstart = null;
            documentSelf.onselect = null;
            window.scribli.storage[Constants.LOCAL_SEARCHUNREF][direction === "lr" ? "col" : "row"] = nextElement[direction === "lr" ? "clientWidth" : "clientHeight"] + "px";
            setStorageVal(Constants.LOCAL_SEARCHUNREF, window.scribli.storage[Constants.LOCAL_SEARCHUNREF]);
            if (direction === "lr") {
                resize(editor.protyle);
            }
        };
    });
    dragElement.addEventListener("dblclick", () => {
        editor.protyle.element.style[localSearch.layout === 1 ? "width" : "height"] = "";
        editor.protyle.element.classList.add("fn__flex-1");
        const direction = localSearch.layout === 1 ? "lr" : "tb";
        window.scribli.storage[Constants.LOCAL_SEARCHUNREF][direction === "lr" ? "col" : "row"] = "";
        setStorageVal(Constants.LOCAL_SEARCHUNREF, window.scribli.storage[Constants.LOCAL_SEARCHUNREF]);
        if (direction === "lr") {
            resize(editor.protyle);
        }
    });
    getUnRefList(element, editor);
};

export const getUnRefList = (element: Element, edit: Protyle, page = 1) => {
    const list = element.querySelector("#searchUnRefList");
    const current = beginSearchRead(list);
    edit.protyle.element.classList.add("fn__none");
    element.querySelector(".search__drag").classList.add("fn__none");
    element.querySelector("#searchUnRefResult").replaceChildren();
    const previousElement = element.querySelector('[data-type="unRefPrevious"]');
    const nextElement = element.querySelector('[data-type="unRefNext"]');
    previousElement.setAttribute("disabled", "disabled");
    nextElement.setAttribute("disabled", "disabled");
    void fetchSyncPost("/api/search/listInvalidBlockRefs", {page}, undefined, true).then(response => {
        if (!current()) return;
        if (response.code || !Array.isArray(response.data?.blocks)) throw new Error(response.msg);
        if (page > 1 && !response.data.blocks.length) {
            getUnRefList(element, edit, Math.min(page - 1, response.data.pageCount || 1));
            return;
        }
        if (page > 1) previousElement.removeAttribute("disabled");
        if (page < response.data.pageCount) {
            nextElement.removeAttribute("disabled");
        } else {
            nextElement.setAttribute("disabled", "disabled");
        }
        let resultHTML = "";
        response.data.blocks.forEach((item: IBlock, index: number) => {
            const title = getNotebookName(item.box) + getDisplayName(item.hPath, false);
            resultHTML += `<div data-type="search-item" class="b3-list-item${index === 0 ? " b3-list-item--focus" : ""}" data-node-id="${item.id}" data-root-id="${item.rootID}">
<svg class="b3-list-item__graphic"><use xlink:href="#${getIconByType(item.type)}"></use></svg>
${unicode2Emoji(item.ial.icon, "b3-list-item__graphic", true)}
<span class="b3-list-item__text">${item.content}</span>
${getAttr(item)}
<span class="b3-list-item__meta b3-list-item__meta--ellipsis ariaLabel" aria-label="${escapeAriaLabel(title)}">${escapeLessThans(title)}</span>
</div>`;
        });
        if (response.data.blocks.length > 0) {
            edit.protyle.element.classList.remove("fn__none");
            element.querySelector(".search__drag")?.classList.remove("fn__none");
            getArticle({
                edit,
                id: response.data.blocks[0].id,
            });
        } else {
            edit.protyle.element.classList.add("fn__none");
            element.querySelector(".search__drag")?.classList.add("fn__none");
        }
        element.querySelector("#searchUnRefResult").innerHTML = `${page}/${response.data.pageCount || 1}<span class="fn__space"></span>
<span class="ft__on-surface">${window.scribli.languages.findInDoc.replace("${x}", response.data.matchedRootCount).replace("${y}", response.data.matchedBlockCount)}</span>`;
        element.querySelector("#searchUnRefList").innerHTML = resultHTML || `<div class="search__empty">
    ${window.scribli.languages.emptyContent}
</div>`;
    }).catch(error => {
        if (current()) showSearchRetry(list, error.message, () => getUnRefList(element, edit, page));
    }).finally(() => {
        if (current()) list.removeAttribute("aria-busy");
    });
};

export const unRefMoreMenu = (target: Element, element: Element, edit: Protyle) => {
    const menu = new Menu(Constants.MENU_SEARCH_UNREF_MORE);
    if (menu.isOpen) {
        return;
    }
    const localData = window.scribli.storage[Constants.LOCAL_SEARCHUNREF];
    menu.addItem({
        icon: "iconLayout",
        label: window.scribli.languages.layout,
        type: "submenu",
        submenu: [{
            iconHTML: "",
            label: window.scribli.languages.topBottomLayout,
            current: localData.layout === 0,
            click() {
                element.querySelector(".search__layout").classList.remove("search__layout--row");
                edit.protyle.element.style.width = "";
                if (localData.row) {
                    edit.protyle.element.style.height = localData.row;
                    edit.protyle.element.classList.remove("fn__flex-1");
                } else {
                    edit.protyle.element.classList.add("fn__flex-1");
                }
                resize(edit.protyle);
                localData.layout = 0;
                setStorageVal(Constants.LOCAL_SEARCHUNREF, window.scribli.storage[Constants.LOCAL_SEARCHUNREF]);
            }
        }, {
            iconHTML: "",
            label: window.scribli.languages.leftRightLayout,
            current: localData.layout === 1,
            click() {
                element.querySelector(".search__layout").classList.add("search__layout--row");
                edit.protyle.element.style.height = "";
                if (localData.col) {
                    edit.protyle.element.style.width = localData.col;
                    edit.protyle.element.classList.remove("fn__flex-1");
                } else {
                    edit.protyle.element.classList.add("fn__flex-1");
                }
                resize(edit.protyle);
                localData.layout = 1;
                setStorageVal(Constants.LOCAL_SEARCHUNREF, window.scribli.storage[Constants.LOCAL_SEARCHUNREF]);
            }
        }]
    });
    menu.addItem({
        icon: "iconRefresh",
        label: window.scribli.languages.refresh,
        click() {
            getUnRefList(element, edit);
        },
    });
    const rect = target.getBoundingClientRect();
    menu.open({x: rect.right, y: rect.bottom, isLeft: true});
};
