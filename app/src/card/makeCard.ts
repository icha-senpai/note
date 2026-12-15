import {fetchPostStrict, RejectedSave} from "../util/fetch";
import {Dialog} from "../dialog";
import {isMobile} from "../util/functions";
import {confirmDialog} from "../dialog/confirmDialog";
import {hideElements} from "../protyle/ui/hideElements";
import {viewCards} from "./viewCards";
import {Constants} from "../constants";
import {escapeAttr, escapeHtml} from "../util/escape";
import {transaction} from "../protyle/wysiwyg/transaction";
import {App} from "../index";

export const genCardItem = (item: ICardPackage) => {
    return `<li data-id="${item.id}" data-name="${escapeAttr(escapeHtml(item.name))}" class="b3-list-item b3-list-item--narrow">
<span class="b3-list-item__text">
    <span class="fn__ellipsis" title="${escapeAttr(escapeHtml(item.name))}">${escapeHtml(item.name)}</span>
    <span class="b3-list-item__meta">${item.size}</span>
</span>
<button data-type="rename" class="b3-list-item__action b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.rename}">
    <svg><use xlink:href="#iconEdit"></use></svg>
</button>
<button data-type="delete" class="b3-list-item__action b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.delete}">
    <svg><use xlink:href="#iconTrashcan"></use></svg>
</button>
<button data-type="view" class="b3-list-item__action b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.cardPreview}">
    <svg><use xlink:href="#iconEye"></use></svg>
</button>
<button data-type="remove" class="b3-list-item__action b3-list-item__action--warning b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.removeDeck}">
    <svg><use xlink:href="#iconMin"></use></svg>
</button>
<button data-type="add" class="b3-list-item__action b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.addDeck}">
    <svg><use xlink:href="#iconAdd"></use></svg>
</button>
<span class="b3-list-item__meta${isMobile() ? " fn__none" : ""}">${item.updated}</span>
</li>`;
};

export const makeCard = (app: App, ids: string[]) => {
    window.scribli.dialogs.find(item => {
        if (item.element.getAttribute("data-key") === Constants.DIALOG_MAKECARD) {
            hideElements(["dialog"]);
            return true;
        }
    });
    const open = () => {
        const dialog = new Dialog({
            positionId: Constants.DIALOG_MAKECARD,
            width: "min(92vw, max(560px, 50vw))",
            height: "70vh",
            title: window.scribli.languages.riffCard,
            content: `<div class="b3-dialog__content fn__flex-column" style="box-sizing: border-box;height: 100%">
    <div class="fn__flex">
        <input class="b3-text-field fn__flex-1" aria-label="${window.scribli.languages.createDeck}" placeholder="${window.scribli.languages.createDeck}">
        <span class="fn__space"></span>
        <button data-type="create" class="block__icon block__icon--show b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.createDeck}">
            <svg><use xlink:href="#iconAdd"></use></svg>
        </button>
        <span class="fn__space"></span>
        <button data-type="viewall" class="block__icon block__icon--show b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.cardPreview}">
            <svg><use xlink:href="#iconEye"></use></svg>
        </button>
    </div>
    <div role="status"></div>
    <div class="fn__hr"></div>
    <ul class="b3-list b3-list--background fn__flex-1"></ul>
</div>`,
        });
        dialog.element.setAttribute("data-key", Constants.DIALOG_MAKECARD);
        const create = dialog.element.querySelector<HTMLButtonElement>('[data-type="create"]');
        const field = dialog.element.querySelector("input");
        const list = dialog.element.querySelector("ul");
        const status = dialog.element.querySelector<HTMLElement>('[role="status"]');
        const focusDeck = (id: string, action = "view") => {
            const button = list.querySelector<HTMLButtonElement>(`li[data-id="${CSS.escape(id)}"] [data-type="${action}"]`);
            (button || list.querySelector<HTMLButtonElement>('[data-type="view"]') || field).focus();
        };
        const busy = (value: boolean, reading = false) => {
            dialog.setCloseDisabled(value && !reading);
            list.inert = value;
            list.setAttribute("aria-busy", String(value));
            field.readOnly = create.disabled = value;
            dialog.element.querySelector<HTMLButtonElement>('[data-type="viewall"]').disabled = value;
            status.textContent = value ? (reading ? window.scribli.languages.loading : window.scribli.languages.settingsSaving) : "";
        };
        const refresh = async (id: string) => {
            busy(true, true);
            try {
                await fetchPostStrict("/api/riff/getRiffDecks", {}, result => {
                    if (!list.isConnected || dialog.element.inert) return;
                    list.innerHTML = result.data.map(genCardItem).join("");
                });
                if (!list.isConnected || dialog.element.inert) return;
                busy(false);
                if (id) focusDeck(id);
                else field.focus();
            } catch (error) {
                if (!list.isConnected || dialog.element.inert) return;
                busy(false);
                list.inert = true;
                create.disabled = field.readOnly = true;
                dialog.element.querySelector<HTMLButtonElement>('[data-type="viewall"]').disabled = true;
                showFailure(error, id);
            }
        };
        const showFailure = (error: Error, id: string) => {
            status.textContent = error.message;
            const reload = document.createElement("button");
            reload.className = "b3-button b3-button--outline";
            reload.textContent = window.scribli.languages.refresh;
            reload.onclick = () => { void refresh(id); };
            status.append(" ", reload);
            reload.focus();
        };
        const change = async (row: HTMLElement, type: string, previewRevision?: string) => {
            if (!row.isConnected || list.inert || window.scribli.config.readonly) return;
            const deckID = row.dataset.id;
            const next = row.nextElementSibling || row.previousElementSibling;
            busy(true);
            try {
                if (type === "delete") {
                    await fetchPostStrict("/api/riff/removeRiffDeck", {deckID, name: row.dataset.name, previewRevision});
                    row.remove();
                } else {
                    await fetchPostStrict(`/api/riff/${type}RiffCards`, {deckID, blockIDs: ids}, result => {
                        row.outerHTML = genCardItem(result.data);
                    });
                }
                busy(false);
                if (type === "delete") focusDeck(next?.getAttribute("data-id") || "");
                else focusDeck(deckID, type);
            } catch (error) {
                busy(false);
                if (!(error instanceof RejectedSave)) {
                    await refresh(deckID);
                    return;
                }
                showFailure(error, deckID);
            }
        };
        const confirmDelete = async (row: HTMLElement) => {
            const id = row.dataset.id;
            busy(true, true);
            let revision: string;
            let total: number;
            try {
                await fetchPostStrict("/api/riff/getRiffCards", {id, page: 1, pageSize: 1}, result => {
                    revision = result.data.previewRevision;
                    total = result.data.total;
                });
            } catch (error) {
                busy(false);
                showFailure(error, id);
                return;
            }
            busy(false);
            if (!row.isConnected || dialog.element.inert) return;
            if (!revision) {
                await refresh(id);
                return;
            }
            const restore = () => focusDeck(id, "delete");
            const prompt = confirmDialog(window.scribli.languages.deleteOpConfirm,
                window.scribli.languages.deleteStudyDeck.replace("${count}", String(total)).replace("${name}", () => escapeHtml(row.dataset.name)),
                () => { void change(row, "delete", revision); }, restore, true, restore);
            prompt?.element.querySelector<HTMLButtonElement>("#cancelDialogConfirmBtn").focus();
        };
        list.addEventListener("keydown", event => {
            const button = (event.target as HTMLElement).closest("button");
            if (!button || list.inert || event.isComposing || window.scribli.dialogs.slice().reverse().find(item => !item.element.inert) !== dialog) return;
            const row = button.closest("li");
            const destination = event.key === "Home" ? list.firstElementChild : event.key === "End" ? list.lastElementChild :
                event.key === "ArrowUp" ? row.previousElementSibling : event.key === "ArrowDown" ? row.nextElementSibling : null;
            if (!destination && !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
            event.stopPropagation();
            event.preventDefault();
            if (destination) focusDeck(destination.getAttribute("data-id"), button.dataset.type);
            else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                const sibling = event.key === "ArrowLeft" ? button.previousElementSibling : button.nextElementSibling;
                if (sibling instanceof HTMLButtonElement) sibling.focus();
            }
        });
        dialog.bindInput(field, () => create.click());
        create.onclick = async () => {
            if (list.inert || window.scribli.config.readonly) return;
            const name = field.value.trim();
            if (!name) {
                status.textContent = window.scribli.languages._kernel[142];
                field.focus();
                return;
            }
            busy(true);
            try {
                await fetchPostStrict("/api/riff/createRiffDeck", {name}, result => {
                    dialog.element.querySelector(".b3-list").insertAdjacentHTML("afterbegin", genCardItem(result.data));
                    field.value = "";
                    status.textContent = "";
                });
                busy(false);
            } catch {
                busy(false);
                status.textContent = window.scribli.languages.settingsSaveFailed;
            } finally {
                if (window.scribli.dialogs.at(-1) === dialog) field.focus();
            }
        };
        dialog.element.addEventListener("click", (event) => {
            let target = event.target as HTMLElement;
            while (target && target !== dialog.element) {
                const type = target.getAttribute("data-type");
                if (type === "add" || type === "remove" || type === "delete") {
                    if (!list.inert && !window.scribli.config.readonly) {
                        if (type === "delete") void confirmDelete(target.parentElement);
                        else void change(target.parentElement, type);
                    }
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                } else if (type === "view") {
                    const deckID = target.parentElement.getAttribute("data-id");
                    viewCards(app, deckID, target.parentElement.getAttribute("data-name"), "", (removeResponse) => {
                        const deck = dialog.element.querySelector(`li[data-id="${CSS.escape(deckID)}"]`);
                        if (deck) deck.outerHTML = genCardItem(removeResponse.data);
                    }, () => focusDeck(deckID));
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                } else if (type === "viewall") {
                    viewCards(app, "", window.scribli.languages.all, "", response => {
                        const deck = dialog.element.querySelector(`li[data-id="${CSS.escape(response.data.id)}"]`);
                        if (deck) deck.outerHTML = genCardItem(response.data);
                    }, () => dialog.element.querySelector<HTMLButtonElement>('[data-type="viewall"]').focus());
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                } else if (type === "rename") {
                    const renameDialog = new Dialog({
                        title: window.scribli.languages.rename,
                        content: `<div class="b3-dialog__content"><input aria-label="${window.scribli.languages.rename}" class="b3-text-field fn__block"><div role="status"></div></div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text">${window.scribli.languages.confirm}</button>
</div>`,
                        width: isMobile() ? "92vw" : "520px",
                    });
                    const inputElement = renameDialog.element.querySelector("input") as HTMLInputElement;
                    const btnsElement = renameDialog.element.querySelectorAll<HTMLButtonElement>(".b3-button");
                    renameDialog.bindInput(inputElement, () => {
                        (btnsElement[1] as HTMLButtonElement).click();
                    });
                    inputElement.value = target.parentElement.getAttribute("data-name");
                    inputElement.focus();
                    inputElement.select();
                    btnsElement[0].addEventListener("click", () => {
                        renameDialog.destroy();
                    });
                    btnsElement[1].addEventListener("click", async () => {
                        const row = target.parentElement;
                        const name = inputElement.value.trim();
                        const status = renameDialog.element.querySelector('[role="status"]');
                        if (!name) {
                            status.textContent = window.scribli.languages._kernel[142];
                            inputElement.focus();
                            return;
                        }
                        inputElement.readOnly = btnsElement[0].disabled = btnsElement[1].disabled = true;
                        status.textContent = window.scribli.languages.settingsSaving;
                        try {
                            await fetchPostStrict("/api/riff/renameRiffDeck", {name, deckID: row.dataset.id});
                        } catch {
                            status.textContent = window.scribli.languages.settingsSaveFailed;
                            inputElement.readOnly = btnsElement[0].disabled = btnsElement[1].disabled = false;
                            btnsElement[1].textContent = window.scribli.languages.retry;
                            if (window.scribli.dialogs.at(-1) === renameDialog) inputElement.focus();
                            return;
                        }
                        const label = row.querySelector<HTMLElement>(".b3-list-item__text span");
                        label.textContent = label.title = name;
                        row.dataset.name = name;
                        renameDialog.destroy();
                    });
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                }
                target = target.parentElement;
            }
        });
        void refresh("");
    };
    open();
};

export const quickMakeCard = (protyle: IProtyle, nodeElement: Element[]) => {
    let isRemove = true;
    const ids: string[] = [];
    nodeElement.forEach(item => {
        if (item.getAttribute("data-type") === "NodeThematicBreak") {
            return;
        }
        item.classList.remove("protyle-wysiwyg--select");
        if ((item.getAttribute(Constants.CUSTOM_RIFF_DECKS) || "").indexOf(Constants.QUICK_DECK_ID) === -1) {
            isRemove = false;
        }
    });
    nodeElement.forEach(item => {
        if (item.getAttribute("data-type") === "NodeThematicBreak") {
            return;
        }
        if (isRemove) {
            if ((item.getAttribute(Constants.CUSTOM_RIFF_DECKS) || "").indexOf(Constants.QUICK_DECK_ID) > -1) {
                ids.push(item.getAttribute("data-node-id"));
            }
        } else {
            if ((item.getAttribute(Constants.CUSTOM_RIFF_DECKS) || "").indexOf(Constants.QUICK_DECK_ID) === -1) {
                ids.push(item.getAttribute("data-node-id"));
            }
        }
    });
    if (isRemove) {
        transaction(protyle, [{
            action: "removeFlashcards",
            deckID: Constants.QUICK_DECK_ID,
            blockIDs: ids
        }], [{
            action: "addFlashcards",
            deckID: Constants.QUICK_DECK_ID,
            blockIDs: ids
        }]);
    } else {
        transaction(protyle, [{
            action: "addFlashcards",
            deckID: Constants.QUICK_DECK_ID,
            blockIDs: ids
        }], [{
            action: "removeFlashcards",
            deckID: Constants.QUICK_DECK_ID,
            blockIDs: ids
        }]);
    }
};
