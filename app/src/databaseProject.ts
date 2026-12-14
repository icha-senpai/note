import {checkpointLabel, type Checkpoint} from "./databaseReport";
import {fetchSyncPost} from "./util/fetch";
import {isBrowser} from "./util/functions";
interface Dates {
    start: string;
    end: string;
}

interface Task {
    repeat?: string;
    next?: string;
    itemID: string;
    title: string;
    owner: string;
    hours: number | null;
    milestone: boolean;
    completed: boolean;
    blocked?: boolean;
    cycle?: boolean;
    schedule?: Dates;
    baseline?: Dates;
    slip?: number;
    predecessors?: string[];
    conflicts?: string[];
}

export interface Project {
    revision: string;
    captures: string[];
    checkpoints?: Checkpoint[];
    tasks: Task[];
    workload: Array<{owner: string; open: number; hours: number; unestimated: number}>;
    changes?: Array<{itemID: string; keyID: string; value: unknown}>;
}

interface ProjectSource {
    id: string;
    project?: Record<string, string>;
    fields: Array<{id: string; type: string; name: string; relation?: {avID: string}}>;
}

interface TimeEntry {
    id: string;
    record: string;
    started: string;
    millis: number;
}

export interface ProjectTime {
    active?: TimeEntry;
    totals: Record<string, number>;
    entries: TimeEntry[];
}

const day = (s: string) => Date.parse(`${s}T00:00:00Z`) / 86400000;
const range = (d: Dates) => d.start === d.end ? d.start : `${d.start} - ${d.end}`;

export const inlineProject = (host: HTMLElement, notebook: string, id: string, config: IAVProjection, open: (item: string) => void) => {
    const lang = window.scribli.languages;
    const panel = document.createElement("details");
    panel.className = "av__project";
    const title = document.createElement("summary");
    title.textContent = lang.projectPlanning;
    const main = document.createElement("div");
    panel.append(title, main);
    host.append(panel);
    const request = async (action: string, args: object) => {
        const response = await fetchSyncPost(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop",
            {notebook, action, object: action.startsWith("time_") ? notebook : `database:${id}`, ...args});
        if (response.code) throw new Error(response.msg);
        return response.data;
    };
    let loaded = false;
    panel.ontoggle = async () => {
        if (!panel.open || loaded) return;
        loaded = true;
        try {
            const db: ProjectSource = (await request("describe_database", {})).database;
            if (!main.isConnected) return;
            main.replaceChildren();
            const hint = document.createElement("p");
            hint.textContent = lang.projectWholeDatabase;
            main.append(hint);
            const project = {...db.project};
            if (config.date && db.fields.some(f => f.id === config.date && f.type === "date")) project.schedule = config.date;
            if (!project.schedule) project.schedule = db.fields.find(f => f.type === "date")?.id;
            if (config.relation) project.predecessors = config.relation;
            databaseProject(main, {...db, project}, request, () => main.isConnected, open);
        } catch (error) {
            loaded = false;
            main.textContent = error.message;
        }
    };
};

export const databaseProject = (main: HTMLElement, db: ProjectSource,
                                request: (action: string, args: object) => Promise<{project: Project; batch: {plan: string}; revision: string; timeLog: ProjectTime; checkpoint?: Checkpoint}>,
                                active: () => boolean, open: (item: string) => void) => {
    const lang = window.scribli.languages;
    const add = <T extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: T, text = "") => {
        const el = document.createElement(tag);
        el.textContent = text;
        parent.append(el);
        return el;
    };
    const button = (parent: HTMLElement, text: string, click: () => void) => {
        const el = add(parent, "button", text);
        el.className = "b3-button b3-button--text";
        el.onclick = click;
        return el;
    };
    const controls = add(main, "div");
    controls.className = "database-report__controls";
    const select = (parent: HTMLElement, name: string, ...types: string[]) => {
        const el = add(add(parent, "label", name), "select");
        el.className = "b3-select fn__block";
        el.setAttribute("aria-label", name);
        el.add(new Option("--", ""));
        for (const field of db.fields) {
            if (types.includes(field.type) && (field.type !== "relation" || field.relation?.avID === db.id)) {
                el.add(new Option(field.name || field.id, field.id));
            }
        }
        return el;
    };
    const schedule = select(controls, lang.projectSchedule, "date");
    const predecessors = select(controls, lang.projectPredecessors, "relation");
    const owner = select(controls, lang.projectOwner, "text", "select");
    const hours = select(controls, lang.projectHours, "number");
    const completed = select(controls, lang.projectComplete, "checkbox");
    const milestone = select(controls, lang.projectMilestone, "checkbox");
    const repeat = select(controls, lang.projectRepeat, "text", "select");
    repeat.title = lang.projectRepeatHelp;
    const baseline = select(controls, lang.projectBaseline);
    const editor = add(main, "div");
    editor.className = "database-report__controls";
    const move = select(editor, lang.projectMove);
    const days = add(add(editor, "label", lang.projectOffset), "input");
    days.className = "b3-text-field fn__block";
    days.type = "number";
    days.value = "1";
    days.setAttribute("aria-label", lang.projectOffset);
    const cascade = add(add(editor, "label", lang.projectCascade), "input");
    cascade.type = "checkbox";
    const status = add(main, "div");
    status.setAttribute("role", "status");
    const review = add(main, "div");
    const tracker = add(main, "details");
    add(tracker, "summary", lang.projectTime);
    const clock = add(tracker, "div");
    const clockStatus = add(tracker, "div");
    const showTime = async (project: Project, selected = "") => {
        clockStatus.textContent = "";
        clock.replaceChildren();
        const {revision, timeLog} = await request("time_log", {});
        if (!active() || current !== project) return;
        const prefix = `record:${db.id}:`;
        const duration = (ms: number) => `${Math.floor(ms / 3600000)}:${String(Math.floor(ms / 60000) % 60).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
        const task = select(clock, lang.projectTrackTask);
        for (const t of project.tasks) {
            const record = prefix + t.itemID;
            task.add(new Option(`${t.title || t.itemID} / ${duration(timeLog.totals[record] || 0)}`, record));
        }
        task.value = selected || task.options[1]?.value || "";
        const change = async (timeChange: object) => {
            clock.inert = true;
            try {
                await request("time_change", {revision, timeChange});
                if (active() && current === project) await showTime(project, task.value);
            } catch (error) {
                if (active() && current === project) clockStatus.textContent = error.message;
            } finally {
                clock.inert = false;
            }
        };
        if (timeLog.active) {
            const running = timeLog.active;
            const title = project.tasks.find(t => prefix + t.itemID === running.record)?.title;
            add(clock, "div", `${title || running.record} / ${new Date(running.started).toLocaleString()}`);
            if (!window.scribli.config.readonly) button(clock, lang.projectStop, () => change({operation: "stop", id: running.id}));
        } else if (!window.scribli.config.readonly) {
            button(clock, lang.projectStart, () => change({operation: "start", record: task.value}));
        }
        if (!window.scribli.config.readonly) {
            const minutes = add(clock, "input");
            minutes.type = "number";
            minutes.className = "b3-text-field";
            minutes.setAttribute("aria-label", lang.projectMinutes);
            minutes.placeholder = lang.projectMinutes;
            minutes.min = "1";
            minutes.max = "1440";
            minutes.required = true;
            button(clock, lang.projectLog, () => {
                if (minutes.reportValidity()) void change({operation: "log", record: task.value, minutes: minutes.valueAsNumber});
            });
        }
        const list = add(clock, "div");
        const entries = () => {
            list.replaceChildren();
            for (const entry of timeLog.entries.filter(e => e.record === task.value)) {
                const row = add(list, "div", `${new Date(entry.started).toLocaleString()} / ${duration(entry.millis)}`);
                if (!window.scribli.config.readonly) button(row, lang.projectVoid, () => change({operation: "void", id: entry.id}));
            }
        };
        task.onchange = entries;
        entries();
    };
    const output = add(main, "div");
    let version = 0;
    let journal = "";
    let current: Project;
    const draw = (project: Project) => {
        output.replaceChildren();
        const tasks = new Map(project.tasks.map(t => [t.itemID, t]));
        const bounds = project.tasks.flatMap(t => [t.schedule, t.baseline].filter(Boolean));
        const start = bounds.reduce((n, d) => Math.min(n, day(d.start)), Infinity);
        const end = bounds.reduce((n, d) => Math.max(n, day(d.end)), -Infinity);
        const span = end - start + 1;
        if (bounds.length) {
            const axis = add(output, "div");
            axis.className = "project-axis";
            for (const n of [start, end]) add(axis, "small", new Date(n * 86400000).toISOString().slice(0, 10));
        }
        const rows = new Map<string, HTMLElement>();
        for (const task of project.tasks) {
            const row = add(output, "div");
            row.className = "project-row";
            row.dataset.projectItem = task.itemID;
            rows.set(task.itemID, row);
            const title = button(row, task.title || task.itemID, () => open(task.itemID));
            if (task.completed) title.style.textDecoration = "line-through";
            add(row, "small", [task.owner, task.hours == null ? "" : `${task.hours} ${lang.projectHours}`,
                task.milestone && lang.projectMilestone, task.cycle && lang.projectCycle, task.blocked && lang.projectBlocked,
                task.conflicts?.length && lang.projectConflict].filter(Boolean).join(" / "));
            if (task.cycle || task.conflicts?.length) row.classList.add("ft__error");
            const track = add(row, "div");
            track.className = "project-track";
            for (const d of [task.schedule, task.baseline]) {
                if (!d) continue;
                const bar = add(track, "span");
                bar.title = range(d);
                bar.style.left = `${100 * (day(d.start) - start) / span}%`;
                bar.style.width = `${100 * (day(d.end) - day(d.start) + 1) / span}%`;
                if (d === task.baseline) bar.className = "project-baseline";
                else if (task.milestone) bar.className = "project-milestone";
            }
            add(row, "span", task.schedule ? range(task.schedule) : lang.projectUnscheduled);
            if (task.repeat) add(row, "small", `${task.repeat} / ${lang.next}: ${task.next || "--"}`);
            if (task.baseline) add(row, "small", `${lang.projectBaseline}: ${range(task.baseline)}${task.slip == null ? "" :
                ` / ${lang.reportChange}: ${task.slip} ${lang.day}`}`);
            for (const id of task.predecessors || []) {
                const link = button(row, `${lang.projectPredecessors}: ${tasks.get(id)?.title || id}`, () =>
                    rows.get(id)?.scrollIntoView({block: "center"}));
                link.disabled = !tasks.has(id);
            }
        }
        add(output, "h3", lang.projectWorkload);
        const table = add(output, "table");
        const header = add(table, "tr");
        for (const label of [lang.projectOwner, lang.workspaceTaskOpen, lang.projectHours, lang.projectUnknown]) add(header, "th", label);
        for (const load of project.workload) {
            const row = add(table, "tr");
            for (const v of [load.owner || lang.projectUnassigned, load.open, load.hours, load.unestimated]) add(row, "td", String(v));
        }
    };
    const params = () => ({schedule: schedule.value, predecessors: predecessors.value, owner: owner.value,
        hours: hours.value, completed: completed.value, milestone: milestone.value, baseline: baseline.value, repeat: repeat.value});
    const load = async () => {
        const token = ++version;
        status.textContent = "";
        review.replaceChildren();
        output.replaceChildren();
        current = undefined;
        save.disabled = true;
        clock.replaceChildren();
        editor.hidden = true;
        if (!schedule.value) {
            status.textContent = lang.projectNeedDate;
            return;
        }
        try {
            const {project, revision} = await request("database_project", {project: params()});
            if (!active() || token !== version) return;
            current = project;
            journal = revision;
            save.disabled = false;
            const selected = baseline.value;
            const labels = new Map((project.checkpoints || []).map(c => [c.id, checkpointLabel(c)]));
            baseline.replaceChildren(new Option("--", ""), ...project.captures.map(id => new Option(labels.get(id) || id, id)));
            baseline.value = selected;
            move.replaceChildren(new Option("--", ""), ...project.tasks.filter(t => t.schedule).map(t => new Option(t.title || t.itemID, t.itemID)));
            editor.hidden = window.scribli.config.readonly;
            draw(project);
            if (tracker.open) await showTime(project);
        } catch (error) {
            if (active() && token === version) status.textContent = error.message;
        }
    };
    tracker.ontoggle = () => {
        if (tracker.open && current) showTime(current).catch(error => { clockStatus.textContent = error.message; });
    };
    controls.onchange = event => {
        if (event.target instanceof HTMLSelectElement) void load();
    };
    button(controls, lang.refresh, load);
    const save = button(controls, lang.projectSave, async () => {
        if (!current) return;
        const token = version;
        save.disabled = true;
        try {
            const {revision} = await request("save_project", {revision: journal, project: {...params(), revision: current.revision}});
            if (active() && token === version) {
                journal = revision;
                status.textContent = lang.projectSaved;
            }
        } catch (error) {
            if (active() && token === version) status.textContent = error.message;
        }
    });
    save.hidden = window.scribli.config.readonly;
    if (!window.scribli.config.readonly) {
        const name = add(add(controls, "label", lang.reportCheckpointName), "input");
        name.className = "b3-text-field fn__block";
        const retain = button(controls, lang.projectKeepBaseline, async () => {
            if (!current || !name.value.trim()) return;
            const token = version;
            retain.disabled = true;
            try {
                const {checkpoint} = await request("save_database_checkpoint", {checkpointName: name.value.trim(), databaseRevision: current.revision});
                if (!active() || version !== token) return;
                baseline.add(new Option(checkpointLabel(checkpoint), checkpoint.id, true, true));
                name.value = "";
                await load();
            } catch (error) {
                if (active() && version === token) status.textContent = error.message;
            } finally {
                retain.disabled = false;
            }
        });
    }
    editor.oninput = () => {
        version++;
        review.replaceChildren();
        status.textContent = "";
        if (current) draw(current);
    };
    const previewMove = async (advance: boolean) => {
        if (!current || !move.value) return;
        const token = ++version;
        review.replaceChildren();
        try {
            const {project} = await request("database_project", {project: {...params(), revision: current.revision, move: move.value,
                advance, days: advance ? 0 : days.valueAsNumber, cascade: !advance && cascade.checked}});
            if (!active() || version !== token) return;
            const batch = {revision: project.revision, changes: project.changes};
            const {batch: preview} = await request("preview_cells", {batch});
            if (!active() || version !== token) return;
            draw(project);
            const before = new Map(current.tasks.map(t => [t.itemID, t]));
            const changed = new Set(project.changes.map(c => c.itemID));
            for (const task of project.tasks.filter(t => changed.has(t.itemID))) {
                const prior = before.get(task.itemID);
                add(review, "div", `${task.title || task.itemID}: ${range(prior.schedule)} -> ${range(task.schedule)}${prior.completed && !task.completed ? ` / ${lang.projectReopen}` : ""}`);
            }
            const apply = button(review, `${lang.apply} (${changed.size})`, async () => {
                apply.disabled = true;
                try {
                    await request("apply_cells", {batch: {...batch, plan: preview.plan}});
                    if (active() && token === version) await load();
                } catch (error) {
                    if (active() && token === version) status.textContent = error.message;
                }
            });
            button(review, lang.cancel, load);
        } catch (error) {
            if (active() && version === token) status.textContent = error.message;
        }
    };
    button(editor, lang.databaseBatchPreview, () => previewMove(false));
    button(editor, lang.projectAdvance, () => previewMove(true));
    if (db.project) {
        for (const [key, field] of Object.entries({schedule, predecessors, owner, hours, completed, milestone, baseline, repeat})) {
            const id = db.project[key];
            if (!id) continue;
            if (!Array.from(field.options).some(option => option.value === id)) field.add(new Option(id, id));
            field.value = id;
        }
    } else if (schedule.options.length > 1) schedule.selectedIndex = 1;
    void load();
};
