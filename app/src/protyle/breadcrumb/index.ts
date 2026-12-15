import {getIconByType} from "../../editor/getIcon";
import {fetchPost, fetchSyncPost} from "../../util/fetch";
import {Constants} from "../../constants";
import {MenuItem} from "../../menus/Menu";
import {fullscreen, net2LocalAssets, updateDocumentWidth, updateReadonly} from "./action";
import {openFileAttr} from "../../menus/commonMenuItem";
import {setEditMode} from "../util/setEditMode";
import {RecordMedia} from "../util/RecordMedia";
import {hideMessage, showMessage} from "../../dialog/message";
import {uploadFiles} from "../upload";
import {hasClosestBlock, hasTopClosestByClassName} from "../util/hasClosest";
import {isMobile} from "../../util/functions";
import {cancelPendingZoom, zoomOut} from "../../menus/protyle";
import {getEditorRange} from "../util/selection";
import {openFileById} from "../../editor/util";
import {saveLayout} from "../../layout/util";
/// #if !BROWSER
import {ipcRenderer} from "electron";
/// #endif
import {onGet} from "../util/onGet";
import {reloadProtyle} from "../util/reload";
import {Menu} from "../../plugin/Menu";
import {getNoContainerElement} from "../wysiwyg/getBlock";
import {openTitleMenu} from "../header/openTitleMenu";
import {emitOpenMenu} from "../../plugin/EventBus";
import {isIPad, updateHotkeyTip} from "../util/compatibility";
import {isEncryptedBox} from "../../util/pathName";
import {resize} from "../util/resize";
import {listIndent, listOutdent} from "../wysiwyg/list";
import {improveBreadcrumbAppearance} from "../wysiwyg/renderBacklink";

export class Breadcrumb {
    public element: HTMLElement;
    private mediaRecorder: RecordMedia;
    private id: string;
    private pathVersion = 0;
    private messageId: string;

    constructor(protyle: IProtyle) {
        const element = document.createElement("div");
        element.className = "protyle-breadcrumb";
        let padHTML = "";
        /// #if BROWSER && !MOBILE
        if (isIPad()) {
            padHTML = `<button class="block__icon fn__flex-center ariaLabel" disabled aria-label="${window.scribli.languages.undo}" data-type="undo"><svg><use xlink:href="#iconUndo"></use></svg></button>
<button class="block__icon fn__flex-center ariaLabel" disabled aria-label="${window.scribli.languages.redo}" data-type="redo"><svg><use xlink:href="#iconRedo"></use></svg></button>
<button class="block__icon fn__flex-center ariaLabel" disabled aria-label="${window.scribli.languages.outdent}" data-type="outdent"><svg><use xlink:href="#iconOutdent"></use></svg></button>
<button class="block__icon fn__flex-center ariaLabel" disabled aria-label="${window.scribli.languages.indent}" data-type="indent"><svg><use xlink:href="#iconIndent"></use></svg></button>`;
        }
        /// #endif
        element.innerHTML = `${isMobile() ?
            `<button class="protyle-breadcrumb__icon" data-type="mobile-menu">${window.scribli.languages.breadcrumb}</button>` :
            '<div class="protyle-breadcrumb__bar"></div>'}
<span class="protyle-breadcrumb__space"></span>
<button class="protyle-breadcrumb__icon fn__none ariaLabel" aria-label="${window.scribli.languages.exitFocus} ${updateHotkeyTip(window.scribli.config.keymap.editor.general.exitFocus.custom)}" data-type="exit-focus"><svg aria-hidden="true"><use xlink:href="#iconZoomOut"></use></svg><span>${window.scribli.languages.exitFocus}</span></button>
${padHTML}
<button class="block__icon fn__flex-center ariaLabel${window.scribli.config.readonly ? " fn__none" : ""}" aria-label="${window.scribli.languages.lockEdit}" data-type="readonly" data-subtype="unlock"><svg><use xlink:href="#iconUnlock"></use></svg></button>
<button class="block__icon fn__flex-center ariaLabel" data-type="doc" aria-label="${window.scribli.languages.documentMenu}" aria-description="${window.scribli.languages.documentMenuHint}"><svg><use xlink:href="#iconFile"></use></svg></button>
<button class="block__icon fn__flex-center ariaLabel" data-type="more" aria-label="${window.scribli.languages.more}"><svg><use xlink:href="#iconMore"></use></svg></button>
<button class="block__icon fn__flex-center fn__none ariaLabel" data-type="context" aria-label="${window.scribli.languages.context}"><svg><use xlink:href="#iconAlignCenter"></use></svg></button>`;
        this.element = element.firstElementChild as HTMLElement;
        protyle.element.addEventListener("input", () => cancelPendingZoom(protyle), true);
        if (!isMobile()) {
            this.element.setAttribute("role", "navigation");
            this.element.setAttribute("aria-label", window.scribli.languages.breadcrumb);
            this.element.addEventListener("keydown", event => {
                const item = (event.target as HTMLElement).closest<HTMLElement>(".protyle-breadcrumb__item");
                if (!item || event.isComposing) return;
                const items = Array.from(this.element.querySelectorAll<HTMLElement>(".protyle-breadcrumb__item"));
                const index = items.indexOf(item);
                let next: HTMLElement;
                switch (event.key) {
                    case "Home": next = items[0]; break;
                    case "End": next = items[items.length - 1]; break;
                    case "ArrowLeft": next = items[index - 1]; break;
                    case "ArrowRight": next = items[index + 1]; break;
                    case "Enter":
                    case " ":
                        if (!event.repeat) item.click();
                        break;
                    default: return;
                }
                event.preventDefault();
                event.stopPropagation();
                if (next) {
                    item.tabIndex = -1;
                    next.tabIndex = 0;
                    next.focus({preventScroll: true});
                    next.scrollIntoView({block: "nearest", inline: "nearest"});
                }
            });
        }
        element.addEventListener("click", (event) => {
            let target = event.target as HTMLElement;
            while (target && !target.isEqualNode(element)) {
                const id = target.getAttribute("data-node-id");
                const type = target.getAttribute("data-type");
                if (id) {
                    if (protyle.options.render.breadcrumbDocName && window.scribli.ctrlIsPressed) {
                        openFileById({
                            app: protyle.app,
                            id,
                            action: id === protyle.block.rootID ? [Constants.CB_GET_FOCUS] : [Constants.CB_GET_FOCUS, Constants.CB_GET_ALL]
                        });
                    } else {
                        zoomOut({protyle, id});
                    }
                    event.preventDefault();
                    break;
                } else if (type === "mobile-menu") {
                    this.genMobileMenu(protyle);
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "doc") {
                    if (event.shiftKey) {
                        const docInfoParam: IObject = {
                            id: protyle.block.rootID
                        };
                        if (isEncryptedBox(protyle.notebookId)) {
                            docInfoParam.notebook = protyle.notebookId;
                        }
                        fetchPost("/api/block/getDocInfo", docInfoParam, (response) => {
                            openFileAttr(response.data.ial, "bookmark", protyle);
                        });
                    } else {
                        const targetRect = target.getBoundingClientRect();
                        openTitleMenu(protyle, {x: targetRect.right, y: targetRect.bottom, isLeft: true}, Constants.MENU_FROM_TITLE_BREADCRUMB);
                    }
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                } else if (type === "more") {
                    const targetRect = target.getBoundingClientRect();
                    this.showMenu(protyle, {
                        x: targetRect.right,
                        y: targetRect.bottom,
                        isLeft: true,
                    });
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                } else if (type === "readonly") {
                    updateReadonly(target, protyle);
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                } else if (type === "exit-focus") {
                    zoomOut({protyle, id: protyle.block.rootID, focusId: protyle.block.id});
                    event.stopPropagation();
                    event.preventDefault();
                    break;
                } else if (type === "context") {
                    event.stopPropagation();
                    event.preventDefault();
                    if (target.classList.contains("block__icon--active")) {
                        zoomOut({protyle, id: protyle.options.blockId});
                        target.classList.remove("block__icon--active");
                    } else {
                        const getDocParam: IObject = {
                            id: protyle.options.blockId,
                            mode: 3,
                            size: window.scribli.config.editor.dynamicLoadBlocks,
                        };
                        if (isEncryptedBox(protyle.notebookId)) {
                            getDocParam.notebook = protyle.notebookId;
                        }
                        fetchPost("/api/filetree/getDoc", getDocParam, getResponse => {
                            onGet({data: getResponse, protyle, action: [Constants.CB_GET_HL]});
                        });
                        target.classList.add("block__icon--active");
                    }
                    break;
                } else if (type === "undo") {
                    protyle.undo.undo(protyle);
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "redo") {
                    protyle.undo.redo(protyle);
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "outdent") {
                    if (protyle.toolbar.range) {
                        const blockElement = hasClosestBlock(protyle.toolbar.range.startContainer);
                        if (blockElement) {
                            listOutdent(protyle, [blockElement.parentElement], protyle.toolbar.range);
                        }
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "indent") {
                    if (protyle.toolbar.range) {
                        const blockElement = hasClosestBlock(protyle.toolbar.range.startContainer);
                        if (blockElement) {
                            listIndent(protyle, [blockElement.parentElement], protyle.toolbar.range);
                        }
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                }
                target = target.parentElement;
            }
        });
        element.addEventListener("mouseleave", () => {
            protyle.wysiwyg.element.querySelectorAll(".protyle-wysiwyg--hl").forEach(item => {
                item.classList.remove("protyle-wysiwyg--hl");
            });
        });
        this.element.addEventListener("mousewheel", (event: WheelEvent) => {
            this.element.scrollLeft = this.element.scrollLeft + event.deltaY;
        }, {passive: true});
    }

    private startRecord(protyle: IProtyle) {
        this.messageId = showMessage(`<div class="fn__flex fn__flex-wrap">
<span class="fn__flex-center">${window.scribli.languages.recording}</span><span class="fn__space"></span>
<button class="b3-button b3-button--white">${window.scribli.languages.endRecord}</button></div>`, -1);
        document.querySelector(`#message [data-id="${this.messageId}"] button`).addEventListener("click", () => {
            this.mediaRecorder.stopRecording();
            hideMessage(this.messageId);
            const file: File = new File([this.mediaRecorder.buildWavFileBlob()],
                `record${(new Date()).getTime()}.wav`, {type: "video/webm"});
            uploadFiles(protyle, [file]);
        });
        this.mediaRecorder.startRecordingNewWavFile();
    }

    private genMobileMenu(protyle: IProtyle) {
        if (protyle.toolbar.isMultiSelectMode()) {
            return;
        }
        const menu = new Menu(Constants.MENU_BREADCRUMB_MOBILE_PATH);
        let blockElement: Element;
        if (getSelection().rangeCount > 0) {
            const range = getSelection().getRangeAt(0);
            if (!protyle.wysiwyg.element.isEqualNode(range.startContainer) && !protyle.wysiwyg.element.contains(range.startContainer)) {
                blockElement = getNoContainerElement(protyle.wysiwyg.element.firstElementChild) || protyle.wysiwyg.element.firstElementChild;
            } else {
                blockElement = hasClosestBlock(range.startContainer) as Element;
            }
        }
        if (!blockElement) {
            blockElement = getNoContainerElement(protyle.wysiwyg.element.firstElementChild) || protyle.wysiwyg.element.firstElementChild;
        }
        if (!blockElement) {
            return;
        }
        const id = blockElement.getAttribute("data-node-id");
        const breadcrumbParam: Record<string, any> = {id, excludeTypes: []};
        if (isEncryptedBox(protyle.notebookId)) {
            breadcrumbParam.notebook = protyle.notebookId;
        }
        fetchPost("/api/block/getBlockBreadcrumb", breadcrumbParam, (response) => {
            response.data.forEach((item: IBreadcrumb) => {
                let isCurrent = false;
                if (!protyle.block.showAll && item.id === protyle.block.parentID) {
                    isCurrent = true;
                } else if (protyle.block.showAll && item.id === protyle.block.id) {
                    isCurrent = true;
                }
                menu.addItem({
                    current: isCurrent,
                    icon: getIconByType(item.type, item.subType),
                    label: item.name,
                    click() {
                        zoomOut({protyle, id: item.id});
                    }
                });
            });
            menu.fullscreen();
        });
    }

    public toggleExit(hide: boolean) {
        const exitFocusElement = this.element.parentElement.querySelector('[data-type="exit-focus"]');
        if (hide) {
            exitFocusElement.classList.add("fn__none");
        } else {
            exitFocusElement.classList.remove("fn__none");
        }
    }

    public showMenu(protyle: IProtyle, position: IPosition) {
        if (!window.scribli.menus.menu.element.classList.contains("fn__none") &&
            window.scribli.menus.menu.element.getAttribute("data-name") === Constants.MENU_BREADCRUMB_MORE) {
            window.scribli.menus.menu.remove();
            return;
        }
        const cursorNodeElement = hasClosestBlock(getEditorRange(protyle.element).startContainer);
        const id = cursorNodeElement && cursorNodeElement.getAttribute("data-node-id");
        const menu = window.scribli.menus.menu;
        const root = protyle.block.rootID;
        const build = () => {
            window.scribli.menus.menu.remove();
            window.scribli.menus.menu.element.setAttribute("data-name", Constants.MENU_BREADCRUMB_MORE);
            if (!protyle.contentElement.classList.contains("fn__none") && !protyle.disabled) {
                let uploadHTML = "";
                uploadHTML = '<input class="b3-form__upload" type="file" multiple="multiple"';
                if (protyle.options.upload.accept) {
                    uploadHTML += ` accept="${protyle.options.upload.accept}">`;
                } else {
                    uploadHTML += ">";
                }
                const uploadMenu = new MenuItem({
                    id: "insertAsset",
                    icon: "iconDownload",
                    label: `${window.scribli.languages.insertAsset}${uploadHTML}`,
                }).element;
                uploadMenu.querySelector("input").addEventListener("change", (event: InputEvent & {
                    target: HTMLInputElement
                }) => {
                    if (event.target.files.length === 0) {
                        return;
                    }
                    uploadFiles(protyle, event.target.files, event.target);
                    window.scribli.menus.menu.remove();
                });
                window.scribli.menus.menu.append(uploadMenu);
                window.scribli.menus.menu.append(new MenuItem({
                    id: this.mediaRecorder?.isRecording ? "endRecord" : "startRecord",
                    current: this.mediaRecorder && this.mediaRecorder.isRecording,
                    icon: "iconRecord",
                    label: this.mediaRecorder?.isRecording ? window.scribli.languages.endRecord : window.scribli.languages.startRecord,
                    click: async () => {
                        /// #if !BROWSER
                        if (window.scribli.config.system.os === "darwin") {
                            const status = await ipcRenderer.invoke(Constants.SCRIBLI_GET, {cmd: "getMicrophone"});
                            if (["denied", "restricted", "unknown"].includes(status)) {
                                showMessage(window.scribli.languages.microphoneDenied);
                                return;
                            } else if (status === "not-determined") {
                                const isAccess = await ipcRenderer.invoke(Constants.SCRIBLI_GET, {cmd: "askMicrophone"});
                                if (!isAccess) {
                                    showMessage(window.scribli.languages.microphoneNotAccess);
                                    return;
                                }
                            }
                        }
                        /// #endif

                        if (!this.mediaRecorder) {
                            navigator.mediaDevices.getUserMedia({audio: true}).then((mediaStream: MediaStream) => {
                                this.mediaRecorder = new RecordMedia(mediaStream);
                                this.mediaRecorder.recorder.onaudioprocess = (e: AudioProcessingEvent) => {
                                    // Do nothing if not recording:
                                    if (!this.mediaRecorder.isRecording) {
                                        return;
                                    }
                                    // Copy the data from the input buffers;
                                    const left = e.inputBuffer.getChannelData(0);
                                    const right = e.inputBuffer.getChannelData(1);
                                    this.mediaRecorder.cloneChannelData(left, right);
                                };
                                this.startRecord(protyle);
                            }).catch(() => {
                                showMessage(window.scribli.languages["record-tip"]);
                            });
                            return;
                        }

                        if (this.mediaRecorder.isRecording) {
                            this.mediaRecorder.stopRecording();
                            hideMessage(this.messageId);
                            const file: File = new File([this.mediaRecorder.buildWavFileBlob()],
                                `record${(new Date()).getTime()}.wav`, {type: "video/webm"});
                            uploadFiles(protyle, [file]);
                        } else {
                            hideMessage(this.messageId);
                            this.startRecord(protyle);
                        }
                    }
                }).element);
            }
            if (!protyle.disabled) {
                window.scribli.menus.menu.append(new MenuItem({
                    id: "netImg2LocalAsset",
                    label: window.scribli.languages.netImg2LocalAsset,
                    icon: "iconImgDown",
                    accelerator: window.scribli.config.keymap.editor.general.netImg2LocalAsset.custom,
                    click() {
                        net2LocalAssets(protyle, "Img");
                    }
                }).element);
                window.scribli.menus.menu.append(new MenuItem({
                    id: "netAssets2LocalAssets",
                    label: window.scribli.languages.netAssets2LocalAssets,
                    icon: "iconDownloadAssets",
                    accelerator: window.scribli.config.keymap.editor.general.netAssets2LocalAssets.custom,
                    click() {
                        net2LocalAssets(protyle, "Assets");
                    }
                }).element);
            }
            if (!protyle.scroll?.element.classList.contains("fn__none")) {
                window.scribli.menus.menu.append(new MenuItem({
                    id: "keepLazyLoad",
                    icon: "iconKeepContent",
                    current: protyle.scroll.keepLazyLoad,
                    label: window.scribli.languages.keepLazyLoad,
                    click: () => {
                        protyle.scroll.keepLazyLoad = !protyle.scroll.keepLazyLoad;
                    }
                }).element);
            }
            if (window.scribli.menus.menu.element.lastElementChild.childElementCount > 0) {
                window.scribli.menus.menu.append(new MenuItem({id: "separator_1", type: "separator"}).element);
            }
            window.scribli.menus.menu.append(new MenuItem({
                id: "refresh",
                icon: "iconRefresh",
                accelerator: window.scribli.config.keymap.editor.general.refresh.custom,
                label: window.scribli.languages.refresh,
                click: () => {
                    reloadProtyle(protyle, !isMobile());
                }
            }).element);
            window.scribli.menus.menu.append(new MenuItem({
                id: "fullscreen",
                icon: protyle.element.className.includes("fullscreen") ? "iconFullscreenExit" : "iconFullscreen",
                accelerator: window.scribli.config.keymap.editor.general.fullscreen.custom,
                label: protyle.element.classList.contains("fullscreen") ? window.scribli.languages.exitFullscreen : window.scribli.languages.fullscreen,
                click: () => {
                    fullscreen(protyle.element);
                    resize(protyle);
                }
            }).element);
            window.scribli.menus.menu.append(new MenuItem({
                id: "editMode",
                icon: "iconEdit",
                label: window.scribli.languages["edit-mode"],
                type: "submenu",
                submenu: [{
                    id: "wysiwyg",
                    current: !protyle.contentElement.classList.contains("fn__none"),
                    label: window.scribli.languages.wysiwyg,
                    accelerator: window.scribli.config.keymap.editor.general.wysiwyg.custom,
                    click: () => {
                        setEditMode(protyle, "wysiwyg");
                        reloadProtyle(protyle, true);
                        saveLayout();
                    }
                }, {
                    id: "preview",
                    current: !protyle.preview.element.classList.contains("fn__none"),
                    icon: "iconPreview",
                    label: window.scribli.languages.preview,
                    accelerator: window.scribli.config.keymap.editor.general.preview.custom,
                    click: () => {
                        setEditMode(protyle, "preview");
                        window.scribli.menus.menu.remove();
                        saveLayout();
                    }
                }]
            }).element);
            if (!window.scribli.config.editor.readOnly && !window.scribli.config.readonly) {
                const isCustomReadonly = protyle.wysiwyg.element.getAttribute(Constants.CUSTOM_SY_READONLY);
                const lockButton = this.element.parentElement.querySelector('[data-type="readonly"]');
                window.scribli.menus.menu.append(new MenuItem({
                    id: "editReadonly",
                    label: window.scribli.languages.editReadonly,
                    icon: "iconLock",
                    type: "submenu",
                    submenu: [{
                        id: "enable",
                        iconHTML: "",
                        current: isCustomReadonly === "true",
                        label: window.scribli.languages.enable,
                        click() {
                            void updateReadonly(lockButton, protyle, true);
                        }
                    }, {
                        id: "disable",
                        iconHTML: "",
                        current: !isCustomReadonly || isCustomReadonly === "false",
                        label: window.scribli.languages.disable,
                        click() {
                            void updateReadonly(lockButton, protyle, false);
                        }
                    }]
                }).element);
            }
            if (!protyle.disabled) {
                const isCustomFullWidth = protyle.wysiwyg.element.getAttribute(Constants.CUSTOM_SY_FULLWIDTH);
                window.scribli.menus.menu.append(new MenuItem({
                    id: "fullWidth",
                    label: window.scribli.languages.fullWidth,
                    icon: "iconFullWidth",
                    type: "submenu",
                    submenu: [{
                        id: "enable",
                        iconHTML: "",
                        current: isCustomFullWidth === "true",
                        label: window.scribli.languages.enable,
                        click() {
                            void updateDocumentWidth(protyle, "true");
                        }
                    }, {
                        id: "disable",
                        iconHTML: "",
                        current: isCustomFullWidth === "false",
                        label: window.scribli.languages.disable,
                        click() {
                            void updateDocumentWidth(protyle, "false");
                        }
                    }, {
                        id: "default",
                        iconHTML: "",
                        current: !isCustomFullWidth,
                        label: window.scribli.languages.default,
                        click() {
                            void updateDocumentWidth(protyle, "");
                        }
                    }]
                }).element);
            }
        };
        build();
        const separator = new MenuItem({id: "separator_2", type: "separator"}).element;
        const info = new MenuItem({id: "docInfo", type: "readonly", label: window.scribli.languages.loading}).element as HTMLButtonElement;
        menu.append(separator);
        menu.append(info);
        menu.popup(position);
        const popoverElement = hasTopClosestByClassName(protyle.element, "block__popover", true);
        menu.element.setAttribute("data-from", popoverElement ? popoverElement.dataset.level + "popover" : "app");
        const load = async () => {
            info.disabled = true;
            info.textContent = window.scribli.languages.loading;
            const response = await fetchSyncPost("/api/block/getTreeStat", {
                id: id || (protyle.block.showAll ? protyle.block.id : root)
            }).catch(() => null);
            if (!info.isConnected || !protyle.element.isConnected || protyle.block.rootID !== root) return;
            if (response?.code !== 0 || !response.data?.stat) {
                info.disabled = false;
                info.classList.remove("b3-menu__item--readonly");
                info.textContent = `${window.scribli.languages.documentStatsFailed} - ${window.scribli.languages.retry}`;
                info.onclick = event => {
                    event.stopPropagation();
                    void load();
                };
                menu.resetPosition();
                return;
            }
            if (protyle?.app?.plugins?.length) {
                emitOpenMenu({
                    plugins: protyle.app.plugins,
                    type: "open-menu-breadcrumbmore",
                    detail: {
                        protyle,
                        data: response.data.stat,
                    },
                    separatorPosition: "top",
                });
            }
            const label = ["runeCount", "wordCount", "linkCount", "imageCount", "refCount", "blockCount"].map(key =>
                `<div class="fn__flex">${window.scribli.languages[key === "imageCount" ? "imgCount" : key]}<span class="fn__space fn__flex-1"></span>${response.data.stat[key]}</div>`
            ).join("");
            info.remove();
            menu.append(separator);
            menu.append(new MenuItem({id: "docInfo", iconHTML: "", type: "readonly", label}).element);
            menu.resetPosition();
        };
        void load();
    }

    public render(protyle: IProtyle, update = false, nodeElement?: Element | false) {
        if (protyle.element.getAttribute("disabled-forever") === "true") {
            return;
        }
        let range: Range;
        let blockElement: Element;
        if (nodeElement &&
            !nodeElement.classList.contains("list")
        ) {
            blockElement = nodeElement;
        } else if (getSelection().rangeCount > 0) {
            range = getSelection().getRangeAt(0);
            if (!protyle.wysiwyg.element.isEqualNode(range.startContainer) && !protyle.wysiwyg.element.contains(range.startContainer)) {
                if (protyle.element.id === "searchPreview") {
                    // 
                    blockElement = hasClosestBlock(protyle.wysiwyg.element.querySelector('[data-type="search-mark"]')) as Element;
                } else {
                    blockElement = getNoContainerElement(protyle.wysiwyg.element.firstElementChild) || protyle.wysiwyg.element.firstElementChild;
                }
            } else {
                blockElement = hasClosestBlock(range.startContainer) as Element;
            }
        }
        if (!blockElement) {
            blockElement = getNoContainerElement(protyle.wysiwyg.element.firstElementChild) || protyle.wysiwyg.element.firstElementChild;
        }
        if (!blockElement) {
            return;
        }
        const id = blockElement.getAttribute("data-node-id");
        if (id === this.id && !update) {
            protyle.breadcrumb.element.querySelectorAll(".protyle-breadcrumb__item--active").forEach(item => {
                item.classList.remove("protyle-breadcrumb__item--active");
                item.removeAttribute("aria-current");
            });
            const currentElement = protyle.breadcrumb.element.querySelector(`[data-node-id="${protyle.block.showAll ? protyle.block.id : protyle.block.parentID}"]`);
            if (currentElement) {
                currentElement.classList.add("protyle-breadcrumb__item--active");
                currentElement.setAttribute("aria-current", "location");
            }
            return;
        }
        const version = ++this.pathVersion;
        const root = protyle.block.rootID;
        const current = () => this.pathVersion === version && root === protyle.block.rootID && this.element.isConnected;
        this.id = id;
        this.element.inert = true;
        this.element.setAttribute("aria-busy", "true");
        const excludeTypes: string[] = [];
        if (this.element.parentElement?.parentElement && this.element.parentElement.parentElement.classList.contains("card__block")) {
            excludeTypes.push("NodeTextMark-mark");
        }
        const breadcrumbParam: Record<string, any> = {id, excludeTypes};
        if (isEncryptedBox(protyle.notebookId)) {
            breadcrumbParam.notebook = protyle.notebookId;
        }
        void fetchSyncPost("/api/block/getBlockBreadcrumb", breadcrumbParam, undefined, true).then(response => {
            if (!current()) return;
            if (response.code || !Array.isArray(response.data)) throw new Error(response.msg);
            let html = "";
            response.data.forEach((item: IBreadcrumb, index: number) => {
                let isCurrent = false;
                if (!protyle.block.showAll && item.id === protyle.block.parentID) {
                    isCurrent = true;
                } else if (protyle.block.showAll && item.id === protyle.block.id) {
                    isCurrent = true;
                }
                if (index === 0 && !protyle.options.render.breadcrumbDocName) {
                    html += `<span class="protyle-breadcrumb__item${isCurrent ? " protyle-breadcrumb__item--active" : ""}" data-node-id="${item.id}"${response.data.length === 1 ? ' style="max-width:none"' : ""}>
    <svg class="popover__block" data-id="${item.id}"><use xlink:href="#${getIconByType(item.type, item.subType)}"></use></svg>
</span>`;
                } else {
                    html += `<span class="protyle-breadcrumb__item${isCurrent ? " protyle-breadcrumb__item--active" : ""}" data-node-id="${item.id}"${(response.data.length === 1 || index === 0) ? ' style="max-width:none"' : ""}>
    <svg class="popover__block" data-id="${item.id}"><use xlink:href="#${getIconByType(item.type, item.subType)}"></use></svg>
    ${item.name ? `<span class="protyle-breadcrumb__text" title="${item.name}">${item.name}</span>` : ""}
</span>`;
                }
                if (index !== response.data.length - 1) {
                    html += '<svg class="protyle-breadcrumb__arrow"><use xlink:href="#iconRight"></use></svg>';
                }
            });
            this.element.innerHTML = html;
            const items = this.element.querySelectorAll<HTMLElement>(".protyle-breadcrumb__item");
            items.forEach((item, index) => {
                item.setAttribute("role", "button");
                item.tabIndex = index === items.length - 1 ? 0 : -1;
                if (!item.textContent.trim()) item.setAttribute("aria-label", index ? window.scribli.languages.paragraph : window.scribli.languages.doc);
                if (item.classList.contains("protyle-breadcrumb__item--active")) item.setAttribute("aria-current", "location");
            });
            improveBreadcrumbAppearance(this.element.parentElement);
        }).catch(() => {
            if (!current()) return;
            const retry = document.createElement("button");
            retry.className = "block__icon block__icon--show ariaLabel";
            retry.setAttribute("aria-label", `${window.scribli.languages.breadcrumb}: ${window.scribli.languages.retry}`);
            retry.innerHTML = '<svg><use xlink:href="#iconRefresh"></use></svg>';
            retry.onclick = () => this.render(protyle, true, blockElement.isConnected ? blockElement : undefined);
            this.element.replaceChildren(retry);
        }).finally(() => {
            if (version === this.pathVersion) {
                this.element.inert = false;
                this.element.removeAttribute("aria-busy");
            }
        });
    }

    public hide() {
        if (isMobile()) {
            return;
        }
        this.element.classList.add("protyle-breadcrumb__bar--hide");
        window.scribli.hideBreadcrumb = true;
    }
}
