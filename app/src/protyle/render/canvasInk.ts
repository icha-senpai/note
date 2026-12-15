import {Dialog} from "../../dialog";

interface Stroke {
    id: string;
    color: string;
    width: number;
    opacity: number;
    points: number[];
    pressure?: number[];
}

export interface CanvasInk {
    width: number;
    height: number;
    strokes: Stroke[];
}

const valid = (ink: CanvasInk) => {
    const range = (n: number, max: number) => Number.isFinite(n) && n > 0 && n <= max;
    let total = 0;
    return range(ink?.width, 1e7) && range(ink.height, 1e7) && Array.isArray(ink.strokes) &&
        ink.strokes.length <= 4096 && ink.strokes.every(s => s && typeof s.color === "string" &&
            /^#[\da-f]{6}$/i.test(s.color) && range(s.width, 1e6) && Number.isFinite(s.opacity) &&
            s.opacity >= 0 && s.opacity <= 1 && Array.isArray(s.points) && s.points.length >= 4 &&
            !(s.points.length % 2) && (total += s.points.length) <= 500000 &&
            s.points.every(n => Number.isFinite(n) && Math.abs(n) <= 1e8) &&
            (s.pressure == null || (Array.isArray(s.pressure) && s.pressure.length * 2 === s.points.length &&
                s.pressure.every(p => Number.isFinite(p) && p >= 0 && p <= 1))));
};

// Batch segments by width so a long stroke needs at most 16 SVG paths.
const pressurePaths = ({pressure, points, width}: Stroke) => {
    const paths = Array<string>(16).fill("");
    for (let j = 1; j < pressure.length; j++) {
        const i = 2 * j;
        const bucket = Math.round(7.5 * (pressure[j - 1] + pressure[j]));
        paths[bucket] += `M${points[i - 2]} ${points[i - 1]}L${points[i]} ${points[i + 1]}`;
    }
    return paths.map((d, i) => d ? `<path d="${d}" stroke-width="${width * (0.25 + i / 10)}"/>` : "").join("");
};

export const inkPreview = (ink: CanvasInk) => {
    if (!valid(ink)) return "";
    return `<svg class="canvas-ink-sheet" viewBox="0 0 ${ink.width} ${ink.height}" width="100%" height="100%" fill="none" stroke-linejoin="round" stroke-linecap="round" style="display:block;background:white;touch-action:none">${ink.strokes.map((s, i) => s.pressure ?
        `<g data-stroke="${i}" stroke="${s.color}" opacity="${s.opacity}">${pressurePaths(s)}</g>` :
        `<polyline data-stroke="${i}" points="${s.points.join(" ")}" stroke="${s.color}" stroke-width="${s.width}" stroke-opacity="${s.opacity}"/>`).join("")}</svg>`;
};

export const editInk = (source: CanvasInk, save: (value: CanvasInk) => Promise<boolean>) => {
    if (!valid(source)) return;
    const l = window.scribli.languages;
    const ink = structuredClone(source);
    const close = (): void => dialog.destroy();
    const dialog = new Dialog({title: l.canvasInk, width: "min(940px, 96vw)",
        destroyCallback: () => window.removeEventListener("scribli:closeNotebook", close),
        content: `<div class="b3-dialog__content canvas-ink">
<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:12px">
<select class="b3-select" aria-label="${l.canvasInkTool}"><option value="move">${l.move}</option><option value="draw">${l.canvasDraw}</option></select>
<input type="color" aria-label="${l.color}" value="#183c63">
<label>${l.canvasWeight} <input type="range" min="1" max="24" value="3"></label>
<button class="b3-button b3-button--outline" data-ink="remove">${l.delete}</button>
<button class="b3-button b3-button--outline" data-ink="undo">${l.undo}</button>
<span role="status"></span></div>
<div class="canvas-ink-paper" style="height:min(50vh,520px);border:1px solid var(--b3-border-color);overflow:hidden"></div>
<div role="alert" class="ft__error"></div></div>
<div class="b3-dialog__action"><button class="b3-button b3-button--cancel">${l.cancel}</button><button class="b3-button">${l.apply}</button></div>`});
    window.addEventListener("scribli:closeNotebook", close);
    const root = dialog.element.querySelector<HTMLElement>(".canvas-ink");
    const paper = root.querySelector<HTMLElement>(".canvas-ink-paper");
    const tool = root.querySelector("select");
    const [color, width] = Array.from(root.querySelectorAll("input"));
    const [remove, undo] = Array.from(root.querySelectorAll("button"));
    const [cancel, apply] = Array.from(dialog.element.querySelectorAll<HTMLButtonElement>(".b3-dialog__action button"));
    const history: Array<{strokes: Stroke[]; selection: number}> = [];
    let selected = -1;
    let drag: {pointer: number; start: DOMPoint; original: Stroke; drawing: boolean};
    let svg: SVGSVGElement;
    const units = () => 1 / svg.getScreenCTM().a;
    // Treat a near miss as a hit for fine pen strokes. Prefer the closest
    // segment, then the topmost stroke when lines overlap.
    const pick = (p: DOMPoint) => {
        let index = -1;
        let best = 7 * units();
        ink.strokes.forEach(({points, width}, i) => {
            for (let j = 2; j < points.length; j += 2) {
                const x = points[j - 2], y = points[j - 1];
                const dx = points[j] - x, dy = points[j + 1] - y;
                const t = Math.max(0, Math.min(1, ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy || 1)));
                const distance = Math.max(0, Math.hypot(p.x - x - dx * t, p.y - y - dy * t) - width / 2);
                if (distance <= best) {
                    best = distance;
                    index = i;
                }
            }
        });
        return index;
    };
    const refresh = () => {
        paper.innerHTML = inkPreview(ink);
        svg = paper.querySelector("svg");
        svg.style.cursor = tool.value === "draw" ? "crosshair" : "grab";
        const stroke = ink.strokes[selected];
        if (stroke) {
            svg.querySelector<SVGElement>(`[data-stroke="${selected}"]`).style.filter = "drop-shadow(0 0 3px #009aff)";
            color.value = stroke.color;
            width.value = String(stroke.width / units());
        }
        root.querySelector("[role=status]").textContent = `${l.canvasStrokes}: ${ink.strokes.length}`;
        remove.disabled = !stroke;
        undo.disabled = !history.length;
        apply.disabled = !history.length;
    };
    // Strokes are replaced rather than mutated, so history shares unchanged coordinates.
    const remember = () => {
        history.push({strokes: ink.strokes.slice(), selection: selected});
        if (history.length > 30) history.shift();
    };
    const point = (e: PointerEvent) => new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    const inside = (p: DOMPoint) => p.x >= 0 && p.x <= ink.width && p.y >= 0 && p.y <= ink.height;
    paper.onpointerdown = e => {
        if (e.button || drag) return;
        const p = point(e);
        if (!inside(p)) return;
        const drawing = tool.value === "draw";
        if (drawing) {
            if (ink.strokes.length >= 4096 || ink.strokes.reduce((n, s) => n + s.points.length, 0) > 499996) {
                root.querySelector("[role=alert]").textContent = l.canvasInkLimit;
                return;
            }
            remember();
            selected = ink.strokes.length;
            ink.strokes.push({id: Lute.NewNodeID(), color: color.value, width: Math.min(1e6, Number(width.value) * units()),
                opacity: 1, points: [p.x, p.y, p.x, p.y],
                ...(e.pointerType === "pen" ? {pressure: [e.pressure, e.pressure]} : {})});
        } else {
            selected = pick(p);
        }
        refresh();
        if (selected < 0) return;
        drag = {pointer: e.pointerId, start: p, original: ink.strokes[selected], drawing};
        paper.setPointerCapture(e.pointerId);
    };
    paper.onpointermove = e => {
        if (drag?.pointer !== e.pointerId) return;
        const p = point(e);
        if (!inside(p)) return;
        const stroke = ink.strokes[selected];
        const el = svg.querySelector(`[data-stroke="${selected}"]`);
        if (drag.drawing) {
            let remaining = 500000 - ink.strokes.reduce((n, s) => n + s.points.length, 0);
            const samples = e.getCoalescedEvents?.();
            for (const sample of samples?.length ? samples : [e]) {
                if (remaining < 2) break;
                const pos = point(sample);
                if (!inside(pos)) continue;
                stroke.points.push(pos.x, pos.y);
                stroke.pressure?.push(sample.pressure);
                remaining -= 2;
            }
            if (stroke.pressure) el.innerHTML = pressurePaths(stroke);
            else el.setAttribute("points", stroke.points.join(" "));
        } else {
            const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
            if (!dx && !dy && stroke === drag.original) return;
            if (stroke === drag.original) remember();
            ink.strokes[selected] = {...stroke, points: drag.original.points.map((n, i) => n + (i % 2 ? dy : dx))};
            el.setAttribute("transform", `translate(${dx} ${dy})`);
        }
    };
    paper.onlostpointercapture = () => {
        drag = undefined;
        if (!valid(ink)) {
            ink.strokes = history.pop().strokes;
            selected = -1;
        }
        refresh();
    };
    tool.onchange = () => { selected = -1; refresh(); };
    color.onchange = width.onchange = e => {
        if (selected < 0) return;
        remember();
        const stroke = ink.strokes[selected];
        ink.strokes[selected] = e.target === color ? {...stroke, color: color.value} :
            {...stroke, width: Math.min(1e6, Number(width.value) * units())};
        refresh();
    };
    remove.onclick = () => { remember(); ink.strokes.splice(selected, 1); selected = -1; refresh(); };
    undo.onclick = () => {
        const previous = history.pop();
        ink.strokes = previous.strokes;
        selected = previous.selection;
        refresh();
    };
    cancel.onclick = close;
    apply.onclick = async () => {
        apply.disabled = root.inert = true;
        try {
            if (await save(ink)) return close();
            root.querySelector("[role=alert]").textContent = l.canvasConflict;
        } catch (err) {
            root.querySelector("[role=alert]").textContent = err.message;
        } finally {
            apply.disabled = root.inert = false;
        }
    };
    if (!ink.strokes.length) tool.value = "draw";
    refresh();
};
