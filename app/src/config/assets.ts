import {escapeAttr, escapeHtml} from "../util/escape";
import {confirmDialog} from "../dialog/confirmDialog";
import {isBrowser, isMobile} from "../util/functions";
import {hasClosestByClassName} from "../protyle/util/hasClosest";
import {fetchPost, fetchPostStrict} from "../util/fetch";
import {getAllModels} from "../layout/getAll";
import * as path from "path";
import {openBy} from "../editor/util";
import {renderAssetsPreview} from "../asset/renderAssets";
import {writeText} from "../protyle/util/compatibility";
import {Constants} from "../constants";
import {showMessage} from "../dialog/message";
import {Protyle} from "../protyle";
import {App} from "../index";
import {disabledProtyle, onGet} from "../protyle/util/onGet";
import {removeLoading} from "../protyle/ui/initUI";
import {switchSettingPanelSubTab} from "./setting/mount";
import {BlockPanel} from "../block/Panel";
import {Dialog} from "../dialog";
import {reviewRemoval} from "../databaseRemoval";

export const collectAssetsTabSearchStrings = (): string[] => [
    window.scribli.languages.assets,
    window.scribli.languages.unreferencedAssets,
    window.scribli.languages.assetCleanupRules,
    window.scribli.languages.unreferencedAV,
    window.scribli.languages.missingAssets,
];

export const mountAssetsTab = (root: HTMLElement, keywords?: string, app?: App) => {
    if (root.innerHTML === "") {
        assets.element = root;
        root.innerHTML = assets.genHTML();
        if (app) {
            assets.bindEvent(app);
        }
    } else {
        assets.element = root;
    }
    if (keywords) {
        switchSettingPanelSubTab(root, keywords, [
            {type: "remove", label: window.scribli.languages.unreferencedAssets},
            {type: "removeAV", label: window.scribli.languages.unreferencedAV},
            {type: "missing", label: window.scribli.languages.missingAssets},
        ]);
    }
};

const assets = {
    element: undefined as Element,
    genHTML: () => {
        const mobile = isMobile();
        return `<div class="fn__flex-column" style="height: 100%">
    <div class="layout-tab-bar fn__flex">
        <div class="item item--full item--focus" data-type="remove">
            <span class="fn__flex-1"></span>
            <span class="item__text">${window.scribli.languages.unreferencedAssets}</span>
            <span class="fn__flex-1"></span>
        </div>
        <div class="item item--full" data-type="removeAV">
            <span class="fn__flex-1"></span>
                <span class="item__text">${window.scribli.languages.unreferencedAV}</span>
            <span class="fn__flex-1"></span>
        </div>
        <div class="item item--full" data-type="missing">
            <span class="fn__flex-1"></span>
            <span class="item__text">${window.scribli.languages.missingAssets}</span>
            <span class="fn__flex-1"></span>
        </div>
    </div>
    <div class="fn__flex-1">
        <div class="config-assets${mobile ? " b3-list--mobile" : ""}" data-type="remove" data-init="true">
            <div class="fn__hr--b"></div>
            <div class="fn__flex">
                <div class="fn__space"></div>
                <button id="removeAll" class="b3-button b3-button--outline fn__flex-center fn__size200">
                    <svg class="svg"><use xlink:href="#iconTrashcan"></use></svg>
                    ${window.scribli.languages.delete}
                </button>
                <span class="fn__space"></span>
                <button id="cleanupRules" class="b3-button b3-button--outline">${window.scribli.languages.assetCleanupRules}</button>
            </div>
            <div class="fn__hr"></div>
            <ul class="b3-list b3-list--background config-assets__list">
                <li class="fn__loading"><img src="/stage/loading-pure.svg"></li>
            </ul>
            <div class="config-assets__preview"></div>
        </div>
        <div class="fn__none config-assets${mobile ? " b3-list--mobile" : ""}" data-type="removeAV">
            <div class="fn__hr--b"></div>
            <div class="fn__flex">
                <div class="fn__space"></div>
                <button id="removeAVAll" class="b3-button b3-button--outline fn__flex-center fn__size200">
                    <svg class="svg"><use xlink:href="#iconTrashcan"></use></svg>
                    ${window.scribli.languages.delete}
                </button>
            </div>
            <div class="fn__hr"></div>
            <ul class="b3-list b3-list--background config-assets__list">
                <li class="fn__loading"><img src="/stage/loading-pure.svg"></li>
            </ul>
            <div class="config-assets__preview" style="display: block;padding: 8px;"></div>
        </div>
        <div class="fn__none config-assets${mobile ? " b3-list--mobile" : ""}" data-type="missing">
            <div class="fn__hr"></div>
            <ul class="b3-list b3-list--background config-assets__list">
                <li class="fn__loading"><img src="/stage/loading-pure.svg"></li>
            </ul>
            <div class="fn__hr"></div>
        </div>
    </div>
</div>`;
    },
    bindEvent: (app: App) => {
        const assetsListElement = assets.element.querySelector('.config-assets[data-type="remove"] .config-assets__list');
        assets.element.querySelector("#cleanupRules").addEventListener("click", () => {
            fetchPost("/api/asset/cleanupRules", {}, response => {
                const previous = response.data.content;
                const dialog = new Dialog({
                    title: window.scribli.languages.assetCleanupRules,
                    width: "min(540px, 90vw)",
                    content: `<div class="b3-dialog__content">
<textarea class="b3-text-field fn__block" aria-label="${window.scribli.languages.assetCleanupRules}" rows="10" spellcheck="false"></textarea>
<div role="status"></div>
<div class="b3-label__text">${window.scribli.languages.assetCleanupRulesTip}</div></div>
<div class="b3-dialog__action"><button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div><button class="b3-button">${window.scribli.languages.save}</button></div>`,
                });
                const input = dialog.element.querySelector("textarea");
                input.value = previous;
                input.focus();
                const [cancel, save] = dialog.element.querySelectorAll<HTMLButtonElement>(".b3-dialog__action button");
                const status = dialog.element.querySelector('[role="status"]');
                cancel.addEventListener("click", () => dialog.destroy());
                save.addEventListener("click", async () => {
                    cancel.disabled = save.disabled = input.readOnly = true;
                    status.textContent = window.scribli.languages.settingsSaving;
                    try {
                        await fetchPostStrict("/api/asset/cleanupRules", {content: input.value, previous});
                    } catch {
                        status.textContent = window.scribli.languages.settingsSaveFailed;
                        cancel.disabled = save.disabled = input.readOnly = false;
                        if (window.scribli.dialogs.at(-1) === dialog) input.focus();
                        return;
                    }
                    dialog.destroy();
                    if (!assetsListElement.isConnected) return;
                    assetsListElement.nextElementSibling.innerHTML = "";
                    fetchPost("/api/asset/getUnusedAssets", {}, result => assets._renderList(result.data, assetsListElement, "unrefAssets"));
                });
            });
        });
        const avListElement = assets.element.querySelector('.config-assets[data-type="removeAV"] .config-assets__list');
        const editor = new Protyle(app, avListElement.nextElementSibling as HTMLElement, {
            blockId: "",
            action: [Constants.CB_GET_HISTORY],
            render: {
                background: false,
                gutter: false,
                breadcrumb: false,
                breadcrumbDocName: false,
            },
            typewriterMode: false,
        });
        disabledProtyle(editor.protyle);
        removeLoading(editor.protyle);
        assets.element.addEventListener("click", (event) => {
            let target = event.target as HTMLElement;
            while (target && !target.isEqualNode(assets.element)) {
                const type = target.getAttribute("data-type");
                if (target.id === "removeAll") {
                    confirmDialog(window.scribli.languages.deleteOpConfirm, `${window.scribli.languages.clearAll}`, () => {
                        fetchPost("/api/asset/removeUnusedAssets", {}, response => {
                            getAllModels().asset.forEach(item => {
                                if (response.data.paths.includes(item.path)) {
                                    item.parent.close();
                                }
                            });
                            assetsListElement.innerHTML = `<li class="b3-list--empty">${window.scribli.languages.emptyContent}</li>`;
                            assetsListElement.nextElementSibling.innerHTML = "";
                        });
                    }, undefined, true);
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (target.id === "removeAVAll") {
                    reviewRemoval({operation: "clean"}, window.scribli.languages.clearAllAV, () => {
                        avListElement.innerHTML = `<li class="b3-list--empty">${window.scribli.languages.emptyContent}</li>`;
                        avListElement.nextElementSibling.innerHTML = "";
                    });
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (target.classList.contains("item") && !target.classList.contains("item--focus")) {
                    assets.element.querySelector(".layout-tab-bar .item--focus").classList.remove("item--focus");
                    target.classList.add("item--focus");
                    assets.element.querySelectorAll(".config-assets").forEach(item => {
                        if (type === item.getAttribute("data-type")) {
                            item.classList.remove("fn__none");
                            if (type === "remove") {
                                fetchPost("/api/asset/getUnusedAssets", {}, response => {
                                    assets._renderList(response.data, assetsListElement, "unrefAssets");
                                });
                            } else if (!item.getAttribute("data-init")) {
                                if (type === "removeAV") {
                                    fetchPost("/api/av/getUnusedAttributeViews", {}, response => {
                                        assets._renderList(response.data, avListElement, "unRefAV");
                                    });
                                } else {
                                    fetchPost("/api/asset/getMissingAssets", {}, response => {
                                        assets._renderList(response.data, item.querySelector(".config-assets__list"), "lostAssets");
                                    });
                                }
                                item.setAttribute("data-init", "true");
                            }
                        } else {
                            item.classList.add("fn__none");
                        }
                    });
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (target.getAttribute("data-tab-type") === "unRefAV") {
                    avListElement.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
                    target.classList.add("b3-list-item--focus");
                    onGet({
                        data: {
                            data: {
                                content: `<div class="av" data-node-id="${Lute.NewNodeID()}" data-av-id="${target.dataset.item}" data-type="NodeAttributeView" data-av-type="table"><div spellcheck="true"></div><div class="protyle-attr" contenteditable="false">${Constants.ZWSP}</div></div>`,
                                id: Lute.NewNodeID(),
                                rootID: Lute.NewNodeID(),
                            },
                            msg: "",
                            code: 0
                        },
                        protyle: editor.protyle,
                        action: [Constants.CB_GET_HISTORY, Constants.CB_GET_HTML, Constants.CB_GET_AV_NO_CREATE],
                    });
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "openFloat") {
                    const blockIDs = JSON.parse(target.getAttribute("data-id")) as string[];
                    if (blockIDs.length > 0) {
                        window.scribli.blockPanels.push(new BlockPanel({
                            app,
                            isBacklink: false,
                            targetElement: target,
                            refDefs: blockIDs.map(refID => ({refID})),
                        }));
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "copy") {
                    if (target.parentElement.getAttribute("data-tab-type") === "unRefAV") {
                        writeText(`<div class="av" data-node-id="${Lute.NewNodeID()}" data-av-id="${target.parentElement.dataset.item}" data-type="NodeAttributeView" data-av-type="table"></div>`);
                    } else {
                        writeText(target.parentElement.querySelector(".b3-list-item__text").textContent.trim());
                    }
                    showMessage(window.scribli.languages.copied);
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "open") {
                    /// #if !BROWSER
                    if (target.parentElement.getAttribute("data-tab-type") === "unRefAV") {
                        openBy(path.join(window.scribli.config.system.dataDir, "storage", "av", target.parentElement.dataset.item) + ".json", "folder");
                    } else {
                        openBy(target.parentElement.dataset.item, "folder");
                    }
                    /// #endif
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                } else if (type === "clear") {
                    const liElement = target.parentElement;
                    const label = liElement.querySelector(".b3-list-item__text").textContent;
                    if (liElement.getAttribute("data-tab-type") === "unRefAV") {
                        const id = liElement.getAttribute("data-item");
                        reviewRemoval({operation: "clean", id}, label, () => {
                                if (liElement.parentElement.querySelectorAll("li").length === 1) {
                                    liElement.parentElement.innerHTML = `<li class="b3-list--empty">${window.scribli.languages.emptyContent}</li>`;
                                } else {
                                    liElement.remove();
                                }
                                if (editor.protyle.element.querySelector(`.av[data-av-id="${id}"]`)) {
                                    onGet({
                                        data: {
                                            data: {
                                                content: "",
                                                id: Lute.NewNodeID(),
                                                rootID: Lute.NewNodeID(),
                                            },
                                            msg: "",
                                            code: 0
                                        },
                                        protyle: editor.protyle,
                                        action: [Constants.CB_GET_HISTORY, Constants.CB_GET_HTML],
                                    });
                                }
                        });
                    } else {
                        confirmDialog(window.scribli.languages.deleteOpConfirm, `${window.scribli.languages.delete} <b>${escapeHtml(label)}</b>`, () => {
                            fetchPost("/api/asset/removeUnusedAsset", {
                                path: liElement.getAttribute("data-item"),
                            }, response => {
                                if (!response.data.path) {
                                    showMessage(window.scribli.languages.assetCleanupProtected);
                                    return;
                                }
                                getAllModels().asset.forEach(item => {
                                    if (response.data.path === item.path) {
                                        item.parent.parent.removeTab(item.parent.id);
                                    }
                                });
                                if (liElement.parentElement.querySelectorAll("li").length === 1) {
                                    liElement.parentElement.innerHTML = `<li class="b3-list--empty">${window.scribli.languages.emptyContent}</li>`;
                                } else {
                                    liElement.remove();
                                }
                                assetsListElement.nextElementSibling.innerHTML = "";
                            });
                        }, undefined, true);
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    break;
                }
                target = target.parentElement;
            }
        });

        assetsListElement.addEventListener("mouseover", (event) => {
            const liElement = hasClosestByClassName(event.target as Element, "b3-list-item");
            if (liElement && liElement.getAttribute("data-item") !== assetsListElement.nextElementSibling.getAttribute("data-item")) {
                const item = liElement.getAttribute("data-item");
                assetsListElement.nextElementSibling.setAttribute("data-item", item);
                assetsListElement.nextElementSibling.innerHTML = renderAssetsPreview(item);
            }
        });
        fetchPost("/api/asset/getUnusedAssets", {}, response => {
            assets._renderList(response.data, assetsListElement, "unrefAssets");
        });
    },
    _renderList: (data: {
        item: string,
        name: string,
        blockIDs?: string[]
    }[], element: Element, type: "unRefAV" | "unrefAssets" | "lostAssets") => {
        let html = "";
        let boxOpenHTML = "";
        if (!isBrowser() && type !== "lostAssets") {
            boxOpenHTML = `<span data-type="open" class="ariaLabel b3-list-item__action" aria-label="${window.scribli.languages.showInFolder}">
    <svg><use xlink:href="#iconFolder"></use></svg>
</span>`;
        }
        let boxClearHTML = "";
        if (type !== "lostAssets") {
            boxClearHTML = `<span data-type="clear" class="ariaLabel b3-list-item__action" aria-label="${window.scribli.languages.delete}">
    <svg><use xlink:href="#iconTrashcan"></use></svg>
</span>`;
        }
        const mobile = isMobile();
        data.forEach((item) => {
            const blockPopoverHTML = type === "lostAssets" && item.blockIDs?.length > 0
                ? `<span data-type="openFloat" data-id="${escapeAttr(JSON.stringify(item.blockIDs))}" class="ariaLabel b3-list-item__action" aria-label="${window.scribli.languages.refPopover}">
        <svg><use xlink:href="#iconPictureInPicture"></use></svg>
    </span>`
                : "";
            html += `<li data-tab-type="${type}" data-item="${item.item}"  class="b3-list-item${mobile ? "" : " b3-list-item--hide-action"}">
    <span class="b3-list-item__text">${escapeHtml(item.name || item.item)}</span>
    ${blockPopoverHTML}
    <span data-type="copy" class="ariaLabel b3-list-item__action" aria-label="${type === "unRefAV" ? window.scribli.languages.copyMirror : window.scribli.languages.copy}">
        <svg><use xlink:href="#iconCopy"></use></svg>
    </span>
    ${boxOpenHTML}
    ${boxClearHTML}
</li>`;
        });
        element.innerHTML = html || `<li class="b3-list--empty">${window.scribli.languages.emptyContent}</li>`;
    }
};
