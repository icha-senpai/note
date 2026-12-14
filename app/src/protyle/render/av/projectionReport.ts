import {Constants} from "../../../constants";
import {addScript} from "../../util/addScript";

export interface ReportRow {
    category: string;
    series: string;
    amount?: number;
    row: IAVRow;
}

const bucket = (rows: ReportRow[], key: "category" | "series") => {
    const result = new Map<string, ReportRow[]>();
    for (const entry of rows) {
        if (!result.has(entry[key])) result.set(entry[key], []);
        result.get(entry[key]).push(entry);
    }
    return result;
};

const total = (rows: ReportRow[]) => {
    const values = rows.filter(r => Number.isFinite(r.amount));
    return values.length ? values.reduce((sum, r) => sum + r.amount, 0) : null;
};

export const renderReport = (host: HTMLElement, rows: ReportRow[], style: string, drill: (rows: IAVRow[]) => void) => {
    const lang = window.scribli.languages;
    const groups = bucket(rows, "category");
    const labels = Array.from(groups.keys());
    const values = Array.from(groups.values(), total);
    const show = (entries: ReportRow[]) => drill(entries.map(e => e.row));
    if (style !== "pivot") {
        if (style === "pie" && (values.some(v => v < 0) || !values.some(v => v > 0))) {
            host.append(lang.viewPieNegative);
        } else {
            const plot = document.createElement("div");
            plot.style.height = "260px";
            host.append(plot);
            void addScript(`${Constants.PROTYLE_CDN}/js/echarts/echarts.min.js?v=5.3.2`, "protyleEchartsScript").then(() => {
                if (!plot.isConnected) return;
                const chart = window.echarts.init(plot, window.scribli.config.appearance.mode === 1 ? "dark" : undefined);
                const pie = style === "pie";
                chart.setOption({
                    backgroundColor: "transparent", animation: false, tooltip: {renderMode: "richText"},
                    grid: {left: 12, right: 20, top: 20, bottom: 16, containLabel: true},
                    ...(!pie && {xAxis: {type: "category", data: labels}, yAxis: {type: "value"}}),
                    series: [{type: style, radius: ["32%", "72%"], data: values.map((value, i) => ({name: labels[i], value}))}]
                });
                chart.on("click", e => show(groups.get(labels[e.dataIndex])));
                const observer = new ResizeObserver(() => {
                    if (plot.isConnected) chart.resize();
                    else {
                        observer.disconnect();
                        window.echarts.dispose(plot);
                    }
                });
                observer.observe(plot);
            });
        }
    }
    const columns = style === "pivot" ? Array.from(bucket(rows, "series").keys()) : [];
    if (columns.length * labels.length > 10000) {
        host.append(lang.reportTooWide);
        return;
    }
    const table = document.createElement("table");
    table.className = "av__matrix";
    host.append(table);
    const header = table.createTHead().insertRow();
    for (const label of ["", ...columns, lang.reportAll]) {
        const cell = document.createElement("th");
        cell.textContent = label;
        header.append(cell);
    }
    const body = table.createTBody();
    const line = (name: string, entries: ReportRow[]) => {
        const tr = body.insertRow();
        tr.insertCell().textContent = name;
        const bySeries = bucket(entries, "series");
        for (const set of [...columns.map(c => bySeries.get(c)), entries]) {
            const cell = tr.insertCell();
            if (!set) continue;
            const button = document.createElement("button");
            button.type = "button";
            button.className = "b3-button b3-button--text";
            button.textContent = total(set)?.toLocaleString() ?? lang.databaseMissingValue;
            button.onclick = () => show(set);
            cell.append(button);
        }
    };
    groups.forEach((entries, name) => line(name, entries));
    line(lang.reportAll, rows);
};
