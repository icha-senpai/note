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

export interface ReviewPosition {
    thread?: string;
    query?: string;
    filter?: string;
    reading?: number;
    results?: number;
    composing?: boolean;
}

export const manuscriptReview = (part: ReviewSection, readOnly: boolean, submit: (change: object, clear?: () => void) => void,
                                 draft: ReviewDraft, changed: () => void, position?: ReviewPosition) => {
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
    const renderThread = (thread: Thread) => {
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
        if (!position && !thread.stale && open) row.append(button(lang.writingLocate, () => {
            const start = chars.slice(0, thread.start).join("").length;
            input.focus();
            input.setSelectionRange(start, start + thread.quote.length);
        }));
        const history = position ? document.createElement("div") : row;
        if (position) {
            history.className = "review-history";
            row.append(history);
        }
        for (const msg of thread.messages) {
            const line = document.createElement("p");
            const byline = document.createElement("small");
            byline.textContent = `${msg.source} · ${new Date(msg.time).toLocaleString()} · ${labels[msg.operation]}`;
            line.append(byline, msg.text);
            history.append(line);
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
        return row;
    };
    if (!position) {
        threads.forEach(thread => list.append(renderThread(thread)));
        return panel;
    }
    panel.classList.add("review-spread");
    const reader = document.createElement("div");
    reader.className = "review-reader";
    reader.tabIndex = 0;
    reader.setAttribute("aria-label", lang.writingPassage);
    const rail = document.createElement("div");
    rail.className = "review-rail";
    const toolbar = document.createElement("div");
    toolbar.className = "review-toolbar";
    const body = document.createElement("div");
    body.className = "review-body";
    rail.append(toolbar, body);
    panel.append(reader, rail);
    input.hidden = true;
    actions.remove();
    list.remove();
    const ordered = threads.slice().sort((a, b) => a.start - b.start);
    const text = input.value;
    // Inkwell anchors use code points. DOM ranges use UTF-16 offsets.
    const offsets = [0];
    for (const char of chars) offsets.push(offsets[offsets.length - 1] + char.length);
    const anchors = ordered.filter(t => !t.stale && t.state === "open" && t.quote &&
        offsets[t.start] !== undefined && text.startsWith(t.quote, offsets[t.start])).map(t => ({id: t.id, start: offsets[t.start], end: offsets[t.start] + t.quote.length}));
    const edges = Array.from(new Set([0, text.length, ...anchors.flatMap(a => [a.start, a.end])])).sort((a, b) => a - b);
    const marks = new Map<string, HTMLElement[]>();
    for (let i = 1; i < edges.length; i++) {
        const start = edges[i - 1];
        const chunk = text.slice(start, edges[i]);
        const matches = anchors.filter(a => a.start <= start && start < a.end);
        if (!matches.length) {
            reader.append(chunk);
            continue;
        }
        const mark = document.createElement("mark");
        mark.textContent = chunk;
        mark.title = lang.reviewThreads;
        for (const match of matches) {
            if (!marks.has(match.id)) marks.set(match.id, []);
            marks.get(match.id).push(mark);
        }
        mark.onclick = () => {
            if (!window.getSelection().isCollapsed) return;
            const index = matches.findIndex(a => a.id === position.thread);
            position.filter = "open";
            position.query = "";
            openThread(matches[(index + 1) % matches.length].id);
        };
        reader.append(mark);
    }
    const highlight = (id?: string, locate = true) => {
        reader.querySelectorAll(".current").forEach(el => el.classList.remove("current"));
        const targets = marks.get(id);
        targets?.forEach(el => el.classList.add("current"));
        if (locate && targets?.length) {
            const rect = targets[0].getBoundingClientRect();
            reader.scrollTop += rect.top - reader.getBoundingClientRect().top - reader.clientHeight / 3;
        }
    };
    reader.onscroll = () => { position.reading = reader.scrollTop; };
    const matchesFilter = () => ordered.filter(t => {
        const filter = position.filter || "open";
        if (filter !== "all" && (t.state === "open") !== (filter === "open")) return false;
        const query = position.query?.trim().toLocaleLowerCase();
        return !query || [t.quote, t.replacement, ...t.messages.map(m => m.text)].some(s => s?.toLocaleLowerCase().includes(query));
    });
    const back = () => button(lang.reviewAllThreads, () => showList());
    const openThread = (id: string, locate = true) => {
        const thread = ordered.find(t => t.id === id);
        if (!thread) return showList();
        position.thread = id;
        position.composing = false;
        const filtered = matchesFilter();
        const index = filtered.indexOf(thread);
        const prev = button(lang.previous, () => openThread(filtered[index - 1].id));
        const next = button(lang.next, () => openThread(filtered[index + 1].id));
        prev.disabled = index <= 0;
        next.disabled = index < 0 || index >= filtered.length - 1;
        prev.setAttribute("aria-label", lang.reviewPrevious);
        next.setAttribute("aria-label", lang.reviewNext);
        const number = document.createElement("span");
        number.textContent = index < 0 ? lang.reviewCurrent : `${index + 1} / ${filtered.length}`;
        toolbar.replaceChildren(back(), prev, number, next);
        const row = renderThread(thread);
        const history = row.querySelector<HTMLElement>(".review-history");
        if (thread.stale) row.prepend(Object.assign(document.createElement("p"), {textContent: lang.reviewReanchor}));
        body.replaceChildren(row);
        body.scrollTop = 0;
        highlight(id, locate);
        requestAnimationFrame(() => {
            history.scrollTop = history.scrollHeight;
            if (locate && window.innerWidth <= 900) rail.scrollIntoView({block: "nearest"});
        });
    };
    const compose = () => {
        position.composing = true;
        position.thread = undefined;
        highlight();
        toolbar.replaceChildren(back());
        const quote = document.createElement("q");
        quote.textContent = input.value.slice(input.selectionStart, input.selectionEnd) || lang.reviewSelectFirst;
        const note = actions.querySelector<HTMLTextAreaElement>("[data-proposal]");
        if (note) note.placeholder = lang.reviewMessage;
        body.replaceChildren(quote, actions);
        body.scrollTop = 0;
        if (window.innerWidth <= 900) rail.scrollIntoView({block: "nearest"});
    };
    const showList = () => {
        position.thread = undefined;
        position.composing = false;
        highlight();
        const filter = document.createElement("select");
        filter.className = "b3-select";
        filter.setAttribute("aria-label", lang.reviewThreads);
        filter.add(new Option(`${lang.writingOpen} (${ordered.filter(t => t.state === "open").length})`, "open"));
        filter.add(new Option(lang.reviewClosed, "closed"));
        filter.add(new Option(lang.all, "all"));
        filter.value = position.filter || "open";
        const search = document.createElement("input");
        search.type = "search";
        search.className = "b3-text-field";
        search.placeholder = lang.reviewSearch;
        search.value = position.query || "";
        toolbar.replaceChildren(filter);
        if (!readOnly) toolbar.append(button(draft.proposal || draft.edit !== undefined ? lang.reviewDraft : lang.reviewNew, compose));
        toolbar.append(search);
        const draw = () => {
            const filtered = matchesFilter();
            body.replaceChildren();
            if (!filtered.length) body.textContent = ordered.length ? lang.reviewNoResults : lang.reviewEmpty;
            for (const t of filtered) {
                const item = button("", () => openThread(t.id));
                item.className = "review-item";
                const quote = document.createElement("strong");
                quote.textContent = t.quote || lang.writingInsertion;
                const last = document.createElement("span");
                last.textContent = draft.replies.get(t.id) || t.messages.at(-1)?.text || t.replacement || labels[t.state];
                const count = document.createElement("small");
                count.textContent = [draft.replies.has(t.id) ? lang.reviewDraft : "", t.stale ? lang.writingStale : labels[t.state],
                    `${t.messages.length} ${lang.reviewMessages}`].filter(Boolean).join(" · ");
                item.append(quote, last, count);
                body.append(item);
            }
            body.scrollTop = position.results || 0;
        };
        filter.onchange = search.oninput = () => {
            position.filter = filter.value;
            position.query = search.value;
            position.results = 0;
            draw();
        };
        draw();
    };
    body.onscroll = () => { if (!position.thread && !position.composing) position.results = body.scrollTop; };
    const select = () => {
        const selection = window.getSelection();
        if (readOnly || stale || !selection.rangeCount || selection.isCollapsed) return;
        const range = selection.getRangeAt(0);
        if (!reader.contains(range.commonAncestorContainer)) return;
        const prefix = range.cloneRange();
        prefix.selectNodeContents(reader);
        prefix.setEnd(range.startContainer, range.startOffset);
        const start = prefix.toString().length;
        // Keep an unsent comment anchored to the passage it was written for.
        if (draft.proposal && (start !== draft.start || range.toString().length !== draft.end - draft.start)) {
            compose();
            return;
        }
        draft.start = start;
        draft.end = draft.start + range.toString().length;
        input.setSelectionRange(draft.start, draft.end);
        if (!ordered.find(t => t.id === position.thread)?.stale) compose();
    };
    reader.onmouseup = select;
    reader.onkeyup = select;
    if (position.thread) openThread(position.thread, false);
    else if (position.composing && !readOnly) compose();
    else showList();
    requestAnimationFrame(() => {
        if (reader.isConnected) reader.scrollTop = position.reading || 0;
    });
    return panel;
};
