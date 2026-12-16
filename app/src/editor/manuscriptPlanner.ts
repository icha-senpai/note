import {Dialog} from "../dialog";
import {confirmDialog} from "../dialog/confirmDialog";
import type {Book, EditorialNote, Result} from "../manuscripts";

export type PlannerMode = "notes" | "overview" | "settings";
type Part = Book["sections"][number];
type Entry = {note: EditorialNote; section: string; legacy?: boolean};

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") => {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    return el;
};

const button = (name: string, click: () => void, primary = false) => {
    const b = element("button", name, primary ? "b3-button" : "b3-button b3-button--text");
    b.type = "button";
    b.onclick = click;
    return b;
};

const select = (name: string, choices: string[][], value = "") => {
    const control = element("select", "", "b3-select");
    control.setAttribute("aria-label", name);
    choices.forEach(([key, text]) => control.add(new Option(text, key)));
    control.value = value;
    return control;
};

const field = (label: string, input: HTMLElement, hint?: string) => {
    const row = element("label");
    input.setAttribute("aria-label", label);
    if (input instanceof HTMLInputElement && input.type === "checkbox") row.append(input, label);
    else row.append(label, input);
    if (hint) row.append(element("small", hint));
    return row;
};

const input = (value: string, type = "text") => {
    const control = element("input");
    control.type = type;
    control.value = value;
    if (type !== "checkbox") control.className = "b3-text-field";
    return control;
};

export const openPlanner = (initial: Result, initialMode: PlannerMode, current: string, writable: boolean,
                            save: (book: Book, revision: string) => Promise<Result>,
                            navigate: (id?: string, review?: boolean) => void, box: string) => {
    const l = window.scribli.languages;
    let result = initial;
    let book = result.draft;
    book.sections ||= [];
    let mode = initialMode;
    let scope = current || "";
    let filter = "";
    let category = "";
    let priority = "";
    let query = "";
    let dirty = false;
    let saving = false;
    let changed = false;
    let closed = false;
    let destination: string;
    let review = false;
    const stages = [["draft", l.writingDraft], ["review", l.writingReview], ["revised", l.writingRevised], ["final", l.writingFinal]];
    const priorities = [["normal", l.plannerNormal], ["high", l.plannerHigh], ["low", l.plannerLow]];
    const all = ["", l.all];
    const title = (p: Part) => p.heading || `${p.scene ? l.writerScene : l.writerChapter} ${book.sections.indexOf(p) + 1}`;
    const choices = () => [["", l.plannerBook], ...book.sections.map(p => [p.id, title(p)])];
    const guard = (work: () => void) => {
        if (saving) return;
        if (!dirty) return work();
        const prompt = confirmDialog(l.writerNotes, l.plannerDiscard, () => {
            dirty = false;
            work();
        });
        prompt.element.querySelector<HTMLButtonElement>("#cancelDialogConfirmBtn").focus();
    };
    const close = (event: CustomEvent<string>) => {
        if (event.detail === box) dialog.destroy();
    };
    const dialog = new Dialog({
        title: l.writingBook,
        width: "min(960px, 96vw)", height: "min(780px, 90vh)",
        content: "<div class=\"planner\"><header></header><div role=\"alert\"></div><main></main></div>",
        beforeDismiss: () => {
            guard(() => dialog.destroy());
            return false;
        },
        destroyCallback: () => {
            window.removeEventListener("scribli:closeNotebook", close);
            if (!closed && (changed || destination)) navigate(destination, review);
            closed = true;
        },
    });
    window.addEventListener("scribli:closeNotebook", close);
    const root = dialog.element.querySelector<HTMLElement>(".planner");
    root.dataset.preventClose = "false";
    const header = root.querySelector("header");
    const main = root.querySelector("main");
    const error = root.querySelector("[role=alert]");
    const persist = async (update: (draft: Book) => void, after: () => void) => {
        if (saving || closed || !writable) return;
        saving = root.inert = true;
        root.dataset.preventClose = "true";
        error.textContent = "";
        try {
            const draft = structuredClone(book);
            update(draft);
            result = await save(draft, result.revision);
            book = result.draft;
            book.sections ||= [];
            dirty = false;
            changed = true;
            after();
        } catch (e) {
            error.textContent = e.message || l.windowSaveFailed;
        } finally {
            saving = root.inert = false;
            root.dataset.preventClose = String(dirty);
        }
    };
    const entries = () => {
        const items: Entry[] = (book.editorialNotes || []).map(note => ({note, section: ""}));
        for (const p of book.sections) {
            for (const note of p.editorialNotes || []) items.push({note, section: p.id});
            // The legacy text stays untouched until this specific note is edited.
            if (p.notes) items.push({section: p.id, legacy: true, note: {title: l.writingNotes, text: p.notes,
                category: "", priority: "normal", done: false}});
        }
        return items;
    };
    const changeNote = (old: Entry, next?: Entry) => persist(draft => {
        const owner = (id: string) => id ? draft.sections.find(p => p.id === id) : draft;
        if (old?.legacy) draft.sections.find(p => p.id === old.section).notes = "";
        else if (old) {
            const source = owner(old.section);
            source.editorialNotes = source.editorialNotes.filter(n => n.id !== old.note.id);
        }
        if (next) (owner(next.section).editorialNotes ||= []).push(next.note);
    }, () => {
        if (next && scope !== "*") scope = next.section;
        render("notes");
    });
    const top = (name: string) => {
        root.dataset.preventClose = "false";
        error.textContent = "";
        header.replaceChildren(element("strong", book.title), button(l.writerOverview, () => guard(() => render("overview"))),
            button(l.writerNotes, () => guard(() => render("notes"))), button(l.writerBack, () => guard(() => dialog.destroy())));
        header.querySelectorAll("button").forEach(b => b.setAttribute("aria-current", String(b.textContent === name)));
        main.replaceChildren(element("h2", name));
        main.scrollTop = 0;
    };
    const form = (onSave: () => void, cancel: () => void) => {
        const editor = element("form");
        editor.oninput = () => {
            dirty = true;
            root.dataset.preventClose = "true";
        };
        editor.onsubmit = event => {
            event.preventDefault();
            if (writable) onSave();
        };
        const fields = element("fieldset");
        fields.disabled = !writable;
        const buttons = element("footer");
        buttons.append(button(l.cancel, () => guard(cancel)));
        if (writable) {
            const submit = element("button", l.save, "b3-button");
            submit.type = "submit";
            buttons.append(submit);
        }
        editor.append(fields, buttons);
        main.append(editor);
        return fields;
    };
    const edit = (old?: Entry) => {
        top(!writable ? l.plannerView : old ? l.edit : l.plannerAdd);
        const note = old?.note;
        const name = input(note?.title || "");
        name.required = true;
        name.pattern = ".*\\S.*";
        name.maxLength = 120;
        const details = element("textarea", "", "b3-text-field");
        details.rows = 5;
        details.value = note?.text || "";
        const target = select(l.plannerScope, choices(), old?.section ?? (scope === "*" ? "" : scope));
        const kind = input(note?.category || "");
        kind.placeholder = l.plannerExample;
        kind.maxLength = 64;
        const level = select(l.plannerPriority, priorities, note?.priority || "normal");
        const done = input("", "checkbox");
        done.checked = !!note?.done;
        let quote = note?.quote;
        let start = note?.start || 0;
        const fields = form(() => changeNote(old, {section: target.value, note: {id: note?.id, title: name.value.trim(),
            text: details.value, category: kind.value.trim(), priority: level.value, done: done.checked,
            quote, start: quote ? start : undefined}}), () => render("notes"));
        const link = element("div", "", "planner__link");
        const passage = () => {
            link.replaceChildren();
            const p = book.sections.find(s => s.id === target.value);
            if (!p) return;
            const text = p.markdown || "";
            const offset = Array.from(text).slice(0, start).join("").length;
            if (quote) {
                if (!text.startsWith(quote, offset)) link.append(element("small", l.plannerStale));
                link.append(element("blockquote", quote), button(l.plannerDetach, () => {
                    quote = undefined;
                    dirty = true;
                    root.dataset.preventClose = "true";
                    passage();
                }));
            }
            if (!text) return;
            const picker = element("details");
            const source = element("textarea", "", "b3-text-field");
            source.rows = 8;
            source.readOnly = true;
            source.value = text;
            source.setAttribute("aria-label", l.writingPassage);
            const attach = button(l.plannerAttach, () => {
                if (source.selectionStart === source.selectionEnd) return;
                start = Array.from(text.slice(0, source.selectionStart)).length;
                quote = text.slice(source.selectionStart, source.selectionEnd);
                dirty = true;
                root.dataset.preventClose = "true";
                passage();
            });
            picker.append(element("summary", l.plannerLink), element("small", l.plannerSelect), source, attach);
            link.append(picker);
        };
        target.onchange = () => { quote = undefined; passage(); };
        fields.append(field(l.plannerNoteTitle, name), field(l.plannerDetails, details), field(l.plannerScope, target),
            field(l.plannerCategory, kind), field(l.plannerPriority, level), field(l.plannerDone, done), link);
        passage();
        name.focus();
    };
    const notes = () => {
        top(l.writerNotes);
        const data = entries();
        const names = new Map(choices().map(([id, name]) => [id, name]));
        const categories = Array.from(new Set(data.map(e => e.note.category).filter(Boolean))).sort();
        if (!categories.includes(category)) category = "";
        const bar = element("div", "", "planner__filters");
        const search = input(query, "search");
        search.placeholder = l.plannerSearch;
        const where = select(l.plannerScope, [["*", l.plannerAll], ...choices()], scope);
        const state = select(l.plannerStatus, [all, ["todo", l.plannerTodo], ["done", l.plannerDone]], filter);
        const level = select(l.plannerPriority, [all, ...priorities], priority);
        const kind = select(l.plannerCategory, [all, ...categories.map(c => [c, c])], category);
        bar.append(search);
        if (writable) bar.append(button(l.plannerAdd, () => edit(), true));
        bar.append(field(l.plannerScope, where), field(l.plannerStatus, state), field(l.plannerPriority, level), field(l.plannerCategory, kind));
        const list = element("div");
        main.append(element("p", l.plannerPrivate), bar, list);
        const draw = () => {
            scope = where.value;
            filter = state.value;
            priority = level.value;
            category = kind.value;
            query = search.value;
            list.replaceChildren();
            for (const entry of data) {
                const n = entry.note;
                if ((scope !== "*" && entry.section !== scope) || (filter && n.done !== (filter === "done")) ||
                    (priority && priority !== n.priority) || (category && category !== n.category) ||
                    ![n.title, n.text, n.quote, n.category].some(v => v?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))) continue;
                const card = element("article");
                card.dataset.done = String(n.done);
                card.dataset.priority = n.priority;
                const check = input("", "checkbox");
                check.checked = n.done;
                check.disabled = !writable;
                check.setAttribute("aria-label", n.done ? l.plannerReopen : l.plannerComplete);
                check.onchange = () => {
                    check.checked = n.done;
                    void changeNote(entry, {...entry, note: {...n, done: !n.done}});
                };
                const body = element("div");
                body.append(button(n.title, () => edit(entry)), element("small", [names.get(entry.section), n.category,
                    priorities.find(([id]) => id === n.priority)?.[1], n.done ? l.plannerDone : ""].filter(Boolean).join(" · ")));
                if (n.quote) body.append(element("blockquote", n.quote));
                if (n.text) body.append(element("p", n.text));
                card.append(check, body);
                if (writable) card.append(button(l.delete, () => {
                    const prompt = confirmDialog(l.writerNotes, l.plannerDelete, () => { void changeNote(entry); }, undefined, true);
                    prompt.element.querySelector<HTMLButtonElement>("#cancelDialogConfirmBtn").focus();
                }));
                list.append(card);
            }
            if (!list.childElementCount) list.append(element("p", data.length ? l.plannerNone : l.plannerEmpty));
        };
        bar.oninput = draw;
        draw();
    };
    const settings = (p: Part) => {
        top(l.writerReviewOptions);
        const heading = input(p.heading);
        heading.maxLength = 160;
        const goal = input(String(p.goal || 0), "number");
        goal.min = "0";
        goal.required = true;
        const stage = select(l.writingStage, stages, p.stage || "draft");
        const pin = input("", "checkbox");
        pin.checked = p.pinned;
        const exclude = input("", "checkbox");
        exclude.checked = p.exclude;
        const credit = input(p.citation || "");
        const citations = structuredClone(p.citations || []);
        const fields = form(() => persist(draft => {
            Object.assign(draft.sections.find(s => s.id === p.id), {heading: heading.value.trim(), goal: goal.valueAsNumber,
                stage: stage.value, pinned: pin.checked, exclude: exclude.checked, citation: credit.value, citations});
        }, () => render("overview")), () => render("overview"));
        fields.append(field(l.writingHeading, heading, l.plannerHeading), field(l.writingSectionGoal, goal, l.plannerGoal),
            field(l.writingStage, stage, l.plannerStage), field(l.writingPin, pin, p.pinned && p.changed ? l.plannerUnpin : l.plannerPin),
            field(l.writingExclude, exclude, l.plannerExclude), field(l.writingCitation, credit, l.plannerCitation));
        if (book.sources?.length) {
            const rows = element("div");
            const draw = () => {
                rows.replaceChildren();
                for (const cite of citations) {
                    const source = select(l.writingChooseSource, book.sources.map(s => [s.id, s.title]), cite.source);
                    const locator = input(cite.locator || "");
                    source.onchange = () => { cite.source = source.value; };
                    locator.oninput = () => { cite.locator = locator.value; };
                    rows.append(source, field(l.writingLocator, locator), button(l.writingUncite, () => {
                        citations.splice(citations.indexOf(cite), 1);
                        rows.dispatchEvent(new Event("input", {bubbles: true}));
                        draw();
                    }));
                }
            };
            fields.append(element("h3", l.writingCitations), rows, button(l.writingCite, () => {
                citations.push({source: book.sources[0].id, locator: ""});
                rows.dispatchEvent(new Event("input", {bubbles: true}));
                draw();
            }));
            draw();
        }
    };
    const overview = () => {
        top(l.writerOverview);
        const counts = new Map<string, number>();
        entries().forEach(e => { if (!e.note.done) counts.set(e.section, (counts.get(e.section) || 0) + 1); });
        const table = element("table");
        const head = table.createTHead().insertRow();
        for (const name of [l.writerChapter, l.plannerProgress, l.writingStage, l.plannerNoteCount, l.plannerComments, ""]) head.append(element("th", name));
        const body = table.createTBody();
        const noteCount = (id: string) => button(String(counts.get(id) || 0), () => {
            scope = id;
            filter = "todo";
            category = priority = query = "";
            render("notes");
        });
        const open = (id: string, discussion = false) => {
            destination = id;
            review = discussion;
            dialog.destroy();
        };
        const summary = element("div", "", "planner__summary");
        summary.append(element("strong", `${l.plannerExported}: ${book.words || 0}${book.goal ? ` / ${book.goal}` : ""}`),
            element("span", `${l.plannerBook} · ${l.plannerNoteCount}`), noteCount(""));
        main.append(summary);
        if (!book.sections.length) main.append(element("p", l.plannerEmptyBook));
        else main.append(table);
        for (const p of book.sections) {
            const row = body.insertRow();
            const first = row.insertCell();
            first.append(button(title(p), () => open(p.id)));
            const flags = [p.folder, p.pinned ? l.writingPin : "", p.exclude ? l.writingExclude : ""].filter(Boolean);
            if (flags.length) first.append(element("small", flags.join(" · ")));
            row.insertCell().textContent = `${p.words || 0}${p.goal ? ` / ${p.goal}` : ""}`;
            row.insertCell().textContent = stages.find(([id]) => id === p.stage)?.[1] || l.writingDraft;
            row.insertCell().append(noteCount(p.id));
            row.insertCell().append(button(String(p.threads?.filter(t => t.state === "open").length || 0), () => open(p.id, true)));
            row.insertCell().append(button(l.writerReviewOptions, () => settings(p)));
        }
    };
    const render = (next: PlannerMode) => {
        mode = next;
        if (mode === "notes") notes();
        else if (mode === "settings" && book.sections.some(p => p.id === current)) settings(book.sections.find(p => p.id === current));
        else overview();
    };
    render(mode);
};
