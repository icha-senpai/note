import {Dialog} from "./dialog";
import {fetchSyncPost} from "./util/fetch";
import {isBrowser} from "./util/functions";
import {getNotebookName} from "./util/pathName";
import {indexTable, streamIdentity} from "./importStream";

interface Column {name: string; type: string}
interface Join {from: string; columns: string[]; to: string; keys: string[]; multiple?: boolean}
interface Calculations {formulas?: Array<{column: number; expression: string}>; cachedColumns?: number[]; headers: string[]}
interface Summary extends Calculations {numberFormats?: Record<number, string>; tables?: Array<Calculations & {name: string; rows: number; columns?: Column[]; sample?: string[][]}>; relations?: Join[];
    links?: string[]; headers: string[]; duplicates: number; columns: Column[]; rows: number; sample: string[][]; sheets?: string[]; csv: string}
interface Receipt {group?: boolean; name: string; document: string; database: string; revision: string; time: string; rows: number;
    profile?: string; headers?: string[]; columns?: Column[]; generateTitles?: boolean}
interface Result {revision: string; objects?: Array<{id: string; title: string; unavailable?: boolean}>; total?: number;
    database?: {fields: Array<Column & {id: string; scribliFormula?: string}>};
    batch?: {plan: string; changes: Array<{itemID: string}>}; kit: {history?: Receipt[]; rolledBackGroups?: string[];
        impact: Array<{name: string; records: number}>; import: Summary; plan: string; parentPath?: string; document: string; warnings?: string[]}}

const add = <K extends keyof HTMLElementTagNameMap>(host: HTMLElement, tag: K, text = "", className = "") => {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    host.append(el);
    return el;
};

const choice = (host: HTMLElement, label: string, options: string[][]) => {
    const el = add(host, "select", "", "b3-select");
    el.setAttribute("aria-label", label);
    for (const [value, name] of options) el.add(new Option(name, value));
    return el;
};

const formats = [".csv", ".tsv", ".txt", ".psv", ".json", ".xlsx", ".sqlite", ".sqlite3", ".db"];
export const isTableFile = (file: File) => formats.some(ext => file.name.toLowerCase().endsWith(ext) && ext !== ".txt");

const detect = (text: string) => {
    if (text.trimStart().startsWith("{") && /"cards"\s*:/.test(text) && /"lists"\s*:/.test(text)) return "trello";
    if (text.trimStart().startsWith("[")) return "json";
    const first = text.split(/\r?\n/, 1)[0].replace(/"(?:[^"]|"")*"/g, "");
    const counts = ["\t", ",", ";", "|"].map(c => first.split(c).length - 1);
    const most = Math.max(...counts);
    return most ? ["tsv", "csv", "semicolon", "pipe"][counts.indexOf(most)] : "csv";
};

export const tableSource = (host: HTMLElement, request: (action: string, args: object) => Promise<unknown>,
                            reset: () => void, work: (run: () => Promise<void>) => void,
                            onFile?: (name: string) => void) => {
    const lang = window.scribli.languages;
    const zone = add(host, "div", "", "table-import__drop");
    add(zone, "strong", lang.importDrop);
    const file = add(zone, "input");
    file.type = "file";
    file.accept = formats.join(",");
    file.setAttribute("aria-label", lang.transferFile);
    const controls = add(host, "div", "", "database-report__controls");
    const format = choice(controls, lang.importSourceFormat, [["auto", lang.importAuto], ["csv", "CSV (,)"], ["tsv", "TSV"],
        ["semicolon", "CSV (;)"], ["pipe", "PSV (|)"], ["json", "JSON"], ["xlsx", "Excel (.xlsx)"], ["sqlite", "SQLite"], ["trello", "Trello JSON"]]);
    const sheet = choice(controls, lang.importSheet, []);
    const part = choice(controls, lang.importPart, []);
    const hint = add(host, "p", lang.importSlice);
    hint.hidden = part.hidden = true;
    sheet.hidden = true;
    const noHeader = add(add(controls, "label", lang.importNoHeader), "input");
    noHeader.type = "checkbox";
    const text = add(host, "textarea", "", "b3-text-field fn__block");
    text.rows = 5;
    text.setAttribute("aria-label", lang.transferData);
    text.placeholder = lang.importPaste;
    let workbook = "";
    let stream: {job: string; part: number; total: number};
    let loadPart: () => Promise<void>;
    const resume = add(add(controls, "label", lang.importResume), "input");
    resume.type = "checkbox";
    resume.parentElement.hidden = true;
    resume.onchange = reset;
    const clear = () => {
        stream = undefined;
        resume.parentElement.hidden = true;
        part.onchange = null;
        part.replaceChildren();
        hint.hidden = part.hidden = true;
        noHeader.disabled = format.disabled = false;
        sheet.replaceChildren();
        sheet.hidden = true;
        workbook = "";
        reset();
    };
    const load = (input: File) => work(async () => {
        clear();
        text.value = "";
        text.disabled = false;
        if (!formats.some(ext => input.name.toLowerCase().endsWith(ext))) throw new Error(lang.importDrop);
        const prefix = new Uint8Array(await input.slice(0, 2).arrayBuffer());
        const streamable = /\.(csv|tsv|txt|psv)$/i.test(input.name) && ![254, 255].includes(prefix[0]);
        if (!streamable && input.size > 8388608) throw new Error(lang.transferSize);
        if (streamable && input.size > 10000) {
            const decoder = new TextDecoder("utf-8", {fatal: true});
            const head = decoder.decode(await input.slice(0, 65536).arrayBuffer(), {stream: true});
            const type = /\.tsv$/i.test(input.name) ? "tsv" : /\.psv$/i.test(input.name) ? "pipe" : detect(head);
            const delimiter = {csv: 44, tsv: 9, semicolon: 59, pipe: 124}[type];
            if (!delimiter) throw new Error(lang.importUnsupportedStream);
            const {parts, header} = await indexTable(input, delimiter, () => zone.isConnected, lang.importLongRow);
            if (parts.length === 1) {
                text.value = new TextDecoder("utf-8", {fatal: true}).decode(await input.arrayBuffer());
                format.value = type;
                noHeader.checked = false;
                onFile?.(input.name.replace(/\.[^.]+$/, ""));
                return;
            }
            const job = await streamIdentity(input, delimiter, () => zone.isConnected);
            resume.parentElement.hidden = false;
            resume.checked = true;
            loadPart = async () => {
                reset();
                stream = undefined;
                text.value = "";
                const selected = parts[part.selectedIndex];
                const bytes = await new Blob([input.slice(0, header), input.slice(selected.start, selected.end)]).arrayBuffer();
                text.value = new TextDecoder("utf-8", {fatal: true}).decode(bytes);
                stream = {job, part: part.selectedIndex + 1, total: parts.length};
                onFile?.(`${input.name.replace(/\.[^.]+$/, "")} ${selected.first}-${selected.last}`);
            };
            part.replaceChildren(...parts.map(p => new Option(`${lang.importPart} ${p.first}-${p.last}`)));
            part.onchange = () => work(loadPart);
            format.value = type;
            noHeader.checked = false;
            hint.hidden = part.hidden = false;
            format.disabled = noHeader.disabled = true;
            await loadPart();
            return;
        }
        const bytes = new Uint8Array(await input.arrayBuffer());
        if (/\.(xlsx|db|sqlite3?)$/i.test(input.name)) {
            let binary = "";
            for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
            workbook = btoa(binary);
            format.value = /\.xlsx$/i.test(input.name) ? "xlsx" : "sqlite";
            format.disabled = true;
            text.disabled = true;
            text.value = input.name;
            const result = await request("preview_kit", {kit: {import: {format: format.value, data: workbook, listSheets: true, inspect: true}}}) as Result;
            sheet.replaceChildren(...result.kit.import.sheets.map(s => new Option(s, s)));
            sheet.hidden = false;
        } else {
            const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
            text.value = new TextDecoder(encoding, {fatal: true}).decode(bytes);
            format.disabled = false;
            format.value = /\.tsv$/i.test(input.name) ? "tsv" : detect(text.value);
        }
        noHeader.checked = false;
        onFile?.(input.name.replace(/\.[^.]+$/, ""));
    });
    file.onchange = () => { if (file.files[0]) load(file.files[0]); };
    const dropArea = add(host, "div");
    dropArea.append(zone, controls, hint, text);
    dropArea.ondragover = event => {
        if (event.dataTransfer.types.includes("Files")) {event.preventDefault(); event.stopPropagation();}
    };
    dropArea.ondrop = event => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer.files.length === 1) {
            file.files = event.dataTransfer.files;
            load(event.dataTransfer.files[0]);
        }
        else work(async () => {throw new Error(lang.importOne);});
    };
    text.oninput = clear;
    format.onchange = reset;
    noHeader.onchange = sheet.onchange = reset;
    const inspect = async () => {
        const input = {format: format.value === "auto" ? detect(text.value) : format.value, data: workbook || text.value,
            sheet: sheet.value, noHeader: noHeader.checked};
        const result = await request("preview_kit", {kit: {import: {...input, inspect: true}}}) as Result;
        const summary = result.kit.import;
        return {input, summary, stream: resume.checked ? stream : undefined};
    };
    const selectPart = async (index: number) => {
        if (!stream || index < 0 || index >= stream.total) throw new Error(lang.importLongRow);
        part.selectedIndex = index;
        await loadPart();
    };
    return {load, inspect, selectPart, binary: () => ({format: format.value, data: workbook})};
};

export const openTableImport = (box: string, parent = "", initial?: File) => {
    if (!box || window.scribli.config.readonly) return;
    const lang = window.scribli.languages;
    const close = (event: CustomEvent<string>) => { if (event.detail === box) dialog.destroy(); };
    const dialog = new Dialog({title: lang.importTable, width: "min(860px, 96vw)", height: "min(740px, 94vh)",
        content: "<div class=\"table-import database-catalog\"></div>",
        destroyCallback: () => {
            window.removeEventListener("scribli:closeNotebook", close);
            root.replaceChildren();
        }});
    window.addEventListener("scribli:closeNotebook", close);
    const root = dialog.element.querySelector<HTMLElement>(".table-import");
    const request = async (action: string, args: object): Promise<Result> => {
        const res = await fetchSyncPost(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop", {notebook: box, action, ...args});
        if (res.code) throw new Error(res.msg);
        return res.data;
    };
    const status = add(root, "div", "", "ft__error");
    status.setAttribute("role", "alert");
    const work = async (run: () => Promise<void>) => {
        if (root.inert || !root.isConnected) return;
        root.inert = true;
        status.textContent = "";
        try {await run();} catch (error) {status.textContent = error.message; root.scrollTop = 0;}
        finally {root.inert = false;}
    };
    const button = (host: HTMLElement, title: string, run: () => Promise<void>) => {
        const control = add(host, "button", title, "b3-button");
        control.onclick = () => work(run);
        return control;
    };
    const settings = add(root, "div", "", "database-report__controls");
    const history = add(root, "details");
    add(history, "summary", lang.importHistory);
    const ledger = add(history, "div");
    const readHistory = async () => (await request("preview_kit", {kit: {importHistory: true}})).kit;
    const receipts = async () => (await readHistory()).history || [];
    const loadHistory = async () => {
        ledger.replaceChildren();
        try {
            const result = await readHistory();
            const records = result.history || [];
            const rolledBack = new Set(result.rolledBackGroups);
            if (!records.length) add(ledger, "p", lang.importEmpty);
            const detail = document.createElement("div");
            detail.setAttribute("role", "status");
            const groupControls = new Map<string, HTMLButtonElement[]>();
            const markComplete = (control: HTMLButtonElement) => {
                control.disabled = true;
                add(control.parentElement, "p", lang.importRolledBack).setAttribute("role", "status");
            };
            for (const r of records) {
                const section = add(ledger, "section");
                add(section, "strong", `${r.name} / ${r.rows} / ${new Date(r.time).toLocaleString()}`);
                button(section, lang.openBy, async () => {
                    dialog.destroy();
                    window.openFileByURL(`scribli://blocks/${r.document}?focus=1`);
                });
                const reviewRollback = button(section, lang.importRollback, async () => {
                    detail.replaceChildren();
                    section.append(detail);
                    let apply: () => Promise<Result>;
                    if (r.group) {
                        const kit = {rollbackImport: r.document};
                        const res = await request("preview_kit", {kit});
                        add(detail, "p", lang.importGroupRollbackHint);
                        for (const item of res.kit.impact) add(detail, "p", `${item.name}: ${item.records}`);
                        apply = () => request("apply_kit", {kit, revision: res.revision, plan: res.kit.plan});
                    } else {
                        const object = `database:${r.database}`;
                        const batch = {revision: r.revision, undo: true};
                        const res = await request("preview_cells", {object, batch});
                        add(detail, "p", `${lang.importRollbackHint} (${new Set(res.batch.changes.map(c => c.itemID)).size})`);
                        apply = () => request("apply_cells", {object, batch: {...batch, plan: res.batch.plan}});
                    }
                    button(detail, lang.apply, async () => {
                        detail.replaceChildren();
                        dialog.setCloseDisabled(true);
                        status.textContent = lang.importRollbackPending;
                        try {
                            await apply();
                            for (const control of groupControls.get(r.document) || [reviewRollback]) markComplete(control);
                        } finally {
                            dialog.setCloseDisabled(false);
                            status.textContent = "";
                        }
                    });
                    const cancel = add(detail, "button", lang.cancel, "b3-button b3-button--cancel");
                    cancel.onclick = () => {
                        detail.replaceChildren();
                        reviewRollback.focus();
                    };
                });
                if (r.group) {
                    if (rolledBack.has(r.document)) markComplete(reviewRollback);
                    const controls = groupControls.get(r.document) || [];
                    controls.push(reviewRollback);
                    groupControls.set(r.document, controls);
                }
            }
        } catch (error) {
            button(ledger, lang.retry, loadHistory);
            throw error;
        }
    };
    history.ontoggle = () => {
        if (history.open) void work(loadHistory);
        else ledger.replaceChildren();
    };
    const title = add(add(settings, "label", getNotebookName(box)), "input", "", "b3-text-field fn__block");
    title.placeholder = lang.importName;
    title.setAttribute("aria-label", lang.importName);
    const child = parent && add(add(settings, "label", lang.templateChild), "input");
    if (child) {
        child.type = "checkbox";
        child.checked = true;
    }
    const mapping = document.createElement("section");
    const review = document.createElement("section");
    const invalidate = () => review.replaceChildren();
    settings.oninput = mapping.oninput = invalidate;
    const source = tableSource(root, request, () => {mapping.replaceChildren(); invalidate();}, work, name => {title.value = name;});
    const group = add(root, "details");
    add(group, "summary", lang.importGroup);
    add(group, "p", lang.importGroupHint);
    const files = add(group, "input");
    files.type = "file";
    files.accept = ".csv";
    files.multiple = true;
    files.setAttribute("aria-label", lang.importGroupCSV);
    files.onchange = () => {mapping.replaceChildren(); invalidate();};
    const columnGrid = (host: HTMLElement, fields: Column[], samples: string[][], prefix = "") => {
        const generate = add(add(host, "label", lang.importTitles), "input");
        generate.type = "checkbox";
        generate.checked = !fields.some(c => c.type === "title");
        const grid = add(host, "table");
        const types = [["title", lang.transferTitle], ["skip", lang.transferIgnore],
            ...["text", "number", "checkbox", "date", "url", "email", "phone", "select", "mSelect"].map(key => [key, lang.databaseFieldTypes[key]])];
        const columns = fields.map((c, i) => {
            const row = add(grid, "tr");
            add(row, "th", prefix ? c.name : String(i + 1));
            const name = add(add(row, "td"), "input", "", "b3-text-field");
            name.value = c.name;
            name.setAttribute("aria-label", `${prefix}${lang.databaseFieldName} ${i + 1}`);
            const kind = choice(add(row, "td"), `${prefix}${lang.transferColumn} ${i + 1}`, types);
            kind.value = c.type;
            const update = () => {name.disabled = kind.value === "skip";};
            kind.onchange = () => {
                if (kind.value === "title") {
                    for (const other of columns) if (other.kind !== kind && other.kind.value === "title") {
                        other.kind.value = "text";
                        other.update();
                    }
                }
                generate.checked = !columns.some(other => other.kind.value === "title");
                update();
                invalidate();
            };
            update();
            const sample = samples.map(r => r[i].slice(0, 100)).filter(Boolean).join(" / ");
            add(row, "td", sample).title = sample;
            return {name, kind, update};
        });
        generate.onchange = () => {
            if (generate.checked) for (const c of columns) {
                if (c.kind.value === "title") c.kind.value = "text";
            }
            invalidate();
        };
        return {columns, generate, read: () => {
            if (!generate.checked && !columns.some(c => c.kind.value === "title")) throw new Error(lang.importHint);
            return columns.map(c => ({name: c.name.value, type: c.kind.value}));
        }};
    };
    const cachedColumns = (host: HTMLElement, summary: Calculations) => {
        if (summary.cachedColumns?.length) {
            add(host, "p", `${lang.importCachedFormulas}: ${summary.cachedColumns.map(i => summary.headers[i]).join(", ")}`);
        }
    };
    const groupReview = async (data: string, format = "csv") => {
        mapping.replaceChildren();
        invalidate();
        const tables: Array<{name: string; data: string}> = [];
        if (!data) {
            const inputs = Array.from(files.files);
            if (!inputs.length || inputs.length > 12 || inputs.reduce((n, f) => n + f.size, 0) > 8388608) throw new Error(lang.importGroupHint);
            for (const f of inputs) {
                const raw = new TextDecoder("utf-8", {fatal: true}).decode(await f.arrayBuffer());
                tables.push({name: f.name.replace(/\.csv$/i, ""), data: raw});
            }
        }
        const input = data ? {format, data} : {format: "csv", tables};
        const inspect = await request("preview_kit", {kit: {import: {...input, allTables: true, inspect: true}}});
        if (!root.isConnected) return;
        const info = inspect.kit.import;
        const sources = info.tables;
        const saved = data ? [] : (await receipts()).filter(r => r.profile);
        const profile = data ? null : add(mapping, "input", "", "b3-text-field");
        if (profile) {
            profile.placeholder = lang.importProfile;
            profile.setAttribute("aria-label", lang.importProfile);
        }
        const live = format === "xlsx" && sources.some(t => t.formulas?.length) ? add(add(mapping, "label", lang.importFormulas), "input") : null;
        if (live) live.type = "checkbox";
        for (const line of info.links || []) add(mapping, "p", line);
        const grids = sources.map(t => {
            if (data) {
                add(mapping, "p", `${t.name} (${t.rows}): ${t.headers.join(", ")}`);
                cachedColumns(mapping, t);
                return null;
            }
            const section = add(mapping, "details");
            add(section, "summary", `${t.name} (${t.rows})`);
            section.open = true;
            const compatible = saved.filter(r => JSON.stringify(r.headers) === JSON.stringify(t.headers));
            const reuse = choice(section, `${t.name} / ${lang.importReuse}`, [["", lang.importReuse],
                ...compatible.map((r, i) => [String(i), `${r.profile} / ${r.name}`])]);
            reuse.disabled = !compatible.length;
            const grid = columnGrid(section, t.columns, t.sample || [], `${t.name} / `);
            reuse.onchange = () => {
                const r = compatible[Number.parseInt(reuse.value)];
                const fields = r?.columns || t.columns;
                grid.generate.checked = !fields.some(c => c.type === "title");
                grid.columns.forEach((f, i) => {
                    f.kind.value = fields[i].type;
                    f.name.value = fields[i].name;
                    f.update();
                });
                invalidate();
            };
            return grid;
        });
        for (const r of info.relations || []) add(mapping, "p", `${r.from}.${r.columns.join(", ")} -> ${r.to}.${r.keys.join(", ")}`);
        const joins = new Map<HTMLElement, () => Join>();
        if (!data) {
            const pairs = sources.flatMap(t => t.headers.map(h => ({table: t.name, field: h})));
            const options = pairs.map((p, i) => [String(i), `${p.table} / ${p.field}`]);
            const link = (a: number, b: number) => {
                const row = add(mapping, "div", "", "database-report__controls");
                const from = choice(row, lang.importColumnSource, options);
                add(row, "span", "->");
                const to = choice(row, lang.importColumnTarget, options);
                from.selectedIndex = a;
                to.selectedIndex = b;
                const multiple = add(add(row, "label", lang.importMany), "input");
                multiple.type = "checkbox";
                multiple.checked = true;
                joins.set(row, () => {
                    const x = pairs[from.selectedIndex], y = pairs[to.selectedIndex];
                    return {from: x.table, columns: [x.field], to: y.table, keys: [y.field], multiple: multiple.checked};
                });
                button(row, lang.remove, async () => {joins.delete(row); row.remove(); invalidate();});
                invalidate();
            };
            pairs.forEach((p, i) => {
                const field = p.field.toLowerCase().replace(/[ _-]?id$/, "").replace(/s$/, "");
                const matches = sources.filter(t => t.name !== p.table && t.name.toLowerCase().replace(/s$/, "") === field);
                if (matches.length !== 1) return;
                const t = matches[0];
                const key = t.headers.find(h => /id$/i.test(p.field) ? /^id$/i.test(h) : /^(name|title)$/i.test(h));
                if (key) link(i, pairs.findIndex(other => other.table === t.name && other.field === key));
            });
            button(mapping, lang.importLink, async () => link(0, 0));
        }
        const duplicate = add(add(mapping, "label", `${lang.importDuplicate} (${info.duplicates})`), "input");
        duplicate.type = "checkbox";
        button(mapping, lang.databaseBatchPreview, async () => {
            invalidate();
            const mapped = data ? input : {format: "csv", tables: tables.map((t, i) => ({...t, columns: grids[i].read()}))};
            const kit = {newDocument: title.value.trim(), parentID: child && child.checked ? parent : undefined,
                import: {...mapped, allTables: true, profile: profile?.value.trim(), allowDuplicate: duplicate.checked, liveFormulas: live?.checked, relations: Array.from(joins.values(), read => read())}};
            const preview = await request("preview_kit", {kit});
            add(review, "h3", `${preview.kit.parentPath || getNotebookName(box)} / ${kit.newDocument}`);
            for (const t of preview.kit.import.tables) {
                add(review, "strong", `${t.name}: ${t.rows}`);
                cachedColumns(review, t);
                if (live?.checked) {
                    for (const f of t.formulas || []) add(review, "p", `${t.headers[f.column]} = ${f.expression.replace(/field\("col(\d+)"\)/g, (_, n) => t.headers[Number(n)])}`);
                }
                if (t.columns) add(review, "p", t.columns.map(c => `${c.name}: ${c.type === "skip" ? lang.transferIgnore :
                    c.type === "title" ? lang.transferTitle : lang.databaseFieldTypes[c.type]}`).join(", "));
            }
            for (const r of preview.kit.import.relations || []) add(review, "p", `${r.from}.${r.columns.join(", ")} -> ${r.to}.${r.keys.join(", ")}`);
            for (const warning of preview.kit.warnings || []) add(review, "p", warning);
            button(review, `${lang.import} (${info.rows})`, async () => {
                const result = await request("apply_kit", {kit, revision: preview.revision, plan: preview.kit.plan});
                if (!root.isConnected) return;
                dialog.destroy();
                window.openFileByURL(`scribli://blocks/${result.kit.document}?focus=1`);
            });
            review.scrollIntoView({block: "nearest"});
        });
    };
    button(group, lang.importGroupCSV, () => groupReview(""));
    button(group, lang.importGroupSQL, async () => {
        const {data, format} = source.binary();
        if (!data) throw new Error(lang.importGroupHint);
        await groupReview(data, format);
    });
    button(root, lang.transferMap, async () => {
        mapping.replaceChildren();
        invalidate();
        const {summary, input, stream} = await source.inspect();
        const profiles = (await receipts()).filter(r => r.profile && JSON.stringify(r.headers) === JSON.stringify(summary.headers));
        if (!root.isConnected) return;
        add(mapping, "strong", `${lang.databaseRecords}: ${summary.rows} / ${lang.databaseFields}: ${summary.columns.length}`);
        add(mapping, "p", lang.importHint);
        for (const link of summary.links || []) add(mapping, "p", link);
        summary.columns.forEach((column, i) => {
            if (column.type === "number" && summary.numberFormats?.[i]) add(mapping, "p", `${column.name}: ${summary.numberFormats[i]}`);
        });
        if (input.format === "trello") add(mapping, "p", lang.importBoard);
        cachedColumns(mapping, summary);
        const live = summary.formulas?.length ? add(add(mapping, "label", lang.importFormulas), "input") : null;
        if (live) {
            live.type = "checkbox";
            for (const f of summary.formulas) add(mapping, "p", `${summary.headers[f.column]} = ${f.expression.replace(/field\("col(\d+)"\)/g, (_, n) => summary.headers[Number(n)])}`);
        }
        const options = add(mapping, "div", "", "database-report__controls");
        const profile = add(options, "input", "", "b3-text-field");
        profile.placeholder = lang.importProfile;
        profile.setAttribute("aria-label", lang.importProfile);
        const reuse = choice(options, lang.importReuse, [["", lang.importReuse], ...profiles.map((r, i) => [String(i), `${r.profile} / ${r.name}`])]);
        reuse.disabled = !profiles.length;
        const duplicate = add(add(options, "label", `${lang.importDuplicate} (${summary.duplicates})`), "input");
        duplicate.type = "checkbox";
        const {generate, columns, read} = columnGrid(mapping, summary.columns, summary.sample);
        reuse.onchange = () => {
            const r = profiles[parseInt(reuse.value)];
            if (!r) return;
            profile.value = r.profile;
            generate.checked = !!r.generateTitles;
            columns.forEach((field, i) => {
                field.name.value = r.columns[i].name;
                field.kind.value = r.columns[i].type;
                field.update();
            });
            invalidate();
        };
        const links = add(mapping, "div");
        const edges = new Map<HTMLElement, {column: HTMLSelectElement; database: HTMLSelectElement; field: HTMLSelectElement}>();
        button(mapping, lang.importLink, async () => {
            invalidate();
            const targets: string[][] = [];
            for (let page = 1, count = 0;;page++) {
                const res = await request("query", {kind: "database", page});
                for (const db of res.objects || []) if (!db.unavailable) targets.push([db.id.slice(9), db.title]);
                count += res.objects?.length || 0;
                if (!res.objects?.length || count >= res.total) break;
            }
            if (!targets.length) throw new Error(lang.databaseEmpty);
            const row = add(links, "div", "", "database-report__controls");
            const column = choice(row, lang.importLink, summary.headers.map((h, i) => [String(i), h]));
            const database = choice(row, lang.databaseCatalog, [["", lang.databaseCatalog], ...targets]);
            const field = choice(row, lang.transferMatch, [["", lang.transferTitle]]);
            edges.set(row, {column, database, field});
            database.onchange = () => {
                invalidate();
                field.replaceChildren(new Option(lang.transferTitle, ""));
                if (database.value) void work(async () => {
                    const result = await request("describe_database", {object: `database:${database.value}`});
                    for (const f of result.database.fields) {
                        if (!f.scribliFormula && ["number", "email", "text"].includes(f.type)) field.add(new Option(f.name, f.id));
                    }
                });
            };
            button(row, lang.remove, async () => {edges.delete(row); row.remove(); invalidate();});
        });
        button(mapping, lang.databaseBatchPreview, async () => {
            invalidate();
            const newDocument = title.value.trim();
            if (!newDocument) throw new Error(lang.importName);
            const kit = {newDocument, parentID: child && child.checked ? parent : undefined,
                import: {...input, links: Array.from(edges.values(), e => ({column: Number(e.column.value), database: e.database.value, field: e.field.value})),
                    profile: profile.value.trim(), allowDuplicate: duplicate.checked, liveFormulas: live?.checked, stream,
                    generateTitles: generate.checked, columns: read()}};
            const preview = await request("preview_kit", {kit});
            if (!root.isConnected) return;
            add(review, "h3", `${preview.kit.parentPath || getNotebookName(box)} / ${kit.newDocument}`);
            add(review, "p", `${lang.databaseRecords}: ${preview.kit.import.rows} / ${lang.databaseFields}: ${columns.filter(c => c.kind.value !== "skip").length}`);
            cachedColumns(review, preview.kit.import);
            if (live?.checked) {
                for (const f of preview.kit.import.formulas) add(review, "p", `${columns[f.column].name.value} = ${f.expression.replace(/field\("col(\d+)"\)/g, (_, n) => columns[Number(n)].name.value)}`);
            }
            for (const warning of preview.kit.warnings || []) add(review, "p", warning);
            button(review, `${lang.import} (${preview.kit.import.rows})`, async () => {
                const result = await request("apply_kit", {kit, revision: preview.revision, plan: preview.kit.plan});
                if (!root.isConnected) return;
                dialog.destroy();
                window.openFileByURL(`scribli://blocks/${result.kit.document}?focus=1`);
            });
            review.scrollIntoView({block: "nearest"});
        });
    });
    root.append(mapping, review);
    if (initial) source.load(initial);
};
