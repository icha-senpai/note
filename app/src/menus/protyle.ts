import {
    hasClosestBlock,
    hasClosestByClassName,
    hasClosestByTag,
    hasTopClosestByClassName,
    isInEmbedBlock
} from "../protyle/util/hasClosest";
import {MenuItem} from "./Menu";
import {focusBlock, focusByRange, focusByWbr, getEditorRange, selectAll,} from "../protyle/util/selection";
import {
    deleteColumn,
    deleteRow,
    getColIndex,
    insertColumn,
    insertRow,
    insertRowAbove,
    moveColumnToLeft,
    moveColumnToRight,
    moveRowToDown,
    canMoveTableRow,
    changeRowCells,
    independentTableRow,
    startsTableRow,
    moveRowToUp,
    openTableRowHeightDialog,
    setTableAlign,
    setTableRowHeight,
    updateTableTitle
} from "../protyle/util/table";
import {mathRender} from "../protyle/render/mathRender";
import {transaction, updateTransaction} from "../protyle/wysiwyg/transaction";
import {openMenu} from "./commonMenuItem";
import {fetchPost, fetchSyncPost} from "../util/fetch";
import {Constants} from "../constants";
import {copyPlainText, readClipboard, updateHotkeyTip, writeText, writeTextChecked} from "../protyle/util/compatibility";
import {onGet} from "../protyle/util/onGet";
import {getAllModels} from "../layout/getAll";
import {paste, pasteAsPlainText, pasteEscaped} from "../protyle/util/paste";
import {openFileById, updateBacklinkGraph} from "../editor/util";
import {openGlobalSearch} from "../search/util";
import {openNewWindowById} from "../window/openNewWindow";
import {openBacklink, openGraph} from "../layout/dock/util";
import {isMobile} from "../util/functions";
import * as dayjs from "dayjs";
import {blockRender} from "../protyle/render/blockRender";
import {renameAsset} from "../editor/rename";
import {electronUndo} from "../protyle/undo";
import {copyPNGByLink, exportAsset, writeAssetToClipboard} from "./util";
import {removeInlineType} from "../protyle/toolbar/util";
import {alignImgCenter, alignImgLeft, setMediaPlaying} from "../protyle/wysiwyg/commonHotkey";
import {checkReferenceFold, dismissTagList, genTagList, renameTag} from "../util/noRelyPCFunction";
import {hideElements} from "../protyle/ui/hideElements";
import {emitOpenMenu} from "../plugin/EventBus";
import {renderAssetsPreview} from "../asset/renderAssets";
import {upDownHint} from "../util/upDownHint";
import {hintRenderAssets} from "../protyle/hint/extend";
import {Menu} from "../plugin/Menu";
import {getFirstBlock} from "../protyle/wysiwyg/getBlock";
import {showMessage} from "../dialog/message";
import {img3115} from "../boot/compatibleVersion";
import {hideTooltip} from "../dialog/tooltip";
import {base64ToURL} from "../util/image";
import {Dialog} from "../dialog";
import {setFold} from "../protyle/util/blockFold";
import {isEncryptedBox, parseScribliUriInfo} from "../util/pathName";

export const assetMenu = (protyle: IProtyle, position: IPosition, callback?: (url: string, name: string) => void, exts?: string[]) => {
    if (protyle.disabled) return;
    const menu = new Menu(Constants.MENU_BACKGROUND_ASSET);
    if (menu.isOpen) {
        return;
    }
    const lang = window.scribli.languages;
    const range = callback ? undefined : protyle.toolbar.range.cloneRange();
    const root = protyle.block.rootID;
    const block = range && hasClosestBlock(range.startContainer);
    const original = block && block.textContent;
    const listID = `assets-${Lute.NewNodeID()}`;
    let start: () => void;
    menu.addItem({
        iconHTML: "",
        type: "readonly",
        label: `<div class="fn__flex" style="max-height: ${isMobile() ? "80" : "50"}vh">
<div class="fn__flex-column" style="width:min(300px, calc(100vw - 60px))">
    <div class="fn__flex" style="margin: 0 8px 4px 8px">
        <input class="b3-text-field fn__flex-1" role="combobox" aria-label="${lang.assets}" aria-controls="${listID}" aria-expanded="false"/>
        <span class="fn__space"></span>
        <span role="button" tabindex="0" aria-label="${lang.previous}" data-type="previous" class="block__icon block__icon--show"><svg><use xlink:href="#iconLeft"></use></svg></span>
        <span class="fn__space"></span>
        <span role="button" tabindex="0" aria-label="${lang.next}" data-type="next" class="block__icon block__icon--show"><svg><use xlink:href="#iconRight"></use></svg></span>
    </div>
    <div role="status" style="white-space:normal"></div>
    <span role="button" tabindex="0" data-type="retry" class="b3-button b3-button--text fn__none">${lang.retry}</span>
    <div id="${listID}" role="listbox" class="b3-list fn__flex-1 b3-list--background" style="position: relative;overflow:auto"></div>
</div>
<div id="preview" style="width:min(360px, calc(100vw - 380px));display:${isMobile() || window.innerWidth < 620 ? "none" : "flex"};padding:8px;overflow:auto;justify-content:center;align-items:center;word-break:break-all;"></div>
</div>`,
        bind(element) {
            element.style.maxWidth = "none";
            element.setAttribute("role", "group");
            element.setAttribute("aria-label", lang.assets);
            element.tabIndex = -1;
            const listElement = element.querySelector(".b3-list");
            const previewElement = element.querySelector("#preview");
            const inputElement = element.querySelector("input");
            const status = element.querySelector('[role="status"]');
            const retry = element.querySelector<HTMLElement>('[data-type="retry"]');
            let selected: HTMLElement;
            let request = 0;
            const select = (row?: HTMLElement) => {
                selected?.classList.remove("b3-list-item--focus");
                selected?.setAttribute("aria-selected", "false");
                selected = row;
                inputElement.setAttribute("aria-expanded", String(!!row));
                previewElement.replaceChildren();
                if (!row) return inputElement.removeAttribute("aria-activedescendant");
                row.classList.add("b3-list-item--focus");
                row.setAttribute("aria-selected", "true");
                inputElement.setAttribute("aria-activedescendant", row.id);
                row.scrollIntoView({block: "nearest"});
                if (previewElement.clientWidth) previewElement.innerHTML = renderAssetsPreview(row.dataset.value);
            };
            const choose = (row: HTMLElement) => {
                if (!row || !row.isConnected || !listElement.contains(row)) return;
                if (protyle.disabled || root !== protyle.block.rootID || (range &&
                    (!block || !block.isConnected || !block.contains(range.startContainer) || original !== block.textContent))) {
                    status.textContent = lang.widgetTargetChanged;
                    return;
                }
                if (callback) callback(row.dataset.value, row.textContent);
                else {
                    protyle.toolbar.range = range;
                    hintRenderAssets(row.dataset.value, protyle);
                }
                if (element.isConnected) window.scribli.menus.menu.remove();
            };
            const search = async () => {
                const token = ++request;
                select();
                listElement.replaceChildren();
                retry.classList.add("fn__none");
                status.textContent = lang.loading;
                try {
                    const result = await fetchSyncPost("/api/search/searchAsset", {k: inputElement.value, exts: exts || []}, undefined, true);
                    if (!element.isConnected || token !== request) return;
                    if (result.code || !Array.isArray(result.data)) throw new Error(result.msg);
                    result.data.forEach((item: {path: string, hName: string}, index: number) => {
                        const row = document.createElement("div");
                        row.className = "b3-list-item";
                        row.id = `${listID}-${index}`;
                        row.dataset.value = item.path;
                        row.setAttribute("role", "option");
                        row.setAttribute("aria-selected", "false");
                        row.innerHTML = `<div class="b3-list-item__text">${item.hName}</div>`;
                        row.onmousemove = () => { if (selected !== row) select(row); };
                        row.onclick = event => {
                            event.stopPropagation();
                            choose(row);
                        };
                        listElement.append(row);
                    });
                    status.textContent = result.data.length ? "" : lang.emptyContent;
                    select(listElement.firstElementChild as HTMLElement);
                } catch {
                    if (!element.isConnected || token !== request) return;
                    status.textContent = lang.assetSearchFailed;
                    retry.classList.remove("fn__none");
                } finally {
                    if (element.isConnected && token === request) window.scribli.menus.menu.resetPosition();
                }
            };
            const move = (forward: boolean) => {
                if (!selected) return;
                select((forward ? selected.nextElementSibling || listElement.firstElementChild :
                    selected.previousElementSibling || listElement.lastElementChild) as HTMLElement);
            };
            element.querySelectorAll<HTMLElement>('[role="button"]').forEach(button => {
                button.onclick = event => {
                    event.stopPropagation();
                    inputElement.focus();
                    if (button === retry) void search();
                    else move(button.dataset.type === "next");
                };
            });
            element.addEventListener("keydown", event => {
                if (event.isComposing) return;
                const target = event.target as HTMLElement;
                if (event.key === "Escape") {
                    window.scribli.menus.menu.remove();
                    if (range?.startContainer.isConnected) focusByRange(range);
                } else if (target.matches('[role="button"]') && ["Enter", " "].includes(event.key)) {
                    target.click();
                } else if (target === inputElement && event.key === "Enter") {
                    if (!retry.classList.contains("fn__none")) retry.click();
                    else choose(selected);
                } else if (target === inputElement && ["ArrowUp", "ArrowDown"].includes(event.key)) {
                    move(event.key === "ArrowDown");
                } else return;
                event.preventDefault();
                event.stopPropagation();
            });
            inputElement.addEventListener("input", (event: InputEvent) => {
                if (!event.isComposing) void search();
            });
            inputElement.addEventListener("compositionend", search);
            start = () => {
                inputElement.focus();
                void search();
            };
        }
    });
    menu.open(position);
    start();
};

export const fileAnnotationRefMenu = (protyle: IProtyle, refElement: HTMLElement) => {
    const nodeElement = hasClosestBlock(refElement);
    if (!nodeElement) {
        return;
    }
    hideElements(["util", "toolbar", "hint"], protyle);
    let oldHTML = nodeElement.outerHTML;
    window.scribli.menus.menu.remove();
    window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_INLINE_FILE_ANNOTATION_REF);
    let anchorElement: HTMLInputElement;
    window.scribli.menus.menu.append(new MenuItem({
        id: "idAndAnchor",
        iconHTML: "",
        type: "readonly",
        label: `<div>ID</div><textarea spellcheck="false" rows="1" style="margin:4px 0;width: ${isMobile() ? "100%" : "360px"}" class="b3-text-field" readonly>${refElement.getAttribute("data-id") || ""}</textarea><div class="fn__hr"></div><div>${window.scribli.languages.anchor}</div><textarea rows="1" style="margin:4px 0;width: ${isMobile() ? "100%" : "360px"}" class="b3-text-field"></textarea>`,
        bind(menuItemElement) {
            menuItemElement.style.maxWidth = "none";
            anchorElement = menuItemElement.querySelectorAll(".b3-text-field")[1] as HTMLInputElement;
            anchorElement.value = refElement.textContent;
            const inputEvent = () => {
                if (anchorElement.value) {
                    refElement.innerHTML = Lute.EscapeHTMLStr(anchorElement.value);
                } else {
                    refElement.innerHTML = "*";
                }
            };
            anchorElement.addEventListener("input", (event: KeyboardEvent) => {
                if (event.isComposing) {
                    return;
                }
                inputEvent();
                event.stopPropagation();
            });
            anchorElement.addEventListener("compositionend", (event: KeyboardEvent) => {
                if (event.isComposing) {
                    return;
                }
                inputEvent();
                event.stopPropagation();
            });
            anchorElement.addEventListener("keydown", (event: KeyboardEvent) => {
                if (event.isComposing) {
                    return;
                }
                if (event.key === "Enter" && !event.isComposing) {
                    window.scribli.menus.menu.remove();
                } else if (electronUndo(event)) {
                    return;
                }
            });
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({type: "separator"}).element);
    window.scribli.menus.menu.append(new MenuItem({
        id: "turnInto",
        label: window.scribli.languages.turnInto,
        icon: "iconTurnInto",
        submenu: [{
            id: "text",
            iconHTML: "",
            label: window.scribli.languages.text,
            click() {
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                removeInlineType(refElement, "file-annotation-ref", protyle.toolbar.range);
                updateTransaction(protyle, nodeElement, oldHTML);
                oldHTML = nodeElement.outerHTML;
            }
        }, {
            id: "text*",
            iconHTML: "",
            label: window.scribli.languages.text + " *",
            click() {
                refElement.insertAdjacentHTML("beforebegin", refElement.innerHTML + " ");
                refElement.textContent = "*";
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                updateTransaction(protyle, nodeElement, oldHTML);
                oldHTML = nodeElement.outerHTML;
            }
        }]
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        id: "remove",
        icon: "iconTrashcan",
        label: window.scribli.languages.remove,
        click() {
            refElement.insertAdjacentHTML("afterend", "<wbr>");
            refElement.remove();
            nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
            updateTransaction(protyle, nodeElement, oldHTML);
            focusByWbr(nodeElement, protyle.toolbar.range);
            oldHTML = nodeElement.outerHTML;
        }
    }).element);

    if (protyle?.app?.plugins) {
        emitOpenMenu({
            plugins: protyle.app.plugins,
            type: "open-menu-fileannotationref",
            detail: {
                protyle,
                element: refElement,
            },
            separatorPosition: "top",
        });
    }
    const rect = refElement.getBoundingClientRect();
    window.scribli.menus.menu.popup({
        x: rect.left,
        y: rect.top + 26,
        h: 26
    });
    const popoverElement = hasTopClosestByClassName(protyle.element, "block__popover", true);
    window.scribli.menus.menu.element.setAttribute("data-from", popoverElement ? popoverElement.dataset.level + "popover" : "app");
    anchorElement.select();
    window.scribli.menus.menu.removeCB = () => {
        if (nodeElement.outerHTML !== oldHTML) {
            nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
            updateTransaction(protyle, nodeElement, oldHTML);
        }

        const currentRange = getSelection().rangeCount === 0 ? undefined : getSelection().getRangeAt(0);
        if (currentRange && !protyle.element.contains(currentRange.startContainer)) {
            protyle.toolbar.range.selectNodeContents(refElement);
            protyle.toolbar.range.collapse(false);
            focusByRange(protyle.toolbar.range);
        }
    };
};

const referenceLookups = new WeakMap<HTMLElement, Map<string, symbol>>();

export const refMenu = (protyle: IProtyle, element: HTMLElement) => {
    let nodeElement = hasClosestBlock(element) as HTMLElement;
    if (!nodeElement) {
        return;
    }
    hideElements(["util", "toolbar", "hint"], protyle);
    const refBlockId = element.getAttribute("data-id");
    const id = nodeElement.getAttribute("data-node-id");
    let oldHTML = nodeElement.outerHTML;
    window.scribli.menus.menu.remove();
    window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_INLINE_REF);
    const editor = protyle.wysiwyg.element;
    const lookups = referenceLookups.get(editor) || new Map<string, symbol>();
    referenceLookups.set(editor, lookups);
    const lookupKey = `${id}:${refBlockId}`;
    lookups.delete(lookupKey);
    const original = element.dataset.type;
    const originalText = element.textContent;
    const originalType = element.dataset.subtype;
    const currentRef = () => !protyle.disabled && element.isConnected && element.dataset.type === original &&
        element.dataset.id === refBlockId && element.textContent === originalText && element.dataset.subtype === originalType;
    const matches = (block: Element) => Array.from(block.querySelectorAll<HTMLElement>('[data-type~="block-ref"]'))
        .filter(ref => ref.dataset.id === refBlockId);
    const unique = matches(nodeElement).length === 1;
    let anchor: HTMLInputElement;
    let cancelled = false;
    const applyAnchor = (text: string, subtype: string) => {
        if (protyle.disabled || !editor.isConnected) return;
        const block = editor.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
        if (!block) return;
        // Typing elsewhere in this paragraph can replace every inline span.
        const refs = matches(block);
        const target = refs.includes(element) ? element : unique && refs.length === 1 ? refs[0] : null;
        if (!target || target.textContent !== originalText || target.dataset.subtype !== originalType) {
            showMessage(window.scribli.languages.referenceLabelChanged, 5000, "error");
            return;
        }
        const before = block.outerHTML;
        target.textContent = text;
        target.dataset.subtype = subtype;
        if (before === block.outerHTML) return;
        block.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
        updateTransaction(protyle, block, before);
    };
    const dynamicAnchor = async () => {
        const request = Symbol();
        lookups.set(lookupKey, request);
        try {
            const result = await fetchSyncPost("/api/block/getRefText", {id: refBlockId}, undefined, true);
            if (lookups.get(lookupKey) !== request) return;
            if (result.code || !result.data) throw new Error();
            applyAnchor(Lute.UnEscapeHTMLStr(result.data), "d");
        } catch {
            if (lookups.get(lookupKey) === request && editor.isConnected) {
                showMessage(window.scribli.languages.referenceLabelFailed, 5000, "error");
            }
        } finally {
            if (lookups.get(lookupKey) === request) lookups.delete(lookupKey);
        }
    };
    if (!protyle.disabled) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "anchor",
            iconHTML: "",
            type: "readonly",
            label: `<input ${Constants.ATTRIBUTE_MENU_KEYMAP}="true" style="margin: 4px 0" class="b3-text-field fn__block" placeholder="${window.scribli.languages.anchor}">`,
            bind(menuItemElement) {
                anchor = menuItemElement.querySelector("input");
                anchor.setAttribute("aria-label", window.scribli.languages.anchor);
                anchor.defaultValue = element.dataset.subtype === "d" ? "" : element.textContent;
                anchor.addEventListener("keydown", event => {
                    if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
                    event.stopPropagation();
                    event.preventDefault();
                    cancelled = event.key === "Escape";
                    window.scribli.menus.menu.remove();
                });
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            id: "separator_1",
            type: "separator"
        }).element);
    }
    window.scribli.menus.menu.append(new MenuItem({
        id: "openBy",
        label: window.scribli.languages.openBy,
        icon: "iconOpen",
        accelerator: window.scribli.config.keymap.editor.general.openBy.custom + "/" + window.scribli.languages.click,
        click() {
            checkReferenceFold(refBlockId, (zoomIn, action, isRoot) => {
                if (!isRoot) {
                    action.push(Constants.CB_GET_HL);
                }
                openFileById({
                    app: protyle.app,
                    id: refBlockId,
                    action,
                    zoomIn
                });
            });
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        id: "refTab",
        label: window.scribli.languages.refTab,
        icon: "iconEyeoff",
        accelerator: window.scribli.config.keymap.editor.general.refTab.custom + "/" + updateHotkeyTip("⌘" + window.scribli.languages.click),
        click() {
            checkReferenceFold(refBlockId, (zoomIn) => {
                openFileById({
                    app: protyle.app,
                    id: refBlockId,
                    action: zoomIn ? [Constants.CB_GET_HL, Constants.CB_GET_ALL] : [Constants.CB_GET_HL, Constants.CB_GET_CONTEXT, Constants.CB_GET_ROOTSCROLL],
                    keepCursor: true,
                    zoomIn
                });
            });
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        id: "insertRight",
        label: window.scribli.languages.insertRight,
        icon: "iconLayoutRight",
        accelerator: window.scribli.config.keymap.editor.general.insertRight.custom + "/" + updateHotkeyTip("⌥" + window.scribli.languages.click),
        click() {
            checkReferenceFold(refBlockId, (zoomIn, action, isRoot) => {
                if (!isRoot) {
                    action.push(Constants.CB_GET_HL);
                }
                openFileById({
                    app: protyle.app,
                    id: refBlockId,
                    position: "right",
                    action,
                    zoomIn
                });
            });
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        id: "insertBottom",
        label: window.scribli.languages.insertBottom,
        icon: "iconLayoutBottom",
        accelerator: window.scribli.config.keymap.editor.general.insertBottom.custom + (window.scribli.config.keymap.editor.general.insertBottom.custom ? "/" : "") + updateHotkeyTip("⇧" + window.scribli.languages.click),
        click() {
            checkReferenceFold(refBlockId, (zoomIn, action, isRoot) => {
                if (!isRoot) {
                    action.push(Constants.CB_GET_HL);
                }
                openFileById({
                    app: protyle.app,
                    id: refBlockId,
                    position: "bottom",
                    action,
                    zoomIn
                });
            });
        }
    }).element);
    /// #if !BROWSER
    window.scribli.menus.menu.append(new MenuItem({
        id: "openByNewWindow",
        label: window.scribli.languages.openByNewWindow,
        icon: "iconOpenWindow",
        click() {
            openNewWindowById(refBlockId);
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({id: "separator_2", type: "separator"}).element);
    window.scribli.menus.menu.append(new MenuItem({
        id: "backlinks",
        icon: "iconLink",
        label: window.scribli.languages.backlinks,
        accelerator: window.scribli.config.keymap.editor.general.backlinks.custom,
        click: () => {
            openBacklink({
                app: protyle.app,
                blockId: refBlockId,
            });
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        id: "graphView",
        icon: "iconGraph",
        label: window.scribli.languages.graphView,
        accelerator: window.scribli.config.keymap.editor.general.graphView.custom,
        click: () => {
            openGraph({
                app: protyle.app,
                blockId: refBlockId,
            });
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({id: "separator_3", type: "separator"}).element);
    /// #endif
    if (!protyle.disabled) {
        let submenu: IMenu[] = [];
        if (element.getAttribute("data-subtype") === "s") {
            submenu.push({
                id: "turnToDynamic",
                iconHTML: "",
                label: window.scribli.languages.turnToDynamic,
                click() {
                    cancelled = true;
                    void dynamicAnchor();
                    focusByRange(protyle.toolbar.range);
                }
            });
        } else {
            submenu.push({
                id: "turnToStatic",
                iconHTML: "",
                label: window.scribli.languages.turnToStatic,
                click() {
                    element.setAttribute("data-subtype", "s");
                    nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                    updateTransaction(protyle, nodeElement, oldHTML);
                    focusByRange(protyle.toolbar.range);
                    oldHTML = nodeElement.outerHTML;
                }
            });
        }
        submenu = submenu.concat([{
            id: "text",
            iconHTML: "",
            label: window.scribli.languages.text,
            click() {
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                removeInlineType(element, "block-ref", protyle.toolbar.range);
                updateTransaction(protyle, nodeElement, oldHTML);
                oldHTML = nodeElement.outerHTML;
            }
        }, {
            id: "*",
            iconHTML: "",
            label: "*",
            click() {
                element.setAttribute("data-subtype", "s");
                element.textContent = "*";
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                updateTransaction(protyle, nodeElement, oldHTML);
                focusByRange(protyle.toolbar.range);
                oldHTML = nodeElement.outerHTML;
            }
        }, {
            id: "text*",
            iconHTML: "",
            label: window.scribli.languages.text + " *",
            click() {
                element.insertAdjacentHTML("beforebegin", element.innerHTML + " ");
                element.setAttribute("data-subtype", "s");
                element.textContent = "*";
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                updateTransaction(protyle, nodeElement, oldHTML);
                focusByRange(protyle.toolbar.range);
                oldHTML = nodeElement.outerHTML;
            }
        }, {
            id: "link",
            label: window.scribli.languages.hyperlink,
            iconHTML: "",
            click() {
                if (!currentRef()) return;
                const before = nodeElement.outerHTML;
                element.dataset.type = element.dataset.type.split(" ").map(type => type === "block-ref" ? "a" : type).join(" ");
                element.dataset.href = `scribli://blocks/${refBlockId}`;
                delete element.dataset.id;
                delete element.dataset.subtype;
                element.insertAdjacentHTML("afterend", "<wbr>");
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                updateTransaction(protyle, nodeElement, before);
                focusByWbr(nodeElement, protyle.toolbar.range);
                oldHTML = nodeElement.outerHTML;
            }
        }]);
        if (element.parentElement.textContent.trim() === element.textContent.trim() && element.parentElement.tagName === "DIV") {
            submenu.push({
                id: "blockEmbed",
                iconHTML: "",
                label: window.scribli.languages.blockEmbed,
                click() {
                    nodeElement.insertAdjacentHTML("afterend", `<div data-content="select * from blocks where id='${refBlockId}'" data-node-id="${id}" data-type="NodeBlockQueryEmbed" class="render-node" updated="${dayjs().format("YYYYMMDDHHmmss")}">${nodeElement.querySelector(".protyle-attr").outerHTML}</div>`);
                    nodeElement = nodeElement.nextElementSibling as HTMLElement;
                    nodeElement.previousElementSibling.remove();
                    updateTransaction(protyle, nodeElement, oldHTML);
                    blockRender(protyle, protyle.wysiwyg.element);
                    oldHTML = nodeElement.outerHTML;
                }
            });
        }
        submenu.push({
            id: "defBlock",
            iconHTML: "",
            label: window.scribli.languages.defBlock,
            click() {
                fetchPost("/api/block/swapBlockRef", {
                    refID: id,
                    defID: refBlockId,
                    includeChildren: false
                });
            }
        });
        submenu.push({
            id: "defBlockChildren",
            iconHTML: "",
            label: window.scribli.languages.defBlockChildren,
            click() {
                fetchPost("/api/block/swapBlockRef", {
                    refID: id,
                    defID: refBlockId,
                    includeChildren: true
                });
            }
        });
        window.scribli.menus.menu.append(new MenuItem({
            id: "turnInto",
            label: window.scribli.languages.turnInto,
            icon: "iconTurnInto",
            submenu
        }).element);
    }
    window.scribli.menus.menu.append(new MenuItem({
        id: "copy",
        label: window.scribli.languages.copy,
        icon: "iconCopy",
        click() {
            writeText(protyle.lute.BlockDOM2StdMd(element.outerHTML).trim());
        }
    }).element);
    if (!protyle.disabled) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "cut",
            label: window.scribli.languages.cut,
            icon: "iconCut",
            click() {
                writeText(protyle.lute.BlockDOM2StdMd(element.outerHTML));

                element.insertAdjacentHTML("afterend", "<wbr>");
                element.remove();
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                updateTransaction(protyle, nodeElement, oldHTML);
                focusByWbr(nodeElement, protyle.toolbar.range);
                oldHTML = nodeElement.outerHTML;
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            id: "remove",
            label: window.scribli.languages.remove,
            icon: "iconTrashcan",
            click() {
                element.insertAdjacentHTML("afterend", "<wbr>");
                element.remove();
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                updateTransaction(protyle, nodeElement, oldHTML);
                focusByWbr(nodeElement, protyle.toolbar.range);
                oldHTML = nodeElement.outerHTML;
            }
        }).element);
    }
    if (protyle?.app?.plugins) {
        emitOpenMenu({
            plugins: protyle.app.plugins,
            type: "open-menu-blockref",
            detail: {
                protyle,
                element: element,
            },
            separatorPosition: "top",
        });
    }

    const rect = element.getBoundingClientRect();
    window.scribli.menus.menu.popup({
        x: rect.left,
        y: rect.top + 26,
        h: 26
    });
    const popoverElement = hasTopClosestByClassName(protyle.element, "block__popover", true);
    window.scribli.menus.menu.data = element;
    window.scribli.menus.menu.element.setAttribute("data-from", popoverElement ? popoverElement.dataset.level + "popover" : "app");
    if (!protyle.disabled) {
        anchor.select();
        window.scribli.menus.menu.removeCB = () => {
            if (!currentRef()) return;
            if (!cancelled && anchor.value !== anchor.defaultValue) {
                const text = anchor.value.trim();
                if (text) applyAnchor(text, "s");
                else if (element.dataset.subtype !== "d") void dynamicAnchor();
            }
            const currentRange = getSelection().rangeCount === 0 ? undefined : getSelection().getRangeAt(0);
            if (document.activeElement === anchor || (currentRange && !protyle.element.contains(currentRange.startContainer))) {
                protyle.toolbar.range.selectNodeContents(element);
                protyle.toolbar.range.collapse(false);
                focusByRange(protyle.toolbar.range);
            }
        };
    }
};

export const contentMenu = (protyle: IProtyle, nodeElement: Element) => {
    const range = getEditorRange(nodeElement);
    window.scribli.menus.menu.remove();
    window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_INLINE_CONTEXT);
    const oldHTML = nodeElement.outerHTML;
    const captionElement = hasClosestByTag(range.startContainer, "CAPTION");
    if (range.toString() !== "" || (range.cloneContents().childNodes[0] as HTMLElement)?.classList?.contains("emoji")) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "copy",
            icon: "iconCopy",
            accelerator: "⌘C",
            label: window.scribli.languages.copy,
            click() {
                focusByRange(getEditorRange(nodeElement));
                document.execCommand("copy");
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            id: "copyPlainText",
            label: window.scribli.languages.copyPlainText,
            accelerator: window.scribli.config.keymap.editor.general.copyPlainText.custom,
            click() {
                focusByRange(getEditorRange(nodeElement));
                copyPlainText(getSelection().getRangeAt(0).toString());
            }
        }).element);
        if (protyle.disabled || captionElement) {
            return;
        }
        window.scribli.menus.menu.append(new MenuItem({
            id: "cut",
            icon: "iconCut",
            accelerator: "⌘X",
            label: window.scribli.languages.cut,
            click() {
                focusByRange(getEditorRange(nodeElement));
                document.execCommand("cut");
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            id: "delete",
            icon: "iconTrashcan",
            accelerator: "⌫",
            label: window.scribli.languages.delete,
            click() {
                const currentRange = getEditorRange(nodeElement);
                currentRange.insertNode(document.createElement("wbr"));
                currentRange.extractContents();
                focusByWbr(nodeElement, currentRange);
                focusByRange(currentRange);
                updateTransaction(protyle, nodeElement, oldHTML);
            }
        }).element);
    } else {
        // 
        const inlineElement = hasClosestByTag(range.startContainer, "SPAN");
        if (inlineElement) {
            const inlineTypes = protyle.toolbar.getCurrentType(range);
            if (inlineTypes.includes("code") || inlineTypes.includes("kbd")) {
                window.scribli.menus.menu.append(new MenuItem({
                    id: "copy",
                    label: window.scribli.languages.copy,
                    icon: "iconCopy",
                    click() {
                        writeText(protyle.lute.BlockDOM2StdMd(inlineElement.outerHTML));
                    }
                }).element);
                window.scribli.menus.menu.append(new MenuItem({
                    id: "copyPlainText",
                    label: window.scribli.languages.copyPlainText,
                    click() {
                        copyPlainText(inlineElement.textContent);
                    }
                }).element);
                if (!protyle.disabled) {
                    window.scribli.menus.menu.append(new MenuItem({
                        id: "cut",
                        icon: "iconCut",
                        label: window.scribli.languages.cut,
                        click() {
                            writeText(protyle.lute.BlockDOM2StdMd(inlineElement.outerHTML));

                            inlineElement.insertAdjacentHTML("afterend", "<wbr>");
                            inlineElement.remove();
                            nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                            updateTransaction(protyle, nodeElement, oldHTML);
                            focusByWbr(nodeElement, protyle.toolbar.range);
                        }
                    }).element);
                    window.scribli.menus.menu.append(new MenuItem({
                        id: "remove",
                        icon: "iconTrashcan",
                        label: window.scribli.languages.remove,
                        click() {
                            inlineElement.insertAdjacentHTML("afterend", "<wbr>");
                            inlineElement.remove();
                            nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                            updateTransaction(protyle, nodeElement, oldHTML);
                            focusByWbr(nodeElement, protyle.toolbar.range);
                        }
                    }).element);
                }
                window.scribli.menus.menu.append(new MenuItem({
                    type: "separator",
                }).element);
            }
        }
    }
    if (!protyle.disabled && !captionElement) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "paste",
            label: window.scribli.languages.paste,
            icon: "iconPaste",
            accelerator: "⌘V",
            async click() {
                focusByRange(getEditorRange(nodeElement));
                if (document.queryCommandSupported("paste")) {
                    document.execCommand("paste");
                } else {
                    try {
                        const text = await readClipboard();
                        paste(protyle, Object.assign(text, {target: nodeElement as HTMLElement}));
                    } catch (e) {
                        console.log(e);
                    }
                }
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            id: "pasteAsPlainText",
            label: window.scribli.languages.pasteAsPlainText,
            accelerator: "⇧⌘V",
            click() {
                focusByRange(getEditorRange(nodeElement));
                pasteAsPlainText(protyle);
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            id: "pasteEscaped",
            label: window.scribli.languages.pasteEscaped,
            click() {
                focusByRange(getEditorRange(nodeElement));
                pasteEscaped(protyle, nodeElement);
            }
        }).element);
    }
    if (!captionElement) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "selectAll",
            label: window.scribli.languages.selectAll,
            icon: "iconSelectAll",
            accelerator: "⌘A",
            click() {
                selectAll(protyle, nodeElement, range);
            }
        }).element);
    }
    if (nodeElement.classList.contains("table") && !protyle.disabled) {
        const cellElement = hasClosestByTag(range.startContainer, "TD") || hasClosestByTag(range.startContainer, "TH");
        if (cellElement) {
            const tableMenus = tableMenu(protyle, nodeElement, cellElement as HTMLTableCellElement, range);
            if (tableMenus.insertMenus.length > 0) {
                window.scribli.menus.menu.append(new MenuItem({
                    id: "separator_1",
                    type: "separator",
                }).element);
                tableMenus.insertMenus.forEach((menuItem) => {
                    window.scribli.menus.menu.append(new MenuItem(menuItem).element);
                });
            }
            if (tableMenus.removeMenus.length > 0) {
                window.scribli.menus.menu.append(new MenuItem({
                    id: "separator_2",
                    type: "separator",
                }).element);
                tableMenus.removeMenus.forEach((menuItem) => {
                    window.scribli.menus.menu.append(new MenuItem(menuItem).element);
                });
            }
            window.scribli.menus.menu.append(new MenuItem({
                id: "separator_3",
                type: "separator",
            }).element);
            window.scribli.menus.menu.append(new MenuItem({
                id: "more",
                type: "submenu",
                icon: "iconMore",
                label: window.scribli.languages.more,
                submenu: tableMenus.otherMenus.concat(tableMenus.other2Menus)
            }).element);
        }
    }
    if (protyle?.app?.plugins) {
        emitOpenMenu({
            plugins: protyle.app.plugins,
            type: "open-menu-content",
            detail: {
                protyle,
                range,
                element: nodeElement,
            },
            separatorPosition: "top",
        });
    }
};

export const enterBack = (protyle: IProtyle, id: string) => {
    if (!protyle.block.showAll) {
        const ids = protyle.path.split("/");
        if (ids.length > 2) {
            openFileById({
                app: protyle.app,
                id: ids[ids.length - 2],
                action: [Constants.CB_GET_FOCUS, Constants.CB_GET_SCROLL]
            });
        }
    } else {
        zoomOut({protyle, id: protyle.block.parent2ID, focusId: id});
    }
};

const zoomRequests = new WeakMap<IProtyle, symbol>();
export const cancelPendingZoom = (protyle: IProtyle) => zoomRequests.delete(protyle);

export const zoomOut = (options: {
    protyle: IProtyle,
    id: string,
    focusId?: string,
    isPushBack?: boolean,
    callback?: () => void,
    reload?: boolean
}) => {
    if (options.protyle.options.backlinkData) {
        return;
    }
    if (typeof options.isPushBack === "undefined") {
        options.isPushBack = true;
    }
    if (typeof options.reload === "undefined") {
        options.reload = false;
    }
    const blockPanelElement = hasClosestByClassName(options.protyle.element, "block__popover", true);
    if (blockPanelElement) {
        const pingElement = blockPanelElement.querySelector('[data-type="pin"]');
        if (pingElement && blockPanelElement.getAttribute("data-pin") !== "true") {
            pingElement.setAttribute("aria-label", window.scribli.languages.unpin);
            pingElement.querySelector("use").setAttribute("xlink:href", "#iconUnpin");
            blockPanelElement.setAttribute("data-pin", "true");
        }
    }
    const request = Symbol();
    const root = options.protyle.block.rootID;
    zoomRequests.set(options.protyle, request);
    const current = () => zoomRequests.get(options.protyle) === request &&
        options.protyle.element.isConnected && options.protyle.block.rootID === root;
    const breadcrumbHLElement = options.protyle.breadcrumb?.element.querySelector(".protyle-breadcrumb__item--active");
    if (!options.reload && breadcrumbHLElement && breadcrumbHLElement.getAttribute("data-node-id") === options.id) {
        if (options.id === options.protyle.block.rootID) {
            return;
        }
        const focusElement = options.protyle.wysiwyg.element.querySelector(`[data-node-id="${options.focusId || options.id}"]`);
        if (focusElement) {
            focusBlock(focusElement);
            focusElement.scrollIntoView();
            return;
        }
    }
    const getDocParam: IObject = {
        id: options.id,
        size: options.id === options.protyle.block.rootID ? window.scribli.config.editor.dynamicLoadBlocks : Constants.SIZE_GET_MAX,
    };
    if (isEncryptedBox(options.protyle.notebookId)) {
        getDocParam.notebook = options.protyle.notebookId;
    }
    fetchPost("/api/filetree/getDoc", getDocParam, async (getResponse) => {
        if (!current()) return;
        const action: TProtyleAction[] = [Constants.CB_GET_HTML];
        if (!options.isPushBack) {
            action.push(Constants.CB_GET_UNUNDO);
        }
        if (options.id !== options.protyle.block.rootID) {
            action.push(Constants.CB_GET_ALL);
        }
        if (options.focusId) {
            action.push(Constants.CB_GET_FOCUS);
        }
        onGet({
            data: getResponse,
            protyle: options.protyle,
            action,
            scrollAttr: options.focusId ? {
                rootId: options.id,
                focusId: options.focusId
            } : undefined,
            scrollPosition: options.focusId ? "start" : undefined,
            afterCB: options.callback,
        });
        // 
        if (options.focusId) {
            let focusElement = options.protyle.wysiwyg.element.querySelector(`[data-node-id="${options.focusId}"]`);
            if (!focusElement) {
                const unfoldResponse = await fetchSyncPost("/api/block/getUnfoldedParentID", {id: options.focusId});
                if (!current() || !unfoldResponse.data) return;
                options.focusId = unfoldResponse.data.parentID;
                focusElement = options.protyle.wysiwyg.element.querySelector(`[data-node-id="${unfoldResponse.data.parentID}"]`);
            }
            if (focusElement) {
                let showElement = focusElement;
                while (showElement.getBoundingClientRect().height === 0) {
                    showElement = showElement.parentElement;
                }
                if (showElement.classList.contains("protyle-wysiwyg")) {
                    showElement = focusElement.previousElementSibling || focusElement.nextElementSibling;
                } else {
                    showElement = getFirstBlock(showElement);
                }
                focusBlock(showElement);
            } else if (!options.focusId) {
                const getDocParam: IObject = {
                    id: options.protyle.block.rootID,
                    size: window.scribli.config.editor.dynamicLoadBlocks,
                };
                if (isEncryptedBox(options.protyle.notebookId)) {
                    getDocParam.notebook = options.protyle.notebookId;
                }
                fetchPost("/api/filetree/getDoc", getDocParam, getFocusResponse => {
                    if (!current()) return;
                    onGet({
                        data: getFocusResponse,
                        protyle: options.protyle,
                        action: options.isPushBack ? [Constants.CB_GET_FOCUS] : [Constants.CB_GET_FOCUS, Constants.CB_GET_UNUNDO],
                    });
                });
                return;
            } else if (options.id === options.protyle.block.rootID) {
                const getDocParam: IObject = {
                    id: options.focusId,
                    mode: 3,
                    size: window.scribli.config.editor.dynamicLoadBlocks,
                };
                if (isEncryptedBox(options.protyle.notebookId)) {
                    getDocParam.notebook = options.protyle.notebookId;
                }
                fetchPost("/api/filetree/getDoc", getDocParam, getFocusResponse => {
                    if (!current()) return;
                    onGet({
                        data: getFocusResponse,
                        protyle: options.protyle,
                        action: options.isPushBack ? [Constants.CB_GET_FOCUS] : [Constants.CB_GET_FOCUS, Constants.CB_GET_UNUNDO],
                        scrollAttr: {
                            rootId: options.id,
                            focusId: options.focusId
                        }
                    });
                });
                return;
            }
        } else if (options.id !== options.protyle.block.rootID) {
            options.protyle.wysiwyg.element.classList.add("protyle-wysiwyg--animate");
            setTimeout(() => {
                options.protyle.wysiwyg.element.classList.remove("protyle-wysiwyg--animate");
            }, 365);
        }
        if (options.protyle.model) {
            const allModels = getAllModels();
            allModels.outline.forEach(item => {
                if (item.blockId === options.protyle.block.rootID) {
                    item.setCurrent(options.protyle.wysiwyg.element.querySelector(`[data-node-id="${options.focusId || options.id}"]`));
                }
            });
            updateBacklinkGraph(allModels, options.protyle);
        }
    });
};

const bindMediaFields = (element: HTMLElement, fields: NodeListOf<HTMLTextAreaElement>, cancel: () => void) => {
    const buttons = element.querySelectorAll<HTMLElement>('[data-action="copy"]');
    fields.forEach((field, index) => {
        field.defaultValue = field.value;
        field.setAttribute("aria-keyshortcuts", "F6");
        const button = buttons[index];
        button.setAttribute("role", "button");
        button.setAttribute("aria-label", `${window.scribli.languages.copy} ${field.getAttribute("aria-label")}`);
        button.tabIndex = 0;
        button.onclick = async event => {
            event.stopPropagation();
            if (button.hasAttribute("aria-busy")) return;
            button.setAttribute("aria-busy", "true");
            const ok = await writeTextChecked(field.value);
            button.removeAttribute("aria-busy");
            if (ok) showMessage(window.scribli.languages.copied, 2000);
            else showMessage(window.scribli.languages.clipboardWriteFailed, 4000, "error");
        };
        const keydown = (event: KeyboardEvent) => {
            if (event.isComposing) return;
            const onButton = event.currentTarget === button;
            if (event.key === "Escape" || event.key === "Enter" || (onButton && event.key === " ")) {
                event.preventDefault();
                event.stopPropagation();
                if (onButton && event.key !== "Escape") {
                    if (!event.repeat) button.click();
                    return;
                }
                if (event.key === "Escape") cancel();
                window.scribli.menus.menu.remove();
            } else if (event.key === "Tab" || event.key === "F6") {
                event.preventDefault();
                event.stopPropagation();
                if (onButton) field.focus();
                else if (event.key === "F6") button.focus();
                else fields[(index + (event.shiftKey ? fields.length - 1 : 1)) % fields.length].focus();
            } else if (!onButton) electronUndo(event);
        };
        button.onkeydown = field.onkeydown = keydown;
    });
};

const pendingImageCuts = new WeakSet<HTMLElement>();

const editImageOCR = (path: string, current: () => boolean) => {
    const lang = window.scribli.languages;
    const dialog = new Dialog({
        title: lang.ocrResult,
        width: "min(540px, 92vw)",
        content: `<div class="b3-dialog__content">
<textarea aria-label="${lang.ocrResult}" class="b3-text-field fn__block" rows="8" style="max-height:40vh" readonly></textarea>
<div role="alert" class="ft__error ft__breakword"></div></div>
<div class="b3-dialog__action"><button class="b3-button b3-button--cancel">${lang.cancel}</button>
<span class="fn__space"></span><button class="b3-button b3-button--text">${lang.save}</button></div>`,
    });
    dialog.element.dataset.key = "image-ocr";
    const field = dialog.element.querySelector("textarea");
    const error = dialog.element.querySelector('[role="alert"]');
    const [cancel, save] = Array.from(dialog.element.querySelectorAll<HTMLButtonElement>(".b3-dialog__action button"));
    let original: string;
    let busy = false;
    const read = async (): Promise<string> => {
        const response = await fetchSyncPost("/api/asset/getImageOCRText", {path}, undefined, true);
        if (response.code || typeof response.data?.text !== "string") throw new Error(response.msg || lang.ocrReadFailed);
        return response.data.text;
    };
    const run = async () => {
        if (busy) return;
        const loading = original === undefined;
        busy = save.disabled = field.readOnly = true;
        cancel.disabled = !loading;
        dialog.setCloseDisabled(!loading);
        save.textContent = lang.loading;
        error.textContent = "";
        try {
            const stored = await read();
            if (!dialog.element.isConnected || dialog.element.inert) return;
            if (loading) {
                original = field.value = stored;
            } else {
                if (!current()) throw new Error(lang.ocrSourceChanged);
                if (stored !== field.value) {
                    if (stored !== original) throw new Error(lang.ocrTextChanged);
                    const response = await fetchSyncPost("/api/asset/setImageOCRText", {path, text: field.value}, undefined, true);
                    if (response.code) throw new Error(response.msg || lang.ocrSaveFailed);
                    if (await read() !== field.value) throw new Error(lang.ocrSaveFailed);
                }
                dialog.setCloseDisabled(false);
                dialog.destroy();
                return;
            }
        } catch (e) {
            error.textContent = e.message || (loading ? lang.ocrReadFailed : lang.ocrSaveFailed);
        } finally {
            if (dialog.element.isConnected && !dialog.element.inert) {
                busy = cancel.disabled = false;
                dialog.setCloseDisabled(false);
                field.readOnly = original === undefined;
                save.textContent = error.textContent ? lang.retry : lang.save;
                save.disabled = original === field.value;
                (field.readOnly ? save : field).focus();
            }
        }
    };
    field.oninput = () => { save.disabled = busy || original === field.value; };
    field.onkeydown = event => {
        if (event.ctrlKey && event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            save.click();
        }
    };
    save.onclick = run;
    cancel.onclick = () => dialog.destroy();
    void run();
};

export const imgMenu = (protyle: IProtyle, range: Range, assetElement: HTMLElement, position: {
    clientX: number,
    clientY: number
}) => {
    window.scribli.menus.menu.remove();
    window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_INLINE_IMG);
    const nodeElement = hasClosestBlock(assetElement);
    if (!nodeElement) {
        return;
    }
    hideElements(["util", "toolbar", "hint"], protyle);
    const id = nodeElement.getAttribute("data-node-id");
    const imgElement = assetElement.querySelector("img");
    const titleElement = assetElement.querySelector(".protyle-action__title span") as HTMLElement;
    const html = nodeElement.outerHTML;
    const src = imgElement.dataset.src || imgElement.getAttribute("src") || "";
    const title = imgElement.getAttribute("title") || "";
    const alt = imgElement.getAttribute("alt") || "";
    const current = () => !protyle.disabled && assetElement.isConnected && nodeElement.contains(assetElement) &&
        assetElement.contains(imgElement) && (imgElement.dataset.src || imgElement.getAttribute("src") || "") === src &&
        (imgElement.getAttribute("title") || "") === title && (imgElement.getAttribute("alt") || "") === alt;
    let cancelled = false;
    if (!protyle.disabled) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "imageUrlAndTitleAndTooltipText",
            iconHTML: "",
            type: "readonly",
            label: `<div class="fn__flex">
    <span class="fn__flex-center">${window.scribli.languages.imageURL}</span>
    <span class="fn__space"></span>
    <span data-action="copy" class="block__icon block__icon--show b3-tooltips b3-tooltips__e fn__flex-center" aria-label="${window.scribli.languages.copy}">
        <svg><use xlink:href="#iconCopy"></use></svg>
    </span>   
</div><textarea spellcheck="false" style="margin:4px 0;width: ${isMobile() ? "100%" : "360px"}" rows="1" class="b3-text-field"></textarea><div class="fn__hr"></div><div class="fn__flex">
    <span class="fn__flex-center">${window.scribli.languages.title}</span>
    <span class="fn__space"></span>
    <span data-action="copy" class="block__icon block__icon--show b3-tooltips b3-tooltips__e fn__flex-center" aria-label="${window.scribli.languages.copy}">
        <svg><use xlink:href="#iconCopy"></use></svg>
    </span>   
</div><textarea style="margin:4px 0;width: ${isMobile() ? "100%" : "360px"}" rows="1" class="b3-text-field"></textarea><div class="fn__hr"></div><div class="fn__flex">
    <span class="fn__flex-center">${window.scribli.languages.tooltipText}</span>
    <span class="fn__space"></span>
    <span data-action="copy" class="block__icon block__icon--show b3-tooltips b3-tooltips__e fn__flex-center" aria-label="${window.scribli.languages.copy}">
        <svg><use xlink:href="#iconCopy"></use></svg>
    </span>   
</div><textarea style="margin:4px 0;width: ${isMobile() ? "100%" : "360px"}" rows="1" class="b3-text-field"></textarea>`,
            bind(element) {
                element.style.maxWidth = "none";
                const textElements = element.querySelectorAll("textarea");
                [window.scribli.languages.imageURL, window.scribli.languages.title, window.scribli.languages.tooltipText].forEach((label, index) => {
                    textElements[index].setAttribute("aria-label", label);
                    textElements[index].value = [src, title, alt][index];
                });
                bindMediaFields(element, textElements, () => { cancelled = true; });
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({id: "separator_1", type: "separator"}).element);
    }
    window.scribli.menus.menu.append(new MenuItem({
        id: "copy",
        label: window.scribli.languages.copy,
        accelerator: "⌘C",
        icon: "iconCopy",
        click() {
            let content = protyle.lute.BlockDOM2StdMd(assetElement.outerHTML);
            // The file name encoding is abnormal after copying the image and pasting it 
            content = content.replace(/%20/g, " ");
            writeText(content);
        }
    }).element);
    if (protyle.disabled) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "copyImageURL",
            label: window.scribli.languages.copy + " " + window.scribli.languages.imageURL,
            icon: "iconLink",
            click() {
                writeText(imgElement.getAttribute("src"));
            }
        }).element);
    }
    if (!protyle.disabled) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "cut",
            icon: "iconCut",
            accelerator: "⌘X",
            label: window.scribli.languages.cut,
            async click() {
                cancelled = true;
                if (!current() || pendingImageCuts.has(assetElement)) return;
                const content = protyle.lute.BlockDOM2StdMd(assetElement.outerHTML).replace(/%20/g, " ");
                pendingImageCuts.add(assetElement);
                const ok = await writeTextChecked(content);
                pendingImageCuts.delete(assetElement);
                if (!ok || !current() || html !== nodeElement.outerHTML) {
                    showMessage(ok ? window.scribli.languages.imageCutChanged : window.scribli.languages.clipboardWriteFailed, 4000, "error");
                    return;
                }
                assetElement.outerHTML = "<wbr>";
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                updateTransaction(protyle, nodeElement, html);
                focusByWbr(protyle.wysiwyg.element, range);
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            id: "delete",
            icon: "iconTrashcan",
            accelerator: "⌫",
            label: window.scribli.languages.delete,
            click: function () {
                if (!current()) return;
                assetElement.outerHTML = "<wbr>";
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                updateTransaction(protyle, nodeElement, html);
                focusByWbr(protyle.wysiwyg.element, range);
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({id: "separator_2", type: "separator"}).element);
        const imagePath = imgElement.getAttribute("data-src");
        if (imagePath?.startsWith("assets/")) {
            window.scribli.menus.menu.append(new MenuItem({
                id: "rename",
                label: window.scribli.languages.rename,
                icon: "iconEdit",
                click() {
                    renameAsset(imagePath);
                }
            }).element);
        }
        window.scribli.menus.menu.append(new MenuItem({
            id: "ocr",
            label: "OCR",
            submenu: [{
                id: "ocrResult",
                iconHTML: "",
                label: window.scribli.languages.ocrResult,
                click() {
                    cancelled = true;
                    if (current()) editImageOCR(src, current);
                }
            }, {
                type: "separator"
            }, {
                id: "reOCR",
                iconHTML: "",
                label: window.scribli.languages.reOCR,
                click() {
                    fetchPost("/api/asset/ocr", {
                        path: imgElement.getAttribute("src"),
                        force: true
                    });
                }
            }],
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            id: "alignCenter",
            icon: "iconAlignCenter",
            label: window.scribli.languages.alignCenter,
            accelerator: window.scribli.config.keymap.editor.general.alignCenter.custom,
            click() {
                alignImgCenter(protyle, nodeElement, [assetElement], id, html);
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            id: "alignLeft",
            icon: "iconAlignLeft",
            label: window.scribli.languages.alignLeft,
            accelerator: window.scribli.config.keymap.editor.general.alignLeft.custom,
            click() {
                alignImgLeft(protyle, nodeElement, [assetElement], id, html);
            }
        }).element);
        const bindPercent = (field: HTMLInputElement, width: boolean) => {
            const label = width ? window.scribli.languages.width : window.scribli.languages.height;
            field.setAttribute("aria-label", label + " (%)");
            field.setAttribute("aria-keyshortcuts", "Enter Escape");
            let keyboard = false;
            let changed = false;
            const finish = (apply: boolean) => {
                if (apply && changed && current()) {
                    const before = nodeElement.outerHTML;
                    img3115(assetElement);
                    imgElement.parentElement.style.width = width ? `calc(${field.value}% - 8px)` : "";
                    imgElement.style.height = width ? "" : field.value + "vh";
                    if (before !== nodeElement.outerHTML) {
                        nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                        updateTransaction(protyle, nodeElement, before);
                    }
                }
                changed = false;
                cancelled = !apply;
                window.scribli.menus.menu.remove();
                if (nodeElement.isConnected) focusBlock(nodeElement);
            };
            field.onpointerdown = () => { keyboard = false; };
            field.onkeydown = event => {
                event.stopPropagation();
                keyboard = true;
                if (event.key === "Escape" || event.key === "Enter") {
                    event.preventDefault();
                    finish(event.key === "Enter");
                }
            };
            field.oninput = () => {
                changed = true;
                field.setAttribute("aria-valuetext", `${field.value}%`);
                field.parentElement.setAttribute("aria-label", `${field.value}%`);
            };
            field.onchange = () => {
                if (!keyboard) finish(true);
            };
        };
        const bindDimension = (field: HTMLInputElement, width: boolean) => {
            field.min = "1";
            field.setAttribute("aria-label", field.placeholder);
            const initial = field.value;
            let done = false;
            const apply = () => {
                if (done || !current() || !field.checkValidity() || initial === field.value) return;
                done = true;
                const before = nodeElement.outerHTML;
                const value = field.value ? `${field.valueAsNumber}px` : "";
                img3115(assetElement);
                imgElement.parentElement.style.width = width ? value : "";
                imgElement.style.height = width ? "" : value;
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                updateTransaction(protyle, nodeElement, before);
            };
            field.onblur = apply;
            field.onkeydown = event => {
                if (event.isComposing || !["Escape", "Enter"].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                if (event.key === "Escape") done = cancelled = true;
                else {
                    if (!field.reportValidity()) return;
                    apply();
                }
                window.scribli.menus.menu.remove();
                focusBlock(nodeElement);
            };
        };
        window.scribli.menus.menu.append(new MenuItem({
            id: "width",
            label: window.scribli.languages.width,
            submenu: [{
                id: "widthInput",
                iconHTML: "",
                type: "readonly",
                label: `<div class="fn__flex"><input class="b3-text-field fn__flex-1" style="margin: 4px 8px 4px 0" value="${imgElement.parentElement.style.width.endsWith("px") ? parseInt(imgElement.parentElement.style.width) : ""}" type="number" placeholder="${window.scribli.languages.width}"><span class="fn__flex-center">px</span></div>`,
                bind(element) {
                    bindDimension(element.querySelector("input"), true);
                }
            },
                genImageWidthMenu("25%", imgElement, protyle, id, nodeElement, html),
                genImageWidthMenu("33%", imgElement, protyle, id, nodeElement, html),
                genImageWidthMenu("50%", imgElement, protyle, id, nodeElement, html),
                genImageWidthMenu("67%", imgElement, protyle, id, nodeElement, html),
                genImageWidthMenu("75%", imgElement, protyle, id, nodeElement, html),
                genImageWidthMenu("100%", imgElement, protyle, id, nodeElement, html), {
                    id: "separator_1",
                    type: "separator",
                }, {
                    id: "widthDrag",
                    iconHTML: "",
                    type: "readonly",
                    label: `<div style="margin: 4px 0;" aria-label="${imgElement.parentElement.style.width ? imgElement.parentElement.style.width.replace("vw", "%").replace("calc(", "").replace(" - 8px)", "") : window.scribli.languages.default}" class="b3-tooltips b3-tooltips__n"><input style="box-sizing: border-box" value="${(imgElement.parentElement.style.width.indexOf("%") > -1 || imgElement.parentElement.style.width.endsWith("vw")) ? parseInt(imgElement.parentElement.style.width.replace("calc(", "")) : 0}" class="b3-slider fn__block" max="100" min="1" step="1" type="range"></div>`,
                    bind(element) {
                        bindPercent(element.querySelector("input"), true);
                    }
                }, {
                    id: "separator_2",
                    type: "separator",
                },
                genImageWidthMenu(window.scribli.languages.default, imgElement, protyle, id, nodeElement, html),
            ]
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            id: "height",
            label: window.scribli.languages.height,
            submenu: [{
                id: "heightInput",
                iconHTML: "",
                type: "readonly",
                label: `<div class="fn__flex"><input class="b3-text-field fn__flex-1" value="${imgElement.style.height.endsWith("px") ? parseInt(imgElement.style.height) : ""}" type="number" style="margin: 4px 8px 4px 0" placeholder="${window.scribli.languages.height}"><span class="fn__flex-center">px</span></div>`,
                bind(element) {
                    bindDimension(element.querySelector("input"), false);
                }
            },
                genImageHeightMenu("25%", imgElement, protyle, id, nodeElement, html),
                genImageHeightMenu("33%", imgElement, protyle, id, nodeElement, html),
                genImageHeightMenu("50%", imgElement, protyle, id, nodeElement, html),
                genImageHeightMenu("67%", imgElement, protyle, id, nodeElement, html),
                genImageHeightMenu("75%", imgElement, protyle, id, nodeElement, html),
                genImageHeightMenu("100%", imgElement, protyle, id, nodeElement, html), {
                    id: "separator_1",
                    type: "separator",
                }, {
                    id: "heightDrag",
                    iconHTML: "",
                    type: "readonly",
                    label: `<div style="margin: 4px 0;" aria-label="${imgElement.style.height ? imgElement.style.height.replace("vh", "%") : window.scribli.languages.default}" class="b3-tooltips b3-tooltips__n"><input style="box-sizing: border-box" value="${imgElement.style.height.endsWith("vh") ? parseInt(imgElement.style.height) : 0}" class="b3-slider fn__block" max="100" min="1" step="1" type="range"></div>`,
                    bind(element) {
                        bindPercent(element.querySelector("input"), false);
                    }
                }, {
                    id: "separator_2",
                    type: "separator",
                },
                genImageHeightMenu(window.scribli.languages.default, imgElement, protyle, id, nodeElement, html),
            ]
        }).element);
    }
    const imgSrc = imgElement.getAttribute("src");
    if (imgSrc) {
        window.scribli.menus.menu.append(new MenuItem({id: "separator_3", type: "separator"}).element);
        openMenu(protyle.app, imgSrc, false, false);
    }
    const dataSrc = imgElement.getAttribute("data-src");
    if (dataSrc && dataSrc.startsWith("assets/")) {
        window.scribli.menus.menu.append(new MenuItem(exportAsset(dataSrc)).element);
        window.scribli.menus.menu.append(new MenuItem(writeAssetToClipboard(dataSrc)).element);
    }
    window.scribli.menus.menu.append(new MenuItem({
        id: "copyAsPNG",
        label: window.scribli.languages.copyAsPNG,
        accelerator: window.scribli.config.keymap.editor.general.copyBlockRef.custom,
        icon: "iconImage",
        click() {
            copyPNGByLink(imgElement.getAttribute("src"));
        }
    }).element);
    if (protyle?.app?.plugins) {
        emitOpenMenu({
            plugins: protyle.app.plugins,
            type: "open-menu-image",
            detail: {
                protyle,
                element: assetElement,
            },
            separatorPosition: "top",
        });
    }
    window.scribli.menus.menu.popup({x: position.clientX, y: position.clientY});
    const popoverElement = hasTopClosestByClassName(protyle.element, "block__popover", true);
    window.scribli.menus.menu.element.setAttribute("data-from", popoverElement ? popoverElement.dataset.level + "popover" : "app");
    if (!protyle.disabled) {
        const textElements = window.scribli.menus.menu.element.querySelectorAll("textarea");
        if (textElements[0].value) {
            textElements[1].select();
        } else {
            textElements[0].select();
        }
        window.scribli.menus.menu.removeCB = async () => {
            if (cancelled || !current()) return;
            const values = Array.from(textElements).slice(0, 3).map(field => field.value.replace(/[\n\r\u2028\u2029]/g, ""));
            let newSrc = values[0].trim();
            if (!newSrc || (newSrc === src && title === values[1] && alt === values[2])) return;
            if (src !== newSrc && newSrc.startsWith("data:image/")) {
                try {
                    [newSrc] = await base64ToURL([newSrc]);
                    if (!newSrc) throw new Error();
                } catch {
                    showMessage(window.scribli.languages.mdImageError, 4000, "error");
                    return;
                }
                if (!current()) return;
            }
            const before = nodeElement.outerHTML;
            if (src !== newSrc) {
                imgElement.setAttribute("src", newSrc);
                imgElement.dataset.src = newSrc;
                const net = assetElement.querySelector(".img__net");
                if (newSrc.startsWith("assets/")) net?.remove();
                else if (!net && window.scribli.config.editor.displayNetImgMark) {
                    assetElement.querySelector(".protyle-action__drag")?.insertAdjacentHTML("afterend", '<span class="img__net"><svg><use xlink:href="#iconGlobe"></use></svg></span>');
                }
            }
            if (title !== values[1]) {
                imgElement.title = values[1];
                titleElement.textContent = values[1];
                mathRender(titleElement);
            }
            imgElement.alt = values[2];
            nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
            updateTransaction(protyle, nodeElement, before);
        };
    }
};

export const linkMenu = (protyle: IProtyle, linkElement: HTMLElement, focusText = false,
                         pending?: {html: string; links: HTMLElement[]}) => {
    window.scribli.menus.menu.remove();
    window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_INLINE_A);
    const nodeElement = hasClosestBlock(linkElement);
    if (!nodeElement) {
        return;
    }
    hideTooltip();
    hideElements(["util", "toolbar", "hint"], protyle);
    let html = pending?.html || nodeElement.outerHTML;
    const linkAddress = linkElement.getAttribute("data-href");
    const originalType = linkElement.dataset.type;
    const originalTitle = linkElement.dataset.title;
    const originalText = linkElement.textContent;
    const currentLink = () => linkElement.isConnected && linkElement.dataset.type === originalType &&
        linkElement.getAttribute("data-href") === linkAddress && linkElement.dataset.title === originalTitle &&
        linkElement.textContent === originalText;
    let cancelled = false;
    let inputElements: NodeListOf<HTMLTextAreaElement>;
    if (!protyle.disabled) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "linkAndAnchorAndTitle",
            iconHTML: "",
            type: "readonly",
            label: `<div class="fn__flex">
    <span class="fn__flex-center">${window.scribli.languages.link}</span>
    <span class="fn__space"></span>
    <span data-action="copy" class="block__icon block__icon--show b3-tooltips b3-tooltips__e fn__flex-center" aria-label="${window.scribli.languages.copy}">
        <svg><use xlink:href="#iconCopy"></use></svg>
    </span>   
</div><textarea spellcheck="false" rows="1" 
style="margin:4px 0;width: ${isMobile() ? "100%" : "360px"}" class="b3-text-field"></textarea><div class="fn__hr"></div><div class="fn__flex">
    <span class="fn__flex-center">${window.scribli.languages.anchor}</span>
    <span class="fn__space"></span>
    <span data-action="copy" class="block__icon block__icon--show b3-tooltips b3-tooltips__e fn__flex-center" aria-label="${window.scribli.languages.copy}">
        <svg><use xlink:href="#iconCopy"></use></svg>
    </span>   
</div><textarea style="width: ${isMobile() ? "100%" : "360px"};margin: 4px 0;" rows="1" class="b3-text-field"></textarea><div class="fn__hr"></div><div class="fn__flex">
    <span class="fn__flex-center">${window.scribli.languages.title}</span>
    <span class="fn__space"></span>
    <span data-action="copy" class="block__icon block__icon--show b3-tooltips b3-tooltips__e fn__flex-center" aria-label="${window.scribli.languages.copy}">
        <svg><use xlink:href="#iconCopy"></use></svg>
    </span>   
</div><textarea style="width: ${isMobile() ? "100%" : "360px"};margin: 4px 0;" rows="1" class="b3-text-field"></textarea>`,
            bind(element) {
                element.style.maxWidth = "none";
                inputElements = element.querySelectorAll("textarea");
                [window.scribli.languages.link, window.scribli.languages.anchor, window.scribli.languages.title]
                    .forEach((label, index) => inputElements[index].setAttribute("aria-label", label));
                inputElements[0].value = Lute.UnEscapeHTMLStr(linkAddress) || "";
                let anchor = linkElement.textContent.replace(Constants.ZWSP, "");
                if (!anchor && linkAddress) {
                    anchor = linkAddress.replace(/^https?:\/\//, "");
                    try { anchor = decodeURIComponent(anchor); } catch { /* Keep incomplete percent escapes as typed. */ }
                    if (anchor.length > Constants.SIZE_LINK_TEXT_MAX) {
                        anchor = anchor.substring(0, Constants.SIZE_LINK_TEXT_MAX) + "...";
                    }
                }
                inputElements[1].value = anchor;
                inputElements[2].value = Lute.UnEscapeHTMLStr(linkElement.getAttribute("data-title") || "");
                bindMediaFields(element, inputElements, () => { cancelled = true; });
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({id: "separator_1", type: "separator"}).element);
    }
    window.scribli.menus.menu.append(new MenuItem({
        id: "copy",
        label: window.scribli.languages.copy,
        icon: "iconCopy",
        click() {
            const range = document.createRange();
            range.selectNode(linkElement);
            focusByRange(range);
            document.execCommand("copy");
        }
    }).element);
    if (protyle.disabled) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "copyAHref",
            label: window.scribli.languages.copyAHref,
            icon: "iconLink",
            click() {
                writeText(linkAddress);
            }
        }).element);
    }
    if (!protyle.disabled) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "cut",
            icon: "iconCut",
            label: window.scribli.languages.cut,
            click() {
                const range = document.createRange();
                range.selectNode(linkElement);
                focusByRange(range);
                document.execCommand("cut");
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            id: "remove",
            icon: "iconTrashcan",
            label: window.scribli.languages.remove,
            click() {
                linkElement.insertAdjacentHTML("afterend", "<wbr>");
                linkElement.remove();
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                updateTransaction(protyle, nodeElement, html);
                focusByWbr(nodeElement, protyle.toolbar.range);
                html = nodeElement.outerHTML;
            }
        }).element);
        if (linkAddress?.startsWith("assets/")) {
            window.scribli.menus.menu.append(new MenuItem({
                id: "rename",
                label: window.scribli.languages.rename,
                icon: "iconEdit",
                click() {
                    renameAsset(linkAddress);
                }
            }).element);
        }
        const protocolInfo = parseScribliUriInfo(linkAddress);
        if (protocolInfo) {
            window.scribli.menus.menu.append(new MenuItem({
                id: "turnIntoRef",
                label: `${window.scribli.languages.turnInto} <b>${window.scribli.languages.ref}</b>`,
                icon: "iconTurnInto",
                click() {
                    if (protyle.disabled || !currentLink()) return;
                    html = nodeElement.outerHTML;
                    linkElement.setAttribute("data-subtype", "s");
                    const types = linkElement.getAttribute("data-type").split(" ");
                    types.push("block-ref");
                    types.splice(types.indexOf("a"), 1);
                    linkElement.setAttribute("data-type", types.join(" "));
                    linkElement.setAttribute("data-id", protocolInfo.id);
                    inputElements[0].value = "";
                    inputElements[2].value = "";
                    linkElement.removeAttribute("data-href");
                    linkElement.removeAttribute("data-title");
                    nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                    updateTransaction(protyle, nodeElement, html);
                    protyle.toolbar.range.selectNode(linkElement);
                    protyle.toolbar.range.collapse(false);
                    focusByRange(protyle.toolbar.range);
                    html = nodeElement.outerHTML;
                }
            }).element);
        }
        window.scribli.menus.menu.append(new MenuItem({
            id: "turnIntoText",
            label: `${window.scribli.languages.turnInto} <b>${window.scribli.languages.text}</b>`,
            icon: "iconTurnInto",
            click() {
                inputElements[0].value = "";
                inputElements[2].value = "";
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                removeInlineType(linkElement, "a", protyle.toolbar.range);
                updateTransaction(protyle, nodeElement, html);
                html = nodeElement.outerHTML;
            }
        }).element);
    }

    if (linkAddress) {
        window.scribli.menus.menu.append(new MenuItem({id: "separator_2", type: "separator"}).element);
        openMenu(protyle.app, linkAddress, false, true);
        if (linkAddress?.startsWith("assets/")) {
            window.scribli.menus.menu.append(new MenuItem(exportAsset(linkAddress)).element);
            window.scribli.menus.menu.append(new MenuItem(writeAssetToClipboard(linkAddress)).element);
        }
    }

    if (!protyle.disabled && protyle?.app?.plugins) {
        emitOpenMenu({
            plugins: protyle.app.plugins,
            type: "open-menu-link",
            detail: {
                protyle,
                element: linkElement,
            },
            separatorPosition: "top",
        });
    }
    const rect = linkElement.getBoundingClientRect();
    window.scribli.menus.menu.popup({
        x: rect.left,
        y: rect.top + 26,
        h: 26
    });

    const popoverElement = hasTopClosestByClassName(protyle.element, "block__popover", true);
    window.scribli.menus.menu.element.setAttribute("data-from", popoverElement ? popoverElement.dataset.level + "popover" : "app");
    if (protyle.disabled) {
        return;
    }
    if (focusText || protyle.lute.GetLinkDest(linkAddress) || linkAddress?.startsWith("assets/")) {
        inputElements[1].select();
    } else {
        inputElements[0].select();
    }
    window.scribli.menus.menu.removeCB = () => {
        if (!currentLink()) return;
        const restore = window.scribli.menus.menu.element.contains(document.activeElement);
        if (pending && (cancelled || protyle.disabled || !inputElements[0].value.trim())) {
            for (const link of pending.links) {
                if (!nodeElement.contains(link)) continue;
                removeInlineType(link, "a", protyle.toolbar.range);
            }
            return;
        }
        if (protyle.disabled) return;
        if (cancelled || !Array.from(inputElements).some(field => field.value !== field.defaultValue)) {
            if (restore) {
                protyle.toolbar.range.selectNodeContents(linkElement);
                protyle.toolbar.range.collapse(false);
                focusByRange(protyle.toolbar.range);
            }
            return;
        }
        if (!pending) html = nodeElement.outerHTML;
        if (inputElements[1].value !== inputElements[1].defaultValue) {
            linkElement.textContent = inputElements[1].value.replace(/[\n\r\u2028\u2029]/g, "").trim() || "*";
        }
        if (inputElements[2].value) {
            linkElement.setAttribute("data-title", Lute.EscapeHTMLStr(inputElements[2].value.replace(/\n|\r\n|\r|\u2028|\u2029/g, "")));
        } else {
            linkElement.removeAttribute("data-title");
        }
        if (linkElement.getAttribute("data-type").split(" ").includes("a")) {
            linkElement.setAttribute("data-href", Lute.EscapeHTMLStr(inputElements[0].value.replace(/\n|\r\n|\r|\u2028|\u2029/g, "")));
            pending?.links.forEach(link => {
                if (link === linkElement || !nodeElement.contains(link)) return;
                link.dataset.href = linkElement.dataset.href;
                if (linkElement.dataset.title) link.dataset.title = linkElement.dataset.title;
            });
        } else {
            linkElement.removeAttribute("data-href");
        }
        if (!inputElements[1].value && (inputElements[0].value || inputElements[2].value)) {
            linkElement.textContent = "*";
        }
        const currentRange = getSelection().rangeCount === 0 ? undefined : getSelection().getRangeAt(0);
        if (restore || (currentRange && !protyle.element.contains(currentRange.startContainer))) {
            protyle.toolbar.range.selectNodeContents(linkElement);
            protyle.toolbar.range.collapse(false);
            focusByRange(protyle.toolbar.range);
        }
        if (!inputElements[1].value && !inputElements[0].value && !inputElements[2].value) {
            linkElement.remove();
        }
        if (html !== nodeElement.outerHTML) {
            nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
            updateTransaction(protyle, nodeElement, html);
        }
    };
};

export const tagMenu = (protyle: IProtyle, tagElement: HTMLElement) => {
    window.scribli.menus.menu.remove();
    const nodeElement = hasClosestBlock(tagElement);
    if (!nodeElement || protyle.disabled) {
        return;
    }
    hideElements(["util", "toolbar", "hint"], protyle);
    let inputElement: HTMLInputElement;
    let listElement: HTMLElement;
    let cancelled = false;
    const original = tagElement.textContent.replace(Constants.ZWSP, "");
    const editable = () => !protyle.disabled && tagElement.isConnected && nodeElement.contains(tagElement) &&
        tagElement.textContent.replace(Constants.ZWSP, "") === original;
    window.scribli.menus.menu.removeCB = () => {
        dismissTagList(listElement);
        if (!editable()) return;
        const value = inputElement.value.trim();
        const oldHTML = nodeElement.outerHTML;
        if (!cancelled && value && value !== original) {
            tagElement.textContent = Constants.ZWSP + value;
            nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
            updateTransaction(protyle, nodeElement, oldHTML);
        }
        if (document.activeElement === inputElement) {
            protyle.toolbar.range.selectNodeContents(tagElement);
            protyle.toolbar.range.collapse(false);
            focusByRange(protyle.toolbar.range);
        }
    };
    window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_INLINE_TAG);
    window.scribli.menus.menu.element.style.width = "min(280px, calc(100vw - 16px))";
    window.scribli.menus.menu.append(new MenuItem({
        id: "tag",
        iconHTML: "",
        type: "readonly",
        label: `<input ${Constants.ATTRIBUTE_MENU_KEYMAP}="true" class="b3-text-field fn__block" style="margin: 4px 0" placeholder="${window.scribli.languages.tag}">
<div role="alert" class="ft__error ft__breakword" style="white-space:normal"></div>
<div role="listbox" class="fn__none b3-list b3-list--background" style="max-height:25vh;overflow:auto"></div>`,
        bind(element) {
            listElement = element.querySelector(".b3-list") as HTMLElement;
            const alert = element.querySelector('[role="alert"]');
            listElement.id = `tag-options-${Lute.NewNodeID()}`;
            inputElement = element.querySelector("input");
            inputElement.value = original;
            inputElement.setAttribute("aria-label", window.scribli.languages.tag);
            inputElement.setAttribute("role", "combobox");
            inputElement.setAttribute("aria-autocomplete", "list");
            inputElement.setAttribute("aria-controls", listElement.id);
            inputElement.setAttribute("aria-expanded", "false");
            const sync = () => {
                const open = !listElement.classList.contains("fn__none");
                inputElement.setAttribute("aria-expanded", String(open));
                inputElement.removeAttribute("aria-activedescendant");
                if (!open) return;
                listElement.querySelectorAll<HTMLElement>(".b3-list-item").forEach((option, index) => {
                    option.id = `${listElement.id}-${index}`;
                    option.setAttribute("role", "option");
                    const selected = option.classList.contains("b3-list-item--focus");
                    option.setAttribute("aria-selected", String(selected));
                    if (selected) inputElement.setAttribute("aria-activedescendant", option.id);
                });
            };
            const search = () => {
                alert.textContent = "";
                genTagList(listElement, inputElement.value.trim(), failed => {
                    if (failed) alert.textContent = window.scribli.languages.tagLookupFailed;
                    sync();
                    if (inputElement.isConnected) {
                        const menu = window.scribli.menus.menu;
                        // Measure the expanded list, not the height left over from the previous search.
                        (menu.element.lastElementChild as HTMLElement).style.maxHeight = "";
                        menu.resetPosition();
                    }
                });
                sync();
            };
            const choose = (option?: HTMLElement) => {
                if (option) inputElement.value = (option.dataset.type === "new" ? option.querySelector("mark") : option).textContent.trim();
                dismissTagList(listElement);
                sync();
                inputElement.focus();
            };
            inputElement.addEventListener("compositionend", search);
            inputElement.addEventListener("input", (event: KeyboardEvent) => {
                if (!event.isComposing) search();
            });
            inputElement.addEventListener("keydown", (event) => {
                if (event.isComposing) return;
                if (!["Enter", "Escape", "ArrowUp", "ArrowDown"].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                if (!listElement.classList.contains("fn__none")) {
                    if (event.key === "Escape") choose();
                    else if (event.key === "Enter") {
                        const option = listElement.querySelector<HTMLElement>(".b3-list-item--focus");
                        if (option) choose(option);
                    } else {
                        upDownHint(listElement, event);
                        sync();
                    }
                    return;
                }
                if (event.key.startsWith("Arrow")) return search();
                if (event.key === "Enter" && !inputElement.value.trim()) {
                    alert.textContent = window.scribli.languages._kernel[114];
                    return;
                }
                cancelled = event.key === "Escape";
                window.scribli.menus.menu.remove();
            });
            listElement.addEventListener("click", (event) => {
                const target = event.target as HTMLElement;
                const listItemElement = hasClosestByClassName(target, "b3-list-item");
                if (!listItemElement) {
                    return;
                }
                event.stopPropagation();
                choose(listItemElement);
            });
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({id: "separator_1", type: "separator"}).element);

    window.scribli.menus.menu.append(new MenuItem({
        id: "search",
        label: window.scribli.languages.search,
        accelerator: window.scribli.languages.click,
        icon: "iconSearch",
        click() {
            cancelled = true;
            openGlobalSearch(protyle.app, `#${original}#`, false, {method: 0});
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        id: "rename",
        label: window.scribli.languages.rename,
        icon: "iconEdit",
        click() {
            cancelled = true;
            if (!editable()) return;
            window.scribli.menus.menu.remove();
            renameTag(original);
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({id: "separator_2", type: "separator"}).element);
    window.scribli.menus.menu.append(new MenuItem({
        id: "turnIntoText",
        label: `${window.scribli.languages.turnInto} <b>${window.scribli.languages.text}</b>`,
        icon: "iconTurnInto",
        click() {
            cancelled = true;
            if (!editable()) return;
            protyle.toolbar.range.setStart(tagElement.firstChild, 0);
            protyle.toolbar.range.setEnd(tagElement.lastChild, tagElement.lastChild.textContent.length);
            protyle.toolbar.setInlineMark(protyle, "tag", "range");
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        id: "copy",
        label: window.scribli.languages.copy,
        icon: "iconCopy",
        click() {
            const range = document.createRange();
            cancelled = true;
            range.selectNode(tagElement);
            focusByRange(range);
            document.execCommand("copy");
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        id: "cut",
        label: window.scribli.languages.cut,
        icon: "iconCut",
        click() {
            const range = document.createRange();
            cancelled = true;
            if (!editable()) return;
            range.selectNode(tagElement);
            focusByRange(range);
            document.execCommand("cut");
        }
    }).element);
    window.scribli.menus.menu.append(new MenuItem({
        id: "remove",
        icon: "iconTrashcan",
        label: window.scribli.languages.remove,
        click() {
            cancelled = true;
            if (!editable()) return;
            const oldHTML = nodeElement.outerHTML;
            tagElement.insertAdjacentHTML("afterend", "<wbr>");
            tagElement.remove();
            nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
            updateTransaction(protyle, nodeElement, oldHTML);
            focusByWbr(nodeElement, protyle.toolbar.range);
        }
    }).element);

    if (protyle?.app?.plugins) {
        emitOpenMenu({
            plugins: protyle.app.plugins,
            type: "open-menu-tag",
            detail: {
                protyle,
                element: tagElement,
            },
            separatorPosition: "top",
        });
    }

    const rect = tagElement.getBoundingClientRect();
    window.scribli.menus.menu.popup({
        x: rect.left,
        y: rect.top + 26,
        h: 26
    });
    const popoverElement = hasTopClosestByClassName(protyle.element, "block__popover", true);
    window.scribli.menus.menu.element.setAttribute("data-from", popoverElement ? popoverElement.dataset.level + "popover" : "app");
    inputElement.select();
};

export const inlineMathMenu = (protyle: IProtyle, element: Element) => {
    window.scribli.menus.menu.remove();
    window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_INLINE_MATH);
    const nodeElement = hasClosestBlock(element);
    if (!nodeElement) {
        return;
    }
    const html = nodeElement.outerHTML;
    window.scribli.menus.menu.append(new MenuItem({
        id: "copy",
        label: window.scribli.languages.copy,
        icon: "iconCopy",
        click() {
            const range = document.createRange();
            range.selectNode(element);
            focusByRange(range);
            document.execCommand("copy");
        }
    }).element);
    if (!protyle.disabled) {
        window.scribli.menus.menu.append(new MenuItem({
            id: "cut",
            icon: "iconCut",
            label: window.scribli.languages.cut,
            click() {
                const range = document.createRange();
                range.selectNode(element);
                focusByRange(range);
                document.execCommand("cut");
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            id: "remove",
            icon: "iconTrashcan",
            label: window.scribli.languages.remove,
            click() {
                element.insertAdjacentHTML("afterend", "<wbr>");
                element.remove();
                nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
                updateTransaction(protyle, nodeElement, html);
                focusByWbr(nodeElement, protyle.toolbar.range);
            }
        }).element);
    }
    const rect = element.getBoundingClientRect();
    window.scribli.menus.menu.popup({
        x: rect.left,
        y: rect.top + 26,
        h: 26
    });
};

const genImageWidthMenu = (label: string, imgElement: HTMLElement, protyle: IProtyle, id: string, nodeElement: HTMLElement, html: string) => {
    return {
        id: label === window.scribli.languages.default ? "default" : "width_" + label,
        iconHTML: "",
        label,
        click() {
            nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
            img3115(imgElement.parentElement.parentElement);
            imgElement.parentElement.style.width = label === window.scribli.languages.default ? "" : `calc(${label} - 8px)`;
            imgElement.style.height = "";
            updateTransaction(protyle, nodeElement, html);
            focusBlock(nodeElement);
        }
    };
};

const genImageHeightMenu = (label: string, imgElement: HTMLElement, protyle: IProtyle, id: string, nodeElement: HTMLElement, html: string) => {
    return {
        id: label === window.scribli.languages.default ? "default" : "height_" + label,
        iconHTML: "",
        label,
        click() {
            if (protyle.disabled || !nodeElement.contains(imgElement)) return;
            nodeElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
            imgElement.style.height = label === window.scribli.languages.default ? "" : parseInt(label) + "vh";
            img3115(imgElement.parentElement.parentElement);
            imgElement.parentElement.style.width = "";
            updateTransaction(protyle, nodeElement, html);
            focusBlock(nodeElement);
        }
    };
};

const mediaSource = (protyle: IProtyle, nodeElement: Element, media: Element): IMenu => {
    let source = media.getAttribute("src") || "";
    return {
        id: "asset",
        iconHTML: "",
        type: "readonly",
        label: `<textarea spellcheck="false" rows="1" class="b3-text-field fn__block" aria-label="${window.scribli.languages.link}" placeholder="${window.scribli.languages.link}" style="margin: 4px 0"></textarea>`,
        bind(element) {
            element.style.maxWidth = "none";
            const field = element.querySelector("textarea");
            field.value = source;
            const apply = () => {
                const value = field.value.replace(/[\n\r\u2028\u2029]/g, "").trim();
                if (protyle.disabled || !media.isConnected || !nodeElement.contains(media) ||
                    (media.getAttribute("src") || "") !== source || !value || value === source) {
                    field.value = source;
                    return;
                }
                const before = nodeElement.outerHTML;
                media.setAttribute("src", value);
                source = field.value = value;
                updateTransaction(protyle, nodeElement, before);
            };
            field.addEventListener("keydown", event => {
                if (event.isComposing || !["Escape", "Enter"].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                if (event.key === "Escape") field.value = source;
                else apply();
                window.scribli.menus.menu.remove();
                if (nodeElement.isConnected) focusBlock(nodeElement);
            });
            field.addEventListener("change", event => {
                event.stopPropagation();
                apply();
            });
        }
    };
};

export const iframeMenu = (protyle: IProtyle, nodeElement: Element) => {
    const iframeElement = nodeElement.querySelector("iframe");
    const subMenus: IMenu[] = [mediaSource(protyle, nodeElement, iframeElement)];
    const iframeSrc = iframeElement.getAttribute("src");
    if (iframeSrc) {
        subMenus.push({
            type: "separator"
        });
        return subMenus.concat(openMenu(protyle.app, iframeSrc, true, false) as IMenu[]);
    }
    return subMenus;
};

export const videoMenu = (protyle: IProtyle, nodeElement: Element, type: string) => {
    const videoElement = nodeElement.querySelector<HTMLMediaElement>(type === "NodeVideo" ? "video" : "audio");
    if (!videoElement) return [];
    const subMenus: IMenu[] = protyle.disabled ? [] : [mediaSource(protyle, nodeElement, videoElement)];
    const src = videoElement.getAttribute("src");
    if (src && !videoElement.error) {
        const play = videoElement.paused;
        subMenus.push({
            id: play ? "playMedia" : "pauseMedia",
            icon: play ? "iconPlay" : "iconPause",
            label: play ? window.scribli.languages.playMedia : window.scribli.languages.pauseMedia,
            click() {
                if (videoElement.getAttribute("src") !== src) return;
                setMediaPlaying(videoElement, play);
                videoElement.focus();
            }
        });
    }
    if (src) {
        subMenus.push({
            id: "copyMediaSource",
            icon: "iconCopy",
            label: window.scribli.languages.copy + " " + window.scribli.languages.link,
            async click() {
                const ok = await writeTextChecked(src);
                if (ok) showMessage(window.scribli.languages.copied, 2000);
                else showMessage(window.scribli.languages.clipboardWriteFailed, 4000, "error");
            }
        });
    }
    if (videoElement.error && src) {
        subMenus.push({
            id: "retryMedia",
            icon: "iconRefresh",
            label: window.scribli.languages.retry,
            click() {
                if (!videoElement.isConnected || videoElement.getAttribute("src") !== src) return;
                videoElement.load();
                videoElement.focus();
            }
        });
    }
    if (!protyle.disabled && src?.startsWith("assets/")) {
        subMenus.push({
            type: "separator"
        });
        subMenus.push({
            id: "rename",
            label: window.scribli.languages.rename,
            icon: "iconEdit",
            click() {
                if (!protyle.disabled && videoElement.isConnected) renameAsset(src);
            }
        });
    }
    if (src) {
        subMenus.push({
            id: "openBy",
            label: window.scribli.languages.openBy,
            icon: "iconOpen",
            submenu: openMenu(protyle.app, src, true, false) as IMenu[]
        });
    }
    if (src && src.startsWith("assets/")) {
        subMenus.push(exportAsset(src));
        subMenus.push(writeAssetToClipboard(src));
    }
    return subMenus;
};

export const tableMenu = (protyle: IProtyle, nodeElement: Element, cellElement: HTMLTableCellElement, range: Range) => {
    const otherMenus: IMenu[] = [];
    const colIndex = getColIndex(cellElement);
    if (cellElement.rowSpan > 1 || cellElement.colSpan > 1) {
        otherMenus.push({
            id: "cancelMerged",
            label: window.scribli.languages.cancelMerged,
            click: () => {
                if (protyle.disabled || window.scribli.config.readonly || !protyle.wysiwyg.element.contains(cellElement)) return;
                const oldHTML = nodeElement.outerHTML;
                let rowSpan = cellElement.rowSpan;
                let currentRowElement: Element = cellElement.parentElement;
                const orgColSpan = cellElement.colSpan;
                while (rowSpan > 0 && currentRowElement) {
                    let currentCellElement = currentRowElement.children[colIndex] as HTMLTableCellElement;
                    let colSpan = orgColSpan;
                    while (colSpan > 0 && currentCellElement) {
                        currentCellElement.classList.remove("fn__none");
                        currentCellElement.removeAttribute("colspan");
                        currentCellElement.removeAttribute("rowspan");
                        currentCellElement = currentCellElement.nextElementSibling as HTMLTableCellElement;
                        colSpan--;
                    }
                    currentRowElement = currentRowElement.nextElementSibling;
                    rowSpan--;
                }
                cellElement.removeAttribute("colspan");
                cellElement.removeAttribute("rowspan");
                if (cellElement.tagName === "TH") {
                    const table = cellElement.closest("table");
                    const head = table.tHead;
                    // Keep only rows still joined to the header by a vertical span.
                    let keep = 1;
                    for (let i = 0; i < keep && i < head.rows.length; i++) {
                        for (const cell of Array.from(head.rows[i].cells)) {
                            if (!cell.classList.contains("fn__none")) keep = Math.max(keep, i + cell.rowSpan);
                        }
                    }
                    while (head.rows.length > keep) {
                        const row = head.lastElementChild;
                        changeRowCells(row, "td");
                        (table.tBodies[0] || table.createTBody()).prepend(row);
                    }
                }
                focusByRange(range);
                updateTransaction(protyle, nodeElement, oldHTML);
            }
        });
    }
    const thMatchElement = nodeElement.querySelectorAll("col")[colIndex];
    if (thMatchElement && (thMatchElement.style.width || thMatchElement.style.minWidth !== "60px")) {
        otherMenus.push({
            id: "useDefaultWidth",
            label: window.scribli.languages.useDefaultWidth,
            click: () => {
                if (protyle.disabled || window.scribli.config.readonly || !protyle.wysiwyg.element.contains(thMatchElement)) return;
                const html = nodeElement.outerHTML;
                thMatchElement.style.width = "";
                thMatchElement.style.minWidth = "60px";
                updateTransaction(protyle, nodeElement, html);
            }
        });
    }
    const rowElement = cellElement.parentElement as HTMLTableRowElement;
    otherMenus.push({
        id: "tableRowHeight",
        label: window.scribli.languages.tableRowHeight,
        click: () => openTableRowHeightDialog(protyle, nodeElement, rowElement, range)
    });
    if (rowElement.style.height) {
        otherMenus.push({
            id: "useDefaultHeight",
            label: window.scribli.languages.useDefaultHeight,
            click: () => {
                setTableRowHeight(protyle, nodeElement, rowElement, 0, range);
            }
        });
    }
    const isPinHead = nodeElement.getAttribute("custom-pinthead") === "true";
    otherMenus.push({
        id: isPinHead ? "unpinTableHead" : "pinTableHead",
        icon: isPinHead ? "iconUnpin" : "iconPin",
        label: isPinHead ? window.scribli.languages.unpinTableHead : window.scribli.languages.pinTableHead,
        click: () => {
            if (protyle.disabled || window.scribli.config.readonly || !protyle.wysiwyg.element.contains(nodeElement)) return;
            const html = nodeElement.outerHTML;
            if (isPinHead) {
                nodeElement.removeAttribute("custom-pinthead");
            } else {
                nodeElement.setAttribute("custom-pinthead", "true");
            }
            updateTransaction(protyle, nodeElement, html);
        }
    });
    otherMenus.push({
        id: "tableCaption",
        icon: "iconHeadings",
        label: window.scribli.languages.title,
        click: () => {
            updateTableTitle(protyle, nodeElement);
        }
    });
    otherMenus.push({id: "separator_1", type: "separator"});
    otherMenus.push({
        id: "alignLeft",
        icon: "iconAlignLeft",
        accelerator: window.scribli.config.keymap.editor.general.alignLeft.custom,
        label: window.scribli.languages.alignLeft,
        click: () => {
            setTableAlign(protyle, [cellElement], nodeElement, "left", range);
        }
    });
    otherMenus.push({
        id: "alignCenter",
        icon: "iconAlignCenter",
        label: window.scribli.languages.alignCenter,
        accelerator: window.scribli.config.keymap.editor.general.alignCenter.custom,
        click: () => {
            setTableAlign(protyle, [cellElement], nodeElement, "center", range);
        }
    });
    otherMenus.push({
        id: "alignRight",
        icon: "iconAlignRight",
        label: window.scribli.languages.alignRight,
        accelerator: window.scribli.config.keymap.editor.general.alignRight.custom,
        click: () => {
            setTableAlign(protyle, [cellElement], nodeElement, "right", range);
        }
    });
    otherMenus.push({
        id: "useDefaultAlign",
        icon: "",
        label: window.scribli.languages.useDefaultAlign,
        click: () => {
            setTableAlign(protyle, [cellElement], nodeElement, "", range);
        }
    });
    const menus: IMenu[] = [];
    menus.push(...otherMenus);
    menus.push({
        type: "separator"
    });
    const tableElement = nodeElement.querySelector("table");
    const removableRow = rowElement.parentElement.tagName !== "THEAD" && independentTableRow(rowElement);
    let nextRowElement = cellElement.parentElement.nextElementSibling;
    if (!nextRowElement && cellElement.parentElement.parentElement.tagName === "THEAD") {
        nextRowElement = tableElement.querySelector("tbody")?.firstElementChild;
    }
    let colIsPure = true;
    Array.from(tableElement.rows).find(item => {
        const cellElement = item.cells[colIndex];
        if (!cellElement || cellElement.classList.contains("fn__none") || cellElement.colSpan > 1 || cellElement.rowSpan > 1) {
            colIsPure = false;
            return true;
        }
    });
    let nextColIsPure = true;
    Array.from(tableElement.rows).find(item => {
        const cellElement = item.cells[colIndex + 1];
        if (cellElement && (cellElement.classList.contains("fn__none") || cellElement.colSpan > 1 || cellElement.rowSpan > 1)) {
            nextColIsPure = false;
            return true;
        }
    });
    let previousColIsPure = true;
    Array.from(tableElement.rows).find(item => {
        const cellElement = item.cells[colIndex - 1];
        if (cellElement && (cellElement.classList.contains("fn__none") || cellElement.colSpan > 1 || cellElement.rowSpan > 1)) {
            previousColIsPure = false;
            return true;
        }
    });
    const insertMenus = [];
    const bindCount = (insert: (count: number) => void) => (element: HTMLElement) => {
        const input = element.querySelector("input");
        input.required = true;
        input.max = "1000";
        input.setAttribute("aria-label", element.querySelector(".fn__flex").textContent.trim());
        const apply = () => {
            if (!input.checkValidity()) {
                input.setAttribute("aria-invalid", "true");
                input.focus();
                input.reportValidity();
                return;
            }
            insert(input.valueAsNumber);
            window.scribli.menus.menu.remove();
        };
        input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
        element.addEventListener("click", event => {
            if (event.target !== input) apply();
        });
        input.addEventListener("keydown", event => {
            if (event.key !== "Enter" || event.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) apply();
        });
    };
    insertMenus.push({
        id: "insertRowAbove",
        icon: "iconBefore",
        label: `<div class="fn__flex" style="align-items: center;">${window.scribli.languages.insertRowBefore.replace("${x}", `<span class="fn__space"></span><input type="number" step="1" min="1" value="1" placeholder="${window.scribli.languages.enterKey}" class="b3-text-field b3-text-field--size"><span class="fn__space"></span>`)}
</div>`,
        accelerator: window.scribli.config.keymap.editor.table.insertRowAbove.custom,
        bind: bindCount(count => insertRowAbove(protyle, range, cellElement, nodeElement, count)),
    });
    if (!nextRowElement || startsTableRow(nextRowElement)) {
        insertMenus.push({
            id: "insertRowBelow",
            icon: "iconAfter",
            label: `<div class="fn__flex" style="align-items: center;">${window.scribli.languages.insertRowAfter.replace("${x}", `<span class="fn__space"></span><input type="number" step="1" min="1" value="1" placeholder="${window.scribli.languages.enterKey}" class="b3-text-field b3-text-field--size"><span class="fn__space"></span>`)}
</div>`,
            accelerator: window.scribli.config.keymap.editor.table.insertRowBelow.custom,
            bind: bindCount(count => insertRow(protyle, range, cellElement, nodeElement, count)),
        });
    }
    if (colIsPure || previousColIsPure) {
        insertMenus.push({
            id: "insertColumnLeft",
            icon: "iconInsertLeft",
            label: `<div class="fn__flex" style="align-items: center;">${window.scribli.languages.insertColumnLeft1.replace("${x}", `<span class="fn__space"></span><input type="number" step="1" min="1" value="1" placeholder="${window.scribli.languages.enterKey}" class="b3-text-field b3-text-field--size"><span class="fn__space"></span>`)}
</div>`,
            accelerator: window.scribli.config.keymap.editor.table.insertColumnLeft.custom,
            bind: bindCount(count => insertColumn(protyle, nodeElement, cellElement, "beforebegin", range, count)),
        });
    }
    if (colIsPure || nextColIsPure) {
        insertMenus.push({
            id: "insertColumnRight",
            icon: "iconInsertRight",
            label: `<div class="fn__flex" style="align-items: center;">${window.scribli.languages.insertColumnRight1.replace("${x}", `<span class="fn__space"></span><input type="number" step="1" min="1" value="1" placeholder="${window.scribli.languages.enterKey}" class="b3-text-field b3-text-field--size"><span class="fn__space"></span>`)}
</div>`,
            accelerator: window.scribli.config.keymap.editor.table.insertColumnRight.custom,
            bind: bindCount(count => insertColumn(protyle, nodeElement, cellElement, "afterend", range, count)),
        });
    }
    menus.push(...insertMenus);
    const other2Menus: IMenu[] = [];
    const up = canMoveTableRow(rowElement, -1);
    const down = canMoveTableRow(rowElement, 1);
    const left = colIsPure && previousColIsPure && cellElement.previousElementSibling;
    const right = colIsPure && nextColIsPure && cellElement.nextElementSibling;
    if (up || down || left || right) {
        other2Menus.push({
            id: "separator_2",
            type: "separator"
        });
    }

    if (up) {
        other2Menus.push({
            id: "moveToUp",
            icon: "iconUp",
            label: window.scribli.languages.moveToUp,
            accelerator: window.scribli.config.keymap.editor.table.moveToUp.custom,
            click: () => {
                moveRowToUp(protyle, range, cellElement, nodeElement);
            }
        });
    }
    if (down) {
        other2Menus.push({
            id: "moveToDown",
            icon: "iconDown",
            label: window.scribli.languages.moveToDown,
            accelerator: window.scribli.config.keymap.editor.table.moveToDown.custom,
            click: () => {
                moveRowToDown(protyle, range, cellElement, nodeElement);
            }
        });
    }
    if (left) {
        other2Menus.push({
            id: "moveToLeft",
            icon: "iconLeft",
            label: window.scribli.languages.moveToLeft,
            accelerator: window.scribli.config.keymap.editor.table.moveToLeft.custom,
            click: () => {
                moveColumnToLeft(protyle, range, cellElement, nodeElement);
            }
        });
    }
    if (right) {
        other2Menus.push({
            id: "moveToRight",
            icon: "iconRight",
            label: window.scribli.languages.moveToRight,
            accelerator: window.scribli.config.keymap.editor.table.moveToRight.custom,
            click: () => {
                moveColumnToRight(protyle, range, cellElement, nodeElement);
            }
        });
    }
    menus.push(...other2Menus);
    if (removableRow || colIsPure) {
        menus.push({
            type: "separator"
        });
    }
    const removeMenus = [];
    if (removableRow) {
        removeMenus.push({
            id: "deleteRow",
            icon: "iconDeleteRow",
            label: window.scribli.languages["delete-row"],
            accelerator: window.scribli.config.keymap.editor.table["delete-row"].custom,
            click: () => {
                deleteRow(protyle, range, cellElement, nodeElement);
            }
        });
    }
    if (colIsPure) {
        removeMenus.push({
            id: "deleteColumn",
            icon: "iconDeleteColumn",
            label: window.scribli.languages["delete-column"],
            accelerator: window.scribli.config.keymap.editor.table["delete-column"].custom,
            click: () => {
                deleteColumn(protyle, range, nodeElement, cellElement);
            }
        });
    }
    menus.push(...removeMenus);
    return {menus, removeMenus, insertMenus, otherMenus, other2Menus};
};

export const setFoldById = (data: {
    id: string,
    currentNodeID: string,
}, protyle: IProtyle) => {
    Array.from(protyle.wysiwyg.element.querySelectorAll(`[data-node-id="${data.id}"]`)).find((item: Element) => {
        if (!isInEmbedBlock(item)) {
            const operations = setFold(protyle, item, true, false, true, true);
            operations.doOperations[0].context = {
                focusId: data.currentNodeID,
            };
            transaction(protyle, operations.doOperations, operations.undoOperations);
            return true;
        }
    });
};
