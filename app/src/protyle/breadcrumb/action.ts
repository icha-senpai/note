import {getAllModels, getAllWnds} from "../../layout/getAll";
import {addLoading} from "../ui/initUI";
import {fetchPost, fetchPostStrict} from "../../util/fetch";
import {Constants} from "../../constants";
import {hideAllElements, hideElements} from "../ui/hideElements";
import {hasClosestByClassName} from "../util/hasClosest";
import {resize} from "../util/resize";
import {disabledProtyle, enableProtyle} from "../util/onGet";
import {isWindow} from "../../util/functions";
import {Wnd} from "../../layout/Wnd";
import {showMessage} from "../../dialog/message";

export const net2LocalAssets = (protyle: IProtyle, type: "Assets" | "Img") => {
    if (protyle.element.querySelector(".wysiwygLoading")) {
        return;
    }
    addLoading(protyle);
    hideElements(["toolbar"], protyle);
    fetchPost(`/api/format/net${type}2LocalAssets`, {
        id: protyle.block.rootID
    });
};

export const fullscreen = (element: Element, btnElement?: Element) => {
    setTimeout(() => {
        hideAllElements(["gutter"]);
    }, Constants.TIMEOUT_TRANSITION);

    const isFullscreen = element.className.includes("fullscreen");
    if (isFullscreen) {
        element.classList.remove("fullscreen");
        document.getElementById("drag")?.classList.remove("fn__hidden");
    } else {
        element.classList.add("fullscreen");
        document.getElementById("drag")?.classList.add("fn__hidden");
    }
    const isWindowMode = isWindow();
    const wndsTemp: Wnd[] = [];
    if (isWindowMode) {
        getAllWnds(window.scribli.layout.layout, wndsTemp);
    } else if (window.scribli.config.appearance.hideToolbar) {
        getAllWnds(window.scribli.layout.centerLayout, wndsTemp);
    }
    wndsTemp.find(item => {
        const headerElement = item.headersElement.parentElement;
        if (headerElement.getBoundingClientRect().top <= 0) {
            ((headerElement.querySelector(".item--readonly .fn__flex-1") as HTMLElement).style as CSSStyleDeclarationElectron).WebkitAppRegion =
                isFullscreen ? "drag" : "";
            return true;
        }
    });

    if ("darwin" !== window.scribli.config.system.os && !isWindow()) {
        const windowControlsElement = document.getElementById("windowControls");
        if (isFullscreen) {
            windowControlsElement.style.zIndex = "";
        } else {
            window.scribli.zIndex++;
            windowControlsElement.style.zIndex = window.scribli.zIndex.toString();
        }
    }
    if (btnElement) {
        if (isFullscreen) {
            btnElement.querySelector("use").setAttribute("xlink:href", "#iconFullscreen");
        } else {
            btnElement.querySelector("use").setAttribute("xlink:href", "#iconFullscreenExit");
        }
        const dockLayoutElement = hasClosestByClassName(element, "layout--float");
        if (dockLayoutElement) {
            if (isFullscreen) {
                dockLayoutElement.setAttribute("data-temp", dockLayoutElement.style.transform);
                dockLayoutElement.style.transform = "none";
            } else {
                dockLayoutElement.style.transform = dockLayoutElement.getAttribute("data-temp");
                dockLayoutElement.removeAttribute("data-temp");
            }
        }
        return;
    }
    if (element.classList.contains("protyle")) {
        window.scribli.editorIsFullscreen = !isFullscreen;
    }
    getAllModels().editor.forEach(item => {
        if (element !== item.element) {
            if (window.scribli.editorIsFullscreen) {
                if (item.element.classList.contains("fullscreen")) {
                    item.element.classList.remove("fullscreen");
                    resize(item.editor.protyle);
                }
            } else if (item.element.classList.contains("fullscreen")) {
                item.element.classList.remove("fullscreen");
                resize(item.editor.protyle);
            }
        }
    });
};

const locking = new WeakSet<IProtyle>();

const widthSaves = new WeakMap<IProtyle, Promise<void>>();

export const updateDocumentWidth = (protyle: IProtyle, value: string) => {
    const id = protyle.block.rootID;
    const pending = widthSaves.get(protyle) || Promise.resolve();
    const save = pending.then(async () => {
        if (protyle.disabled || window.scribli.config.readonly || !protyle.element.isConnected || protyle.block.rootID !== id) return;
        try {
            await fetchPostStrict("/api/attr/setBlockAttrs", {id, attrs: {[Constants.CUSTOM_SY_FULLWIDTH]: value}});
        } catch {
            showMessage(window.scribli.languages.settingsSaveFailed, 5000, "error");
        }
    });
    widthSaves.set(protyle, save);
    return save;
};

export const updateReadonly = async (target: Element, protyle: IProtyle, requested?: boolean) => {
    const icon = target?.querySelector("use");
    const unavailable = () => window.scribli.config.readonly || protyle.element.getAttribute("disabled-forever") === "true";
    if (!icon || unavailable() || locking.has(protyle)) {
        return;
    }
    const lock = requested ?? (icon.getAttribute("xlink:href") === "#iconUnlock");
    if (requested !== undefined && (requested === protyle.disabled || window.scribli.config.editor.readOnly)) return;
    if (lock) protyle.wysiwyg.element.dispatchEvent(new Event("cancel-media-resize"));
    const id = protyle.block.rootID;
    const temporary = window.scribli.config.editor.readOnly;
    if (lock && protyle.title) {
        locking.add(protyle);
        const title = protyle.title.editElement?.textContent;
        try {
            await protyle.title.prepareLock(protyle);
        } catch {
            showMessage(window.scribli.languages.titleLockSaveFailed, 6000, "error");
            return;
        } finally {
            locking.delete(protyle);
        }
        if (unavailable() || !protyle.element.isConnected || protyle.disabled || protyle.block.rootID !== id ||
            window.scribli.config.editor.readOnly !== temporary || title !== protyle.title?.editElement?.textContent) {
            return;
        }
    }
    if (temporary) {
        if (lock) {
            disabledProtyle(protyle);
        } else {
            enableProtyle(protyle);
        }
    } else {
        locking.add(protyle);
        try {
            await fetchPostStrict("/api/attr/setBlockAttrs", {id, attrs: {[Constants.CUSTOM_SY_READONLY]: String(lock)}});
        } catch {
            showMessage(window.scribli.languages.settingsSaveFailed, 5000, "error");
        } finally {
            locking.delete(protyle);
        }
    }
};
