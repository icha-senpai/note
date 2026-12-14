import {Dialog} from "../dialog";
import {fetchSyncPost} from "../util/fetch";

interface Checkpoint {
    id: string;
    name: string;
    unavailable: boolean;
}

export const openBranchCheckpoints = (notebook: string, document: string,
                                      recover: (values: {checkpoint: string; name: string; snapshot: string}) => Promise<boolean>) => {
    const lang = window.scribli.languages;
    let closed = false;
    let page = 0;
    const lock = (event: CustomEvent<string>) => {
        if (event.detail === notebook && !closed) dialog.destroy();
    };
    const dialog = new Dialog({
        title: lang.branchCheckpoints,
        width: "min(570px, 92vw)",
        content: `<div class="b3-dialog__content">
            <label>${lang.branchSource}<select class="b3-select fn__block"><option value="">${lang.branchSynced}</option></select></label>
            <button class="b3-button b3-button--text">${lang.localSnapshot}</button>
            <div class="fn__hr"></div>
            <label>${lang.branchCheckpoints}<select class="b3-select fn__block"></select></label>
            <div class="fn__hr"></div>
            <input class="b3-text-field fn__block" placeholder="${lang.branchName}" maxlength="80">
            <div role="status"></div>
        </div><div class="b3-dialog__action"><button class="b3-button" disabled>${lang.branchRecoverCopy}</button></div>`,
        destroyCallback: () => {
            closed = true;
            window.removeEventListener("scribli:closeNotebook", lock);
        },
    });
    window.addEventListener("scribli:closeNotebook", lock);
    const root = dialog.element;
    const [source, checkpoint] = Array.from(root.querySelectorAll("select"));
    const name = root.querySelector("input");
    const more = root.querySelector<HTMLButtonElement>(".b3-dialog__content button");
    const submit = root.querySelector<HTMLButtonElement>(".b3-dialog__action button");
    const status = root.querySelector("[role=status]");
    const update = () => {
        submit.disabled = !name.value.trim() || !checkpoint.value || checkpoint.selectedOptions[0]?.disabled;
    };
    const load = async (snapshots: boolean) => {
        root.inert = true;
        status.textContent = lang.loading;
        try {
            if (!snapshots) checkpoint.replaceChildren();
            const response = snapshots ? await fetchSyncPost("/api/repo/getRepoSnapshots", {page: page + 1}) :
                await fetchSyncPost("/api/history/listBranchCheckpoints", {notebook, document, snapshot: source.value});
            if (closed) return;
            if (response.code || !response.data) throw new Error(response.msg || lang.historyMissingVersion);
            const data = response.data;
            status.textContent = "";
            if (snapshots) {
                for (const item of data.snapshots || []) source.add(new Option(`${item.hCreated} - ${item.memo}`, item.id));
                more.hidden = ++page >= data.pageCount;
                more.textContent = lang.loadMore;
                if (source.options.length === 1) status.textContent = lang.emptyContent;
            } else {
                for (const item of data.checkpoints as Checkpoint[]) {
                    const option = new Option(`${item.id} - ${item.unavailable ? lang.branchUnavailable : item.name}`, item.id);
                    option.disabled = !!item.unavailable;
                    checkpoint.add(option);
                }
                if (!checkpoint.options.length) status.textContent = lang.emptyContent;
            }
        } catch (error) {
            status.textContent = error.message;
        } finally {
            root.inert = false;
            update();
        }
    };
    name.oninput = checkpoint.onchange = update;
    more.onclick = () => load(true);
    source.onchange = () => load(false);
    submit.onclick = async () => {
        root.inert = true;
        try {
            if (await recover({checkpoint: checkpoint.value, snapshot: source.value, name: name.value}) && !closed) dialog.destroy();
        } catch (error) {
            status.textContent = error.message;
        } finally {
            root.inert = false;
        }
    };
    void load(false);
};
