import {fetchSyncPost} from "../../util/fetch";
import {escapeHtml} from "../../util/escape";

const formatSize = (bytes: number) => {
    const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
    let index = 0;
    while (bytes >= 1024 && index < units.length - 1) { bytes /= 1024; index++; }
    return `${bytes.toLocaleString(undefined, {maximumFractionDigits: index ? 2 : 0})} ${units[index]}`;
};

export const mountWorkspaceStorage = (root: HTMLElement) => {
    const panel = root.querySelector<HTMLElement>("[data-type=workspace-storage]");
    const button = panel.querySelector<HTMLButtonElement>("button");
    const status = panel.querySelector<HTMLElement>("[role=status]");
    const output = panel.querySelector<HTMLElement>("[data-storage-results]");
    const lang = window.scribli.languages;
    const load = async () => {
        if (panel.hasAttribute("aria-busy")) return;
        panel.setAttribute("aria-busy", "true");
        button.setAttribute("aria-disabled", "true");
        status.textContent = lang.loading;
        try {
            const response = await fetchSyncPost("/api/system/getWorkspaceStorage", {}, undefined, true);
            if (response.code !== 0) { throw new Error(response.msg); }
            if (!panel.isConnected) { return; }
            const stats = response.data as {directories: Record<string, number>; assetsSize: number; totalSize: number; calculatedAt: number};
            const names: Record<string, string> = {data: window.scribli.languages.storageData, repo: window.scribli.languages.dataSnapshot,
                history: window.scribli.languages.history, temp: window.scribli.languages.storageTemporary, conf: window.scribli.languages.config, other: window.scribli.languages.storageOther};
            const groups = Object.keys(names);
            const valid = (n: number) => Number.isSafeInteger(n) && n >= 0;
            if (!valid(stats?.totalSize) || !valid(stats.assetsSize) || !groups.every(key => valid(stats.directories?.[key])) ||
                stats.assetsSize > stats.directories.data || groups.reduce((sum, key) => sum + stats.directories[key], 0) !== stats.totalSize ||
                !valid(stats.calculatedAt) || !Number.isFinite(new Date(stats.calculatedAt).getTime())) {
                throw new Error(lang.storageInvalid);
            }
            const size = (bytes: number) => `<span title="${bytes.toLocaleString()} B" data-bytes="${bytes}">${formatSize(bytes)}</span>`;
            output.innerHTML = `<div class="fn__flex"><strong class="fn__flex-1">${lang.total}</strong><strong>${size(stats.totalSize)}</strong></div>` +
                groups.map(key => `<div class="fn__flex" data-directory="${key}"><span class="fn__flex-1">${escapeHtml(names[key])}</span>${size(stats.directories[key])}</div>`).join("") +
                `<div class="fn__hr"></div><div class="ft__smaller">${lang.storageAssetsIncluded}: ${size(stats.assetsSize)}</div>`;
            status.textContent = `${lang.storageMeasured}: ${new Date(stats.calculatedAt).toLocaleString()}`;
            button.textContent = lang.refresh;
        } catch (error) {
            if (!panel.isConnected) return;
            status.textContent = `${error instanceof Error && error.message || lang.failed}${output.childElementCount ? " " + lang.storagePrevious : ""}`;
            button.textContent = lang.retry;
        } finally {
            panel.removeAttribute("aria-busy");
            button.removeAttribute("aria-disabled");
        }
    };
    button.addEventListener("click", () => { void load(); });
};
