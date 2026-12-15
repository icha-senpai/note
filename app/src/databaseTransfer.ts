import {tableSource} from "./databaseImport";

export interface TransferResult {
    completed?: number;
    duplicates?: number;
    partialIndex?: boolean;
    encoded?: boolean;
    headers: string[];
    fields: string[];
    rows: number;
    data?: string;
}

interface Result {
    batch: {
        revision: string;
        transfer?: TransferResult;
        plan: string;
        changes: Array<{itemID: string; keyID: string; before: unknown; after: unknown}>;
    };
}

export const databaseTransfer = (root: HTMLElement, db: {id: string; name: string; revision: string;
    fields: Array<{id: string; name: string; type: string; scribliFormula?: string}>},
    request: (action: string, args: object) => Promise<Result>, active: () => boolean, back: () => void, appendByDefault = false) => {
    const lang = window.scribli.languages;
    const add = <T extends keyof HTMLElementTagNameMap>(host: HTMLElement, tag: T, text = "") => {
        const el = document.createElement(tag);
        el.textContent = text;
        host.append(el);
        return el;
    };
    const select = (host: HTMLElement, label: string, options: string[][]) => {
        const el = add(host, "select");
        el.className = "b3-select";
        el.setAttribute("aria-label", label);
        for (const [value, name] of options) el.add(new Option(name, value));
        return el;
    };
    const work = async (fn: () => Promise<void>) => {
        if (!active() || root.inert) return;
        root.inert = true;
        status.textContent = "";
        try { await fn(); } catch (error) { status.textContent = error.message; }
        finally { root.inert = false; }
    };
    const button = (host: HTMLElement, title: string, run: () => Promise<void>) => {
        const el = add(host, "button", title);
        el.className = "b3-button b3-button--outline";
        el.onclick = () => work(run);
    };
    const check = (host: HTMLElement, title: string) => {
        const input = add(add(host, "label", title), "input");
        input.type = "checkbox";
        return input;
    };
    const fields = db.fields.filter(f => !f.scribliFormula && ["text", "number", "checkbox", "date", "select", "mSelect", "url", "email", "phone"].includes(f.type));
    const object = `database:${db.id}`;
    let revision = db.revision;
    const preview = async (transfer: object) => (await request("preview_cells", {object, batch: {revision, transfer}})).batch;
    add(root, "p", lang.transferScope);
    const controls = add(root, "div");
    controls.className = "database-report__controls";
    const format = select(controls, lang.transferFormat, [["csv", "CSV"], ["tsv", "TSV"]]);
    const formulas = db.fields.some(f => f.scribliFormula) && check(controls, lang.transferFormulas);
    const relations = db.fields.some(f => f.type === "relation") && check(controls, lang.transferRelations);
    button(controls, lang.export, async () => {
        const {transfer} = await preview({mode: "export", format: format.value,
            includeFormulas: formulas && formulas.checked, includeRelations: relations && relations.checked});
        if (!active()) return;
        const link = document.createElement("a");
        link.download = `${db.id}.${format.value}`;
        link.href = URL.createObjectURL(new Blob([transfer.data], {type: "text/plain;charset=utf-8"}));
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        status.textContent = `${lang.databaseRecords}: ${transfer.rows}`;
    });
    const status = add(root, "div");
    status.setAttribute("role", "status");
    const source = tableSource(root, request, () => reset(), work);
    const encoded = check(root, lang.transferEncoded);
    const mode = select(root, lang.transferMode, [["update", lang.transferUpdate], ["append", lang.transferAppend]]);
    if (appendByDefault) mode.value = "append";
    const mapping = add(root, "div");
    const review = add(root, "div");
    const reset = () => {
        encoded.disabled = false;
        mapping.replaceChildren();
        review.replaceChildren();
        status.textContent = "";
    };
    mode.onchange = reset;
    encoded.onchange = () => review.replaceChildren();
    const mapPart = async () => {
        reset();
        const {summary, stream} = await source.inspect();
        if (!active()) return;
        const append = mode.value === "append";
        const input = {format: "csv", data: summary.csv, stream: append ? stream : undefined};
        const {transfer} = await preview({...input, mode: "inspect"});
        if (!active()) return;
        if (input.stream) {
            const completed = transfer.completed || 0;
            if (completed) {
                encoded.checked = !!transfer.encoded;
                encoded.disabled = true;
            }
            if (transfer.partialIndex) add(mapping, "p", lang.importPartialIndex);
            add(mapping, "p", `${lang.importProgress}: ${completed} / ${stream.total}`);
            if (completed && !window.scribli.config.readonly) button(mapping, lang.importUndoStream, async () => {
                review.replaceChildren();
                const batch = {revision, undo: true, undoStream: stream.job};
                const result = (await request("preview_cells", {object, batch})).batch;
                if (!active()) return;
                add(review, "p", `${lang.importUndoStreamHint} ${result.changes.length}`);
                for (const change of result.changes.slice(0, 10)) add(review, "div", String(change.before));
                button(review, lang.apply, async () => {
                    await request("apply_cells", {object, batch: {...batch, plan: result.plan}});
                    if (active()) back();
                });
                button(review, lang.cancel, async () => review.replaceChildren());
                review.scrollIntoView({block: "nearest"});
            });
            if (completed === stream.total) return;
            if (stream.part !== completed + 1) {
                button(mapping, `${lang.importPart} ${completed + 1}`, async () => {
                    await source.selectPart(completed);
                    await mapPart();
                });
                return;
            }
        }
        add(mapping, "h3", `${lang.databaseRecords}: ${transfer.rows}`);
        const duplicates = input.stream ? transfer.duplicates : summary.duplicates;
        const duplicate = append && duplicates > 0 ? check(mapping, `${lang.importDuplicate} (${duplicates})`) : null;
        const match = append ? null : select(mapping, lang.transferMatch, [["itemID", lang.transferID],
            ...fields.filter(f => ["text", "email", "number"].includes(f.type)).map(f => [f.id, f.name])]);
        const clear = append ? null : check(mapping, lang.transferClear);
        const table = add(mapping, "table");
        const selectors = transfer.headers.map((header, index) => {
            const row = add(table, "tr");
            add(row, "th", header);
            const el = select(add(row, "td"), `${lang.transferColumn} ${index + 1}`, [["", lang.transferIgnore],
                append ? ["title", lang.transferTitle] : ["itemID", lang.transferID], ...fields.map(f => [f.id, `${f.name} (${f.type})`])]);
            el.value = transfer.fields[index];
            if (input.stream && transfer.completed) el.disabled = true;
            if (el.selectedIndex < 0) el.selectedIndex = 0;
            if (append && summary.columns[index].type === "title" && !el.value && !transfer.fields.includes("title")) el.value = "title";
            add(row, "td", summary.sample.map(r => r[index].slice(0, 80)).filter(Boolean).join(" / "));
            if (/^scribli:(formula|error|links):\d{14}-[a-z0-9]{7}:/.test(header)) el.disabled = true;
            return el;
        });
        mapping.onchange = () => review.replaceChildren();
        button(mapping, lang.databaseBatchPreview, async () => {
            review.replaceChildren();
            if (duplicate && !duplicate.checked) throw new Error(lang.importDuplicate);
            const transfer = {...input, mode: mode.value, fields: selectors.map(el => el.value), match: match?.value, clearBlank: clear?.checked, encoded: encoded.checked, allowDuplicate: duplicate?.checked};
            const result = await preview(transfer);
            if (!active()) return;
            if (!result.changes.length) {
                status.textContent = lang.databaseBatchEmpty;
                return;
            }
            const list = add(review, "table");
            for (const change of result.changes) {
                const row = add(list, "tr");
                add(row, "th", change.itemID);
                add(row, "td", db.fields.find(f => f.id === change.keyID)?.name || change.keyID);
                add(row, "td", JSON.stringify(change.before));
                add(row, "td", JSON.stringify(change.after));
            }
            if (!window.scribli.config.readonly) button(review, `${lang.import} (${result.changes.length})`, async () => {
                const applied = await request("apply_cells", {object, batch: {revision, transfer, plan: result.plan}});
                if (active() && input.stream && stream.part < stream.total) {
                    revision = applied.batch.revision;
                    await source.selectPart(stream.part);
                    await mapPart();
                    return;
                }
                if (active()) back();
            });
        });
    };
    button(root, lang.transferMap, mapPart);
    root.append(mapping, review);
};
