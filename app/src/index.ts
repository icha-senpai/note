/* eslint-disable-next-line @typescript-eslint/triple-slash-reference */
/// <reference path="./types/index.d.ts" />

import {Constants} from "./constants";
import {Menus} from "./menus";
import {Model} from "./layout/Model";
import {onGetConfig} from "./boot/onGetConfig";
import {receiveStorageValue} from "./layout/topBar";
import {initBlockPopover} from "./block/popover";
import {addScript, addScriptSync} from "./protyle/util/addScript";
import {genUUID} from "./util/genID";
import {fetchGet, fetchPost} from "./util/fetch";
import {
    addBaseURL,
    getDocDisplayName,
    parseScribliUriInfo,
    redirectToCheckAuth,
    setNoteBook
} from "./util/pathName";
import {registerServiceWorker} from "./util/serviceWorker";
import {activateQueuedAVLocate, queueAVLocateRequest} from "./protyle/render/av/locate";
import {openFileById} from "./editor/util";
import {activateOnboarding, ensureOnboarding} from "./onboarding";
import {
    bootSync,
    processSync,
    progressBackgroundTask,
    progressLoading,
    progressStatus,
    setDefRefCount,
    setRefDynamicText,
    transactionError
} from "./dialog/processSystem";
import {initMessage, showMessage} from "./dialog/message";
import {getAllModels, getAllTabs} from "./layout/getAll";
import {getLocalStorage, isChromeBrowser} from "./protyle/util/compatibility";
import {isBrowser} from "./util/functions";
import {checkPublishServiceClosed} from "./util/processMessage";
import {hideAllElements} from "./protyle/ui/hideElements";
import {loadPlugins, reloadPlugin} from "./plugin/loader";
import "./assets/scss/base.scss";
import {reloadEmoji} from "./emoji";
import {refreshChildDocsByFiletreeSort} from "./protyle/util/childDocs";
/// #if !BROWSER
import {ipcRenderer} from "electron";
/// #endif
import {getDockByType} from "./layout/tabUtil";
import {Tag} from "./layout/dock/Tag";
import {appearanceConfigApi} from "./config/tabs/appearanceRuntime";
import {renderSnippet} from "./config/util/snippets";
import {setBodyHighlight} from "./util/assets";
import {reloadSync} from "./util/reloadSync";
import {setTitle} from "./util/processTitle";

export class App {
    public plugins: import("./plugin").Plugin[] = [];
    public appId: string;

    constructor() {
        if (checkPublishServiceClosed()) {
            return;
        }
        registerServiceWorker(`${Constants.SERVICE_WORKER_PATH}?v=${Constants.SCRIBLI_VERSION}`);
        addBaseURL();

        this.appId = Constants.SCRIBLI_APPID;

        const mainWs = new Model({app: this});
        mainWs.connect({
            id: genUUID(),
            type: "main",
            msgCallback: (data) => {
                this.plugins.forEach((plugin) => {
                    plugin.eventBus.emit("ws-main", data);
                });
                if (data) {
                    switch (data.cmd) {
                        case "logoutAuth":
                            redirectToCheckAuth();
                            break;
                        case "setAppearance":
                            appearanceConfigApi.apply(data.data);
                            break;
                        case "setSnippet":
                            window.scribli.config.snippet = data.data;
                            renderSnippet();
                            break;
                        case "setDefRefCount":
                            setDefRefCount(data.data);
                            break;
                        case "reloadTag":
                            if (getDockByType("tag")?.data.tag instanceof Tag) {
                                (getDockByType("tag").data.tag as Tag).update();
                            }
                            break;
                        case "setRefDynamicText":
                            setRefDynamicText(data.data);
                            break;
                        case "reloadPlugin":
                            reloadPlugin(this, data.data);
                            break;
                        case "reloadEmojiConf":
                            reloadEmoji();
                            break;
                        case "syncMergeResult":
                            reloadSync(this, data.data);
                            break;
                        case "reloaddoc":
                            reloadSync(this, {upsertRootIDs: [data.data], removeRootIDs: []}, false, false, true);
                            break;
                        case "readonly":
                            window.scribli.config.editor.readOnly = data.data;
                            hideAllElements(["util"]);
                            break;
                        case "setConf":
                            window.scribli.config = data.data;
                            break;
                        case "setPublish":
                            window.scribli.config.publish = data.data;
                            if (!window.scribli.config.publish.enable) {
                                getAllModels().files.forEach(item => {
                                    item.element.classList.remove("file-tree__publish-access--active");
                                    item.element.querySelectorAll(".b3-list-item__icon").forEach(iconItem => {
                                        iconItem.classList.remove("fn__none");
                                        iconItem.nextElementSibling.classList.add("fn__none");
                                    });
                                });
                            }
                            break;
                        case "progress":
                            progressLoading(data);
                            break;
                        case "setLocalStorageVal":
                            if (window.scribli.storage) {
                                receiveStorageValue(data.data.key, data.data.val);
                            }
                            break;
                        case "setLocalStorageVals":
                            Object.keys(data.data.keyVals).forEach((k) => {
                                receiveStorageValue(k, data.data.keyVals[k]);
                            });
                            break;
                        case "removeLocalStorageVal":
                            delete window.scribli.storage[data.data.key];
                            break;
                        case "removeLocalStorageVals":
                            data.data.keys.forEach((k: string) => {
                                delete window.scribli.storage[k];
                            });
                            break;
                        case "rename":
                            getAllTabs().forEach((tab) => {
                                if (tab.headElement) {
                                    const initTab = tab.headElement.getAttribute("data-initdata");
                                    if (initTab) {
                                        const initTabData = JSON.parse(initTab);
                                        if (initTabData.instance === "Editor" && initTabData.rootId === data.data.id) {
                                            tab.updateTitle(getDocDisplayName(data.data.title, data.data.empty));
                                        }
                                    }
                                }
                            });
                            break;
                        case "closeBox":
                        case "removeBox":
                            window.dispatchEvent(new CustomEvent("scribli:closeNotebook", {detail: data.data.box}));
                            getAllTabs().forEach((tab) => {
                                if (tab.headElement) {
                                    const initTab = tab.headElement.getAttribute("data-initdata");
                                    if (initTab) {
                                        const initTabData = JSON.parse(initTab);
                                        if ((initTabData.instance === "Editor" && data.data.box === initTabData.notebookId) ||
                                            (initTabData.customModelType === "scribli-manuscript" && data.data.box === initTabData.customModelData?.notebookId)) {
                                            tab.parent.removeTab(tab.id);
                                        }
                                    }
                                }
                            });
                            break;
                        case "removeDoc":
                            getAllTabs().forEach((tab) => {
                                if (tab.headElement) {
                                    const initTab = tab.headElement.getAttribute("data-initdata");
                                    if (initTab) {
                                        const initTabData = JSON.parse(initTab);
                                        if (initTabData.instance === "Editor" && data.data.ids.includes(initTabData.rootId)) {
                                            tab.parent.removeTab(tab.id);
                                        }
                                    }
                                }
                            });
                            if (window.scribli.config.onboarding?.newUser && !window.scribli.config.onboarding.dismissed &&
                                data.data.ids.includes(window.scribli.config.onboarding.documentID)) {
                                void activateOnboarding(this, window.scribli.config.onboarding);
                            }
                            break;
                        case "filetreeSortChanged":
                            getAllModels().files.forEach((item) => {
                                item.updateFiletreeSort(data.data);
                            });
                            getAllModels().editor.forEach((item) => {
                                refreshChildDocsByFiletreeSort(item.editor.protyle, data.data);
                            });
                            break;
                        case "onboarding":
                            void activateOnboarding(this, data.data);
                            break;
                        case "statusbar":
                            progressStatus(data);
                            break;
                        case "txerr":
                            transactionError(data.msg);
                            break;
                        case "syncing":
                            processSync(data, this.plugins);
                            break;
                        case "backgroundtask":
                            progressBackgroundTask(data.data.tasks);
                            break;
                        case "refreshtheme":
                            if ((window.scribli.config.appearance.mode === 1 && window.scribli.config.appearance.themeDark !== "midnight") || (window.scribli.config.appearance.mode === 0 && window.scribli.config.appearance.themeLight !== "daylight")) {
                                (document.getElementById("themeStyle") as HTMLLinkElement).href = data.data.theme;
                            } else {
                                (document.getElementById("themeDefaultStyle") as HTMLLinkElement).href = data.data.theme;
                            }
                            break;
                        case "openFileById":
                            openFileById({app: this, id: data.data.id, action: [Constants.CB_GET_FOCUS]});
                            break;
                        case "exit":
                            if (isBrowser()) {
                                window.location.href = "about:blank";
                            }
                            break;
                        case "updateKernelPluginState": {
                            const {name, state} = data.data as { name: string, state: TKernelPluginState };
                            const plugin = this.plugins.find(p => p.name === name);
                            if (plugin) {
                                plugin.inkwell.state.code = state;
                            }
                            break;
                        }
                    }
                }
            }
        });

        window.scribli = {
            zIndex: 10,
            reqIds: {},
            backStack: [],
            layout: {},
            dialogs: [],
            blockPanels: [],
            closedTabs: [],
            ctrlIsPressed: false,
            altIsPressed: false,
            ws: mainWs,
        };

        fetchPost("/api/system/getConf", {}, async (response) => {
            addScriptSync(`${Constants.PROTYLE_CDN}/js/lute/lute.min.js?v=${Constants.SCRIBLI_VERSION}`, "protyleLuteScript");
            addScript(`${Constants.PROTYLE_CDN}/js/protyle-html.js?v=${Constants.SCRIBLI_VERSION}`, "protyleWcHtmlScript");
            window.scribli.config = response.data.conf;
            window.scribli.isPublish = response.data.isPublish;
            setBodyHighlight();
            await loadPlugins(this);
            getLocalStorage(() => {
                fetchGet<IObject>(`/appearance/langs/${window.scribli.config.appearance.lang}.json?v=${Constants.SCRIBLI_VERSION}`, (languages) => {
                    window.scribli.languages = languages;
                    window.scribli.menus = new Menus(this);
                    bootSync();
                    ensureOnboarding().then(() => {
                        setNoteBook(() => {
                            onGetConfig(response.data.start, this);
                            setTitle("", true);
                            initMessage();
                            /// #if BROWSER && !MOBILE
                            if (!window.scribli.config.readonly && !window.scribli.isPublish && !isChromeBrowser()
                                && window.scribli.config.appearance.notifications?.browserCompatibility !== false) {
                                showMessage(window.scribli.languages.useChrome, 0, "error");
                            }
                            /// #endif
                        });
                    });
                });
            });
        });
        setNoteBook();
        initBlockPopover(this);
    }
}

const scribliApp = new App();

window.openFileByURL = (openURL) => {
    const blockInfo = parseScribliUriInfo(openURL);
    if (blockInfo != null) {
        if (blockInfo.avItemID) {
            queueAVLocateRequest(blockInfo.id, {
                itemID: blockInfo.avItemID,
                viewID: blockInfo.avViewID,
                groupID: blockInfo.avGroupID,
            });
        }
        openFileById({
            app: scribliApp,
            id: blockInfo.id,
            action: blockInfo.avItemID ? [Constants.CB_GET_CONTEXT, Constants.CB_GET_ROOTSCROLL] :
                (blockInfo.focus ? [Constants.CB_GET_ALL, Constants.CB_GET_FOCUS] : [Constants.CB_GET_FOCUS, Constants.CB_GET_CONTEXT, Constants.CB_GET_ROOTSCROLL]),
            zoomIn: blockInfo.avItemID ? false : blockInfo.focus,
            afterOpen: (model) => {
                const protyle = (model as { editor?: { protyle?: IProtyle } })?.editor?.protyle;
                if (protyle) {
                    activateQueuedAVLocate(protyle, blockInfo.id);
                }
            },
        });
        return true;
    }
    return false;
};

/// #if BROWSER
/// #else
ipcRenderer.send(Constants.SCRIBLI_READY_TO_SHOW);
/// #endif
