export const cardSelector = ".av__gallery-item[data-id]";
export const cardActions = ".av__gallery-actions button, .av__row-actions button";

export const setCardTabStop = (item: HTMLElement, active: boolean) => {
    item.tabIndex = active ? 0 : -1;
    item.querySelectorAll<HTMLElement>(cardActions).forEach(control => control.tabIndex = item.tabIndex);
};

export const prepareCards = (container: HTMLElement) => {
    const current = container.querySelector<HTMLElement>(".av__gallery-item[tabindex='0']");
    if (current && !current.getClientRects().length) setCardTabStop(current, false);
    for (const item of container.querySelectorAll<HTMLElement>(`${cardSelector}:not([tabindex])`)) {
        setCardTabStop(item, false);
        item.setAttribute("role", "group");
        item.setAttribute("aria-label", item.querySelector('[data-dtype="block"] .av__celltext')?.textContent.trim() || window.scribli.languages.untitled);
        item.setAttribute("aria-keyshortcuts", "Enter Shift+F10 Home End ArrowUp ArrowDown ArrowLeft ArrowRight");
    }
    if (current?.tabIndex === 0) return;
    const first = Array.from(container.querySelectorAll<HTMLElement>(cardSelector)).find(item => item.getClientRects().length);
    if (first) setCardTabStop(first, true);
};
