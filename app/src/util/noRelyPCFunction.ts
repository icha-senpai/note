import {Dialog} from "../dialog";
import {fetchPost, fetchPostStrict, fetchSyncPost} from "./fetch";
import {isMobile} from "./functions";
import {Constants} from "../constants";
import {getDockByType} from "../layout/tabUtil";
import {Tag} from "../layout/dock/Tag";
import {upDownHint} from "./upDownHint";
import {escapeHtml} from "./escape";
import {hasClosestByClassName} from "../protyle/util/hasClosest";
import {isNotCtrl} from "../protyle/util/compatibility";
import {electronUndo} from "../protyle/undo";

const tagRequests = new WeakMap<Element, symbol>();

export const dismissTagList = (listElement: Element) => {
    tagRequests.delete(listElement);
    listElement.classList.add("fn__none");
    listElement.removeAttribute("aria-busy");
};

export const genTagList = (listElement: Element, k: string, ready?: (failed: boolean) => void) => {
    const request = Symbol();
    tagRequests.set(listElement, request);
    listElement.replaceChildren();
    listElement.setAttribute("aria-busy", "true");
    listElement.classList.remove("fn__none");
    void fetchSyncPost("/api/search/searchTag", {k}, undefined, !!ready).then(response => {
        if (tagRequests.get(listElement) !== request) return;
        if (response.code || !response.data) throw new Error(response.msg);
        let searchHTML = "";
        let hasKey = false;
        response.data.tags.forEach((item: string, index: number) => {
            searchHTML += `<div class="b3-list-item${index === 0 ? " b3-list-item--focus" : ""}">
    <div class="fn__flex-1">${item}</div>
</div>`;
            if (item === `<mark>${response.data.k}</mark>`) {
                hasKey = true;
            }
        });
        if (!hasKey && response.data.k) {
            searchHTML = `<div data-type="new" class="b3-list-item${searchHTML ? "" : " b3-list-item--focus"}"><div class="fn__flex-1">${window.scribli.languages.new} <mark>${escapeHtml(response.data.k)}</mark></div></div>` + searchHTML;
        }
        listElement.innerHTML = searchHTML;
        listElement.removeAttribute("aria-busy");
        if (!searchHTML) listElement.classList.add("fn__none");
        ready?.(false);
    }).catch(() => {
        if (tagRequests.get(listElement) !== request) return;
        dismissTagList(listElement);
        ready?.(true);
    });
};

export const renameTag = (labelName: string) => {
    const dialog = new Dialog({
        title: window.scribli.languages.rename,
        content: `<div class="b3-dialog__content">
    <input aria-label="${window.scribli.languages.tag}" class="b3-text-field fn__block">
    <div class="ft__error ft__breakword" role="alert"></div>
    <div class="b3-list b3-list--background fn__none protyle-hint" style="position: static;width: 100%;max-height: 30vh;overflow: auto"></div>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text">${window.scribli.languages.confirm}</button>
</div>`,
        width: isMobile() ? "92vw" : "520px",
    });
    dialog.element.setAttribute("data-key", Constants.DIALOG_RENAMETAG);
    const btnsElement = dialog.element.querySelectorAll<HTMLButtonElement>(".b3-button");
    btnsElement[0].addEventListener("click", () => {
        dialog.destroy();
    });
    btnsElement[1].addEventListener("click", async () => {
        const alert = dialog.element.querySelector('[role="alert"]');
        dismissTagList(listElement);
        const newLabel = inputElement.value.trim();
        if (!newLabel) {
            alert.textContent = window.scribli.languages._kernel[114];
            inputElement.focus();
            return;
        }
        if (newLabel === labelName) {
            dialog.destroy();
            return;
        }
        dialog.setCloseDisabled(true);
        inputElement.disabled = btnsElement[0].disabled = btnsElement[1].disabled = true;
        alert.textContent = "";
        try {
            await fetchPostStrict("/api/tag/renameTag", {oldLabel: labelName, newLabel});
        } catch (error) {
            dialog.setCloseDisabled(false);
            inputElement.disabled = btnsElement[0].disabled = btnsElement[1].disabled = false;
            alert.textContent = error.message;
            btnsElement[1].textContent = window.scribli.languages.retry;
            inputElement.focus();
            return;
        }
        dialog.destroy();
        (getDockByType("tag")?.data.tag as Tag)?.update();
    });
    const inputElement = dialog.element.querySelector("input");
    inputElement.value = labelName;
    inputElement.focus();
    inputElement.select();
    const listElement = dialog.element.querySelector(".b3-list--background");
    inputElement.addEventListener("keydown", (event: KeyboardEvent) => {
        event.stopPropagation();
        if (event.isComposing) {
            return;
        }
        upDownHint(listElement, event);
        if (event.key === "Escape") {
            if (listElement.classList.contains("fn__none")) {
                dialog.destroy();
            } else {
                dismissTagList(listElement);
            }
            event.preventDefault();
        } else if (!event.shiftKey && isNotCtrl(event) && event.key === "Enter") {
            if (listElement.classList.contains("fn__none")) {
                (btnsElement[1] as HTMLButtonElement).click();
            } else {
                const currentElement = listElement.querySelector(".b3-list-item--focus") as HTMLElement;
                if (!currentElement) {
                    event.preventDefault();
                    return;
                }
                inputElement.value = currentElement.dataset.type === "new" ? currentElement.querySelector("mark").textContent.trim() : currentElement.textContent.trim();
                dismissTagList(listElement);
            }
            event.preventDefault();
        } else {
            electronUndo(event);
        }
    });
    inputElement.addEventListener("input", (event: KeyboardEvent) => {
        event.stopPropagation();
        if (!event.isComposing) {
            genTagList(listElement, inputElement.value.trim());
        }
    });
    inputElement.addEventListener("compositionend", () => {
        genTagList(listElement, inputElement.value.trim());
    });
    listElement.addEventListener("click", (event) => {
        const target = event.target as HTMLElement;
        const listItemElement = hasClosestByClassName(target, "b3-list-item");
        if (!listItemElement) {
            return;
        }
        inputElement.value = listItemElement.dataset.type === "new" ? listItemElement.querySelector("mark").textContent.trim() : listItemElement.textContent.trim();
        dismissTagList(listElement);
    });
};

export const checkFold = (id: string, cb: (zoomIn: boolean, action: TProtyleAction[], isRoot: boolean) => void, onlyHidden = false) => {
    if (!id) {
        return;
    }
    fetchPost("/api/block/checkBlockFold", {id}, (foldResponse) => {
        const zoom = onlyHidden ? foldResponse.data.isHidden ?? foldResponse.data.isFolded : foldResponse.data.isFolded;
        cb(zoom,
            zoom ? [Constants.CB_GET_FOCUS, Constants.CB_GET_ALL] : [Constants.CB_GET_FOCUS, Constants.CB_GET_CONTEXT, Constants.CB_GET_ROOTSCROLL],
            foldResponse.data.isRoot);
    });
};

export const checkReferenceFold = (id: string, cb: Parameters<typeof checkFold>[1]) => checkFold(id, cb, true);
