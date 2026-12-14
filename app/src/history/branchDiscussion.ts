import type {BranchRow} from "./branches";

export interface BranchThread {
    id: string;
    kind: "comment" | "suggest";
    state: "open" | "resolved" | "rejected" | "staged";
    start: number;
    quote: string;
    replacement: string;
    stale?: boolean;
    messages: Array<{source: string; time: string; operation: string; text: string}>;
}

export const branchDiscussion = (row: BranchRow, archived: boolean, open: boolean, submit: (change: object, selected?: string[]) => Promise<void>) => {
    const l = window.scribli.languages;
    const details = document.createElement("details");
    details.className = "branch-discussion";
    const title = document.createElement("summary");
    title.textContent = `${l.writingDiscussion} (${row.threads?.length || 0})`;
    details.append(title);
    details.ontoggle = () => {
        if (!details.open || details.childElementCount > 1) return;
        const passage = document.createElement("textarea");
        passage.className = "b3-text-field fn__block";
        passage.readOnly = true;
        passage.value = row.current;
        passage.setAttribute("aria-label", l.writingPassage);
        const message = document.createElement("textarea");
        const hint = document.createElement("div");
        hint.setAttribute("role", "alert");
        hint.className = "ft__error";
        message.className = passage.className;
        message.placeholder = l.writingProposal;
        message.setAttribute("aria-label", l.writingProposal);
        details.append(passage);
        if (!archived) details.append(message, hint);
        const selection = () => ({
            start: Array.from(passage.value.slice(0, passage.selectionStart)).length,
            quote: passage.value.slice(passage.selectionStart, passage.selectionEnd),
            hash: row.currentSignature,
        });
        const action = (parent: HTMLElement, label: string, operation: string, id?: string) => {
            if (archived) return;
            const button = document.createElement("button");
            button.className = "b3-button b3-button--text";
            button.textContent = label;
            button.onclick = () => {
                const anchored = ["suggest", "comment", "reanchor"].includes(operation);
                if (anchored && !selection().quote) {
                    passage.focus();
                    hint.textContent = l.writingPassage;
                    passage.onselect = () => hint.textContent = "";
                    return;
                }
                void submit({id, operation, ...anchored ? selection() : {},
                    text: ["comment", "suggest", "reply"].includes(operation) ? message.value : ""});
            };
            parent.append(button);
        };
        if (row.current) {
            action(details, l.writingComment, "comment");
            if (row.state === "unchanged" && row.baseFormat !== "native") action(details, l.writingSuggest, "suggest");
        }
        const selected = new Set<string>();
        const stage = document.createElement("button");
        stage.className = "b3-button b3-button--outline";
        stage.disabled = true;
        stage.textContent = l.branchStageSelected;
        stage.onclick = () => submit({operation: "stage_selected"}, Array.from(selected));
        const batch = !archived && row.state === "unchanged" &&
            row.threads?.filter(t => t.kind === "suggest" && t.state === "open" && !t.stale).length > 1;
        if (batch) details.append(stage);
        for (const t of row.threads || []) {
            const thread = document.createElement("article");
            const state = document.createElement("strong");
            state.textContent = {open: l.writingOpen, resolved: l.writingResolved, rejected: l.writingRejected, staged: l.branchStaged}[t.state];
            if (t.stale) state.textContent += ` / ${l.writingStale}`;
            const quote = document.createElement("blockquote");
            quote.textContent = t.quote;
            thread.append(state, quote);
            if (t.kind === "suggest") {
                if (batch && t.state === "open" && !t.stale) {
                    const label = document.createElement("label");
                    const check = document.createElement("input");
                    check.type = "checkbox";
                    check.onchange = () => {
                        if (check.checked) selected.add(t.id);
                        else selected.delete(t.id);
                        stage.disabled = selected.size === 0;
                        stage.textContent = `${l.branchStageSelected} (${selected.size})`;
                    };
                    label.append(check, l.branchIncludeSuggestion);
                    thread.append(label);
                }
                const proposed = document.createElement("ins");
                proposed.textContent = t.replacement || l.writingDeletion;
                thread.append(proposed);
            }
            for (const entry of t.messages) {
                const line = document.createElement("div");
                line.textContent = `${entry.source} / ${new Date(entry.time).toLocaleString()} / ${entry.operation}: ${entry.text}`;
                thread.append(line);
            }
            if (!t.stale) {
                const locate = document.createElement("button");
                locate.className = "b3-button b3-button--text";
                locate.textContent = l.writingLocate;
                locate.onclick = () => {
                    const start = Array.from(row.current).slice(0, t.start).join("").length;
                    passage.focus();
                    passage.setSelectionRange(start, start + t.quote.length);
                };
                thread.append(locate);
            }
            if (t.state === "open") {
                action(thread, l.writingReply, "reply", t.id);
                if (t.stale && row.current) action(thread, l.writingReanchor, "reanchor", t.id);
                if (t.kind === "suggest") {
                    if (!t.stale && row.state === "unchanged") action(thread, l.branchStage, "stage", t.id);
                    action(thread, l.writingReject, "reject", t.id);
                } else action(thread, l.writingResolve, "resolve", t.id);
            } else if (t.state !== "staged") action(thread, l.writingReopen, "reopen", t.id);
            details.append(thread);
        }
    };
    details.open = open;
    return details;
};
