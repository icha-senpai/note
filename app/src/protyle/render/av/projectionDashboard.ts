import {arrangeWidgets} from "../../../workspaceDashboard";
import {renderReport} from "./projectionReport";

const button = (host: HTMLElement, label: string, click: () => void) => {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "b3-button b3-button--text";
    el.textContent = label;
    el.onclick = click;
    host.append(el);
    return el;
};

export const dashboardLayout = (config: IAVProjection, fields: IAVColumn[], toolbar: HTMLElement, editable: boolean,
                                save: (config: IAVProjection) => void) => {
    const lang = window.scribli.languages;
    const styles = {bar: lang.reportBars, line: lang.viewLine, pie: lang.viewPie, pivot: lang.reportPivot,
        list: lang._attrView.list, timeline: lang._attrView.timeline, metric: lang.viewMetric};
    const dates = fields.filter(c => ["date", "updated", "created"].includes(c.type));
    const category = config.category || (fields.find(c => ["select", "mSelect", "checkbox"].includes(c.type)) || fields[0])?.id;
    const widgets: IAVWidget[] = config.widgets || [
        {id: "chart", name: "", style: config.chart || "bar", category, measure: config.measure},
        {id: "second", name: "", style: config.widget || "list", category, measure: config.measure, series: config.series, date: config.date}
    ];
    if (editable) {
        const editor = document.createElement("div");
        editor.className = "av__arrange";
        toolbar.after(editor);
        let draft: IAVWidget[];
        const draw = () => {
            editor.replaceChildren();
            arrangeWidgets(editor, draft, draw, (row, w) => {
                const choose = (key: "style" | "category" | "measure" | "series" | "date", label: string,
                                options: Array<{id: string; name: string}>) => {
                    const select = document.createElement("select");
                    select.className = "b3-select";
                    select.setAttribute("aria-label", label);
                    row.append(select);
                    for (const o of options) select.add(new Option(o.name || o.id, o.id));
                    select.value = w[key] || "";
                    if (select.selectedIndex < 0) select.add(new Option(lang.viewMissing, "", true, true));
                    select.onchange = () => {
                        if (key === "style") {
                            Object.assign(w, {category: "", measure: "", series: "", date: "", style: select.value});
                            draw();
                        } else w[key] = select.value;
                    };
                };
                choose("style", lang.reportStyle, Object.entries(styles).map(([id, name]) => ({id, name})));
                if (w.style === "timeline") choose("date", lang.calendarDateField, [{id: "", name: lang.default}, ...dates]);
                if (!["metric", "timeline", "list"].includes(w.style)) {
                    choose("category", lang.reportRow, [{id: "", name: lang.default}, ...fields]);
                }
                if (w.style === "pivot") choose("series", lang.reportColumn, [{id: "", name: lang.reportAll}, ...fields]);
                if (!["timeline", "list"].includes(w.style)) {
                    choose("measure", lang.reportMetric, [{id: "", name: lang.calcResultCountAll}, ...fields.filter(c => c.type === "number")]);
                }
                row.querySelector("input").maxLength = 80;
            });
            button(editor, lang.viewAddWidget, () => {
                draft.push({id: Lute.NewNodeID(), name: "", style: "metric"});
                draw();
            }).disabled = draft.length >= 12;
            button(editor, lang.viewSaveLayout, () => save({kind: "dashboard", widgets: draft})).disabled = !draft.length;
            button(editor, lang.cancel, () => editor.replaceChildren());
        };
        button(toolbar, lang.viewArrange, () => {
            if (editor.childElementCount) return;
            draft = widgets.map(w => ({...w}));
            draw();
        });
    }
    return {widgets, styles, defaultCategory: category, defaultDate: dates[0]?.id};
};

export const drawDashboard = (host: HTMLElement, rows: IAVRow[], layout: ReturnType<typeof dashboardLayout>,
                              fields: IAVColumn[], label: (row: IAVRow, index: number) => string,
                              number: (row: IAVRow, index: number) => number,
                              list: (el: HTMLElement, records: IAVRow[]) => void,
                              timeline: (el: HTMLElement, records: IAVRow[], index: number) => void, target: string) => {
    const lang = window.scribli.languages;
    const index = (id: string) => fields.findIndex(c => c.id === id && !c.hidden);
    const grid = document.createElement("div");
    grid.className = "av__widgets";
    const detail = document.createElement("div");
    const reset = button(host, lang.widgetReset, () => draw());
    host.append(grid, detail);
    const draw = (source?: string, selected = rows) => {
        grid.replaceChildren();
        detail.replaceChildren();
        reset.hidden = !source;
        for (const w of layout.widgets) {
            const items = w.id === source ? rows : selected;
            const panel = document.createElement("div");
            grid.append(panel);
            panel.dataset.widget = w.id;
            panel.style.height = `${w.height || 350}px`;
            if (w.wide) panel.style.gridColumn = "1 / -1";
            const heading = document.createElement("strong");
            heading.textContent = `${w.name || layout.styles[w.style as keyof typeof layout.styles]} (${items.length})`;
            panel.append(heading);
            const drill = (subset: IAVRow[]) => draw(w.id, subset);
            if ([w.measure, w.category, w.series, w.date].some(id => id && index(id) < 0)) {
                panel.append(lang.viewMissing);
                continue;
            }
            if (w.style === "list") list(panel, items);
            else if (w.style === "timeline") timeline(panel, items, index(w.date || layout.defaultDate));
            else {
                const category = index(w.category || layout.defaultCategory);
                const series = index(w.series);
                const metric = index(w.measure);
                const entries = items.map(row => ({row, category: label(row, category),
                    series: series < 0 ? lang.reportAll : label(row, series), amount: metric < 0 ? 1 : number(row, metric)}));
                if (w.style === "metric") {
                    const values = entries.filter(e => Number.isFinite(e.amount));
                    const text = values.length ? values.reduce((n, v) => n + v.amount, 0).toLocaleString() : lang.databaseMissingValue;
                    button(panel, text, () => drill(items)).classList.add("av__metric");
                } else renderReport(panel, entries, w.style, drill);
            }
        }
        if (source) list(detail, selected);
        else if (target) list(detail, rows.filter(row => row.id === target));
    };
    draw();
};
