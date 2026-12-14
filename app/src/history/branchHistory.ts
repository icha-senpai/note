import {Dialog} from "../dialog";
import {fetchSyncPost} from "../util/fetch";
import {openBranches, type BranchRow} from "./branches";
import type {IDocVersionRef} from "./docDiffCore";

export const reviewEarlierText = async (notebook: string, id: string, version: IDocVersionRef) => {
    const l = window.scribli.languages;
    const context = {notebook, document: id, version};
    const close = (event: CustomEvent<string>) => {
        if (event.detail === notebook) dialog.destroy();
    };
    const dialog = new Dialog({
        title: l.branchHistoryReview, width: "min(780px, 94vw)",
        content: `<div class="b3-dialog__content history__restore">
            <strong></strong><p>${l.branchHistoryHelp}</p>
            <input class="b3-text-field fn__block" maxlength="80" aria-label="${l.branchName}" placeholder="${l.branchName}">
            <div data-choices style="max-height:45vh;overflow:auto"></div>
            <div role="status">${l.loading}</div>
        </div><div class="b3-dialog__action"><button class="b3-button" disabled>${l.branchHistoryStage}</button></div>`,
        destroyCallback: () => window.removeEventListener("scribli:closeNotebook", close),
    });
    window.addEventListener("scribli:closeNotebook", close);
    const root = dialog.element;
    root.querySelector(".history__restore strong").textContent = version.label;
    const choices = root.querySelector("[data-choices]");
    const name = root.querySelector<HTMLInputElement>(".history__restore input");
    const save = root.querySelector<HTMLButtonElement>(".b3-dialog__action button");
    const status = root.querySelector("[role=status]");
    const selected = new Set<string>();
    const update = () => {
        save.disabled = !selected.size || !name.value.trim();
        save.textContent = `${l.branchHistoryStage} (${selected.size})`;
    };
    try {
        const preview = await fetchSyncPost("/api/history/previewBranchRestore", context);
        if (!root.isConnected) return;
        if (preview.code || !preview.data) throw new Error(preview.msg || l.historyMissingVersion);
        status.textContent = "";
        for (const row of preview.data.blocks as BranchRow[]) {
            const label = document.createElement("label");
            label.className = "fn__block";
            const check = document.createElement("input");
            check.type = "checkbox";
            check.onchange = () => {
                if (check.checked) selected.add(row.id);
                else selected.delete(row.id);
                update();
            };
            label.append(check, row.action === "insert" ? l.branchHistoryCopy : l.currentVer);
            if (row.action !== "insert") {
                const current = document.createElement("del");
                current.className = "fn__block";
                current.textContent = row.current;
                label.append(current);
            }
            const proposed = document.createElement("ins");
            proposed.className = "fn__block";
            proposed.style.whiteSpace = "pre-wrap";
            proposed.textContent = row.proposed || l.empty;
            label.append(proposed);
            choices.append(label, document.createElement("hr"));
        }
        name.oninput = update;
        name.focus();
        save.onclick = async () => {
            root.inert = true;
            try {
                const result = await fetchSyncPost("/api/history/createBranch", {...context, name: name.value,
                    revision: preview.data.revision, selected: Array.from(selected)});
                if (!root.isConnected) return;
                if (result.code || !result.data) throw new Error(result.msg || l.historyMissingVersion);
                dialog.destroy();
                openBranches(id, notebook, result.data.branch);
            } catch (error) {
                status.textContent = error.message;
            } finally {
                root.inert = false;
            }
        };
    } catch (error) {
        status.textContent = error.message;
    }
};
