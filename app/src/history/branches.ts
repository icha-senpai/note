import {Dialog} from "../dialog";
import {confirmDialog} from "../dialog/confirmDialog";
import {fetchSyncPost} from "../util/fetch";
import {openBranchEditor, openBranchManuscript} from "./branchEditor";
import {openBranchCheckpoints} from "./branchCheckpoints";
import {openBranchResource, type ResourceRef} from "./branchResource";
import {branchDiscussion, type BranchThread} from "./branchDiscussion";

export interface BranchRow {
    threads?: BranchThread[];
    resources?: ResourceRef[];
    forks?: Array<ResourceRef & {hash: string}>;
    id: string;
    base: string;
    proposed: string;
    current: string;
    kind: string;
    format?: string;
    baseFormat?: string;
    action?: string;
    after?: string;
    parent?: string;
    target?: string;
    currentParent?: string;
    currentSignature?: string;
    currentPrevious?: string;
    state: "unchanged" | "pending" | "applied" | "conflict" | "unavailable";
}

interface BranchResult {
    activity?: Array<{at: string; source: string; action: string; blocks?: string[]}>;
    checkpoint?: string;
    branches: Record<string, string>;
    revision: string;
    branch: string;
    blocks: BranchRow[];
    archived: Record<string, boolean>;
    requested: string[] | null;
    reviews: Record<string, number>;
}

interface Draft {
    target?: string;
    action: string;
    format: string;
    text: string;
    after: string;
}

export const openBranches = (documentID: string, notebook: string, initialBranch = "", focusBlock = "") => {
    const lang = window.scribli.languages;
    const labels = {unchanged: lang.branchUnchanged, pending: lang.branchPending, applied: lang.branchApplied,
        conflict: lang.branchConflict, unavailable: lang.branchUnavailable};
    let closed = false;
    const onClose = (event: CustomEvent<string>) => {
        if (event.detail !== notebook) return;
        closed = true;
        root.replaceChildren();
        edits.clear();
        inserted.length = 0;
        result = undefined;
        dialog.destroy();
    };
    const onEscape = (event: KeyboardEvent) => {
        if (event.key === "Escape" && window.scribli.dialogs.at(-1) === dialog) {
            event.preventDefault();
            event.stopImmediatePropagation();
            close();
        }
    };
    const dialog = new Dialog({
        title: lang.documentBranches,
        width: "min(1080px, 94vw)",
        height: "80vh",
        disableClose: true,
        destroyCallback: () => {
            closed = true;
            window.removeEventListener("scribli:closeNotebook", onClose);
            window.removeEventListener("keydown", onEscape, true);
        },
        content: `<div class="history__branches fn__flex-column">
    <div class="block__icons">
        <select class="b3-select" aria-label="${lang.documentBranches}"></select>
        <button class="b3-button b3-button--text" data-action="refresh">${lang.refresh}</button>
        <span class="fn__flex-1"></span>
        <input class="b3-text-field" maxlength="80" placeholder="${lang.branchName}" aria-label="${lang.branchName}">
        <button class="b3-button b3-button--outline" data-action="create">${lang.branchCreate}</button>
        <button class="b3-button b3-button--text" data-action="rename">${lang.rename}</button>
        <button class="b3-button b3-button--text" data-action="duplicate">${lang.duplicate}</button>
        <button class="b3-button b3-button--text" data-action="archive">${lang.branchArchive}</button>
    </div>
    <div class="ft__on-surface">${lang.branchHelp}</div>
    <div class="block__icons">
        <button class="b3-button b3-button--outline" data-action="insert">${lang.branchInsert}</button>
        <button class="b3-button b3-button--outline" data-action="manuscript">${lang.branchManuscript}</button>
        <button class="b3-button b3-button--text" data-action="rebase">${lang.branchRebase}</button>
        <button class="b3-button b3-button--text" data-action="checkpoint">${lang.branchCheckpoint}</button>
        <button class="b3-button b3-button--text" data-action="checkpoints">${lang.branchCheckpoints}</button>
        <button class="b3-button b3-button--text" data-action="discard">${lang.branchUnsaved}</button>
        <span class="fn__flex-1"></span>
        <button class="b3-button b3-button--text" data-action="reject">${lang.branchReject}</button>
        <button class="b3-button b3-button--text" data-action="request">${lang.branchRequest}</button>
    </div>
    <details hidden><summary>${lang.branchActivity}</summary><ol></ol></details>
    <div class="history__branch-list fn__flex-1"></div>
    <div role="status"></div>
    <div class="block__icons">
        <label><input type="checkbox" class="b3-switch"> ${lang.branchOnlyChanges}</label>
        <select class="b3-select" data-threads aria-label="${lang.branchThreadFilter}">
            <option value="">${lang.branchAllBlocks}</option>
            <option value="open">${lang.branchOpenThreads}</option>
            <option value="suggest">${lang.branchSuggestions}</option>
            <option value="stale">${lang.branchStaleThreads}</option>
            <option value="closed">${lang.branchClosedThreads}</option>
        </select>
        <span class="fn__flex-1"></span>
        <button class="b3-button b3-button--text" data-action="close">${lang.close}</button>
        <button class="b3-button b3-button--outline" data-action="save">${lang.branchSave}</button>
        <button class="b3-button" data-action="merge">${lang.branchAccept}</button>
    </div>
</div>`,
    });
    window.addEventListener("scribli:closeNotebook", onClose);
    window.addEventListener("keydown", onEscape, true);
    const root = dialog.element.querySelector<HTMLElement>(".history__branches");
    const select = root.querySelector("select");
    const name = root.querySelector<HTMLInputElement>(".b3-text-field");
    const list = root.querySelector<HTMLElement>(".history__branch-list");
    const status = root.querySelector("[role=status]");
    const onlyChanges = root.querySelector<HTMLInputElement>(".b3-switch");
    const threadFilter = root.querySelector<HTMLSelectElement>("[data-threads]");
    const button = (action: string) => root.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
    let result: BranchResult;
    let busy = false;
    const edits = new Map<string, Draft>();
    const inserted: BranchRow[] = [];
    let serial = 0;
    const selected = new Set<string>();
    let discussion = "";
    const archived = () => result?.archived[result.branch];
    const update = () => {
        const dirty = edits.size > 0;
        list.querySelectorAll<HTMLElement>(".branch-discussion").forEach(el => el.inert = dirty);
        select.disabled = dirty || !select.options.length;
        button("refresh").disabled = dirty;
        button("create").disabled = dirty || !name.value.trim();
        button("duplicate").disabled = !result?.branch || button("create").disabled;
        button("rename").disabled = archived() || button("duplicate").disabled;
        button("archive").disabled = dirty || !result?.branch;
        button("archive").textContent = archived() ? lang.restore : lang.branchArchive;
        button("insert").disabled = !result?.branch || archived();
        button("rebase").disabled = dirty || button("insert").disabled;
        button("manuscript").disabled = button("rebase").disabled;
        button("checkpoint").disabled = dirty || !result?.branch;
        button("checkpoints").disabled = dirty;
        root.querySelectorAll<HTMLButtonElement>("[data-fork]").forEach(item => {
            item.disabled = dirty || !!archived();
        });
        button("discard").disabled = !dirty;
        button("reject").disabled = dirty || !result?.requested?.length;
        button("save").disabled = !dirty || archived();
        button("merge").disabled = dirty || !selected.size || archived();
        button("request").disabled = button("merge").disabled;
        button("merge").hidden = !(window.require instanceof Function);
        onlyChanges.disabled = !result;
        root.querySelectorAll<HTMLButtonElement>("[data-resolve]").forEach(item => {
            item.disabled = archived() || edits.size > (edits.has(item.dataset.resolve) ? 1 : 0);
        });
        button("merge").textContent = `${lang.branchAccept} (${selected.size})`;
    };
    const render = () => {
        list.replaceChildren();
        const activity = root.querySelector("details");
        activity.hidden = !result.activity?.length;
        activity.querySelector("ol").replaceChildren(...(result.activity || []).slice().reverse().map(event => {
            const item = document.createElement("li");
            const label = event.action === "approve" ? lang.branchApprovalRecorded : event.action === "history" ? lang.branchHistoryRecorded : event.action;
            item.textContent = `${new Date(event.at).toLocaleString()} - ${event.source} - ${label}`;
            if (event.blocks?.length) item.textContent += ` (${event.blocks.join(", ")})`;
            return item;
        }));
        const rows = [...result.blocks, ...inserted];
        const live = result.blocks.filter(item => item.currentSignature);
        const parents = new Map(live.map(item => [item.id, item.currentParent]));
        const containers = live.filter(item => /^Node(List|ListItem|SuperBlock|Blockquote|Callout):/.test(item.kind));
        for (const row of rows) {
            const filter = threadFilter.value;
            if (filter && !edits.has(row.id) && !row.threads?.some(t => {
                if (filter === "closed") return t.state !== "open";
                return t.state === "open" && (filter === "open" || (filter === "suggest" && t.kind === "suggest") || (filter === "stale" && t.stale));
            })) continue;
            if (onlyChanges.checked && row.state === "unchanged" && !edits.has(row.id) && !row.threads?.length) continue;
            const fresh = row.id.startsWith("draft:");
            const draft = edits.get(row.id) || {action: row.action || "update", format: row.format || "text",
                after: row.after || "", text: row.proposed, target: row.target};
            const conflict = row.state === "conflict" || row.state === "unavailable";
            const container = row.baseFormat === "native";
            const section = document.createElement("section");
            section.dataset.state = row.state;
            section.innerHTML = `<div class="fn__flex">
                <label><input type="checkbox"> ${fresh ? lang.branchInsert : labels[row.state]}</label>
                <strong class="ft__primary">${result.requested?.includes(row.id) ? lang.branchReview : ""}</strong>
                <span class="fn__flex-1"></span>
                <select class="b3-select" aria-label="${lang.branchEdit}"></select>
                <select class="b3-select" aria-label="${lang.branchTarget}"></select>
                <select class="b3-select" aria-label="${lang.branchAfter}"></select>
                <select class="b3-select" aria-label="${lang.branchProposed}"></select>
                <button class="b3-button b3-button--text">${lang.branchRevert}</button>
                <button class="b3-button b3-button--outline" data-action="wysiwyg">${lang.wysiwyg}</button>
            </div>
            <div class="history__branch-values">
                <div>${lang.branchBase}<p></p></div>
                <div>${lang.currentVer}<p></p></div>
                <label>${lang.branchProposed}<textarea class="b3-text-field fn__block" rows="3"></textarea></label>
            </div>`;
            const [base, current] = Array.from(section.querySelectorAll("p"));
            base.textContent = row.base;
            current.textContent = row.current;
            const input = section.querySelector("textarea");
            input.value = draft.text;
            const [action, target, after, format] = Array.from(section.querySelectorAll("select"));
            if (row.action === "resource") action.add(new Option(lang.branchFork, "resource"));
            else if (row.action === "insert") action.add(new Option(lang.branchInsert, "insert"));
            else {
                action.add(new Option(lang.branchEdit, "update"));
                if (row.currentParent) {
                    action.add(new Option(lang.move, "move"));
                    action.add(new Option(lang.delete, "delete"));
                }
            }
            action.value = draft.action;
            format.add(new Option(lang.branchText, "text"));
            format.add(new Option(lang.branchMarkdown, "markdown"));
            format.value = draft.format;
            const visual = section.querySelector<HTMLButtonElement>('[data-action="wysiwyg"]');
            const position = () => {
                const show = ["insert", "move"].includes(action.value);
                target.hidden = after.hidden = !show;
                if (show && !target.options.length) {
                    const listItem = row.kind.startsWith("NodeListItem:");
                    if (!listItem) target.add(new Option(lang.branchRoot, documentID));
                    for (const item of containers) {
                        if (listItem !== item.kind.startsWith("NodeList:")) continue;
                        let ancestor = item.id;
                        while (ancestor && ancestor !== row.id) ancestor = parents.get(ancestor);
                        if (!ancestor) target.add(new Option(`${lang.branchTarget}: ${item.current.slice(0, 42)} (${item.id.slice(-7)})`, item.id));
                    }
                    const initial = draft.target || (row.action === "move" ? documentID : row.currentParent || documentID);
                    if (!Array.from(target.options).some(item => item.value === initial)) target.add(new Option(lang.branchRemoved, initial));
                    target.value = initial;
                }
                if (show && !after.options.length) {
                    const anchors = live.filter(item => item.currentParent === target.value);
                    if (action.value === "insert") {
                        anchors.push(...result.blocks.filter(item => item.action === "insert" && !item.currentSignature &&
                            (item.target || documentID) === target.value));
                    }
                    after.add(new Option(lang.branchFirst, ""));
                    anchors.filter(item => item.id !== row.id).forEach(item =>
                        after.add(new Option(`${lang.branchAfter}: ${(item.current || item.proposed).slice(0, 48)} (${item.id.slice(-7)})`, item.id)));
                    if (draft.after && target.value === (draft.target || documentID) && !anchors.some(item => item.id === draft.after)) {
                        after.add(new Option(lang.branchRemoved, draft.after));
                    }
                    if (target.value === (draft.target || documentID)) after.value = draft.after;
                }
                format.hidden = container || ["delete", "move", "resource"].includes(action.value);
                input.readOnly = format.hidden || archived();
                visual.hidden = input.readOnly;
            };
            position();
            if (container) input.placeholder = lang.branchContainer;
            action.disabled = target.disabled = after.disabled = format.disabled = !!archived();
            const check = section.querySelector("input");
            check.checked = selected.has(row.id);
            check.disabled = archived() || row.state !== "pending" || edits.has(row.id);
            check.onchange = () => {
                if (check.checked) selected.add(row.id);
                else selected.delete(row.id);
                update();
            };
            const change = () => {
                position();
                if (!fresh && input.value === row.proposed && action.value === (row.action || "update") &&
                    format.value === (row.format || "text") && (target.hidden || (target.value === (row.target || documentID) &&
                        after.value === (row.after || "")))) edits.delete(row.id);
                else edits.set(row.id, {action: action.value, text: input.value, format: format.value,
                    target: target.hidden ? "" : target.value, after: after.hidden ? "" : after.value});
                selected.delete(row.id);
                check.checked = false;
                check.disabled = row.state !== "pending" || edits.has(row.id);
                status.textContent = edits.size ? lang.branchDirty : "";
                update();
            };
            input.oninput = action.onchange = after.onchange = format.onchange = change;
            target.onchange = () => {
                after.replaceChildren();
                position();
                after.value = "";
                change();
            };
            visual.onclick = () => openBranchEditor(notebook, input.value, format.value === "markdown", row.kind, value => {
                format.value = "markdown";
                input.value = value;
                change();
            });
            const reset = section.querySelector("button");
            reset.disabled = !!archived();
            reset.onclick = () => {
                selected.delete(row.id);
                if (fresh) {
                    edits.delete(row.id);
                    inserted.splice(inserted.indexOf(row), 1);
                } else {
                    edits.set(row.id, {action: "reset", text: row.base, format: row.baseFormat || "text", after: ""});
                }
                status.textContent = edits.size ? lang.branchDirty : "";
                render();
            };
            if (draft.action === "reset") {
                action.add(new Option(lang.branchRevert, "reset"));
                action.value = "reset";
            }
            if (draft.action === "resource") {
                input.value = (row.forks || []).map(item => `${item.source}\nSHA-256: ${item.hash}`).join("\n\n");
                input.rows = Math.min(12, Math.max(3, (row.forks?.length || 1) * 3));
            }
            for (const resource of row.resources || []) {
                if (row.state === "applied") continue;
                const fork = document.createElement("button");
                fork.className = "b3-button b3-button--text";
                fork.dataset.fork = resource.kind;
                fork.textContent = `${lang.branchFork}: ${resource.source}`;
                fork.onclick = () => openBranchResource({notebook, document: documentID, block: row.id,
                    branch: result.branch, revision: result.revision}, resource,
                data => run("save", {edits: [{action: "resource", id: row.id, resource: data}]}));
                section.append(fork);
            }
            if (conflict) {
                const controls = document.createElement("div");
                controls.textContent = lang.branchConflictTip;
                const option = (label: string, choice: string) => {
                    const item = document.createElement("button");
                    item.className = "b3-button b3-button--text";
                    item.textContent = label;
                    item.dataset.resolve = row.id;
                    item.onclick = () => run("resolve", {resolutions: [{id: row.id, choice, current: row.current,
                        signature: row.currentSignature, text: input.value, format: format.value, after: after.value}]});
                    controls.append(item);
                };
                option(lang.branchKeep, "current");
                if (row.currentSignature) {
                    if (!container && row.action !== "insert") option(lang.branchOriginal, "base");
                    option(lang.branchUse, "proposed");
                    if (!container) option(lang.branchManual, "custom");
                } else if (!container) option(lang.branchRecover, "restore");
                section.append(controls);
            }
            if (!fresh && row.action !== "insert" && (row.current || row.threads?.length)) {
                section.append(branchDiscussion(row, !!archived(), !!filter || discussion === row.id, async (change, ids) => {
                    if (edits.size) return;
                    discussion = row.id;
                    await run("discuss", {block: row.id, discussion: change, selected: ids});
                }));
            }
            list.append(section);
        }
        if (!list.childElementCount) list.textContent = result.branch ? lang.historyNoChanges : lang.branchEmpty;
        update();
    };
    const run = async (action: string, extra: object = {}) => {
        if (busy || closed) return false;
        root.inert = busy = true;
        status.textContent = lang.loading;
        try {
            const request = async (op: string, extra: object = {}) => {
                const response = await fetchSyncPost(`/api/history/${op}`, {document: documentID, notebook, ...extra});
                if (response.code || !response.data) throw new Error(response.msg || lang.historyMissingVersion);
                return response.data as BranchResult;
            };
            let data: BranchResult;
            if (action === "refresh") {
                data = await request("listBranches");
                const ids = Object.keys(data.branches);
                if (initialBranch && !ids.includes(initialBranch)) throw new Error(lang.branchUnavailable);
                const id = initialBranch || select.value || ids.find(key => data.reviews[key]) || ids.find(key => !data.archived[key]) || ids[0];
                initialBranch = "";
                if (id) data = await request("getBranch", {branch: id});
            } else if (action === "create") {
                data = await request("createBranch", {name: name.value});
                name.value = "";
                onlyChanges.checked = false;
            } else {
                const op = action === "request" ? "merge" : action;
                data = await request(`${op}Branch`, {branch: result.branch, revision: result.revision, name: name.value,
                    edits: action === "save" ? Array.from(edits, ([id, draft]) => ({...draft,
                        id: id.startsWith("draft:") ? "" : id,
                        action: draft.action === "insert" && !id.startsWith("draft:") ? "update" : draft.action})) : [],
                    selected: Array.from(selected), ...extra});
                if (["duplicate", "rename"].includes(action)) name.value = "";
            }
            if (closed) return false;
            if (action !== "discuss") discussion = focusBlock;
            if (data.branch !== result?.branch) threadFilter.value = "";
            result = data;
            select.replaceChildren(...Object.entries(data.branches).map(([id, label]) =>
                new Option(data.archived[id] ? `${lang.branchArchive}: ${label}` :
                    data.reviews[id] ? `${lang.branchReview} (${data.reviews[id]}): ${label}` : label, id)));
            select.value = data.branch;
            edits.clear();
            inserted.length = 0;
            selected.clear();
            status.textContent = data.checkpoint ? `${lang.branchCheckpointSaved}: ${data.checkpoint}` : "";
            render();
            if (focusBlock && !data.branch) name.focus();
            if (discussion && !threadFilter.value) {
                const panel = list.querySelector<HTMLDetailsElement>(".branch-discussion[open]");
                if (panel) {
                    panel.scrollIntoView({block: "nearest"});
                    focusBlock = "";
                } else if (data.branch) status.textContent = lang.branchUnavailable;
            }
            return true;
        } catch (error) {
            select.value = result?.branch || "";
            status.textContent = error.message;
            if (action === "recover" || "edits" in extra) throw error;
            return false;
        } finally {
            root.inert = busy = false;
            if (!closed) update();
        }
    };
    const close = () => {
        if (busy) return;
        if (edits.size) confirmDialog(lang.documentBranches, lang.branchDiscard, () => dialog.destroy());
        else dialog.destroy();
    };
    name.oninput = update;
    select.onchange = () => run("refresh");
    threadFilter.onchange = onlyChanges.onchange = () => {
        selected.clear();
        render();
    };
    button("close").onclick = close;
    for (const action of ["create", "refresh", "save", "rename", "duplicate", "reject", "request"]) button(action).onclick = () => run(action);
    button("archive").onclick = () => run(archived() ? "restore" : "archive");
    button("rebase").onclick = () => confirmDialog(lang.branchRebase, lang.branchRebaseTip, () => run("rebase"));
    button("checkpoint").onclick = () => confirmDialog(lang.branchCheckpoint, lang.branchCheckpointTip, () => run("checkpoint"));
    button("checkpoints").onclick = () => openBranchCheckpoints(notebook, documentID, values => run("recover", values));
    button("manuscript").onclick = () => openBranchManuscript(notebook, documentID, result.blocks,
        changes => run("save", {edits: changes}));
    button("discard").onclick = () => confirmDialog(lang.branchUnsaved, lang.branchDiscard, () => {
        edits.clear();
        inserted.length = 0;
        status.textContent = "";
        render();
    });
    button("insert").onclick = () => {
        const id = `draft:${++serial}`;
        inserted.push({id, kind: "NodeParagraph:0", action: "insert", state: "unchanged", base: "", current: "", proposed: ""});
        edits.set(id, {action: "insert", text: "", format: "markdown", after: ""});
        render();
        list.lastElementChild.querySelector("textarea").focus();
    };
    button("merge").onclick = () => confirmDialog(lang.branchAccept, lang.branchConfirm.replace("${x}", String(selected.size)), () => run("approve"));
    void run("refresh");
};
