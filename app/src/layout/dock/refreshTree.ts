import {fetchPostStrict} from "../../util/fetch";

export const bindTreeKeys = (tree: HTMLElement) => {
    tree.addEventListener("keydown", event => {
        const text = event.target as HTMLElement;
        if (!text.matches(".b3-list-item__text") || event.isComposing) return;
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            const rect = text.getBoundingClientRect();
            text.dispatchEvent(new MouseEvent("contextmenu", {bubbles: true, clientX: rect.left, clientY: rect.bottom}));
        } else if (event.key === "Enter" || event.key === " ") {
            if (!event.repeat) text.click();
        } else {
            return;
        }
        event.stopPropagation();
        event.preventDefault();
    });
};

const pending = new WeakMap<Element, () => void>();

// Graph requests also save settings. Finish the current write, then send only the newest input.
export const refreshDock = (panel: Element, url: string, args: object, render: (response: IWebSocketData) => void, retry: () => void) => {
    const refresh = panel.querySelector<HTMLElement>('.block__icon[data-type="refresh"]');
    const icon = refresh.querySelector("svg");
    if (refresh.getAttribute("aria-busy") === "true") {
        pending.set(panel, () => refreshDock(panel, url, args, render, retry));
        return;
    }
    refresh.setAttribute("aria-busy", "true");
    icon.classList.add("fn__rotate");
    panel.querySelector("[data-refresh-error]")?.remove();
    void fetchPostStrict(url, args, response => {
        if (!pending.has(panel)) render(response);
    }).catch(() => {
        if (pending.has(panel)) return;
        const error = document.createElement("div");
        error.dataset.refreshError = "";
        error.className = "block__icons";
        error.innerHTML = `<span class="ft__error fn__flex-1" role="alert">${window.scribli.languages.dockRefreshFailed}</span>
<button class="b3-button b3-button--text">${window.scribli.languages.retry}</button>`;
        error.querySelector("button").onclick = () => {
            refresh.focus();
            retry();
        };
        panel.append(error);
    }).finally(() => {
        icon.classList.remove("fn__rotate");
        refresh.setAttribute("aria-busy", "false");
        const next = pending.get(panel);
        pending.delete(panel);
        next?.();
    });
};

export const refreshTree = (panel: Element, url: string, args: object, render: (response: IWebSocketData) => void, retry: () => void) => {
    refreshDock(panel, url, args, response => {
        render(response);
        panel.querySelectorAll<HTMLElement>("li[data-treetype] > .b3-list-item__text").forEach(text => {
            text.tabIndex = 0;
            text.setAttribute("role", "button");
            text.setAttribute("aria-haspopup", "menu");
            text.setAttribute("aria-keyshortcuts", "Shift+F10");
        });
    }, retry);
};
