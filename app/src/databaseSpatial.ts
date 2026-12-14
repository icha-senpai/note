// Natural Earth 1:110m land v5.1.2, public domain. Polygon coordinates
// rounded to 0.001 degrees; no tile requests or geocoding.
const land: number[][][][] = require("./assets/land110m.json");

interface Point {
    id: string;
    title: string;
    distance: number;
    latitude?: number;
    longitude?: number;
    issue?: string;
}

export interface Spatial {
    nodes: Point[];
    links: Array<{id: string; from: string; to: string; fieldName: string; fromTitle: string; toTitle: string; backName?: string}>;
    plan?: string;
    canvasID?: string;
}

type XY = [number, number];

export const spatialChart = (host: HTMLElement, view: Spatial, map: boolean, select: (p: Point) => void) => {
    const frame = document.createElement("div");
    frame.className = "database-spatial__frame";
    host.append(frame);
    const canvas = document.createElement("canvas");
    frame.append(canvas);
    const c = canvas.getContext("2d");
    const colors = getComputedStyle(host);
    const primary = colors.getPropertyValue("--b3-theme-primary");
    const text = colors.getPropertyValue("--b3-theme-on-background");
    const coords = new Map<string, XY>();
    const nodes = view.nodes.filter(n => !n.issue);
    const width = Math.max(540, host.clientWidth);
    let height = width / 2;
    if (map) {
        for (const n of nodes) coords.set(n.id, [(n.longitude + 180) * width / 360, (90 - n.latitude) * height / 180]);
    } else {
        const layers = new Map<number, Point[]>();
        for (const n of nodes) {
            if (!layers.has(n.distance)) layers.set(n.distance, []);
            layers.get(n.distance).push(n);
        }
        // With no focus all records are roots. Use a ring rather than a
        // single column so links between peers remain visible.
        if (layers.size === 1) {
            height = Math.max(330, Math.min(650, nodes.length * 23));
            nodes.forEach((n, i) => {
                const a = 2 * Math.PI * i / nodes.length;
                coords.set(n.id, [width / 2 + Math.cos(a) * (width / 2 - 88), height / 2 + Math.sin(a) * (height / 2 - 40)]);
            });
        } else {
            height = Math.min(1400, Math.max(300, ...Array.from(layers.values(), group => group.length * 46)));
            layers.forEach((group, level) => group.forEach((n, i) => {
                coords.set(n.id, [84 + level * (width - 168) / (layers.size - 1), (i + 0.5) * height / group.length]);
            }));
        }
    }
    let zoom = 1;
    let current = "";
    const paint = () => {
        const scale = Math.min(2 * zoom, window.devicePixelRatio * zoom, Math.sqrt(12000000 / (width * height)));
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        canvas.style.width = `${width * zoom}px`;
        canvas.style.height = `${height * zoom}px`;
        c.scale(scale, scale);
        c.fillStyle = c.strokeStyle = text;
        if (map) {
            c.globalAlpha = 0.14;
            for (const polygon of land) {
                c.beginPath();
                for (const ring of polygon) {
                    ring.forEach(([lon, lat], i) => {
                        const x = (lon + 180) * width / 360;
                        const y = (90 - lat) * height / 180;
                        if (i) c.lineTo(x, y);
                        else c.moveTo(x, y);
                    });
                    c.closePath();
                }
                c.fill("evenodd");
            }
            for (let i = 1; i < 12; i++) c.fillRect(width * i / 12, 0, 0.7, height);
            for (let i = 1; i < 6; i++) c.fillRect(0, height * i / 6, width, 0.7);
        } else {
            for (const edge of view.links) {
                const [x, y] = coords.get(edge.from);
                const [u, v] = coords.get(edge.to);
                const selected = current === edge.from || current === edge.to;
                c.globalAlpha = selected ? 1 : 0.28;
                c.strokeStyle = selected ? primary : text;
                c.beginPath();
                if (edge.from === edge.to) c.arc(x, y - 10, 10, 0, 2 * Math.PI);
                else {
                    c.moveTo(x, y);
                    c.lineTo(u, v);
                    const angle = Math.atan2(v - y, u - x);
                    for (const sign of [-1, 1]) {
                        c.moveTo(u - 5 * Math.cos(angle), v - 5 * Math.sin(angle));
                        c.lineTo(u - 14 * Math.cos(angle + sign * 0.33), v - 14 * Math.sin(angle + sign * 0.33));
                    }
                }
                c.stroke();
            }
        }
        c.globalAlpha = 1;
        c.font = "12px sans-serif";
        c.textAlign = "center";
        for (const n of nodes) {
            const [x, y] = coords.get(n.id);
            c.fillStyle = primary;
            c.beginPath();
            c.arc(x, y, n.id === current ? 8 : 4, 0, Math.PI * 2);
            c.fill();
            if (n.id === current || nodes.length <= 24) {
                c.fillStyle = text;
                c.fillText(n.title, Math.min(width - 58, Math.max(58, x)), y < 24 ? y + 20 : y - 12, 112);
            }
        }
    };
    canvas.onclick = e => {
        const hits = nodes.filter(n => {
            const [x, y] = coords.get(n.id);
            return Math.hypot(x - e.offsetX / zoom, y - e.offsetY / zoom) <= 10;
        });
        if (hits.length) select(hits[(hits.findIndex(n => n.id === current) + 1) % hits.length]);
    };
    paint();
    return {
        highlight: (id: string) => { current = id; paint(); },
        zoom: (factor: number) => {
            const next = Math.max(1, Math.min(4, zoom * factor));
            const ratio = next / zoom;
            const left = (frame.scrollLeft + frame.clientWidth / 2) * ratio - frame.clientWidth / 2;
            const top = (frame.scrollTop + frame.clientHeight / 2) * ratio - frame.clientHeight / 2;
            zoom = next;
            paint();
            frame.scrollTo(left, top);
        },
    };
};

export const databaseSpatial = (root: HTMLElement, db: {id: string; name: string; fields: Array<{type: string; name: string; id: string}>},
    request: (action: string, args: object) => Promise<{spatial: Spatial}>, active: () => boolean,
    open: (id: string) => void, relationship: (id: string) => void) => {
    const lang = window.scribli.languages;
    const add = <T extends keyof HTMLElementTagNameMap>(host: HTMLElement, tag: T, text = "") => {
        const el = document.createElement(tag);
        el.textContent = text;
        host.append(el);
        return el;
    };
    const button = (host: HTMLElement, label: string, click: () => void) => {
        const el = add(host, "button", label);
        el.className = "b3-button b3-button--text";
        el.onclick = click;
        return el;
    };
    add(root, "h2", db.name);
    const controls = add(root, "div");
    controls.className = "database-report__controls";
    const pick = (label: string, choices: string[][]) => {
        const el = add(add(controls, "label", label), "select");
        el.setAttribute("aria-label", label);
        el.className = "b3-select fn__block";
        for (const [id, name] of choices) el.add(new Option(name, id));
        return el;
    };
    const mode = pick(lang.databaseSpatial, [["graph", lang.databaseGraph], ["map", lang.databaseMap]]);
    const fields = (type: string) => db.fields.filter(f => f.type === type).map(f => [f.id, f.name]);
    const rel = pick(lang.databaseLinks, [["", lang.spatialAll], ...fields("relation")]);
    const depth = pick(lang.spatialDepth, ["1", "2", "3", "4"].map(s => [s, s]));
    const latitude = pick(lang.spatialLatitude, [["", "--"], ...fields("number")]);
    const longitude = pick(lang.spatialLongitude, [["", "--"], ...fields("number")]);
    latitude.value = fields("number").find(([, name]) => /^(latitude|lat)$/i.test(name))?.[0] || "";
    longitude.value = fields("number").find(([, name]) => /^(longitude|lon|lng)$/i.test(name))?.[0] || "";
    const search = add(controls, "input");
    search.type = "search";
    search.placeholder = lang.search;
    search.className = "b3-text-field";
    const status = add(root, "div");
    status.setAttribute("role", "status");
    const output = add(root, "div");
    let token = 0;
    let focused = "";
    const load = async (focus = "") => {
        focused = focus;
        const version = ++token;
        status.textContent = "";
        output.replaceChildren();
        const map = mode.value === "map";
        latitude.parentElement.hidden = longitude.parentElement.hidden = !map;
        rel.parentElement.hidden = depth.parentElement.hidden = map;
        if (map && (!latitude.value || !longitude.value)) return;
        const object = `database:${db.id}`;
        const spatial = map ? {mode: mode.value, search: search.value, latitude: latitude.value, longitude: longitude.value} :
            {mode: mode.value, depth: Number(depth.value), relation: rel.value, search: focus ? "" : search.value, focus};
        try {
            const {spatial: view} = await request("database_spatial", {object, spatial});
            if (!active() || version !== token) return;
            const invalid = view.nodes.filter(n => n.issue).length;
            status.textContent = `${lang.databaseRecords}: ${view.nodes.length} / ${map ? `${lang.spatialUnplaced}: ${invalid}` : `${lang.databaseLinks}: ${view.links.length}`}`;
            const tools = add(output, "div");
            if (focus) button(tools, lang.spatialAll, () => load());
            const details = add(output, "div");
            const select = (point: Point) => {
                plot?.highlight(point.id);
                details.replaceChildren();
                button(details, point.title, () => open(point.id));
                if (!map && point.id.startsWith(`record:${db.id}:`)) button(details, lang.spatialFocus, () => {
                    search.value = "";
                    load(point.id);
                });
                if (map) add(details, "span", point.issue ? (point.issue === "invalid" ? lang.spatialInvalid : lang.collectionMissing) : `${point.latitude}, ${point.longitude}`);
                for (const edge of view.links) {
                    if (edge.from !== point.id && edge.to !== point.id) continue;
                    const row = add(details, "div");
                    const other = edge.from === point.id;
                    button(row, other ? edge.fieldName : edge.backName || `<- ${edge.fieldName}`, () => relationship(edge.id));
                    button(row, other ? edge.toTitle : edge.fromTitle, () => open(other ? edge.to : edge.from));
                }
            };
            const plot = map || view.nodes.length <= 250 && view.links.length <= 1000 ? spatialChart(output, view, map, select) : null;
            if (plot) {
                button(tools, lang.zoomIn, () => plot.zoom(1.5));
                button(tools, lang.zoomOut, () => plot.zoom(1 / 1.5));
            } else add(tools, "small", lang.spatialLimit);
            if (view.plan && !window.scribli.config.readonly) {
                const save = button(tools, lang.spatialSave, async () => {
                    save.disabled = true;
                    try {
                        const result = await request("save_spatial_canvas", {object, spatial, plan: view.plan});
                        if (active() && token === version) status.textContent = `${lang.spatialSaved}: ${result.spatial.canvasID}`;
                    } catch (error) {
                        if (active() && token === version) status.textContent = error.message;
                    }
                });
            }
            const list = add(output, "div");
            list.className = "database-spatial__list";
            for (const point of view.nodes) {
                const row = add(list, "div");
                button(row, point.title, () => select(point)).title = point.id;
                if (map) add(row, "small", point.issue ? (point.issue === "invalid" ? lang.spatialInvalid : lang.collectionMissing) : `${point.latitude}, ${point.longitude}`);
                button(row, lang.recordPage, () => open(point.id));
            }
        } catch (error) {
            if (active() && version === token) status.textContent = error.message;
        }
    };
    button(controls, lang.refresh, () => load(focused));
    for (const el of [mode, latitude, longitude]) el.onchange = () => load();
    for (const el of [rel, depth]) el.onchange = () => load(focused);
    search.oninput = () => {
        token++;
        focused = "";
        status.textContent = "";
        output.replaceChildren();
        if (!search.value) load();
    };
    search.onkeydown = e => { if (e.key === "Enter") load(); };
    load();
};
