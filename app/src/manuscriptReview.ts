interface Thread {
    id: string;
    kind: string;
    state: string;
    quote: string;
    replacement: string;
    start: number;
    stale?: boolean;
    messages: Array<{operation: string; source: string; text: string; time: string}>;
}

export interface ReviewSection {
    id?: string;
    markdown?: string;
    hash?: string;
    threads?: Thread[];
}

export interface ReviewDraft {
    hash: string;
    start: number;
    end: number;
    proposal?: string;
    edit?: string;
    replies: Map<string, string>;
}

export const manuscriptReview = (part: ReviewSection, readOnly: boolean, submit: (change: object, clear?: () => void) => void,
                                 draft: ReviewDraft, changed: () => void) => {
    const lang = window.scribli.languages;
    const labels: Record<string, string> = {
        comment: lang.writingComment, suggest: lang.writingSuggest, reply: lang.writingReply, accept: lang.writingApply,
        reject: lang.writingReject, reopen: lang.writingReopen, resolve: lang.writingResolve, reanchor: lang.writingReanchor,
        open: lang.writingOpen, resolved: lang.writingResolved, accepted: lang.writingAccepted, rejected: lang.writingRejected,
    };
    const panel = document.createElement("details");
    panel.className = "writing-review";
    const threads = part.threads || [];
    panel.innerHTML = `<summary>${lang.writingDiscussion} (${threads.filter(t => t.state === "open").length})</summary>
        <textarea aria-label="${lang.writingPassage}" class="b3-text-field fn__block" readonly rows="6"></textarea>
        <div data-actions></div><div data-threads></div>`;
    const input = panel.querySelector("textarea");
    input.value = part.markdown || "";
    const stale = draft.hash !== part.hash;
    if (!stale) input.setSelectionRange(draft.start, draft.end);
    input.onselect = () => {
        if (stale) return;
        draft.start = input.selectionStart;
        draft.end = input.selectionEnd;
    };
    const selection = () => {
        const start = input.selectionStart;
        return {start: Array.from(input.value.slice(0, start)).length, quote: input.value.slice(start, input.selectionEnd), hash: part.hash};
    };
    const button = (name: string, click: () => void) => {
        const b = document.createElement("button");
        b.className = "b3-button b3-button--text";
        b.textContent = name;
        b.onclick = click;
        return b;
    };
    const actions = panel.querySelector("[data-actions]");
    const list = panel.querySelector("[data-threads]");
    if (!readOnly) {
        if (stale) {
            const warning = document.createElement("p");
            warning.className = "ft__error";
            warning.textContent = lang.writingDraftChanged;
            actions.append(warning);
        }
        const track = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = lang.writingTrack;
        const editor = document.createElement("textarea");
        editor.setAttribute("aria-label", lang.writingEdit);
        editor.className = "b3-text-field fn__block";
        editor.rows = 10;
        editor.value = draft.edit ?? input.value;
        const diff = document.createElement("article");
        const removed = document.createElement("del");
        const inserted = document.createElement("ins");
        diff.append(removed, inserted);
        diff.hidden = true;
        const propose = button(lang.writingPropose, () => {
            submit({operation: "suggest", hash: part.hash, start: offset, quote: removed.textContent, text: inserted.textContent},
                () => delete draft.edit);
        });
        propose.disabled = true;
        let offset = 0;
        const original = Array.from(input.value);
        const updateDiff = () => {
            const edited = Array.from(editor.value);
            offset = 0;
            let last = original.length;
            let end = edited.length;
            while (offset < Math.min(last, end) && original[offset] === edited[offset]) offset++;
            while (last > offset && end > offset && original[last - 1] === edited[end - 1]) {
                last--;
                end--;
            }
            removed.textContent = original.slice(offset, last).join("");
            inserted.textContent = edited.slice(offset, end).join("");
            diff.hidden = last === offset && end === offset;
            propose.disabled = stale || diff.hidden;
        };
        editor.oninput = () => {
            updateDiff();
            if (diff.hidden) delete draft.edit;
            else draft.edit = editor.value;
            changed();
        };
        if (draft.edit !== undefined) {
            track.open = true;
            updateDiff();
        }
        const reset = button(lang.writingResetProposal, () => {
            editor.value = input.value;
            editor.dispatchEvent(new Event("input"));
            editor.focus();
        });
        track.append(summary, editor, diff, propose, reset);
        actions.append(track);
        const note = document.createElement("textarea");
        note.className = "b3-text-field fn__block";
        note.dataset.proposal = "true";
        note.placeholder = lang.writingProposal;
        note.setAttribute("aria-label", lang.writingProposal);
        note.value = draft.proposal || "";
        note.oninput = () => {
            draft.proposal = note.value;
            if (!stale) {
                draft.start = input.selectionStart;
                draft.end = input.selectionEnd;
            }
            changed();
        };
        actions.append(note);
        for (const operation of ["comment", "suggest"]) {
            const send = button(labels[operation], () => submit({operation, ...selection(), text: note.value}, () => delete draft.proposal));
            send.disabled = stale;
            actions.append(send);
        }
    }
    const chars = Array.from(input.value);
    for (const thread of threads) {
        const row = document.createElement("article");
        row.dataset.state = thread.state;
        const context = document.createElement("strong");
        context.textContent = `${labels[thread.kind]} · ${labels[thread.state]}${thread.stale ? ` · ${lang.writingStale}` : ""}`;
        const quote = document.createElement(thread.kind === "suggest" ? "del" : "q");
        quote.textContent = thread.quote || lang.writingInsertion;
        row.append(context, quote);
        if (thread.kind === "suggest") {
            const replacement = document.createElement("ins");
            replacement.textContent = thread.replacement || lang.writingDeletion;
            row.append(replacement);
        }
        const open = thread.state === "open";
        if (!thread.stale && open) row.append(button(lang.writingLocate, () => {
            const start = chars.slice(0, thread.start).join("").length;
            input.focus();
            input.setSelectionRange(start, start + thread.quote.length);
        }));
        for (const msg of thread.messages) {
            const line = document.createElement("p");
            const byline = document.createElement("small");
            byline.textContent = `${msg.source} · ${new Date(msg.time).toLocaleString()} · ${labels[msg.operation]}`;
            line.append(byline, msg.text);
            row.append(line);
        }
        if (!readOnly && thread.state !== "accepted") {
            const id = thread.id;
            if (open) {
                const reply = document.createElement("textarea");
                reply.className = "b3-text-field fn__block";
                reply.placeholder = lang.writingReply;
                reply.setAttribute("aria-label", lang.writingReply);
                reply.value = draft.replies.get(id) || "";
                const send = button(labels.reply, () => submit({operation: "reply", id, text: reply.value}, () => draft.replies.delete(id)));
                send.disabled = !reply.value.trim();
                reply.oninput = () => {
                    if (reply.value) draft.replies.set(id, reply.value);
                    else draft.replies.delete(id);
                    send.disabled = !reply.value.trim();
                    changed();
                };
                row.append(reply, send);
                if (thread.stale) row.append(button(labels.reanchor, () => submit({operation: "reanchor", id, ...selection()})));
                if (thread.kind === "suggest") {
                    if (!thread.stale) row.append(button(labels.accept, () => submit({operation: "accept", id})));
                    row.append(button(labels.reject, () => submit({operation: "reject", id})));
                } else row.append(button(labels.resolve, () => submit({operation: "resolve", id})));
            } else row.append(button(labels.reopen, () => submit({operation: "reopen", id})));
        }
        list.append(row);
    }
    return panel;
};
