import {Dialog} from "../dialog";
import {showMessage} from "../dialog/message";
import {escapeAttr, escapeHtml} from "../util/escape";
import {fetchSyncPost} from "../util/fetch";

interface IObsidianAnalysis {
    layouts?: number;
    canvasBoards?: number;
    evernoteBooks?: string[];
    previousImports?: string[];
    export?: boolean;
    studyCards?: number;
    studyTyped?: number;
    studyHints?: number;
    studyReviews?: number;
    studyPaused?: number;
    studyBuried?: number;
    tables?: string[];
    properties?: Array<{name: string; type: string}>;
    propertyRows?: number;
    vaultName: string;
    notebookName: string;
    markdownCount: number;
    syntheticParentCount: number;
    nameAdjustmentCount: number;
    importableAssetCount: number;
    importableAssetSize: number;
    unreferencedFileCount: number;
    wikiLinkCount: number;
    embedCount: number;
    blockIDCount: number;
    footnoteCount: number;
    commentCount: number;
    missingCount: number;
    ambiguousCount: number;
    unsupportedCount: number;
    skippedHiddenCount: number;
    skippedLinkCount: number;
    skippedSpecialCount: number;
    skippedNestedVaultCount: number;
    warnings: string[];
}

interface IObsidianResult {
    notebookName: string;
    markdownCount: number;
    syntheticParentCount: number;
    importedAttachmentCount: number;
    convertedLinkCount: number;
    convertedEmbedCount: number;
    convertedFootnoteCount: number;
    preservedCommentCount: number;
    preservedUnresolvedCount: number;
    skippedPathCount: number;
    incomplete: boolean;
}

interface IObsidianTask {
    taskID: string;
    state: string;
    progress: number;
    error?: string;
    analysis?: IObsidianAnalysis;
    result?: IObsidianResult;
}

const terminalStates = ["ready", "completed", "failed", "cancelled"];
const cancellableStates = ["queued", "analyzing", "ready", "revalidating", "staging"];

const formatSize = (size: number) => {
    if (size < 1024) {
        return `${size} B`;
    }
    if (size < 1024 * 1024) {
        return `${(size / 1024).toFixed(1)} KiB`;
    }
    return `${(size / 1024 / 1024).toFixed(1)} MiB`;
};

const formatStats = (template: string, values: Record<string, string | number>) => {
    return Object.entries(values).reduce((result, [key, value]) => {
        return result.replace(`\${${key}}`, value.toString());
    }, template);
};

const formatNonZeroStats = (template: string, counts: number[], values: Record<string, string | number>) => {
    return template.split(window.scribli.languages.obsidianStatsSeparator)
        .filter((_, index) => counts[index] > 0)
        .map((item) => formatStats(item, values))
        .join(window.scribli.languages.obsidianStatsSeparator);
};

const formatBasicStats = (analysis: IObsidianAnalysis) => formatNonZeroStats(
    window.scribli.languages.obsidianBasicStats,
    [analysis.markdownCount, analysis.importableAssetCount],
    {
        markdown: analysis.markdownCount,
        assets: window.scribli.languages.assets,
        count: analysis.importableAssetCount,
        size: formatSize(analysis.importableAssetSize),
    });

const formatSyntaxStats = (analysis: IObsidianAnalysis) => formatNonZeroStats(
    window.scribli.languages.obsidianSyntaxStats,
    [analysis.wikiLinkCount, analysis.embedCount, analysis.blockIDCount, analysis.footnoteCount, analysis.commentCount],
    {
        wikiLink: analysis.wikiLinkCount,
        embed: analysis.embedCount,
        blockID: analysis.blockIDCount,
        footnote: analysis.footnoteCount,
        comment: analysis.commentCount,
    });

const cancelTask = (taskID: string) => {
    return fetchSyncPost("/api/import/cancelObsidianVaultTask", {taskID});
};

const pollTask = async (taskID: string, onUpdate: (task: IObsidianTask) => void) => {
    while (true) {
        const response = await fetchSyncPost("/api/import/getObsidianVaultTask", {taskID});
        if (response.code !== 0) {
            return undefined;
        }
        const task = response.data as IObsidianTask;
        onUpdate(task);
        if (terminalStates.includes(task.state)) {
            return task;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 800));
    }
};

const showProgress = async (taskID: string, importing: boolean) => {
    let taskState = "";
    let cancelled = false;
    const dialog = new Dialog({
        title: window.scribli.languages.obsidianVaultImport,
        content: `<div class="b3-dialog__content">
    <div style="display: flex;align-items: center;gap: 8px">
        <svg class="fn__rotate" style="display: block;flex: none;height: 16px;width: 16px"><use xlink:href="#iconRefresh"></use></svg>
        <span data-type="status">${window.scribli.languages[importing ? "obsidianImporting" : "obsidianAnalyzing"]}</span>
    </div>
    <div class="fn__hr"></div>
    <div class="b3-progress"><div class="b3-progress__bar" style="width: 0"></div></div>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel" data-type="cancel">${window.scribli.languages.cancel}</button>
</div>`,
        width: "480px",
        disableClose: true,
    });
    dialog.element.querySelector('[data-type="cancel"]').addEventListener("click", async () => {
        if (taskState && !cancellableStates.includes(taskState)) {
            return;
        }
        cancelled = true;
        await cancelTask(taskID);
    });
    const task = await pollTask(taskID, (updatedTask) => {
        taskState = updatedTask.state;
        const progressElement = dialog.element.querySelector(".b3-progress__bar") as HTMLElement;
        progressElement.style.width = `${updatedTask.progress}%`;
        const cancelElement = dialog.element.querySelector('[data-type="cancel"]') as HTMLButtonElement;
        cancelElement.disabled = !cancellableStates.includes(updatedTask.state);
    });
    dialog.destroy();
    if (cancelled || !task) {
        return undefined;
    }
    return task;
};

const showFailure = (task: IObsidianTask) => {
    if (!task.result?.incomplete) {
        showMessage(task.error || window.scribli.languages.obsidianImportFailed, 0, "error");
        return;
    }
    new Dialog({
        title: window.scribli.languages.obsidianImportFailed,
        content: `<div class="b3-dialog__content">
    <div class="ft__breakword">${escapeHtml(task.error || window.scribli.languages.obsidianImportFailed)}</div>
    <div class="fn__hr"></div>
    <div class="b3-label">${escapeHtml(task.result.notebookName)}</div>
</div>`,
        width: "520px",
    });
};

const showConfirmation = (taskID: string, analysis: IObsidianAnalysis, onComplete?: () => void) => {
    const skippedCount = analysis.skippedHiddenCount + analysis.skippedLinkCount + analysis.skippedSpecialCount + analysis.skippedNestedVaultCount;
    const warnings = analysis.warnings || [];
    const basicStats = formatBasicStats(analysis);
    const syntaxStats = formatSyntaxStats(analysis);
    const issues = [
        analysis.missingCount > 0 ? window.scribli.languages.obsidianMissingTargets.replace("${count}", analysis.missingCount.toString()) : "",
        analysis.ambiguousCount > 0 ? window.scribli.languages.obsidianAmbiguousTargets.replace("${count}", analysis.ambiguousCount.toString()) : "",
        analysis.unsupportedCount > 0 ? window.scribli.languages.obsidianUnsupportedTargets.replace("${count}", analysis.unsupportedCount.toString()) : "",
    ].filter(Boolean);
    const dialog = new Dialog({
        title: window.scribli.languages.obsidianVaultImport,
        content: `<div class="b3-dialog__content">
    <div class="b3-label">${analysis.export ? window.scribli.languages.importNotebookHint : window.scribli.languages.obsidianCompatibilityTip}</div>
    ${analysis.layouts ? `<div class="b3-label">${window.scribli.languages.importOneNoteLayouts}: ${analysis.layouts}</div>` : ""}
    ${analysis.canvasBoards ? `<div class="b3-label">${window.scribli.languages.importCanvasBoards}: ${analysis.canvasBoards}</div>` : ""}
    ${analysis.evernoteBooks?.length ? `<details class="b3-label"><summary>${window.scribli.languages.importEvernoteBooks}: ${analysis.evernoteBooks.length}</summary><div class="b3-label__text">${analysis.evernoteBooks.map(name => escapeHtml(name)).join("<br>")}</div></details>` : ""}
    ${analysis.studyCards ? `<div class="b3-label">${window.scribli.languages.importAnkiHint} (${analysis.studyCards} / ${analysis.studyReviews || 0})</div>` : ""}
    ${analysis.studyTyped || analysis.studyHints ? `<div class="b3-label">${window.scribli.languages.importAnkiPrompts} (${analysis.studyTyped || 0} / ${analysis.studyHints || 0})</div>` : ""}
    ${analysis.studyPaused || analysis.studyBuried ? `<div class="b3-label">${window.scribli.languages.importAnkiPaused} (${analysis.studyPaused || 0} / ${analysis.studyBuried || 0})</div>` : ""}
    ${analysis.previousImports?.length ? `<label class="b3-label"><input type="checkbox" data-type="repeat-import"> ${window.scribli.languages.importDuplicate}<div class="b3-label__text">${analysis.previousImports.map(name => escapeHtml(name)).join(", ")}</div></label>` : ""}
    ${analysis.properties?.length ? `<div class="b3-label">${window.scribli.languages.importProperties} (${analysis.propertyRows})<div class="b3-label__text">${analysis.properties.map(p => escapeHtml(`${p.name} (${p.type})`)).join(", ")}</div></div>` : ""}
    ${analysis.tables?.length ? `<div class="b3-label">${window.scribli.languages.importZipTables}<div class="b3-label__text">${analysis.tables.map(s => escapeHtml(s)).join("<br>")}</div></div>` : ""}
    <div class="b3-label">${escapeHtml(analysis.vaultName)}${basicStats ? `<div>${escapeHtml(basicStats)}</div>` : ""}</div>
    ${syntaxStats ? `<div class="b3-label">${escapeHtml(syntaxStats)}</div>` : ""}
    ${issues.length > 0 ? `<div class="b3-label">${window.scribli.languages.obsidianIssueSummary}<div class="b3-label__text">${issues.join("<br>")}</div></div>` : ""}
    ${warnings.length > 0 ? `<div class="b3-label">${window.scribli.languages.obsidianUnreadableFiles.replace("${count}", warnings.length.toString())}<div class="b3-label__text">${warnings.map((item) => escapeHtml(item)).join("<br>")}</div></div>` : ""}
    ${skippedCount > 0 ? `<div class="b3-label">${window.scribli.languages.obsidianSkippedSummary.replace("${count}", skippedCount.toString())}</div>` : ""}
    ${analysis.unreferencedFileCount > 0 ? `<div class="b3-label">${window.scribli.languages.obsidianUnreferencedTip.replace("${count}", analysis.unreferencedFileCount.toString())}</div>` : ""}
    <label class="b3-label" style="display: flex;align-items: center"><span style="white-space: nowrap">${window.scribli.languages.newNotebook}</span><span class="fn__space"></span><input class="b3-text-field fn__flex-1" data-type="notebook-name" value="${escapeAttr(analysis.notebookName)}"></label>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel" data-type="cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text" data-type="confirm">${window.scribli.languages.import}</button>
        </div>`,
        width: "620px",
        destroyCallback: () => {
            if (!dialog.data?.confirmed) {
                cancelTask(taskID);
            }
        },
    });
    dialog.element.querySelector('[data-type="cancel"]').addEventListener("click", () => dialog.destroy());
    const repeat = dialog.element.querySelector<HTMLInputElement>('[data-type="repeat-import"]');
    const confirm = dialog.element.querySelector<HTMLButtonElement>('[data-type="confirm"]');
    if (repeat) {
        confirm.disabled = true;
        repeat.onchange = () => {confirm.disabled = !repeat.checked;};
    }
    confirm.addEventListener("click", async () => {
        const nameElement = dialog.element.querySelector('[data-type="notebook-name"]') as HTMLInputElement;
        const notebookName = nameElement.value.trim();
        if (!notebookName) {
            nameElement.focus();
            return;
        }
        dialog.data = {confirmed: true};
        dialog.destroy();
        const response = await fetchSyncPost("/api/import/startObsidianVaultImport", {
            taskID,
            notebookName,
            allowDuplicate: Boolean(repeat?.checked),
        });
        if (response.code !== 0) {
            return;
        }
        const task = await showProgress(taskID, true);
        if (task?.state === "completed" && task.result) {
            showMessage(window.scribli.languages.imported);
            onComplete?.();
        } else if (task?.state === "failed") {
            showFailure(task);
        }
    });
};

export const importObsidianVault = async (localPath: string, onComplete?: () => void) => {
    const response = await fetchSyncPost("/api/import/startObsidianVaultAnalysis", {localPath});
    if (response.code !== 0) {
        return;
    }
    const startedTask = response.data as IObsidianTask;
    const task = await showProgress(startedTask.taskID, false);
    if (task?.state === "ready" && task.analysis) {
        showConfirmation(task.taskID, task.analysis, onComplete);
    } else if (task?.state === "failed") {
        showFailure(task);
    }
};
