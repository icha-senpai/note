import {MenuItem} from "./Menu";
import {Dialog} from "../dialog";
import {fetchPost, fetchPostStrict} from "../util/fetch";
import {confirmDialog} from "../dialog/confirmDialog";
import {escapeHtml} from "../util/escape";
import {copySubMenu} from "./commonMenuItem";
import {Bookmark} from "../layout/dock/Bookmark";
import {isMobile} from "../util/functions";
import {Constants} from "../constants";

export const openBookmarkMenu = (element: HTMLElement, event: MouseEvent, bookmarkObj: Bookmark) => {
    if (!window.scribli.menus.menu.element.classList.contains("fn__none") &&
        window.scribli.menus.menu.element.getAttribute("data-name") === Constants.MENU_BOOKMARK) {
        window.scribli.menus.menu.remove();
        return;
    }
    window.scribli.menus.menu.remove();
    const id = element.getAttribute("data-node-id");
    if (!id && !window.scribli.config.readonly) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "rename",
            icon: "iconEdit",
            label: window.scribli.languages.rename,
            click: () => {
                const oldBookmark = element.querySelector(".b3-list-item__text").textContent;
                const dialog = new Dialog({
                    title: window.scribli.languages.rename,
                    content: `<div class="b3-dialog__content"><input aria-label="${window.scribli.languages.bookmark}" class="b3-text-field fn__block">
<div class="ft__error ft__breakword" role="alert"></div></div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text">${window.scribli.languages.confirm}</button>
</div>`,
                    width: isMobile() ? "92vw" : "520px",
                });
                dialog.element.setAttribute("data-key", Constants.DIALOG_RENAMEBOOKMARK);
                const btnsElement = dialog.element.querySelectorAll<HTMLButtonElement>(".b3-button");
                btnsElement[0].addEventListener("click", () => {
                    dialog.destroy();
                });
                const inputElement = dialog.element.querySelector("input");
                dialog.bindInput(inputElement, () => {
                    (btnsElement[1] as HTMLButtonElement).click();
                });
                inputElement.value = oldBookmark;
                inputElement.focus();
                inputElement.select();
                btnsElement[1].addEventListener("click", async () => {
                    const alert = dialog.element.querySelector('[role="alert"]');
                    const newBookmark = inputElement.value.trim();
                    if (!newBookmark) {
                        alert.textContent = window.scribli.languages._kernel[126];
                        inputElement.focus();
                        return;
                    }
                    if (newBookmark === oldBookmark) {
                        dialog.destroy();
                        return;
                    }
                    dialog.setCloseDisabled(true);
                    inputElement.disabled = btnsElement[0].disabled = btnsElement[1].disabled = true;
                    alert.textContent = "";
                    try {
                        await fetchPostStrict("/api/bookmark/renameBookmark", {oldBookmark, newBookmark});
                        dialog.destroy();
                    } catch (error) {
                        dialog.setCloseDisabled(false);
                        inputElement.disabled = btnsElement[0].disabled = btnsElement[1].disabled = false;
                        alert.textContent = error.message;
                        btnsElement[1].textContent = window.scribli.languages.retry;
                        inputElement.focus();
                    }
                });
            }
        }).element);
    }
    if (id) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "copy",
            label: window.scribli.languages.copy,
            type: "submenu",
            icon: "iconCopy",
            submenu: copySubMenu([element.getAttribute("data-node-id")], false)
        }).element);
    }

    if (!window.scribli.config.readonly) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "remove",
            icon: "iconTrashcan",
            label: window.scribli.languages.remove,
            click: () => {
                const bookmarkText = element.querySelector(".b3-list-item__text").textContent;
                confirmDialog(window.scribli.languages.deleteOpConfirm, window.scribli.languages.removeBookmark.replace("${x}", () => `<b>${escapeHtml(bookmarkText)}</b>`), () => {
                    if (id) {
                        fetchPost("/api/attr/setBlockAttrs", {id, attrs: {bookmark: ""}}, () => {
                            bookmarkObj.update();
                            document.querySelectorAll(`.protyle-wysiwyg [data-node-id="${id}"]`).forEach((item) => {
                                item.removeAttribute("bookmark");
                                item.querySelector(":scope > .protyle-attr > .protyle-attr--bookmark")?.remove();
                            });
                        });
                    } else {
                        fetchPost("/api/bookmark/removeBookmark", {bookmark: bookmarkText});
                    }
                }, undefined, true);
            }
        }).element);
    }
    window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_BOOKMARK);
    window.scribli.menus.menu.popup({x: event.clientX - 11, y: event.clientY + 11, h: 22, w: 12});
};
