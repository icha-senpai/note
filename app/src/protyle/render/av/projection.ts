import {Constants} from "../../../constants";
import {inlineProject} from "../../../databaseProject";
import {openRecordPage} from "../../../databaseRecord";
import {spatialChart, type Spatial} from "../../../databaseSpatial";
import {transaction} from "../../wysiwyg/transaction";
import {calendarDateValue, localDateKey} from "./calendarDate";
import {addCol} from "./col";
import {finishAVLocate, getAVLocateRequest} from "./locate";
import {openDatabaseRowByData} from "./openDatabaseRow";
import {dashboardLayout, drawDashboard} from "./projectionDashboard";
import {renderReport} from "./projectionReport";
import {genTabHeaderHTML, updateSearch} from "./render";
import {insertRows} from "./row";
import {bindAvSearch} from "./search";

const add = <T extends keyof HTMLElementTagNameMap>(host: HTMLElement, tag: T, text = "", className = "") => {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    host.append(el);
    return el;
};

const display = (value?: IAVCellValue): string => {
    if (!value || value.formulaEmpty) return "";
    if (value.formulaError) return value.formulaError;
    if (value.number) return value.number.isNotEmpty ? value.number.formattedContent || String(value.number.content) : "";
    const date = value.date || value.created || value.updated;
    if (date) return date.isNotEmpty ? localDateKey(new Date(date.content)) : "";
    if (value.checkbox) return value.checkbox.checked ? "\u2611" : "\u2610";
    if (value.mSelect) return value.mSelect.map(v => v.content).join(", ");
    if (value.mAsset) return value.mAsset.map(v => v.name || v.content).join(", ");
    if (value.relation || value.rollup) return (value.relation || value.rollup).contents?.map(display).join(", ") || "";
    return (value.block || value.text || value.url || value.phone || value.email || value.template)?.content || "";
};

export const renderProjection = (block: HTMLElement, protyle: IProtyle, data: IAV, cb?: (data: IAV) => void) => {
    const lang = window.scribli.languages;
    const view = data.view as IAVTable;
    const config = view.projection;
    const kind = config.kind;
    const editable = !protyle.disabled && !protyle.options.history && !window.scribli.config.readonly;
    const search = block.querySelector<HTMLElement>('[data-type="av-search"]');
    const query = search?.textContent || "";
    const isSearching = search === document.activeElement;
    const target = getAVLocateRequest(block)?.itemID;
    const previous = block.dataset.newFormRow || block.querySelector<HTMLElement>(".av__projection [data-record]")?.dataset.record?.split(":")[2];
    delete block.dataset.newFormRow;
    block.firstElementChild.outerHTML = `<div class="av__container fn__block">${genTabHeaderHTML(data, isSearching || !!query, editable)}<div class="av__projection" contenteditable="false"></div><div class="av__cursor" contenteditable="true">${Constants.ZWSP}</div></div>`;
    block.dataset.avType = kind;
    block.setAttribute("data-render", "true");
    block.removeAttribute(Constants.ATTRIBUTE_V_SCROLL);
    const tabs = block.querySelector<HTMLElement>(".layout-tab-bar");
    tabs.scrollLeft = tabs.querySelector<HTMLElement>(".item--focus").offsetLeft - 30;
    const body = block.querySelector<HTMLElement>(".av__projection");
    body.dataset.layout = kind;
    for (const event of ["mousedown", "click", "keydown", "input", "paste"]) {
        body.addEventListener(event, e => e.stopPropagation());
    }
    const toolbar = add(body, "div", "", "av__dimensions");
    if (kind === "form" && editable && !block.querySelector<HTMLElement>(".av__header").dataset.defaultTemplateId) {
        const create = add(body, "div", "", "av__dimensions");
        create.hidden = true;
        const input = add(create, "input", "", "b3-text-field");
        input.placeholder = lang.transferTitle;
        input.setAttribute("aria-label", lang.transferTitle);
        const submit = add(create, "button", lang.newRow, "b3-button");
        submit.disabled = true;
        input.oninput = () => { submit.disabled = !input.value.trim(); };
        submit.onclick = () => {
            submit.disabled = true;
            insertRows({blockElement: block, protyle, count: 1, previousID: "", title: input.value.trim()});
        };
        input.onkeydown = event => {
            if (event.key === "Enter" && !event.isComposing) submit.click();
            if (event.key === "Escape") create.hidden = true;
        };
        block.querySelector<HTMLElement>('[data-type="av-add-more"]').onclick = event => {
            event.stopPropagation();
            event.preventDefault();
            create.hidden = !create.hidden;
            if (!create.hidden) input.focus();
        };
    }
    const columns = view.columns;
    const visible = columns.filter(c => !c.hidden);
    const numbers = visible.filter(c => c.type === "number");
    const relations = visible.filter(c => c.type === "relation" && (!c.relation?.avID || c.relation.avID === data.id));
    const dates = visible.filter(c => ["date", "created", "updated"].includes(c.type));
    const titleIndex = columns.findIndex(c => c.type === "block");
    const title = (row: IAVRow) => display(row.cells[titleIndex]?.value) || lang.untitled;
    const save = (next: IAVProjection) => {
        const operation = {action: "setAttrViewProjection" as const, avID: data.id, blockID: block.dataset.nodeId, viewID: data.viewID};
        transaction(protyle, [{...operation, data: next}], [{...operation, data: config}]);
    };
    const pick = (role: Exclude<keyof IAVProjection, "kind" | "widgets">, label: string, fields: Array<{id: string; name: string}>, fallback = fields[0]?.id) => {
        const wrapper = add(toolbar, "label", label);
        const select = add(wrapper, "select", "", "b3-select");
        select.dataset.role = role;
        select.setAttribute("aria-label", label);
        const id = config[role] || fallback;
        if (!fields.some(c => c.id === id)) select.add(new Option(id ? lang.viewMissing : "--", ""));
        for (const field of fields) select.add(new Option(field.name || field.id, field.id, false, field.id === id));
        select.disabled = !editable || !fields.length;
        select.onchange = () => {
            const next = {...config, [role]: select.value};
            for (const key of ["date", "relation", "latitude", "longitude", "category", "series", "measure"] as const) {
                if (next[key] && !columns.some(c => c.id === next[key])) delete next[key];
            }
            save(next);
        };
        return select.value;
    };
    const index = (id: string) => columns.findIndex(c => c.id === id);
    const dashboard = kind === "dashboard" ? dashboardLayout(config, visible, toolbar, editable, save) : null;
    const dateIndex = kind === "feed" ? index(pick("date", lang.calendarDateField, [{id: "", name: lang.reportRecordUpdated}, ...dates])) :
        ["timeline", "gantt"].includes(kind) ?
            index(pick("date", lang.calendarDateField, dates, dates.find(c => c.type === "date")?.id)) : -1;
    const relationIndex = ["graph", "hierarchy", "gantt"].includes(kind) ?
        index(pick("relation", kind === "gantt" ? lang.projectPredecessors : kind === "hierarchy" ? lang.viewParent : lang.relation, relations)) : -1;
    const latitude = kind === "map" ? index(pick("latitude", lang.spatialLatitude, numbers, numbers.find(c => /^(latitude|lat)$/i.test(c.name))?.id)) : -1;
    const longitude = kind === "map" ? index(pick("longitude", lang.spatialLongitude, numbers, numbers.find(c => /^(longitude|lng|lon)$/i.test(c.name))?.id || numbers.find(c => c !== columns[latitude])?.id)) : -1;
    const report = ["chart", "pivot"].includes(kind);
    const category = report ? index(pick("category", lang.reportRow, visible, visible.find(c => ["select", "mSelect", "checkbox"].includes(c.type))?.id)) : -1;
    const series = kind === "pivot" ? index(pick("series", lang.reportColumn, [{id: "", name: lang.reportAll}, ...visible])) : -1;
    const measure = report ? index(pick("measure", lang.reportMetric, [{id: "", name: lang.calcResultCountAll}, ...numbers.map(c => ({id: c.id, name: `${lang.calcResultSum}: ${c.name}`}))])) : -1;
    const style = kind === "chart" ? pick("chart", lang.reportStyle, [
        {id: "bar", name: lang.reportBars}, {id: "line", name: lang.viewLine}, {id: "pie", name: lang.viewPie}
    ]) : "pivot";
    if (editable) {
        const field = add(toolbar, "button", lang.addCol, "b3-button b3-button--text");
        field.onclick = () => {
            const rect = field.getBoundingClientRect();
            addCol(protyle, block).open({x: rect.left, y: rect.bottom});
        };
    }
    const date = (row: IAVRow): IAVCellDateValue => {
        if (kind === "feed" && !config.date) {
            const v = row.cells[titleIndex]?.value;
            const content = v?.block?.updated || v?.block?.created || v?.createdAt;
            return {content, isNotEmpty: !!content};
        }
        return calendarDateValue(row.cells[dateIndex]);
    };
    const number = (row: IAVRow, i: number) => {
        const value = row.cells[i]?.value;
        return value?.number?.isNotEmpty && !value.formulaError && !value.formulaEmpty ? value.number.content : undefined;
    };
    const links = (row: IAVRow) => row.cells[relationIndex]?.value?.relation?.blockIDs || [];
    const open = (row: IAVRow) => {
        const cell = row.cells[titleIndex];
        if (!cell || protyle.options.history) return;
        openDatabaseRowByData(protyle, {avID: data.id, databaseBlockID: block.dataset.nodeId, notebookID: protyle.notebookId, itemID: row.id,
            valueID: cell.id, title: cell.value?.block?.content || "", boundBlockID: cell.value?.block?.id,
            isDetached: !!cell.value?.isDetached || !cell.value?.block?.id});
    };
    const record = (host: HTMLElement, row: IAVRow) => {
        const button = add(host, "button", title(row), "av__record");
        button.type = "button";
        button.dataset.viewRow = row.id;
        button.disabled = !!protyle.options.history;
        button.onclick = () => open(row);
        const color = view.itemColors?.[row.id];
        if (color) button.style.borderLeftColor = color;
        return button;
    };
    const list = (host: HTMLElement, rows: IAVRow[]) => {
        for (const row of rows) {
            const line = add(host, "div", "", "av__entry");
            record(line, row);
            columns.forEach((c, i) => {
                if (i === titleIndex || c.hidden) return;
                const text = display(row.cells[i]?.value);
                if (text) add(line, "span", text).title = c.name;
            });
        }
    };
    const schedule = (host: HTMLElement, rows: IAVRow[], byID: Map<string, IAVRow>, field = dateIndex) => {
        if (field < 0) add(host, "p", lang.projectNeedDate);
        const range = (r: IAVRow) => {
            const d = calendarDateValue(r.cells[field]);
            const start = d.isNotEmpty ? Date.parse(localDateKey(new Date(d.content))) : NaN;
            const end = d.hasEndDate && d.isNotEmpty2 ? Date.parse(localDateKey(new Date(d.content2))) : start;
            return {start, end: Math.max(start, end)};
        };
        const day = 86400000;
        let first = Infinity, last = -Infinity;
        for (const row of rows) {
            const {start, end} = range(row);
            if (Number.isFinite(start)) {
                first = Math.min(first, start);
                last = Math.max(last, end);
            }
        }
        const label = (time: number) => new Date(time).toISOString().slice(0, 10);
        if (Number.isFinite(first)) add(host, "div", `${label(first)} \u2014 ${label(last)}`, "av__axis");
        const span = last - first + day;
        for (const row of rows) {
            const line = add(host, "div", "", "av__schedule");
            const left = add(line, "div");
            record(left, row);
            const {start, end} = range(row);
            if (kind === "gantt") {
                for (const id of links(row)) {
                    const predecessor = byID.get(id);
                    const link = add(left, "small", `${lang.projectPredecessors}: `);
                    if (!predecessor) link.append(lang.viewUnresolved);
                    else {
                        record(link, predecessor);
                        if (range(predecessor).end > start) add(link, "span", lang.projectConflict, "ft__error");
                    }
                }
            }
            const track = add(line, "div", "", "av__track");
            if (!Number.isFinite(start)) {
                track.textContent = lang.projectUnscheduled;
                continue;
            }
            const bar = add(track, "button");
            bar.type = "button";
            bar.style.marginLeft = `${100 * (start - first) / span}%`;
            bar.style.width = `${100 * (end - start + day) / span}%`;
            bar.title = `${title(row)}: ${label(start)} - ${label(end)}`;
            bar.setAttribute("aria-label", bar.title);
            bar.onclick = () => open(row);
            add(track, "small", start === end ? label(start) : `${label(start)} - ${label(end)}`);
        }
    };
    const draw = (host: HTMLElement, rows: IAVRow[]) => {
        if (!rows.length) {
            add(host, "p", lang.viewNoRecords);
            return;
        }
        const byID = new Map(rows.map(row => [row.id, row]));
        if (kind === "form" && editable) {
            const select = add(host, "select", "", "b3-select");
            select.setAttribute("aria-label", lang.databaseRecords);
            const selected = target || previous;
            rows.forEach(row => select.add(new Option(title(row), row.id, false, selected === row.id)));
            const panel = add(host, "div");
            const load = () => {
                const next = document.createElement("div");
                next.dataset.viewRow = select.value;
                panel.replaceChildren(next);
                void openRecordPage(protyle.notebookId, `record:${data.id}:${select.value}`, next, true);
            };
            select.onchange = load;
            if (!view.groups?.length || byID.has(selected)) load();
            else select.insertBefore(new Option(lang.databaseRecords, "", true, true), select.firstChild).disabled = true;
        } else if (kind === "form") {
            for (const row of rows) {
                const section = add(host, "details");
                section.dataset.viewRow = row.id;
                add(section, "summary", title(row));
                for (const c of visible) {
                    add(section, "div", `${c.name}: ${display(row.cells[index(c.id)]?.value) || lang.databaseMissingValue}`);
                }
            }
        } else if (kind === "feed") {
            const time = (row: IAVRow) => date(row).isNotEmpty ? date(row).content : -Infinity;
            const sorted = view.sorts?.length ? rows : [...rows].sort((a, b) => time(b) - time(a));
            let group: HTMLElement;
            let last: string;
            for (const row of sorted) {
                const key = date(row).isNotEmpty ? localDateKey(new Date(date(row).content)) : lang.calendarUndated;
                if (key !== last) {
                    last = key;
                    add(host, "strong", key);
                    group = add(host, "div", "", "av__feed");
                }
                list(group, [row]);
            }
        } else if (kind === "timeline" || kind === "gantt") {
            schedule(host, rows, byID);
        } else if (kind === "map" || kind === "graph") {
            const map = kind === "map";
            const spatial: Spatial = {nodes: [], links: []};
            if (map && (latitude < 0 || longitude < 0 || latitude === longitude)) add(host, "p", lang.viewCoordinates);
            for (const row of rows) {
                const lat = number(row, latitude), lon = number(row, longitude);
                const valid = latitude !== longitude && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
                spatial.nodes.push({id: row.id, title: title(row), distance: 0, latitude: lat, longitude: lon, issue: map && !valid ? lang.spatialInvalid : ""});
                for (const to of links(row)) {
                    if (byID.has(to)) spatial.links.push({id: `${row.id}:${to}`, from: row.id, to, fieldName: columns[relationIndex].name, fromTitle: title(row), toTitle: title(byID.get(to))});
                }
            }
            if (!map && (rows.length > 250 || spatial.links.length > 1000)) add(host, "p", lang.spatialLimit);
            else {
                const plot = spatialChart(host, spatial, map, point => open(byID.get(point.id)));
                for (const factor of [1.5, 1 / 1.5]) {
                    const zoom = add(host, "button", factor > 1 ? "+" : "-", "b3-button b3-button--text");
                    zoom.onclick = () => plot.zoom(factor);
                }
                spatial.nodes.forEach(point => {
                    const button = record(host, byID.get(point.id));
                    if (point.issue) button.append(` (${lang.spatialUnplaced})`);
                    button.onfocus = button.onmouseenter = () => plot.highlight(point.id);
                });
                return;
            }
            list(host, rows);
        } else if (kind === "hierarchy") {
            const children = new Map<string, IAVRow[]>();
            for (const row of rows) {
                const parent = links(row).find(id => byID.has(id)) || "";
                if (!children.has(parent)) children.set(parent, []);
                children.get(parent).push(row);
            }
            const seen = new Set<string>();
            const tree = (root: IAVRow) => {
                const stack = [{parent: host, row: root}];
                while (stack.length) {
                    const {parent, row} = stack.pop();
                    if (seen.has(row.id)) {
                        add(parent, "small", lang.viewCycle);
                        continue;
                    }
                    seen.add(row.id);
                    const nested = children.get(row.id);
                    const branch = add(parent, nested ? "details" : "div", "", "av__branch");
                    if (branch instanceof HTMLDetailsElement) branch.open = true;
                    const label = nested ? add(branch, "summary") : branch;
                    record(label, row);
                    if (links(row).length > 1) add(label, "small", lang.viewCycle);
                    if (links(row).some(id => !byID.has(id))) add(label, "small", lang.viewUnresolved);
                    nested?.slice().reverse().forEach(child => stack.push({parent: branch, row: child}));
                }
            };
            children.get("")?.forEach(tree);
            for (const row of rows) if (!seen.has(row.id)) tree(row);
        } else if (dashboard) {
            drawDashboard(host, rows, dashboard, columns, (r, i) => display(r.cells[i]?.value) || lang.databaseMissingValue,
                number, list, (el, items, i) => schedule(el, items, byID, i), target);
        } else if (report) {
            const entries = rows.map(row => ({row, category: display(row.cells[category]?.value) || lang.databaseMissingValue,
                series: series < 0 ? lang.reportAll : display(row.cells[series]?.value) || lang.databaseMissingValue,
                amount: measure < 0 ? 1 : number(row, measure)}));
            const first = add(host, "div");
            const detail = add(host, "div");
            const drill = (items: IAVRow[]) => {
                detail.replaceChildren();
                add(detail, "strong", `${lang.databaseRecords} (${items.length})`);
                list(detail, items);
            };
            renderReport(first, entries, style, drill);
            if (byID.has(target)) drill([byID.get(target)]);
        } else list(host, rows);
    };
    if (kind === "gantt" && editable) {
        const tasks = new Map((view.groups?.length ? (view.groups as IAVTable[]).flatMap(g => g.rows || []) : view.rows || []).map(r => [r.id, r]));
        inlineProject(body, protyle.notebookId, data.id, config, id => {
            if (tasks.has(id)) open(tasks.get(id));
            else void openRecordPage(protyle.notebookId, `record:${data.id}:${id}`);
        });
    }
    if (config.relation && relationIndex < 0 || ["graph", "hierarchy", "gantt"].includes(kind) && !relations.length) {
        add(body, "p", lang.viewUnlinked);
    }
    if (report && (category < 0 || config.measure && measure < 0 || config.series && series < 0 && kind === "pivot")) {
        add(body, "p", lang.viewMissing);
    } else if (view.groups?.length) {
        for (const group of view.groups as IAVTable[]) {
            if (group.groupHidden) continue;
            const section = add(body, "details");
            section.open = !group.groupFolded;
            add(section, "summary", display(group.groupValue) || group.name || lang.databaseMissingValue);
            draw(section, group.rows || []);
        }
    } else draw(body, view.rows || []);
    bindAvSearch({blockElement: block, query, isSearching, onChange: () => updateSearch(block, protyle)});
    cb?.(data);
    finishAVLocate(block, protyle, data);
};
