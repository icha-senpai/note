import * as dayjs from "dayjs";
import {Protyle} from "../protyle";
import {fetchPostStrict, RejectedSave} from "../util/fetch";
import {Dialog} from "../dialog";
import {isMobile} from "../util/functions";
import {escapeAttr, escapeHtml} from "../util/escape";
import {getDisplayName, getNotebookName} from "../util/pathName";
import {getIconByType} from "../editor/getIcon";
import {unicode2Emoji} from "../emoji";
import {removeLoading} from "../protyle/ui/initUI";
import {Constants} from "../constants";
import {onGet} from "../protyle/util/onGet";
import {App} from "../index";
import {confirmDialog} from "../dialog/confirmDialog";

export const viewCards = (app: App, deckID: string, title: string, deckType: "Tree" | "" | "Notebook",
                          cb?: (response: IWebSocketData) => void, onClose?: () => void) => {
    let pageIndex = 1;
    let edit: Protyle;
    const open = () => {
        const dialog = new Dialog({
            hideCloseIcon: true,
            positionId: Constants.DIALOG_VIEWCARDS,
            content: `<div class="fn__flex-column" style="height: 100%">
    <div class="block__icons" style="border-bottom: 1px solid var(--b3-border-color)">
        <span class="fn__flex-center resize__move fn__ellipsis" title="${escapeAttr(title)}">${escapeHtml(title)}</span>
        <span class="fn__space${(deckType === "" && deckID === "") ? " fn__none" : ""}"></span>
        <button data-type="resetAll" data-position="north" class="block__icon block__icon--show ariaLabel${(deckType === "" && deckID === "") ? " fn__none" : ""}" disabled aria-label="${window.scribli.languages.reset}"><svg><use xlink:href='#iconUndo'></use></svg></button>
        <span class="fn__space"></span>
        <button data-type="previous" data-position="north" class="block__icon block__icon--show ariaLabel" disabled aria-label="${window.scribli.languages.previousLabel}"><svg><use xlink:href='#iconLeft'></use></svg></button>
        <span class="fn__space"></span>
        <button data-type="next" data-position="north" class="block__icon block__icon--show ariaLabel" disabled aria-label="${window.scribli.languages.nextLabel}"><svg><use xlink:href='#iconRight'></use></svg></button>
        <span class="fn__space"></span>
        <span data-page role="status" class="fn__flex-center ft__on-surface"></span>
        <span class="fn__space"></span>
        <span class="counter" data-total></span>
        <span class="fn__space"></span>
<button data-type="close" class="block__icon block__icon--show" aria-label="${window.scribli.languages.close}">
    <svg><use xlink:href="#iconCloseRound"></use></svg>
</button>
    </div>
    <div role="alert" class="ft__error fn__none" style="padding:8px"></div>
    <div class="card__panes ${isMobile() ? "fn__flex-column" : "fn__flex"} fn__flex-1" style="min-height:0">
        <ul class="fn__flex-1 b3-list b3-list--background" style="user-select: none;padding: 8px 0">
            <div class="b3-list--empty">${window.scribli.languages.loading}</div>
        </ul>
        <div id="cardPreview" style="border-bottom-right-radius:var(--b3-border-radius-b);" class="fn__flex-1 fn__none"></div>
        <div class="fn__flex-1 card__empty">${window.scribli.languages.emptyContent}</div>
    </div>
</div>`,
            width: isMobile() ? "100vw" : "min(94vw, max(840px, 80vw))",
            height: isMobile() ? "100dvh" : "min(88vh, max(540px, 70vh))",
            destroyCallback() {
                if (edit) {
                    edit.destroy();
                }
                if (document.activeElement === document.body || dialog.element.contains(document.activeElement)) onClose?.();
            },
            resizeCallback(type: string) {
                if (type !== "d" && type !== "t" && edit) {
                    edit.resize();
                }
            }
        });
        const initEditor = () => {
            edit = new Protyle(app, dialog.element.querySelector("#cardPreview") as HTMLElement, {
                blockId: "",
                action: [Constants.CB_GET_ALL],
                render: {
                    gutter: true,
                    breadcrumbDocName: true,
                    title: true,
                    hideTitleOnZoom: true,
                },
                typewriterMode: false
            });
            dialog.editors = {
                card: edit
            };
            edit.resize();
        };
        const previousElement = dialog.element.querySelector<HTMLButtonElement>('[data-type="previous"]');
        const nextElement = dialog.element.querySelector<HTMLButtonElement>('[data-type="next"]');
        const listElement = dialog.element.querySelector(".b3-list--background");
        const resetAll = dialog.element.querySelector<HTMLButtonElement>('[data-type="resetAll"]');
        const notice = dialog.element.querySelector<HTMLElement>('[role="alert"]');
        let pageCount = 1;
        let previewRevision: string;
        let busy = false;
        let stale = false;
        const updateControls = () => {
            previousElement.disabled = busy || stale || pageIndex <= 1;
            nextElement.disabled = busy || stale || pageIndex >= pageCount;
            resetAll.disabled = busy || stale || window.scribli.config.readonly || !listElement.querySelector("[data-type=card-item]") ||
                Boolean(listElement.querySelector('[data-type="reload-source"]'));
            listElement.querySelectorAll("button").forEach(button => {
                button.disabled = busy || stale || (window.scribli.config.readonly && button.dataset.type !== "reload-source");
            });
            listElement.setAttribute("aria-busy", String(busy));
        };
        updateControls();
        const loadPage = async (requested: number, keepID?: string, focusAction?: string) => {
            busy = true;
            notice.classList.add("fn__none");
            updateControls();
            try {
                let redirect = 0;
                await fetchPostStrict(`/api/riff/get${deckType}RiffCards`, {id: deckID, page: requested}, result => {
                    if (!listElement.isConnected || dialog.element.inert) return;
                    if (requested > (result.data.pageCount || 1)) {
                        redirect = result.data.pageCount || 1;
                        return;
                    }
                    stale = false;
                    previewRevision = result.data.previewRevision;
                    pageCount = result.data.pageCount || 1;
                    pageIndex = requested;
                    dialog.element.querySelector("[data-page]").textContent = `${pageIndex}/${pageCount}`;
                    dialog.element.querySelector("[data-total]").textContent = result.data.total;
                    listElement.innerHTML = renderViewItem(result.data.blocks, title, deckType);
                    if (!edit && result.data.blocks.length) initEditor();
                    const selected = keepID && listElement.querySelector<HTMLElement>(`[data-type="card-item"][data-key="${CSS.escape(keepID)}"]`);
                    if (selected) {
                        listElement.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
                        selected.classList.add("b3-list-item--focus");
                        selected.scrollIntoView({block: "nearest"});
                    } else listElement.scrollTop = 0;
                    getArticle(edit, listElement.querySelector(".b3-list-item--focus")?.getAttribute("data-id"));
                });
                if (redirect) await loadPage(redirect, keepID, focusAction);
            } catch (error) {
                if (!listElement.isConnected || dialog.element.inert) return;
                if (!edit) listElement.replaceChildren();
                notice.textContent = stale ? window.scribli.languages.studyRefreshNeeded : error.message;
                const retry = document.createElement("button");
                retry.className = "b3-button b3-button--outline";
                retry.textContent = window.scribli.languages.retry;
                retry.onclick = () => { if (!busy) void loadPage(requested, keepID, focusAction); };
                notice.append(" ", retry);
                notice.classList.remove("fn__none");
                retry.focus();
            } finally {
                busy = false;
                updateControls();
                if (focusAction && listElement.isConnected && !dialog.element.inert && !stale && notice.classList.contains("fn__none")) {
                    const focused = listElement.querySelector<HTMLElement>(".b3-list-item--focus");
                    const target = focusAction === "resetAll" ? resetAll : focused;
                    (target || dialog.element.querySelector<HTMLButtonElement>('[data-type="close"]')).focus();
                }
            }
        };
        const change = async (action: "reset" | "resetAll" | "remove", button: HTMLElement) => {
            if (busy || stale || window.scribli.config.readonly || !button.isConnected) return;
            const remove = action === "remove";
            const id = button.dataset.id;
            if (action !== "resetAll" && !id) return;
            const selected = listElement.querySelector<HTMLElement>(".b3-list-item--focus");
            const keep = remove && selected === button.parentElement ?
                selected.nextElementSibling || selected.previousElementSibling : selected;
            const last = remove && listElement.childElementCount === 1 && pageIndex > 1;
            const owner = deckType === "" ? deckID || button.parentElement.dataset.deck : Constants.QUICK_DECK_ID;
            if (!owner) return;
            const data = {deckID: owner, blockIDs: id ? [id] : undefined};
            busy = true;
            notice.classList.add("fn__none");
            updateControls();
            try {
                if (remove) {
                    await fetchPostStrict("/api/riff/removeRiffCards", {...data, scheduleRevision: button.parentElement.dataset.revision || ""}, cb);
                } else {
                    const check = action === "reset" ? {cardID: button.parentElement.dataset.card,
                        scheduleRevision: button.parentElement.dataset.revision || ""} : {previewRevision: previewRevision || ""};
                    await fetchPostStrict("/api/riff/resetRiffCards", {...data, ...check, type: deckType.toLowerCase() || "deck", id: deckID || owner});
                }
            } catch (error) {
                if (error instanceof RejectedSave) {
                    busy = false;
                    updateControls();
                    notice.textContent = error.message;
                    const refresh = document.createElement("button");
                    refresh.className = "b3-button b3-button--outline";
                    refresh.textContent = window.scribli.languages.refresh;
                    refresh.onclick = () => { if (!busy) void loadPage(pageIndex, selected?.dataset.key, action); };
                    notice.append(" ", refresh);
                    notice.classList.remove("fn__none");
                    button.focus();
                    return;
                }
                // Lost acknowledgement: read the deck rather than repeating the write.
                stale = true;
                await loadPage(last ? pageIndex - 1 : pageIndex, selected?.dataset.key);
                return;
            }
            stale = true;
            await loadPage(last ? pageIndex - 1 : pageIndex, action === "reset" ? button.parentElement.dataset.key : keep?.getAttribute("data-key"), action);
        };
        dialog.element.setAttribute("data-key", Constants.DIALOG_VIEWCARDS);
        listElement.addEventListener("focusin", event => {
            const row = (event.target as HTMLElement).closest<HTMLElement>('[data-type="card-item"]');
            if (!row || row.classList.contains("b3-list-item--focus") || busy || stale) return;
            listElement.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            row.classList.add("b3-list-item--focus");
            getArticle(edit, row.dataset.id);
        });
        dialog.element.addEventListener("click", (event) => {
            if (typeof event.detail === "string") {
                if (busy || stale) return;
                let currentElement = listElement.querySelector(".b3-list-item--focus");
                if (currentElement) {
                    const action = currentElement.contains(document.activeElement) ? document.activeElement.getAttribute("data-type") : "";
                    currentElement.classList.remove("b3-list-item--focus");
                    if (event.detail === "arrowup") {
                        currentElement = currentElement.previousElementSibling || currentElement.parentElement.lastElementChild;
                    } else if (event.detail === "arrowdown") {
                        currentElement = currentElement.nextElementSibling || currentElement.parentElement.firstElementChild;
                    } else if (event.detail === "home") {
                        currentElement = currentElement.parentElement.firstElementChild;
                    } else if (event.detail === "end") {
                        currentElement = currentElement.parentElement.lastElementChild;
                    }
                    const currentRect = currentElement.getBoundingClientRect();
                    const parentRect = currentElement.parentElement.getBoundingClientRect();
                    if (currentRect.top < parentRect.top || currentRect.bottom > parentRect.bottom) {
                        currentElement.scrollIntoView(currentRect.top < parentRect.top);
                    }
                    getArticle(edit, currentElement.getAttribute("data-id"));
                    currentElement.classList.add("b3-list-item--focus");
                    if (action) {
                        (currentElement.querySelector<HTMLElement>(`button[data-type="${action}"]`) ||
                            currentElement as HTMLElement).focus();
                    }
                }
                event.stopPropagation();
                event.preventDefault();
                return;
            }
            let target = event.target as HTMLElement;
            while (target && (dialog.element !== target)) {
                const type = target.getAttribute("data-type");
                if (type === "close") {
                    dialog.destroy();
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                } else if (type === "previous" || type === "next") {
                    if (!(target as HTMLButtonElement).disabled) {
                        void loadPage(pageIndex + (type === "next" ? 1 : -1));
                    }
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                } else if (type === "reload-source") {
                    if (!busy && !stale) void loadPage(pageIndex, target.parentElement.dataset.key, type);
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                } else if (type === "reset") {
                    void change("reset", target);
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                } else if (type === "resetAll") {
                    const restoreFocus = () => dialog.element.querySelector<HTMLButtonElement>('[data-type="resetAll"]')?.focus();
                    confirmDialog(window.scribli.languages.reset,
                        window.scribli.languages.resetCardTip.replace("${x}", dialog.element.querySelector(".counter").textContent), () => {
                            void change("resetAll", resetAll);
                        }, restoreFocus, false, restoreFocus);
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                } else if (type === "card-item") {
                    if (busy || stale) return;
                    getArticle(edit, target.getAttribute("data-id"));
                    listElement.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
                    target.classList.add("b3-list-item--focus");
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                } else if (type === "remove") {
                    void change("remove", target);
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                }
                target = target.parentElement;
            }
        });
        void loadPage(1, undefined, "open");
    };
    open();
};


const renderViewItem = (blocks: IBlock[], title: string, deckType: string) => {
    let listHTML = "";
    // Prefer an indexed note; unavailable rows can retry without changing membership.
    const selected = blocks.find(block => block.type) || blocks[0];
    const pathArray = title.split("/");
    pathArray.splice(0, 1);
    blocks.forEach((item: IBlock) => {
        const attrs = `tabindex="-1" data-deck="${item.riffDeckID || ""}" data-card="${item.riffCardID || ""}" data-revision="${item.riffCard?.scheduleRevision || ""}" data-key="${item.riffDeckID || ""}:${item.id}"`;
        const deck = item.riffDeckName && item.riffDeckName !== title ? `<span class="b3-list-item__meta fn__ellipsis" title="${escapeAttr(item.riffDeckName)}">${escapeHtml(item.riffDeckName)}</span>` : "";
        if (item.type) {
            let hPath;
            if (deckType === "") {
                hPath = getNotebookName(item.box) + getDisplayName(Lute.UnEscapeHTMLStr(item.hPath), false);
            } else {
                hPath = getDisplayName(Lute.UnEscapeHTMLStr(item.hPath), false).replace("/" + pathArray.join("/"), "");
                if (hPath.startsWith("/")) {
                    hPath = hPath.substring(1);
                }
            }
            listHTML += `<div data-type="card-item" ${attrs} class="b3-list-item${item === selected ? " b3-list-item--focus" : ""}" data-id="${item.id}">
<svg class="b3-list-item__graphic"><use xlink:href="#${getIconByType(item.type)}"></use></svg>
${unicode2Emoji(item.ial.icon, "b3-list-item__graphic", true)}
<span class="b3-list-item__text">${item.content || Constants.ZWSP}</span>${deck}
<span class="${(isMobile() || !hPath) ? "fn__none " : ""}b3-list-item__meta b3-list-item__meta--ellipsis" title="${escapeAttr(hPath)}">${escapeHtml(hPath)}</span>
<span data-position="parentE" aria-label="${window.scribli.languages.revisionCount}" class="ariaLabel counter${item.riffCard?.reps === 0 ? " fn__none" : ""}">${item.riffCard?.reps}</span>
<span data-position="parentE" aria-label="${window.scribli.languages.nextDue}" class="ariaLabel b3-list-item__meta${!item.riffCard?.due ? " fn__none" : ""}">${dayjs(item.riffCard?.due).format("YYYY-MM-DD")}</span>
<button data-position="parentE" data-type="reset" data-id="${item.id}" class="b3-list-item__action ariaLabel" aria-label="${window.scribli.languages.reset}">
    <svg><use xlink:href="#iconUndo"></use></svg>
</button>
<button data-position="parentE" data-type="remove" data-id="${item.id}" class="b3-list-item__action b3-list-item__action--warning ariaLabel" aria-label="${window.scribli.languages.removeDeck}">
    <svg><use xlink:href="#iconTrashcan"></use></svg>
</button>
</div>`;
        } else {
            listHTML += `<div data-type="card-item" ${attrs} class="b3-list-item${item === selected ? " b3-list-item--focus" : ""}">
<span class="b3-list-item__text">${escapeHtml(item.content || window.scribli.languages.writingMissing)}</span>${deck}
<button data-position="parentE" data-type="reload-source" class="b3-list-item__action ariaLabel" aria-label="${window.scribli.languages.refresh}">
    <svg><use xlink:href="#iconRefresh"></use></svg>
</button>
</div>`;
        }
    });
    if (blocks.length === 0) {
        listHTML = `<div class="b3-list--empty">${window.scribli.languages.emptyContent}</div>`;
    }
    return listHTML;
};


const previewRequests = new WeakMap<Protyle, symbol>();
const getArticle = (edit: Protyle, id: string) => {
    if (!edit) return;
    const request = Symbol();
    previewRequests.set(edit, request);
    const current = () => previewRequests.get(edit) === request && edit.protyle.element.isConnected;
    const empty = edit.protyle.element.nextElementSibling;
    empty.textContent = window.scribli.languages.emptyContent;
    if (!id) {
        removeLoading(edit.protyle);
        edit.protyle.element.classList.add("fn__none");
        edit.protyle.element.nextElementSibling.classList.remove("fn__none");
        return;
    }
    edit.protyle.element.classList.add("fn__none");
    empty.textContent = window.scribli.languages.loading;
    empty.classList.remove("fn__none");
    edit.protyle.scroll.lastScrollTop = 0;
    const failed = () => {
        if (!current()) return;
        removeLoading(edit.protyle);
        edit.protyle.element.classList.add("fn__none");
        empty.classList.remove("fn__none");
        empty.textContent = window.scribli.languages.documentLoadFailed;
        const retry = document.createElement("button");
        retry.className = "b3-button b3-button--outline fn__flex-center";
        retry.textContent = window.scribli.languages.retry;
        retry.onclick = () => { if (current()) getArticle(edit, id); };
        empty.append(retry);
    };
    void fetchPostStrict("/api/block/getDocInfo", {
        id,
    }, (response) => {
        if (!current()) return;
        edit.protyle.wysiwyg.renderCustom(response.data.ial);
        void fetchPostStrict("/api/filetree/getDoc", {
            id,
            mode: 0,
            size: Constants.SIZE_GET_MAX,
        }, getResponse => {
            if (!current()) return;
            edit.protyle.element.classList.remove("fn__none");
            empty.classList.add("fn__none");
            onGet({
                updateReadonly: true,
                data: getResponse,
                protyle: edit.protyle,
                action: getResponse.data.rootID === getResponse.data.id ? [] : [Constants.CB_GET_ALL],
            });
        }).catch(failed);
    }).catch(failed);
};
