/// #if !BROWSER
import {ipcRenderer} from "electron";
import * as path from "path";
/// #endif
import type {SettingTabBuilder} from "../setting/builder";
import {Constants} from "../../constants";
import {fetchPost, fetchSyncPost} from "../../util/fetch";
import {confirmDialog} from "../../dialog/confirmDialog";
import {exportLayout} from "../../layout/util";
import {exitScribli} from "../../dialog/processSystem";
import {hideMessage, showMessage} from "../../dialog/message";
import {escapeHtml} from "../../util/escape";
import {getAllEditor} from "../../layout/getAll";
import {prepareWindowClose} from "../../window/closeWin";
import {isMac, saveExportFile} from "../../protyle/util/compatibility";
/// #if !BROWSER
import {afterExport} from "../../protyle/export/util";
/// #endif
import {genConfigItemMainHtml, genConfigItemName} from "../render/fragments";
import {mountWorkspaceStorage} from "./workspaceStorage";
import {sendAppSetting} from "./appRuntime";

const genImportUploadButtonHtml = (inputId: string, label: string): string =>
    `<input id="${inputId}" type="file" hidden accept="${inputId === "importData" ? ".zip" : ".zip,.json"}">
    <button type="button" class="b3-button b3-button--outline fn__flex-center fn__size200" aria-label="${window.scribli.languages[inputId]}">
    <svg><use xlink:href="#iconDownload"></use></svg>
    ${label}
</button>`;

const transferStatus = (button: HTMLButtonElement) => {
    const status = document.createElement("div");
    status.className = "ft__smaller ft__breakword";
    status.setAttribute("role", "status");
    button.closest(".config-item").querySelector(".b3-label__text").after(status);
    return status;
};

const flushEditors = () => prepareWindowClose(getAllEditor().map(item => item?.protyle).filter(Boolean), true);
let transferring = false;

const mountImport = (id: "importConf" | "importData") => (root: HTMLElement) => {
    const input = root.querySelector<HTMLInputElement>(`#${id}`);
    const button = input.nextElementSibling as HTMLButtonElement;
    const status = transferStatus(button);
    const settings = id === "importConf";
    const lang = window.scribli.languages;
    button.onclick = () => {
        if (!transferring) input.click();
    };
    input.onchange = () => {
        const file = input.files?.[0];
        input.value = "";
        if (!file || transferring) return;
        if (!file.size || !(settings ? /\.(zip|json)$/i : /\.zip$/i).test(file.name)) {
            status.textContent = settings ? lang.settingsArchiveRequired : lang.dataArchiveRequired;
            return;
        }
        status.textContent = "";
        const restore = () => button.focus();
        const message = `<strong>${escapeHtml(file.name)}</strong><br>${settings ? lang.importConfTip : lang.importDataTip}`;
        const dialog = confirmDialog(lang[id], message, async () => {
            if (transferring || !button.isConnected) return;
            transferring = true;
            const inert = document.body.inert;
            document.body.inert = true;
            button.setAttribute("aria-busy", "true");
            status.textContent = lang.loading;
            try {
                if (!await flushEditors()) {
                    status.textContent = lang.transferBlocked;
                    return;
                }
                const form = new FormData();
                form.append("file", file);
                const response = await fetchSyncPost(settings ? "/api/system/importConf" : "/api/import/importData", form, undefined, true);
                if (response.code !== 0) throw new Error(response.msg);
                status.textContent = lang.imported;
                if (settings) {
                    // Saving the outgoing layout here would overwrite the imported layout.
                    void exitScribli();
                }
            } catch (reason) {
                status.textContent = reason instanceof Error && reason.message || lang.failed;
            } finally {
                document.body.inert = inert;
                button.removeAttribute("aria-busy");
                transferring = false;
                restore();
            }
        }, restore, false, restore);
        dialog.element.querySelector<HTMLButtonElement>("#cancelDialogConfirmBtn").focus();
    };
};

const registerAppGeneralGroup = (tab: SettingTabBuilder) => {
    const group = tab.group("general", window.scribli.languages.configGroupGeneral);

    /// #if !BROWSER
    if (!window.scribli.config.system.isMicrosoftStore && window.scribli.config.system.container === "std" && window.scribli.config.system.os !== "linux") {
        group.select("system.autoLaunch2", {
            title: window.scribli.languages.autoLaunch,
            desc: window.scribli.languages.autoLaunchTip,
            options: [
                {value: 0, label: window.scribli.languages.autoLaunchMode0},
                {value: 1, label: window.scribli.languages.autoLaunchMode1},
                ...(!isMac() ? [{value: 2, label: window.scribli.languages.autoLaunchMode2}] : []),
            ],
            save: (value) => sendAppSetting("system.autoLaunch2", value),
        });
    }
    /// #endif
    group.slot({
        key: "networkProxy",
        keywords: [
            window.scribli.languages.networkProxy,
            window.scribli.languages.about17,
            window.scribli.languages.directConnection,
            "SOCKS5",
            "HTTPS",
            "HTTP",
            "user:pass@IP",
            "Port",
            window.scribli.languages.confirm,
        ],
        html: genNetworkProxyHtml,
        afterMount: mountNetworkProxy,
    });
};

const genNetworkProxyHtml = (): string => {
    const proxy = window.scribli.config.system.networkProxy;
    return `<div class="b3-label config-item">
    ${genConfigItemName(window.scribli.languages.networkProxy)}
    <div class="b3-label__text">
        ${window.scribli.languages.about17}
    </div>
    <div class="b3-label__text fn__flex config-wrap" style="overflow: visible !important;">
        <select id="networkProxyScheme" class="b3-select">
            <option value="" ${proxy.scheme === "" ? "selected" : ""}>${window.scribli.languages.directConnection}</option>
            <option value="socks5" ${proxy.scheme === "socks5" ? "selected" : ""}>SOCKS5</option>
            <option value="https" ${proxy.scheme === "https" ? "selected" : ""}>HTTPS</option>
            <option value="http" ${proxy.scheme === "http" ? "selected" : ""}>HTTP</option>
        </select>
        <span class="fn__space"></span>
        <input id="networkProxyHost" placeholder="user:pass@IP" class="b3-text-field fn__block" value="${Lute.EscapeHTMLStr(proxy.host)}"/>
        <span class="fn__space"></span>
        <input id="networkProxyPort" placeholder="Port" class="b3-text-field fn__block" value="${Lute.EscapeHTMLStr(proxy.port)}" type="number"/>
        <span class="fn__space"></span>
        <button id="networkProxyConfirm" class="b3-button fn__size200 b3-button--outline">${window.scribli.languages.confirm}</button>
    </div>
</div>`;
};

const mountNetworkProxy = (root: HTMLElement) => {
    root.querySelector("#networkProxyConfirm")?.addEventListener("click", () => {
        const scheme = (root.querySelector("#networkProxyScheme") as HTMLSelectElement)?.value as Config.TSystemNetworkProxyScheme;
        const host = (root.querySelector("#networkProxyHost") as HTMLInputElement)?.value;
        const port = (root.querySelector("#networkProxyPort") as HTMLInputElement)?.value;
        fetchPost("/api/system/setNetworkProxy", {scheme, host, port}, async () => {
            Object.assign(window.scribli.config.system.networkProxy, {scheme, host, port});
            /// #if !BROWSER
            ipcRenderer.invoke(Constants.SCRIBLI_GET, {
                cmd: "setProxy",
                proxyURL: `${window.scribli.config.system.networkProxy.scheme}://${window.scribli.config.system.networkProxy.host}:${window.scribli.config.system.networkProxy.port}`,
            }).then(() => {
                exportLayout({
                    errorExit: false,
                    cb() {
                        window.location.reload();
                    },
                });
            });
            /// #endif
        });
    });
};

const registerAppDataGroup = (tab: SettingTabBuilder) => {
    const group = tab.group("data", window.scribli.languages.configGroupData);

    group.button({
        id: "exportData",
        title: window.scribli.languages.exportData,
        desc: window.scribli.languages.exportDataTip,
        label: window.scribli.languages.export,
        icon: "iconUpload",
        afterMount: mountExport("exportData"),
    });
    group.slot({
        key: "importData",
        keywords: [window.scribli.languages.import, window.scribli.languages.importDataTip],
        html: () => `<div class="fn__flex b3-label config-item config-wrap">
    ${genConfigItemMainHtml(window.scribli.languages.importData, window.scribli.languages.importDataTip)}
    <span class="fn__space"></span>
    ${genImportUploadButtonHtml("importData", window.scribli.languages.import)}
</div>`,
        afterMount: mountImport("importData"),
    });
    group.button({
        id: "exportConf",
        title: window.scribli.languages.exportConf,
        desc: window.scribli.languages.exportConfTip,
        label: window.scribli.languages.export,
        icon: "iconUpload",
        afterMount: mountExport("exportConf"),
    });
    group.slot({
        key: "importConf",
        keywords: [window.scribli.languages.importConf, window.scribli.languages.importConfTip],
        html: () => `<div class="fn__flex b3-label config-item config-wrap">
    ${genConfigItemMainHtml(window.scribli.languages.importConf, window.scribli.languages.importConfTip)}
    <span class="fn__space"></span>
    ${genImportUploadButtonHtml("importConf", window.scribli.languages.import)}
</div>`,
        afterMount: mountImport("importConf"),
    });
};

const mountExport = (id: "exportData" | "exportConf" | "exportLog") => (root: HTMLElement) => {
    const button = root.querySelector<HTMLButtonElement>(`#${id}`);
    const status = transferStatus(button);
    const lang = window.scribli.languages;
    button.addEventListener("click", async () => {
        if (transferring) return;
        transferring = true;
        button.setAttribute("aria-busy", "true");
        status.textContent = "";
        let msgId: string;
        const endpoint = id === "exportData" ? "/api/export/exportData" : `/api/system/${id}`;
        try {
            /// #if !BROWSER
            if (id === "exportData") {
                const result = await ipcRenderer.invoke(Constants.SCRIBLI_GET, {
                    cmd: "showOpenDialog", title: lang.exportData, properties: ["createDirectory", "openDirectory"],
                });
                if (result.canceled || !result.filePaths?.length || !button.isConnected) return;
                if (!await flushEditors()) {
                    status.textContent = lang.transferBlocked;
                    return;
                }
                const folder = result.filePaths[0];
                msgId = showMessage(lang.exporting, -1);
                const response = await fetchSyncPost("/api/export/exportDataInFolder", {folder}, undefined, true);
                if (response.code !== 0 || !response.data?.name) throw new Error(response.msg || lang.failed);
                afterExport(path.join(folder, response.data.name), msgId);
                msgId = undefined;
                return;
            }
            /// #endif
            status.textContent = lang.exporting;
            const response = await fetchSyncPost(endpoint, {}, undefined, true);
            if (response.code !== 0 || !response.data?.zip) throw new Error(response.msg || lang.failed);
            status.textContent = "";
            await saveExportFile(response.data.zip, undefined, true);
        } catch (reason) {
            status.textContent = reason instanceof Error && reason.message || lang.failed;
            if (!status.isConnected) showMessage(escapeHtml(status.textContent), 5000, "error");
        } finally {
            if (msgId) hideMessage(msgId);
            button.removeAttribute("aria-busy");
            transferring = false;
        }
    });
};

let runningMaintenance: Promise<void>;

const mountMaintenance = (id: "vacuumDataIndex" | "rebuildDataIndex" | "clearTempFiles") => (root: HTMLElement) => {
    const button = root.querySelector<HTMLButtonElement>(`#${id}`);
    const status = transferStatus(button);
    const lang = window.scribli.languages;
    const run = async () => {
        button.setAttribute("aria-busy", "true");
        status.textContent = lang.loading;
        try {
            const response = await fetchSyncPost(`/api/system/${id}`, {}, undefined, true);
            if (response.code !== 0) throw new Error(response.msg);
            status.textContent = lang.maintenanceAccepted;
        } catch (reason) {
            status.textContent = reason instanceof Error && reason.message || lang.failed;
        } finally {
            runningMaintenance = undefined;
            button.removeAttribute("aria-busy");
        }
    };
    const start = () => {
        if (!button.isConnected) return;
        if (runningMaintenance) {
            if (!button.hasAttribute("aria-busy")) {
                status.textContent = lang.maintenanceBusy;
                void runningMaintenance.then(() => { status.textContent = ""; });
            }
            return;
        }
        runningMaintenance = run();
    };
    button.addEventListener("click", () => {
        if (runningMaintenance || id === "vacuumDataIndex") {
            start();
            return;
        }
        const restore = () => button.focus();
        const purge = id === "clearTempFiles";
        confirmDialog(lang[id], purge ? lang.clearTempFilesConfirm : lang.rebuildDataIndexTip, () => {
            start();
            restore();
        }, restore, purge, restore);
    });
};

const registerAppMaintenanceGroup = (tab: SettingTabBuilder) => {
    const group = tab.group("maintenance", window.scribli.languages.configGroupMaintenance);

    group.button({
        id: "reloadUI",
        title: window.scribli.languages.reloadUI,
        desc: window.scribli.languages.reloadUITip,
        label: window.scribli.languages.reloadUI,
        icon: "iconRefresh",
        afterMount: (root) => {
            root.querySelector("#reloadUI")?.addEventListener("click", () => {
                fetchPost("/api/ui/reloadUI", {});
            });
        },
    });
    group.button({
        id: "vacuumDataIndex",
        title: window.scribli.languages.vacuumDataIndex,
        desc: window.scribli.languages.vacuumDataIndexTip,
        label: window.scribli.languages.vacuumDataIndex,
        icon: "iconRefresh",
        afterMount: mountMaintenance("vacuumDataIndex"),
    });
    group.button({
        id: "rebuildDataIndex",
        title: window.scribli.languages.rebuildDataIndex,
        desc: window.scribli.languages.rebuildDataIndexTip,
        label: window.scribli.languages.rebuildDataIndex,
        icon: "iconRefresh",
        afterMount: mountMaintenance("rebuildDataIndex"),
    });
    group.button({
        id: "clearTempFiles",
        title: window.scribli.languages.clearTempFiles,
        desc: window.scribli.languages.clearTempFilesTip,
        label: window.scribli.languages.purge,
        icon: "iconTrashcan",
        afterMount: mountMaintenance("clearTempFiles"),
    });
    group.button({
        id: "exportLog",
        title: window.scribli.languages.systemLog,
        desc: window.scribli.languages.systemLogTip,
        label: window.scribli.languages.export,
        icon: "iconUpload",
        afterMount: mountExport("exportLog"),
    });
};

export const registerAppTab = (tab: SettingTabBuilder) => {
    registerAppGeneralGroup(tab);
    registerAppDataGroup(tab);
    registerAppMaintenanceGroup(tab);
    tab.group("storage", window.scribli.languages.workspaceStorage).slot({
        key: "workspaceStorage",
        keywords: [window.scribli.languages.workspaceStorage, window.scribli.languages.assets],
        html: () => `<div class="b3-label config-item"><div data-type="workspace-storage"><div class="fn__flex"><div class="fn__flex-1 fn__flex-center ft__smaller ft__breakword" role="status" aria-live="polite">${window.scribli.languages.storagePrompt}</div><span class="fn__space"></span><button type="button" class="b3-button b3-button--outline fn__flex-center">${window.scribli.languages.refresh}</button></div><div class="fn__hr"></div><div data-storage-results></div></div></div>`,
        afterMount: mountWorkspaceStorage,
    });
};
