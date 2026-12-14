import * as dayjs from "dayjs";
import {Dialog} from "../dialog";
import type {App} from "../index";
import {fetchSyncPost} from "../util/fetch";
import {showDocVersionDiff} from "./docDiff";
import {reviewEarlierText} from "./branchHistory";
import {findPreviousHistoryTime, type IDocVersionRef} from "./docDiffCore";

export const openVersionPicker = (app: App, id: string, notebook: string, selected?: string, op = "all") => {
    const lang = window.scribli.languages;
    const dialog = new Dialog({
        title: lang.compare,
        width: "min(520px, 94vw)",
        content: `<div class="b3-dialog__content">
    <label>${lang.historyBase}<select class="b3-select fn__block"></select></label>
    <div class="fn__hr"></div>
    <label>${lang.historyVersion}<select class="b3-select fn__block"></select></label>
    <div class="fn__hr"></div>
    <button class="b3-button b3-button--text" data-action="history">${lang.fileHistory}</button>
    <button class="b3-button b3-button--text" data-action="snapshots">${lang.localSnapshot}</button>
    <div role="status" class="ft__on-surface"></div>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--outline" data-action="recoverText">${lang.branchHistoryReview}</button>
    <button class="b3-button b3-button--outline" data-action="previous">${lang.historyPrevious}</button>
    <button class="b3-button" data-action="compare">${lang.compare}</button>
</div>`,
    });
    const root = dialog.element;
    const [base, other] = Array.from(root.querySelectorAll<HTMLSelectElement>("select"));
    const status = root.querySelector("[role=status]");
    const button = (action: string) => root.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
    const versions = new Map<string, IDocVersionRef>();
    const current = {type: "current", id, notebook, label: lang.currentVer, created: Number.MAX_SAFE_INTEGER} as IDocVersionRef;
    const add = (key: string, ref: IDocVersionRef) => {
        if (versions.has(key)) return;
        versions.set(key, ref);
        for (const select of [base, other]) select.add(new Option(ref.label, key));
    };
    const addHistory = (time: string) => {
        const created = Number(time) * 1000;
        add(time, {type: "history", id: time, created, label: `${lang.fileHistory} - ${dayjs(created).format("YYYY-MM-DD HH:mm:ss")}`});
    };
    add("current", current);
    if (selected) {
        addHistory(selected);
        base.value = selected;
    }
    let busy = false;
    let historyPage = 0;
    let snapshotPage = 0;
    const update = () => {
        base.disabled = other.disabled = busy;
        button("compare").disabled = busy || base.value === other.value;
        button("previous").disabled = busy || versions.get(base.value).type !== "history";
        button("recoverText").disabled = busy || versions.get(base.value).type === "current" || !notebook || window.scribli.config.readonly;
        button("history").disabled = button("snapshots").disabled = busy;
    };
    base.onchange = other.onchange = update;
    const run = async (action: () => Promise<void>) => {
        busy = true;
        update();
        status.textContent = lang.loading;
        try {
            await action();
            if (status.textContent === lang.loading) status.textContent = "";
        } catch (error) {
            status.textContent = error instanceof Error ? error.message : lang.historyMissingVersion;
        } finally {
            busy = false;
            update();
        }
    };
    const read = async (url: string, args: Record<string, unknown>) => {
        const response = await fetchSyncPost(url, args);
        if (response.code !== 0 || !response.data) throw new Error(response.msg || lang.historyMissingVersion);
        return response.data;
    };
    const history = (page: number) => read("/api/history/searchHistory", {type: 3, query: id, page, op: "all"});
    button("history").onclick = () => run(async () => {
        const data = await history(historyPage + 1);
        data.histories.forEach(addHistory);
        if (!selected && !historyPage && data.histories.length) base.value = data.histories[0];
        button("history").hidden = ++historyPage >= data.pageCount;
        button("history").textContent = `${lang.loadMore}: ${lang.fileHistory}`;
        if (!data.histories.length) status.textContent = lang.historyNoPrevious;
    });
    // Repository search scans local indexes, so defer it until explicitly requested.
    button("snapshots").onclick = () => run(async () => {
        const data = await read("/api/repo/searchRepoFile", {keyword: id, page: snapshotPage + 1});
        const before = versions.size;
        for (const file of data.files) {
            if (!file.path.endsWith(`/${id}.sy`)) continue;
            const key = `snapshot:${file.fileID}`;
            add(key, {type: "snapshot", id: file.fileID, snapshot: file.indexID, created: file.updated,
                label: `${lang.localSnapshot} - ${dayjs(file.updated).format("YYYY-MM-DD HH:mm:ss")} (${file.indexID.slice(0, 7)})`});
            if (base.value === "current" && other.value === "current") base.value = key;
        }
        button("snapshots").hidden = ++snapshotPage >= data.pageCount;
        button("snapshots").textContent = `${lang.loadMore}: ${lang.localSnapshot}`;
        if (versions.size === before) status.textContent = lang.emptyContent;
    });
    const resolve = async (ref: IDocVersionRef) => {
        if (ref.type !== "history") return ref;
        const data = await read("/api/history/getHistoryItems", {type: 3, query: id, created: ref.id, op: ref.id === selected ? op : "all"});
        const item = data.items.find((entry: {path: string}) => entry.path.endsWith(`/${id}.sy`));
        if (!item) throw new Error(lang.historyMissingVersion);
        return {...ref, path: item.path};
    };
    const compare = async (first: string, second: string) => {
        const [a, b] = await Promise.all([resolve(versions.get(first)), resolve(versions.get(second))]);
        if (root.isConnected) showDocVersionDiff(app, a, b);
    };
    button("compare").onclick = () => run(() => compare(base.value, other.value));
    button("recoverText").onclick = () => run(async () => {
        const ref = await resolve(versions.get(base.value));
        if (root.isConnected) await reviewEarlierText(notebook, id, ref);
    });
    button("previous").onclick = () => run(async () => {
        const previous = await findPreviousHistoryTime(base.value, history, () => root.isConnected);
        if (!previous) {
            status.textContent = lang.historyNoPrevious;
            return;
        }
        addHistory(previous);
        other.value = previous;
        await compare(previous, base.value);
    });
    button("history").click();
};
