export const manualTagSort = 6;
export const recentTagSort = 10;

interface TagOrder {
    seen: Record<string, number>;
    manual: Record<string, string[]>;
}

const storageKey = () => `scribliTagOrder:${window.scribli.config.system.workspaceDir}`;

const read = (): TagOrder => {
    try {
        const data = JSON.parse(localStorage.getItem(storageKey()));
        if (data?.seen && data?.manual) return data;
    } catch { /* A restricted session can still display tags. */ }
    return {seen: {}, manual: {}};
};

const save = (data: TagOrder) => {
    try {
        localStorage.setItem(storageKey(), JSON.stringify(data));
    } catch { /* Keep the current tree usable without storage. */ }
};

export const orderTags = (tags: IBlockTree[], mode: number, state: TagOrder, now: number, decode: (label: string) => string, parent = "") => {
    const saved = mode === manualTagSort ? state.manual["/" + decode(parent)] || [] : [];
    const rank = new Map(saved.map((name, i) => [name, i]));
    for (const tag of tags) {
        const key = "/" + tag.label;
        state.seen[key] ??= now;
        if (tag.children?.length) orderTags(tag.children, mode, state, now, decode, tag.label);
    }
    if (mode === manualTagSort && rank.size) {
        const positions = new Map(tags.map(tag => [tag, rank.get(decode(tag.label)) ?? tags.length + rank.size]));
        tags.sort((a, b) => positions.get(a) - positions.get(b));
    } else if (mode === recentTagSort) {
        tags.sort((a, b) => state.seen["/" + b.label] - state.seen["/" + a.label]);
    }
};

export const applyTagOrder = (tags: IBlockTree[], mode: number, decode: (label: string) => string) => {
    if (!tags?.length) return;
    const state = read();
    const size = Object.keys(state.seen).length;
    orderTags(tags, mode, state, Date.now(), decode);
    if (size !== Object.keys(state.seen).length && !window.scribli.config.readonly) save(state);
};

export const moveTag = (element: HTMLElement, delta: number) => {
    const siblings = Array.from(element.parentElement.querySelectorAll<HTMLElement>(":scope > li[data-label]"));
    const index = siblings.indexOf(element);
    if (index < 0 || !siblings[index + delta]) return;
    const names = siblings.map(item => item.dataset.label);
    const label = names[index];
    const parent = label.slice(0, Math.max(0, label.lastIndexOf("/")));
    [names[index], names[index + delta]] = [names[index + delta], names[index]];
    const state = read();
    state.manual["/" + parent] = names;
    save(state);
};
