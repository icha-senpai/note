import * as path from "path";
import {fetchPost, fetchPostStrict, RejectedSave} from "./fetch";
import {Dialog} from "../dialog";
import {escapeHtml} from "./escape";
import {isMobile} from "./functions";
import {focusByRange} from "../protyle/util/selection";
import {unicode2Emoji} from "../emoji";
import {Constants} from "../constants";
/// #if !BROWSER
import {ipcRenderer} from "electron";
/// #endif
import {showMessage} from "../dialog/message";
import {isOnlyMeta, isWindows, setStorageVal, updateHotkeyTip} from "../protyle/util/compatibility";
import {matchHotKey} from "../protyle/util/hotKey";
import {Menu} from "../plugin/Menu";
import {hasClosestByClassName} from "../protyle/util/hasClosest";
import {mergePathSegments} from "./mergePathSegments";
import {expandFileTree} from "../layout/dock/fileTreeAnimation";

export const useShell = (cmd: "showItemInFolder" | "openPath", filePath: string) => {
    /// #if !BROWSER
    ipcRenderer.send(Constants.SCRIBLI_CMD, {
        cmd,
        filePath: filePath
    });
    /// #endif
};

/**
 * Check if the given URI is a valid Scribli URI protocol.
 * @param uri - the URI to check
 */
export const isScribliUriProtocol = (uri: URL | string | null | undefined): boolean => {
    try {
        if (uri == null) return false;

        const uriObj = uri instanceof URL ? uri : new URL(uri);
        if (uriObj.protocol === "scribli:" || uriObj.protocol === "web+scribli:") {
            return true;
        }
        return false;
    } catch (error) {
        return false;
    }
};

/**
 * Parse scribli://blocks/20221031001313-rk7sd0e?focus=1&fullscreen=1
 * @param uri - the Scribli block URI to parse
 * @returns the block id and other info, or null if the uri is not a valid Scribli block URI
 */
export const parseScribliUriInfo = (uri: URL | string | null | undefined): IScribliUriBlockInfo | null => {
    try {
        if (uri == null) return null;

        const uriObj = uri instanceof URL ? uri : new URL(uri);
        if (!isScribliUriProtocol(uriObj)) {
            return null;
        }
        if (uriObj.hostname === "blocks" && /^\/\d{14}-\w{7}/.test(uriObj.pathname)) {
            const avItemID = uriObj.searchParams.get("avItemID") || undefined;
            const avViewID = uriObj.searchParams.get("avViewID") || undefined;
            const avGroupID = uriObj.searchParams.get("avGroupID") || undefined;
            const isNodeID = (id?: string) => !id || /^\d{14}-\w{7}$/.test(id);
            if (!isNodeID(avItemID) || !isNodeID(avViewID) || !isNodeID(avGroupID)) {
                return null;
            }
            return {
                id: uriObj.pathname.substring(1, 1 + 22),
                focus: uriObj.searchParams.get("focus") === "1",
                fullscreen: uriObj.searchParams.get("fullscreen") === "1",
                avItemID,
                avViewID,
                avGroupID,
            };
        }
        return null;
    } catch (error) {
        return null;
    }
};

export const parseUriInfo = (): IScribliUriBlockInfo => {
    const searchParams = new URLSearchParams(window.location.search);
    if (searchParams.has("url")) {
        const dataInfo = parseScribliUriInfo(searchParams.get("url"));
        if (dataInfo != null) {
            window.scribli.editorIsFullscreen = dataInfo.fullscreen;
            return dataInfo;
        }
    }

    // Supports opening a web block through the `id` and `focus` URL query parameters.
    const fullscreen = searchParams.get("fullscreen") === "1";
    window.scribli.editorIsFullscreen = fullscreen;
    return {
        id: searchParams.get("id") ?? "",
        focus: searchParams.get("focus") === "1",
        fullscreen,
    };
};

/* redirect to auth page */
export const redirectToCheckAuth = async (to: string = window.location.href) => {
    if (window.scribli.config.readonly || window.scribli.isPublish) {
        return;
    }

    const url = new URL(window.location.origin);
    url.pathname = "/check-auth";
    url.searchParams.set("to", to);
    window.location.href = url.href;
};

export const addBaseURL = () => {
    let baseURLElement = document.getElementById("baseURL");
    if (!baseURLElement) {
        baseURLElement = document.createElement("base");
        baseURLElement.id = "baseURL";
    }
    baseURLElement.setAttribute("href", location.origin);
    document.getElementsByTagName("head")[0].appendChild(baseURLElement);
};

export const getDisplayName = (filePath: string, basename = true, removeSY = false) => {
    let name = filePath;
    if (basename) {
        name = pathPosix().basename(filePath);
    }
    if (removeSY && name.endsWith(".sy")) {
        name = name.substr(0, name.length - 3);
    }
    return name;
};

export const getDocDisplayName = (name: string, titleEmpty?: boolean, escape?: boolean) => {
    if (titleEmpty) {
        return window.scribli.languages["_kernel"][16];
    }
    const displayName = getDisplayName(name, true, true);
    if (escape) {
        return Lute.EscapeHTMLStr(displayName);
    }
    return displayName;
};

export const getAssetName = (assetPath: string) => {
    return pathPosix().basename(assetPath, pathPosix().extname(assetPath)).replace(/-\d{14}-\w{7}/, "");
};

export const isLocalPath = (link: string) => {
    if (!link) {
        return false;
    }

    link = link.trim();
    if (1 > link.length) {
        return false;
    }

    link = link.toLowerCase();
    if (link.startsWith("assets/") || link.startsWith("file://") || link.startsWith("\\\\")) {
        return true;
    }

    if (isWindows()) {
        const colonIdx = link.indexOf(":");
        return 1 === colonIdx;
    }
    return link.startsWith("/");
};

export const pathPosix = () => {
    if (path.posix) {
        return path.posix;
    }
    return path;
};

export const originalPath = () => {
    return path;
};

export const getTopPaths = (liElements: Element[]) => {
    const fromPaths: string[] = [];
    liElements.forEach((item: HTMLElement) => {
        if (item.getAttribute("data-type") !== "navigation-root") {
            const dataPath = item.getAttribute("data-path");
            const isChild = fromPaths.find(item => {
                if (dataPath.startsWith(item.replace(".sy", ""))) {
                    return true;
                }
            });
            if (!isChild) {
                fromPaths.push(dataPath);
            }
        }
    });
    return fromPaths;
};

export const movePathTo = (options: {
    cb?: (toPath: string[], toNotebook: string[]) => void,
    paths?: string[],
    range?: Range,
    title?: string,
    flashcard: boolean
    rootIDs?: string[],
}) => {
    const exitDialog = window.scribli.dialogs.find((item) => {
        if (!item.element.inert && item.element.querySelector("#foldList")) {
            if (!item.element.hasAttribute("aria-busy")) item.destroy();
            return true;
        }
    });
    if (exitDialog) {
        return;
    }
    const dialog = new Dialog({
        title: `<div style="padding: 8px;">
    ${options.title || window.scribli.languages.move}
    <div style="max-height: 16px;line-height: 14px;-webkit-mask-image: linear-gradient(to top, rgba(0, 0, 0, 0) 0, #000 6px);padding-bottom: 4px;margin-bottom: -4px" class="ft__smaller ft__on-surface fn__hidescrollbar"></div>
</div>`,
        content: `<div class="b3-form__icon" style="margin: 8px">
    <span data-menu="true" class="b3-form__icon-list fn__a b3-tooltips b3-tooltips__s" aria-label="${updateHotkeyTip("⌥↓")}">
        <svg class="svg--mid"><use xlink:href="#iconSearch"></use></svg>
        <svg class="svg--smaller"><use xlink:href="#iconDown"></use></svg>
    </span>
    <input class="b3-text-field fn__block" style="padding-left: 42px;" value="" aria-label="${window.scribli.languages.search}" placeholder="${window.scribli.languages.search}">
</div>
<div role="alert" class="ft__error fn__none" style="margin:0 12px 8px"></div>
<ul id="foldList" class="fn__flex-1 fn__none b3-list b3-list--background${isMobile() ? " b3-list--mobile" : ""}" style="overflow: auto;position: relative"></ul>
<div id="foldTree" class="fn__flex-1${isMobile() ? " b3-list--mobile" : ""}" style="overflow: auto;position: relative"></div>
<div class="fn__hr"></div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button disabled class="b3-button b3-button--text">${window.scribli.languages.confirm}</button>
</div>`,
        width: isMobile() ? "92vw" : "min(92vw, max(420px, 50vw))",
        height: isMobile() ? "80vh" : "min(70vh, max(240px, 100vh - 216px))",
        destroyCallback() {
            if (options.range) {
                focusByRange(options.range);
            }
        }
    });
    dialog.element.querySelector(".b3-dialog__header").setAttribute("style", "padding:0");
    dialog.element.setAttribute("data-key", Constants.DIALOG_MOVEPATHTO);
    if (options.paths && options.paths.length > 0) {
        fetchPost("/api/filetree/getHPathsByPaths", {paths: options.paths}, (response) => {
            dialog.element.querySelector(".b3-dialog__header .ft__smaller").innerHTML = escapeHtml(response.data.join(" "));
        });
    }
    const searchListElement = dialog.element.querySelector("#foldList");
    const searchTreeElement = dialog.element.querySelector("#foldTree");
    const inputElement = dialog.element.querySelector<HTMLInputElement>(".b3-text-field");
    const confirm = dialog.element.querySelector<HTMLButtonElement>(".b3-button--text");
    const status = dialog.element.querySelector<HTMLElement>('[role="alert"]');
    const selected = () => Array.from((inputElement.value.trim() ? searchListElement : searchTreeElement)
        .querySelectorAll<HTMLElement>(".b3-list-item--focus")).filter(item => !item.closest(".fn__none"));
    const invalid = (path: string) => options.paths?.some(source => path === source || path.startsWith(source.slice(0, -3) + "/"));
    const syncSelection = () => {
        if (inputElement.disabled) return;
        const items = selected();
        const blocked = items.some(item => invalid(item.dataset.path));
        confirm.disabled = !items.length || blocked;
        if (blocked) message(window.scribli.languages.moveInvalidDestination);
        else if (status.textContent === window.scribli.languages.moveInvalidDestination) message();
    };
    const message = (text = "", retry?: () => void) => {
        status.textContent = text;
        status.classList.toggle("fn__none", !text);
        if (retry) {
            const button = document.createElement("button");
            button.className = "b3-button b3-button--outline";
            button.textContent = window.scribli.languages.retry;
            button.onclick = event => {
                event.stopPropagation();
                inputElement.focus();
                retry();
            };
            status.append(" ", button);
        }
    };
    const submit = async () => {
        if (confirm.disabled || dialog.element.inert || dialog.element.hasAttribute("aria-busy")) return;
        const items = selected();
        if (!items.length || items.some(item => invalid(item.dataset.path))) return;
        const paths = items.map(item => item.dataset.path);
        const boxes = items.map(item => item.dataset.box);
        if (!options.paths) {
            options.cb(paths, boxes);
            dialog.destroy();
            return;
        }
        if (!options.paths.length || window.scribli.config.readonly) return;
        message();
        dialog.element.setAttribute("aria-busy", "true");
        dialog.setCloseDisabled(true);
        const body = dialog.element.querySelector<HTMLElement>(".b3-dialog__body");
        body.inert = true;
        try {
            await fetchPostStrict("/api/filetree/moveDocs", {fromPaths: options.paths, toNotebook: boxes[0], toPath: paths[0]});
            dialog.destroy();
        } catch (error) {
            body.inert = false;
            dialog.setCloseDisabled(false);
            dialog.element.removeAttribute("aria-busy");
            if (error instanceof RejectedSave && options.paths.length === 1) {
                message(error.message);
                inputElement.focus();
            } else {
                message(window.scribli.languages.documentMoveUnconfirmed);
                confirm.disabled = inputElement.disabled = true;
                searchTreeElement.setAttribute("inert", "");
                searchListElement.setAttribute("inert", "");
                dialog.element.querySelector<HTMLButtonElement>(".b3-button--cancel").focus();
            }
        }
    };
    const loadTree = () => {
        message();
        searchTreeElement.setAttribute("aria-busy", "true");
        void fetchPostStrict("/api/notebook/lsNotebooks", {flashcard: options.flashcard}, response => {
            if (!dialog.element.inert) renderTree(response.data.notebooks);
        }).catch(error => {
            if (!inputElement.value.trim() && !dialog.element.inert) message(error.message, loadTree);
        }).finally(() => searchTreeElement.removeAttribute("aria-busy"));
    };
    const renderTree = (notebooks: INotebook[]) => {
        let html = "";
        notebooks.forEach((item) => {
            if (!item.closed) {
                let countHTML = "";
                if (options.flashcard) {
                    countHTML = `<span class="counter counter--right b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.flashcardNewCard}">${item.newFlashcardCount}</span>
<span class="counter counter--right b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.flashcardDueCard}">${item.dueFlashcardCount}</span>
<span class="counter counter--right b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.flashcardCard}">${item.flashcardCount}</span>`;
                }
                html += `<ul class="b3-list b3-list--background">
<li class="b3-list-item${html === "" ? " b3-list-item--focus" : ""}" data-path="/" data-box="${item.id}">
    <span class="b3-list-item__toggle b3-list-item__toggle--hl">
        <svg class="b3-list-item__arrow"><use xlink:href="#iconRight"></use></svg>
    </span>
    ${unicode2Emoji(item.icon || window.scribli.storage[Constants.LOCAL_IMAGES].note, "b3-list-item__graphic", true)}
    <span class="b3-list-item__text">${escapeHtml(item.name)}</span>
    ${countHTML}
</li></ul>`;
            }
        });
        searchTreeElement.innerHTML = html;
        syncSelection();
    };
    loadTree();

    inputElement.value = window.scribli.storage[Constants.LOCAL_MOVE_PATH].k;
    inputElement.select();
    let generation = 0;
    const inputEvent = (event?: InputEvent) => {
        const request = ++generation;
        searchListElement.replaceChildren();
        searchListElement.removeAttribute("aria-busy");
        confirm.disabled = true;
        message();
        if (event && event.isComposing) {
            return;
        }
        if (inputElement.value.trim() === "") {
            searchListElement.classList.add("fn__none");
            searchTreeElement.classList.remove("fn__none");
            if (!searchTreeElement.children.length && !searchTreeElement.hasAttribute("aria-busy")) loadTree();
            syncSelection();
            return;
        }
        searchTreeElement.classList.add("fn__none");
        searchListElement.classList.remove("fn__none");
        searchListElement.scrollTo(0, 0);
        searchListElement.setAttribute("aria-busy", "true");
        void fetchPostStrict("/api/filetree/searchDocs", {
            k: inputElement.value,
            flashcard: options.flashcard,
            excludeIDs: options.rootIDs,
        }, (data) => {
            if (request !== generation || dialog.element.inert) return;
            let fileHTML = "";
            data.data.forEach((item: {
                boxIcon: string,
                box: string,
                hPath: string,
                path: string,
                newFlashcardCount: string,
                dueFlashcardCount: string,
                flashcardCount: string
            }) => {
                let countHTML = "";
                if (options.flashcard) {
                    countHTML = `<span class="fn__flex-1"></span>
<span class="counter counter--right b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.flashcardNewCard}">${item.newFlashcardCount}</span>
<span class="counter counter--right b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.flashcardDueCard}">${item.dueFlashcardCount}</span>
<span class="counter counter--right b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.flashcardCard}">${item.flashcardCount}</span>`;
                }
                fileHTML += `<li class="b3-list-item${fileHTML === "" ? " b3-list-item--focus" : ""}" data-path="${item.path}" data-box="${item.box}">
    ${unicode2Emoji(item.boxIcon || window.scribli.storage[Constants.LOCAL_IMAGES].note, "b3-list-item__graphic", true)}
    <span class="b3-list-item__showall" style="padding: 4px 0">${escapeHtml(item.hPath)}</span>
    ${countHTML}
</li>`;
            });
            searchListElement.innerHTML = fileHTML;
            if (!fileHTML) message(window.scribli.languages.emptyContent);
            syncSelection();
        }).catch(error => {
            if (request === generation && !dialog.element.inert) message(error.message, inputEvent);
        }).finally(() => {
            if (request === generation) searchListElement.removeAttribute("aria-busy");
        });
    };

    const toggleMovePathHistory = () => {
        const keys = window.scribli.storage[Constants.LOCAL_MOVE_PATH].keys;
        if (!keys || keys.length === 0 || (keys.length === 1 && keys[0] === inputElement.value)) {
            return;
        }
        const menu = new Menu(Constants.MENU_MOVE_PATH_HISTORY);
        if (menu.isOpen) {
            return;
        }
        menu.element.classList.add("b3-menu--list");
        menu.addItem({
            iconHTML: "",
            label: window.scribli.languages.clearHistory,
            click() {
                window.scribli.storage[Constants.LOCAL_MOVE_PATH].keys = [];
                setStorageVal(Constants.LOCAL_MOVE_PATH, window.scribli.storage[Constants.LOCAL_MOVE_PATH]);
            }
        });
        const separatorElement = menu.addSeparator(1);
        let current = true;
        keys.forEach((s: string) => {
            if (s !== inputElement.value && s) {
                const menuItem = menu.addItem({
                    iconHTML: "",
                    label: escapeHtml(s),
                    action: "iconCloseRound",
                    bind(element) {
                        element.addEventListener("click", (itemEvent) => {
                            if (hasClosestByClassName(itemEvent.target as Element, "b3-menu__action")) {
                                keys.find((item: string, index: number) => {
                                    if (item === s) {
                                        keys.splice(index, 1);
                                        return true;
                                    }
                                });
                                window.scribli.storage[Constants.LOCAL_MOVE_PATH].keys = keys;
                                setStorageVal(Constants.LOCAL_MOVE_PATH, window.scribli.storage[Constants.LOCAL_MOVE_PATH]);
                                if (element.previousElementSibling?.classList.contains("b3-menu__separator") && !element.nextElementSibling) {
                                    window.scribli.menus.menu.remove();
                                } else {
                                    element.remove();
                                }
                            } else {
                                inputElement.value = element.textContent;
                                inputEvent();
                                window.scribli.menus.menu.remove();
                            }
                            itemEvent.preventDefault();
                            itemEvent.stopPropagation();
                        });
                    }
                });
                if (current) {
                    menuItem.classList.add("b3-menu__item--current");
                }
                current = false;
            }
        });
        if (current) {
            separatorElement.remove();
        }
        const rect = inputElement.getBoundingClientRect();
        menu.open({
            x: rect.left,
            y: rect.bottom
        });
    };
    inputEvent();
    inputElement.addEventListener("compositionend", (event: InputEvent) => {
        inputEvent(event);
    });
    inputElement.addEventListener("input", (event: InputEvent) => {
        inputEvent(event);
    });
    inputElement.addEventListener("blur", () => {
        if (inputElement.value) {
            let list: string[] = window.scribli.storage[Constants.LOCAL_MOVE_PATH].keys;
            list.splice(0, 0, inputElement.value);
            list = Array.from(new Set(list));
            if (list.length > window.scribli.config.search.limit) {
                list.splice(window.scribli.config.search.limit, list.length - window.scribli.config.search.limit);
            }
            window.scribli.storage[Constants.LOCAL_MOVE_PATH].keys = list;
        }
        window.scribli.storage[Constants.LOCAL_MOVE_PATH].k = inputElement.value;
        setStorageVal(Constants.LOCAL_MOVE_PATH, window.scribli.storage[Constants.LOCAL_MOVE_PATH]);
    });
    const lineHeight = 28;
    inputElement.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.isComposing) {
            return;
        }
        if (matchHotKey("⌥↓", event)) {
            event.stopPropagation();
            toggleMovePathHistory();
            return;
        }
        if (window.scribli.menus.menu.element.getAttribute("data-name") === Constants.MENU_MOVE_PATH_HISTORY) {
            return;
        }
        if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) void submit();
            return;
        }
        const currentPanelElement = searchListElement.classList.contains("fn__none") ? searchTreeElement : searchListElement;
        const currentItemElements = currentPanelElement.querySelectorAll(".b3-list-item--focus");
        if (currentItemElements.length === 0) {
            return;
        }
        let currentItemElement: HTMLElement = currentItemElements[0] as HTMLElement;
        if (event.key.startsWith("Arrow")) {
            queueMicrotask(syncSelection);
            currentItemElements.forEach((item, index) => {
                if (index !== 0) {
                    item.classList.remove("b3-list-item--focus");
                }
            });
        }
        if (searchListElement.classList.contains("fn__none")) {
            if (event.key === "ArrowLeft" && currentItemElement.dataset.path === "/" &&
                !currentItemElement.querySelector(".b3-list-item__arrow--open")) {
                event.preventDefault();
                return;
            }
            if ((event.key === "ArrowRight" && !currentItemElement.querySelector(".b3-list-item__arrow--open") && !currentItemElement.querySelector(".b3-list-item__toggle").classList.contains("fn__hidden")) ||
                (event.key === "ArrowLeft" && currentItemElement.querySelector(".b3-list-item__arrow--open"))) {
                getLeaf(currentItemElement, options.flashcard);
                event.preventDefault();
                return;
            }
            if (event.key === "ArrowLeft") {
                let parentElement = currentItemElement.parentElement.previousElementSibling;
                if (parentElement) {
                    if (parentElement.tagName !== "LI") {
                        parentElement = currentPanelElement.querySelector(".b3-list-item");
                    }
                    currentItemElement.classList.remove("b3-list-item--focus");
                    parentElement.classList.add("b3-list-item--focus");
                    const parentRect = parentElement.getBoundingClientRect();
                    const fileRect = currentPanelElement.getBoundingClientRect();
                    if (parentRect.top < fileRect.top || parentRect.bottom > fileRect.bottom) {
                        parentElement.scrollIntoView(parentRect.top < fileRect.top);
                    }
                }
                event.preventDefault();
                return true;
            }
            if (event.key === "ArrowDown" || event.key === "ArrowRight") {
                let nextElement = currentItemElement;
                while (nextElement) {
                    if (nextElement.nextElementSibling) {
                        if (nextElement.nextElementSibling.classList.contains("fn__none")) {
                            nextElement = nextElement.nextElementSibling as HTMLElement;
                        } else {
                            if (nextElement.nextElementSibling.tagName === "UL") {
                                nextElement = nextElement.nextElementSibling.firstElementChild as HTMLElement;
                            } else {
                                nextElement = nextElement.nextElementSibling as HTMLElement;
                            }
                            break;
                        }
                    } else {
                        if (nextElement.parentElement.id === "foldTree") {
                            break;
                        } else {
                            nextElement = nextElement.parentElement;
                        }
                    }
                }
                if (nextElement.classList.contains("b3-list-item")) {
                    currentItemElement.classList.remove("b3-list-item--focus");
                    nextElement.classList.add("b3-list-item--focus");
                    const nextRect = nextElement.getBoundingClientRect();
                    const fileRect = searchTreeElement.getBoundingClientRect();
                    if (nextRect.top < fileRect.top || nextRect.bottom > fileRect.bottom) {
                        nextElement.scrollIntoView(nextRect.top < fileRect.top);
                    }
                }
                event.preventDefault();
                return true;
            }
            if (event.key === "ArrowUp") {
                let previousElement = currentItemElement;
                while (previousElement) {
                    if (previousElement.previousElementSibling) {
                        if (previousElement.previousElementSibling.classList.contains("fn__none")) {
                            previousElement = previousElement.previousElementSibling as HTMLElement;
                        } else {
                            if (previousElement.previousElementSibling.tagName === "LI") {
                                previousElement = previousElement.previousElementSibling as HTMLElement;
                            } else {
                                const liElements = Array.from(previousElement.previousElementSibling.querySelectorAll(".b3-list-item"))
                                    .filter(item => !item.closest(".fn__none"));
                                previousElement = liElements[liElements.length - 1] as HTMLElement;
                            }
                            break;
                        }
                    } else {
                        if (previousElement.parentElement.id === "foldTree") {
                            break;
                        } else {
                            previousElement = previousElement.parentElement;
                        }
                    }
                }
                if (previousElement.classList.contains("b3-list-item")) {
                    currentItemElement.classList.remove("b3-list-item--focus");
                    previousElement.classList.add("b3-list-item--focus");
                    const previousRect = previousElement.getBoundingClientRect();
                    const fileRect = searchTreeElement.getBoundingClientRect();
                    if (previousRect.top < fileRect.top || previousRect.bottom > fileRect.bottom) {
                        previousElement.scrollIntoView(previousRect.top < fileRect.top);
                    }
                }
                event.preventDefault();
            }
        } else {
            if (event.key === "ArrowDown") {
                currentItemElement.classList.remove("b3-list-item--focus");
                if (!currentItemElement.nextElementSibling) {
                    currentPanelElement.children[0].classList.add("b3-list-item--focus");
                } else {
                    currentItemElement.nextElementSibling.classList.add("b3-list-item--focus");
                }
                currentItemElement = currentPanelElement.querySelector(".b3-list-item--focus");
                if (currentPanelElement.scrollTop < currentItemElement.offsetTop - currentPanelElement.clientHeight + lineHeight ||
                    currentPanelElement.scrollTop > currentItemElement.offsetTop) {
                    currentPanelElement.scrollTop = currentItemElement.offsetTop - currentPanelElement.clientHeight + lineHeight;
                }
                event.preventDefault();
                return;
            }
            if (event.key === "ArrowUp") {
                currentItemElement.classList.remove("b3-list-item--focus");
                if (!currentItemElement.previousElementSibling) {
                    const length = currentPanelElement.children.length;
                    currentPanelElement.children[length - 1].classList.add("b3-list-item--focus");
                } else {
                    currentItemElement.previousElementSibling.classList.add("b3-list-item--focus");
                }
                currentItemElement = currentPanelElement.querySelector(".b3-list-item--focus");
                if (currentPanelElement.scrollTop < currentItemElement.offsetTop - currentPanelElement.clientHeight + lineHeight ||
                    currentPanelElement.scrollTop > currentItemElement.offsetTop - lineHeight * 2) {
                    currentPanelElement.scrollTop = currentItemElement.offsetTop - lineHeight * 2;
                }
                event.preventDefault();
                return;
            }
        }
    });
    dialog.element.addEventListener("click", (event) => {
        if (dialog.element.hasAttribute("aria-busy")) return;
        let target = event.target as HTMLElement;
        if (inputElement.disabled && !target.closest(".b3-button--cancel")) return;
        while (target && !target.isEqualNode(dialog.element)) {
            if (target.classList.contains("b3-list-item__toggle")) {
                getLeaf(target.parentElement, options.flashcard);
                event.preventDefault();
                event.stopPropagation();
                break;
            } else if (target.classList.contains("b3-form__icon-list")) {
                toggleMovePathHistory();
                event.preventDefault();
                event.stopPropagation();
                break;
            } else if (target.classList.contains("b3-button--text")) {
                void submit();
                event.preventDefault();
                event.stopPropagation();
                return;
            } else if (target.classList.contains("b3-button--cancel")) {
                dialog.destroy();
                event.preventDefault();
                event.stopPropagation();
                break;
            } else if (target.classList.contains("b3-list-item")) {
                const currentPanelElement = searchListElement.classList.contains("fn__none") ? searchTreeElement : searchListElement;
                const currentItemElements = currentPanelElement.querySelectorAll(".b3-list-item--focus");
                if (currentItemElements.length === 0) {
                    return;
                }
                if (options.title === window.scribli.languages.specifyPath && isOnlyMeta(event)) {
                    if (currentItemElements.length === 1 && currentItemElements[0] === target) {
                        // Intentionally empty.
                    } else {
                        target.classList.toggle("b3-list-item--focus");
                    }
                } else {
                    currentItemElements[0].classList.remove("b3-list-item--focus");
                    target.classList.add("b3-list-item--focus");
                }
                if (target.getAttribute("data-path") === "/" && searchTreeElement.contains(target)) {
                    getLeaf(target, options.flashcard);
                }
                event.preventDefault();
                event.stopPropagation();
                break;
            }
            target = target.parentElement;
        }
        syncSelection();
        inputElement.focus();
    });
};

const getLeaf = (liElement: HTMLElement, flashcard: boolean) => {
    const toggleElement = liElement.querySelector(".b3-list-item__arrow");
    if (toggleElement.classList.contains("b3-list-item__arrow--open")) {
        toggleElement.classList.remove("b3-list-item__arrow--open");
        if (liElement.nextElementSibling && liElement.nextElementSibling.tagName === "UL") {
            if (liElement.nextElementSibling.querySelector(".b3-list-item--focus")) {
                liElement.nextElementSibling.querySelectorAll(".b3-list-item--focus").forEach(item => item.classList.remove("b3-list-item--focus"));
                liElement.classList.add("b3-list-item--focus");
            }
            liElement.nextElementSibling.classList.add("fn__none");
        }
        return;
    }
    if (liElement.nextElementSibling && liElement.nextElementSibling.tagName === "UL") {
        toggleElement.classList.add("b3-list-item__arrow--open");
        liElement.nextElementSibling.classList.remove("fn__none");
        return;
    }
    if (liElement.getAttribute("data-loading") === "true") {
        return;
    }
    liElement.setAttribute("data-loading", "true");
    const notebookId = liElement.getAttribute("data-box");
    void fetchPostStrict("/api/filetree/listDocsByPath", {
        notebook: notebookId,
        path: liElement.getAttribute("data-path"),
        flashcard,
        app: Constants.SCRIBLI_APPID,
    }, response => {
        liElement.removeAttribute("data-loading");
        if (response.data.files.length === 0) {
            showMessage(window.scribli.languages.emptyContent);
            return;
        }
        let fileHTML = "";
        response.data.files.forEach((item: IFile) => {
            let countHTML = "";
            if (flashcard) {
                countHTML = `<span class="counter counter--right b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.flashcardNewCard}">${item.newFlashcardCount}</span>
<span class="counter counter--right b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.flashcardDueCard}">${item.dueFlashcardCount}</span>
<span class="counter counter--right b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.flashcardCard}">${item.flashcardCount}</span>`;
            } else if (item.count && item.count > 0) {
                countHTML = `<span class="popover__block counter b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.ref}">${item.count}</span>`;
            }
            fileHTML += `<li data-box="${notebookId}" class="b3-list-item" data-path="${item.path}">
    <span style="padding-left: ${item.path.split("/").length * 8}px" class="b3-list-item__toggle b3-list-item__toggle--hl${item.subFileCount === 0 ? " fn__hidden" : ""}">
        <svg class="b3-list-item__arrow"><use xlink:href="#iconRight"></use></svg>
    </span>
    ${unicode2Emoji(item.icon || (item.subFileCount === 0 ? window.scribli.storage[Constants.LOCAL_IMAGES].file : window.scribli.storage[Constants.LOCAL_IMAGES].folder), "b3-list-item__graphic", true)}
    <span class="b3-list-item__text ariaLabel" data-position="parentE" aria-label="${getDocDisplayName(item.name, item.titleEmpty, true)} <small class='ft__on-surface'>${item.hSize}</small>${item.bookmark ? "<br>" + window.scribli.languages.bookmark + " " + item.bookmark : ""}${item.name1 ? "<br>" + window.scribli.languages.name + " " + item.name1 : ""}${item.alias ? "<br>" + window.scribli.languages.alias + " " + item.alias : ""}${item.memo ? "<br>" + window.scribli.languages.memo + " " + item.memo : ""}${item.subFileCount !== 0 ? window.scribli.languages.includeSubFile.replace("x", item.subFileCount) : ""}<br>${window.scribli.languages.modifiedAt} ${item.hMtime}<br>${window.scribli.languages.createdAt} ${item.hCtime}">${getDocDisplayName(item.name, item.titleEmpty, true)}</span>
    ${countHTML}
</li>`;
        });
        if (fileHTML === "") {
            return;
        }
        toggleElement.classList.add("b3-list-item__arrow--open");
        liElement.insertAdjacentHTML("afterend", `<ul>${fileHTML}</ul>`);
        expandFileTree(liElement.nextElementSibling as HTMLElement);
    }).catch(error => {
        liElement.removeAttribute("data-loading");
        if (!(error instanceof RejectedSave)) showMessage(error.message);
    });
};

export const getNotebookName = (id: string) => {
    let rootPath = "";
    window.scribli.notebooks.find((item) => {
        if (item.id === id) {
            rootPath = item.name;
            return true;
        }
    });
    return rootPath;
};

export const getNotebookIcon = (id: string) => {
    let rootPath = "";
    window.scribli.notebooks.find((item) => {
        if (item.id === id) {
            rootPath = item.icon;
            return true;
        }
    });
    return rootPath;
};

export const setNotebookName = (id: string, name: string) => {
    window.scribli.notebooks.find((item) => {
        if (item.id === id) {
            item.name = name;
            return true;
        }
    });
};

export const getOpenNotebookCount = () => {
    let count = 0;
    window.scribli.notebooks.forEach(item => {
        if (!item.closed) {
            count++;
        }
    });
    return count;
};

export const setNoteBook = (cb?: (notebook: INotebook[]) => void, flashcard = false) => {
    fetchPost("/api/notebook/lsNotebooks", {
        flashcard
    }, (response) => {
        if (!flashcard) {
            window.scribli.notebooks = response.data.notebooks;
            window.scribli.config.fileTree.boxDocEnabled = response.data.boxDocEnabled;
        }
        if (cb) {
            cb(response.data.notebooks);
        }
    });
};

/**
 */
export const isEncryptedBox = (boxId: string): boolean => {
    if (!boxId) {
        return false;
    }
    return !!window.scribli.notebooks?.find((item) => item.id === boxId && item.encrypted);
};

/**
 */
export const normalizeStoragePath = (storageName: string): string | null => {
    const segments = storageName.replace(/\\/g, "/").split("/");
    const merged = mergePathSegments([], segments);
    return merged.length > 0 ? merged.join("/") : storageName.replace(/[\/\\]+/g, "");
};
