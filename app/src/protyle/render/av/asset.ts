import {Menu} from "../../../plugin/Menu";
import {transaction} from "../../wysiwyg/transaction";
import {updateAttrViewCellAnimation} from "./action";
import {isMobile} from "../../../util/functions";
import {Constants} from "../../../constants";
import {uploadFiles} from "../../upload";
import {pathPosix} from "../../../util/pathName";
import {openMenu} from "../../../menus/commonMenuItem";
import {MenuItem} from "../../../menus/Menu";
import {copyPNGByLink, exportAsset, writeAssetToClipboard} from "../../../menus/util";
import {setPosition} from "../../../util/setPosition";
import {previewAttrViewImages} from "../../preview/image";
import {genAVValueHTML} from "./blockAttr";
import {hideMessage, showMessage} from "../../../dialog/message";
import {fetchPost} from "../../../util/fetch";
import {hasClosestBlock} from "../../util/hasClosest";
import {genCellValueByElement, getTypeByCellElement} from "./cell";
import {writeTextChecked} from "../../util/compatibility";
import {escapeAriaLabel, escapeAttr, escapeHtml} from "../../../util/escape";
import {renameAsset} from "../../../editor/rename";
import * as dayjs from "dayjs";
import {getColId} from "./col";
import {getFieldIdByCellElement} from "./row";
import {base64ToURL, getCompressURL, removeCompressURL} from "../../../util/image";
import {confirmDialog} from "../../../dialog/confirmDialog";
import {filesize} from "filesize";

const panels = new WeakMap<HTMLElement[], HTMLElement>();
const pending = new WeakSet<HTMLElement>();

const copyAssetText = async (text: string) => {
    if (await writeTextChecked(text)) showMessage(window.scribli.languages.copied, 2000);
    else showMessage(window.scribli.languages.clipboardWriteFailed, 4000, "error");
};

const bindAssetFields = (element: HTMLElement, cancel: () => void) => {
    const fields = element.querySelectorAll("textarea");
    fields.forEach((field, index) => {
        field.setAttribute("aria-label", index ? window.scribli.languages.title : window.scribli.languages.link);
        field.style.maxWidth = "calc(100vw - 56px)";
        const copy = element.querySelectorAll<HTMLElement>('[data-action="copy"]')[index];
        if (copy) {
            copy.setAttribute("role", "button");
            copy.tabIndex = 0;
            copy.setAttribute("aria-label", `${window.scribli.languages.copy} ${field.getAttribute("aria-label")}`);
            copy.onclick = event => {
                event.stopPropagation();
                void copyAssetText(field.value);
            };
            copy.onkeydown = event => {
                if (!["Enter", " ", "Escape", "Tab"].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                if (event.key === "Escape") {
                    cancel();
                    window.scribli.menus.menu.remove();
                } else if (event.key === "Tab") field.focus();
                else if (!event.repeat) copy.click();
            };
        }
        field.onkeydown = event => {
            if (event.isComposing || !["Escape", "Enter", "Tab", "F6"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Tab") fields[(index + 1) % fields.length].focus();
            else if (event.key === "F6") copy?.focus();
            else {
                if (event.key === "Escape") cancel();
                else if (!fields[0].value.trim()) {
                    fields[0].focus();
                    return;
                }
                window.scribli.menus.menu.remove();
            }
        };
    });
};

export const bindAssetEvent = (options: {
    protyle: IProtyle,
    menuElement: HTMLElement,
    cellElements: HTMLElement[],
    blockElement: Element
}) => {
    panels.set(options.cellElements, options.menuElement);
    options.menuElement.querySelectorAll<HTMLElement>("[data-index]").forEach(row => {
        row.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
        row.onkeydown = event => {
            if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.repeat) return;
            const from = Number(row.dataset.index);
            moveAsset(options, row, from + (event.key === "ArrowUp" ? -1 : 1));
        };
    });
    options.menuElement.querySelectorAll<SVGElement>('[data-type="editAssetItem"]').forEach(icon => {
        icon.onkeydown = event => {
            if (!["Enter", " "].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) icon.dispatchEvent(new MouseEvent("click", {bubbles: true}));
        };
    });
    options.menuElement.querySelector("input").addEventListener("change", (event: InputEvent & {
        target: HTMLInputElement
    }) => {
        if (options.protyle?.disabled || event.target.files.length === 0) {
            return;
        }
        uploadFiles(options.protyle, event.target.files, event.target, (res) => {
            if (!options.menuElement.isConnected || !event.target.isConnected || options.protyle?.disabled) return;
            let resData: {code: number, data: {succMap: Record<string, string>}};
            try {
                resData = JSON.parse(res);
                if (resData.code || !resData.data?.succMap) throw new Error();
            } catch {
                showMessage(window.scribli.languages.assetCellFailed, 4000, "error");
                return;
            }
            const value: IAVCellAssetValue[] = [];
            Object.keys(resData.data.succMap).forEach((key) => {
                value.push({
                    name: key,
                    content: resData.data.succMap[key],
                    type: Constants.SCRIBLI_ASSETS_IMAGE.includes(pathPosix().extname(resData.data.succMap[key]).toLowerCase()) ? "image" : "file"
                });
            });
            updateAssetCell({
                protyle: options.protyle,
                cellElements: options.cellElements,
                addValue: value,
                blockElement: options.blockElement
            });
        });
    });
};

export const getAssetHTML = (cellElements: HTMLElement[]) => {
    let html = "";
    const assets = genCellValueByElement("mAsset", cellElements[0]).mAsset;
    const mixed = cellElements.slice(1).some(cell =>
        JSON.stringify(genCellValueByElement("mAsset", cell).mAsset) !== JSON.stringify(assets));
    if (mixed) html = `<div class="b3-menu__label" style="white-space:normal">${window.scribli.languages.assetCellMixed}</div>`;
    else assets.forEach((item, index) => {
        let contentHTML;
        if (item.type === "image") {
            contentHTML = `<span data-type="openAssetItem" class="fn__flex-1 ariaLabel" aria-label="${escapeAriaLabel(item.content)}">
    <img draggable="false" style="max-height: 180px;max-width:min(360px,100%);border-radius: var(--b3-border-radius);margin: 4px 0;" src="${getCompressURL(encodeURI(item.content))}"/>
</span>`;
        } else {
            contentHTML = `<span data-type="openAssetItem" class="fn__ellipsis b3-menu__label ariaLabel" aria-label="${escapeAriaLabel(item.content)}" style="max-width: 360px">${escapeHtml(item.name || item.content)}</span>`;
        }

        html += `<button class="b3-menu__item" draggable="true" data-index="${index}" data-name="${escapeAttr(item.name)}" data-type="${item.type}" data-content="${escapeAttr(item.content)}">
<svg class="b3-menu__icon fn__grab"><use xlink:href="#iconDrag"></use></svg>
${contentHTML}
<svg class="b3-menu__action" data-type="editAssetItem" role="button" tabindex="0" aria-label="${window.scribli.languages.edit}"><use xlink:href="#iconEdit"></use></svg>
</button>`;
    });
    const ids: string[] = [];
    cellElements.forEach(item => {
        ids.push(item.dataset.id);
    });
    return `<div class="b3-menu__items" data-ids="${ids}">
    ${html}
    <button data-type="addAssetExist" class="b3-menu__item b3-menu__item--current">
        <svg class="b3-menu__icon"><use xlink:href="#iconImage"></use></svg>
        <span class="b3-menu__label">${window.scribli.languages.assets}</span>
    </button>
    <button class="b3-menu__item">
        <svg class="b3-menu__icon"><use xlink:href="#iconDownload"></use></svg>
        <span class="b3-menu__label">${window.scribli.languages.insertAsset}</span> 
        <input multiple aria-label="${window.scribli.languages.insertAsset}" class="b3-form__upload" type="file">
    </button>
    <button data-type="addAssetLink" class="b3-menu__item">
        <svg class="b3-menu__icon"><use xlink:href="#iconLink"></use></svg>
        <span class="b3-menu__label">${window.scribli.languages.link}</span>
    </button>
</div>`;
};

export const moveAsset = (options: {protyle: IProtyle, cellElements?: HTMLElement[], blockElement: Element},
                          row: HTMLElement, to: number) => {
    const from = Number(row.dataset.index);
    const rows = Array.from(row.parentElement.querySelectorAll<HTMLElement>("[data-index]"));
    if (!options.cellElements || rows[from] !== row || !rows[to] || from === to) return;
    updateAssetCell({
        protyle: options.protyle,
        cellElements: options.cellElements,
        blockElement: options.blockElement,
        move: {from, to, rows}
    });
};

export const updateAssetCell = (options: {
    protyle: IProtyle,
    cellElements: HTMLElement[],
    move?: {from: number, to: number, rows: HTMLElement[]},
    addValue?: IAVCellAssetValue[],
    updateValue?: { index: number, value: IAVCellAssetValue },
    expected?: IAVCellAssetValue,
    removeIndex?: number,
    blockElement: Element
}) => {
    if (options.protyle?.disabled || options.protyle?.lite || window.scribli.config.readonly ||
        !options.blockElement.isConnected || !options.cellElements.length) return;
    const menuElement = panels.get(options.cellElements);
    const fail = () => {
        if (!menuElement?.isConnected) {
            showMessage(window.scribli.languages.assetCellFailed, 4000, "error");
            return;
        }
        let error = menuElement.querySelector<HTMLElement>('[role="alert"]');
        if (!error) {
            error = document.createElement("div");
            error.className = "ft__error ft__breakword";
            error.setAttribute("role", "alert");
            menuElement.prepend(error);
        }
        error.textContent = window.scribli.languages.assetCellFailed;
    };
    const viewType = options.blockElement.getAttribute("data-av-type") as TAVView;
    const colId = getColId(options.cellElements[0], viewType);
    const cellDoOperations: IOperation[] = [];
    const cellUndoOperations: IOperation[] = [];
    let firstAssets: IAVCellAssetValue[];
    for (const [elementIndex, original] of options.cellElements.entries()) {
        let item = original;
        if (!item.closest(".av__row, .av__gallery-item, .custom-attr__avvalue")) return fail();
        const rowID = getFieldIdByCellElement(item, viewType);
        if (!options.blockElement.contains(item)) {
            if (viewType === "table") {
                item = options.blockElement.querySelector(`.av__row[data-id="${rowID}"] .av__cell[data-col-id="${item.dataset.colId}"]`);
            } else {
                item = options.blockElement.querySelector(`.av__gallery-item[data-id="${rowID}"] .av__cell[data-field-id="${item.dataset.fieldId}"]`);
            }
        }
        if (!item || getColId(item, viewType) !== colId) return fail();
        if (pending.has(item)) return;
        options.cellElements[elementIndex] = item;
        const cellValue = genCellValueByElement(getTypeByCellElement(item) || item.dataset.type as TAVCol, item);
        if (!cellValue.mAsset) return fail();
        if (options.expected) {
            const selected = cellValue.mAsset[options.removeIndex ?? options.updateValue.index];
            if (!selected || selected.content !== options.expected.content || selected.type !== options.expected.type ||
                (selected.name || "") !== (options.expected.name || "")) return fail();
        }
        const oldValue = JSON.parse(JSON.stringify(cellValue));
        if (!elementIndex) firstAssets = oldValue.mAsset;
        // Appends are per row. Positional edits are only meaningful for identical lists.
        if (options.addValue?.length) cellValue.mAsset.push(...options.addValue);
        else if (JSON.stringify(firstAssets) !== JSON.stringify(cellValue.mAsset)) return fail();
        else if (typeof options.removeIndex === "number") cellValue.mAsset.splice(options.removeIndex, 1);
        else if (options.updateValue) {
            if (!cellValue.mAsset[options.updateValue.index]) return fail();
            cellValue.mAsset[options.updateValue.index] = options.updateValue.value;
        } else if (options.move) {
            const {rows, from, to} = options.move;
            if (rows.length !== cellValue.mAsset.length || rows.some(({dataset}, i) =>
                dataset.content !== cellValue.mAsset[i].content || dataset.type !== cellValue.mAsset[i].type ||
                dataset.name !== (cellValue.mAsset[i].name || ""))) return fail();
            cellValue.mAsset.splice(to, 0, cellValue.mAsset.splice(from, 1)[0]);
        }
        else return;
        const avID = options.blockElement.getAttribute("data-av-id");
        cellDoOperations.push({
            action: "updateAttrViewCell",
            id: cellValue.id,
            keyID: colId,
            rowID,
            avID,
            data: cellValue
        });
        cellUndoOperations.push({
            action: "updateAttrViewCell",
            id: cellValue.id,
            keyID: colId,
            rowID,
            avID,
            data: oldValue
        });
    }
    cellDoOperations.push({
        action: "doUpdateUpdated",
        id: options.blockElement.getAttribute("data-node-id"),
        data: dayjs().format("YYYYMMDDHHmmss"),
    });
    const cells = options.cellElements.slice();
    const busy = (value: boolean) => {
        cells.forEach(cell => value ? pending.add(cell) : pending.delete(cell));
        if (menuElement) {
            menuElement.inert = value;
            menuElement.setAttribute("aria-busy", String(value));
        }
    };
    const refresh = (saved: boolean) => {
        // Inkwell's update may redraw the table before the save callback runs.
        const live = cells.map((cell, index) => {
            if (cell.isConnected || cell.classList.contains("custom-attr__avvalue")) return cell;
            const row = cellDoOperations[index].rowID;
            return options.blockElement.querySelector<HTMLElement>(viewType === "table" ?
                `.av__row[data-id="${row}"] .av__cell[data-col-id="${colId}"]` :
                `.av__gallery-item[data-id="${row}"] .av__cell[data-field-id="${colId}"]`);
        });
        if (live.some(cell => !cell?.isConnected)) {
            if (menuElement?.isConnected) menuElement.closest(".av__panel")?.remove();
            return;
        }
        options.cellElements.splice(0, cells.length, ...live);
        if (saved) live.forEach((cell, index) => {
            const value = cellDoOperations[index].data as IAVCellValue;
            if (cell.classList.contains("custom-attr__avvalue")) cell.innerHTML = genAVValueHTML(value);
            else updateAttrViewCellAnimation(cell, value);
        });
        if (!menuElement?.isConnected) return;
        menuElement.innerHTML = getAssetHTML(options.cellElements);
        bindAssetEvent({
            protyle: options.protyle,
            menuElement,
            cellElements: options.cellElements,
            blockElement: options.blockElement
        });
        const cellRect = options.cellElements[0].getBoundingClientRect();
        setTimeout(() => {
            if (menuElement.isConnected) setPosition(menuElement, cellRect.left, cellRect.bottom, cellRect.height, 0, true);
        }, Constants.TIMEOUT_LOAD);
    };
    busy(true);
    transaction(options.protyle, cellDoOperations, cellUndoOperations, {
        onError: () => {
            refresh(false);
            busy(false);
            fail();
        },
        callback: () => {
            refresh(true);
            busy(false);
            if (options.move && menuElement?.isConnected && document.activeElement === document.body) {
                menuElement.querySelector<HTMLElement>(`[data-index="${options.move.to}"]`)?.focus();
            }
        }
    });
};

export const editAssetItem = (options: {
    protyle: IProtyle,
    cellElements: HTMLElement[],
    blockElement: Element,
    content: string,
    type: "image" | "file",
    name: string,
    index: number,
    rect: DOMRect
}) => {
    const linkAddress = removeCompressURL(options.content);
    const type = options.type as "image" | "file";
    let cancelled = false;
    let address = linkAddress;
    try { address = decodeURI(linkAddress); } catch { /* Keep literal percent signs. */ }
    const expected = {type, content: type === "image" ? address : linkAddress, name: options.name};
    const menu = new Menu(Constants.MENU_AV_ASSET_EDIT, async () => {
        let currentLink = textElements[0].value.trim();
        if (cancelled || !currentLink || options.protyle?.disabled ||
            (currentLink === address && (!textElements[1] || textElements[1].value === options.name))) {
            return;
        }
        if (type === "image" && currentLink.startsWith("data:image/")) {
            try {
                [currentLink] = await base64ToURL([currentLink]);
                if (!currentLink) throw new Error();
            } catch {
                showMessage(window.scribli.languages.assetCellFailed, 4000, "error");
                return;
            }
        }

        updateAssetCell({
            protyle: options.protyle,
            cellElements: options.cellElements,
            blockElement: options.blockElement,
            expected,
            updateValue: {
                index: options.index,
                value: {
                    content: currentLink,
                    name: textElements[1] ? textElements[1].value : "",
                    type
                }
            }
        });
    });
    if (menu.isOpen) {
        return;
    }
    if (type === "file") {
        menu.addItem({
            id: "linkAndTitle",
            iconHTML: "",
            type: "readonly",
            label: `<div class="fn__flex">
    <span class="fn__flex-center">${window.scribli.languages.link}</span>
    <span class="fn__space"></span>
    <span data-action="copy" class="block__icon block__icon--show b3-tooltips b3-tooltips__e fn__flex-center" aria-label="${window.scribli.languages.copy}">
        <svg><use xlink:href="#iconCopy"></use></svg>
    </span>   
</div><textarea rows="1" style="margin:4px 0;width: ${isMobile() ? "100%" : "360px"};resize: vertical;" class="b3-text-field"></textarea><div class="fn__hr"></div><div class="fn__flex">
    <span class="fn__flex-center">${window.scribli.languages.title}</span>
    <span class="fn__space"></span>
    <span data-action="copy" class="block__icon block__icon--show b3-tooltips b3-tooltips__e fn__flex-center" aria-label="${window.scribli.languages.copy}">
        <svg><use xlink:href="#iconCopy"></use></svg>
    </span>   
</div><textarea style="width: ${isMobile() ? "100%" : "360px"};margin: 4px 0;resize: vertical;" rows="1" class="b3-text-field"></textarea>`,
            bind: element => bindAssetFields(element, () => { cancelled = true; })
        });
        menu.addSeparator({id: "separator_1"});
        menu.addItem({
            id: "copy",
            label: window.scribli.languages.copy,
            icon: "iconCopy",
            click() {
                cancelled = true;
                void copyAssetText(`[${textElements[1].value || textElements[0].value}](${textElements[0].value})`);
            }
        });
    } else {
        menu.addItem({
            id: "link",
            iconHTML: "",
            type: "readonly",
            label: `<div class="fn__flex">
    <span class="fn__flex-center">${window.scribli.languages.link}</span>
    <span class="fn__space"></span>
    <span data-action="copy" class="block__icon block__icon--show b3-tooltips b3-tooltips__e fn__flex-center" aria-label="${window.scribli.languages.copy}">
        <svg><use xlink:href="#iconCopy"></use></svg>
    </span>   
</div><textarea rows="1" style="margin:4px 0;width: ${isMobile() ? "100%" : "360px"};resize: vertical;" class="b3-text-field"></textarea>`,
            bind: element => bindAssetFields(element, () => { cancelled = true; })
        });
        menu.addSeparator({id: "separator_1"});
        menu.addItem({
            id: "copy",
            label: window.scribli.languages.copy,
            icon: "iconCopy",
            click() {
                cancelled = true;
                void copyAssetText(`![](${textElements[0].value})`);
            }
        });
        menu.addItem({
            id: "copyAsPNG",
            label: window.scribli.languages.copyAsPNG,
            icon: "iconImage",
            click() {
                copyPNGByLink(textElements[0].value);
            }
        });
    }
    menu.addItem({
        id: "delete",
        icon: "iconTrashcan",
        label: window.scribli.languages.delete,
        click() {
            cancelled = true;
            updateAssetCell({
                protyle: options.protyle,
                cellElements: options.cellElements,
                blockElement: options.blockElement,
                expected,
                removeIndex: options.index
            });
        }
    });
    if (linkAddress?.startsWith("assets/")) {
        menu.addItem({
            id: "rename",
            label: window.scribli.languages.rename,
            icon: "iconEdit",
            click() {
                cancelled = true;
                renameAsset(address);
                document.querySelector(".av__panel")?.remove();
            }
        });
    }
    const openSubMenu = openMenu(options.protyle ? options.protyle.app : window.scribli.ws.app, linkAddress, true, false);
    if (type !== "file" || openSubMenu.length > 0) {
        menu.addSeparator({id: "separator_2"});
    }
    if (type !== "file") {
        menu.addItem({
            id: "cardPreview",
            icon: "iconPreview",
            label: window.scribli.languages.cardPreview,
            click() {
                previewAttrViewImages(
                    linkAddress,
                    options.blockElement.getAttribute("data-av-id"),
                    options.blockElement.getAttribute(Constants.CUSTOM_SY_AV_VIEW),
                    options.blockElement.querySelector('[data-type="av-search"]')?.textContent.trim() || ""
                );
            }
        });
    }
    if (openSubMenu.length > 0) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "openBy",
            label: window.scribli.languages.openBy,
            icon: "iconOpen",
            submenu: openSubMenu
        }).element);
    }
    if (linkAddress?.startsWith("assets/")) {
        window.scribli.menus.menu.append(new MenuItem(exportAsset(address)).element);
        window.scribli.menus.menu.append(new MenuItem(writeAssetToClipboard(address)).element);
    }
    const rect = options.rect;
    menu.open({
        x: rect.right,
        y: rect.top,
        w: rect.width,
        h: rect.height,
    });
    const textElements = menu.element.querySelectorAll("textarea");
    textElements[0].value = address;
    textElements[0].focus();
    textElements[0].select();
    if (textElements.length > 1) {
        textElements[1].value = options.name;
    }
};

export const addAssetLink = (protyle: IProtyle, cellElements: HTMLElement[], target: HTMLElement, blockElement: Element) => {
    let cancelled = false;
    const menu = new Menu(Constants.MENU_AV_ASSET_EDIT, () => {
        const textElements = menu.element.querySelectorAll("textarea");
        if (cancelled || !textElements[0]?.value.trim()) {
            return;
        }
        updateAssetCell({
            protyle,
            cellElements,
            blockElement,
            addValue: [{
                type: "file",
                name: textElements[1].value,
                content: textElements[0].value.trim(),
            }]
        });
    });
    if (menu.isOpen) {
        return;
    }
    menu.addItem({
        iconHTML: "",
        type: "readonly",
        bind: element => bindAssetFields(element, () => { cancelled = true; }),
        label: `${window.scribli.languages.link}
<textarea rows="1" style="margin:4px 0;width: ${isMobile() ? "200" : "360"}px;resize: vertical;" class="b3-text-field"></textarea>
<div class="fn__hr"></div>
${window.scribli.languages.title}
<textarea style="width: ${isMobile() ? "200" : "360"}px;margin: 4px 0;resize: vertical;" rows="1" class="b3-text-field"></textarea>`,
    });
    const rect = target.getBoundingClientRect();
    menu.open({
        x: rect.right,
        y: rect.bottom,
        w: target.parentElement.clientWidth + 8,
        h: rect.height,
    });
    menu.element.querySelector("textarea").focus();
};

export const dragUpload = (files: ILocalFiles[], protyle: IProtyle, cellElement: HTMLElement) => {
    let msg = "";
    const assetPaths: string[] = [];
    files.forEach(item => {
        if (item.size && Constants.SIZE_UPLOAD_TIP_SIZE <= item.size) {
            msg += window.scribli.languages.uploadFileTooLarge.replace("${x}", item.path).replace("${y}", filesize(item.size, {standard: "iec"})) + "<br>";
        }
        assetPaths.push(item.path);
    });

    confirmDialog(msg ? window.scribli.languages.upload : "", msg, () => {
        const msgId = showMessage(window.scribli.languages.uploading, 0);
        fetchPost("/api/asset/insertLocalAssets", {
            assetPaths,
            isUpload: true,
            id: protyle.block.rootID
        }, (response) => {
            const blockElement = hasClosestBlock(cellElement);
            if (blockElement) {
                hideMessage(msgId);
                const addValue: IAVCellAssetValue[] = [];
                Object.keys(response.data.succMap).forEach(key => {
                    const type = pathPosix().extname(key).toLowerCase();
                    const name = key.substring(0, key.length - type.length);
                    if (Constants.SCRIBLI_ASSETS_IMAGE.includes(type)) {
                        addValue.push({
                            type: "image",
                            name,
                            content: response.data.succMap[key],
                        });
                    } else {
                        addValue.push({
                            type: "file",
                            name,
                            content: response.data.succMap[key],
                        });
                    }
                });
                updateAssetCell({
                    protyle,
                    blockElement,
                    cellElements: [cellElement],
                    addValue
                });
            }
        });
    });
};
