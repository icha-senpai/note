const requests = new WeakMap<Element, symbol>();

export const beginSearchRead = (target: Element) => {
    const token = Symbol();
    requests.set(target, token);
    target.setAttribute("aria-busy", "true");
    target.textContent = window.scribli.languages.loading;
    return () => target.isConnected && requests.get(target) === token;
};

export const showSearchRetry = (target: Element, message: string, retry: () => void) => {
    const alert = document.createElement("div");
    alert.setAttribute("role", "alert");
    alert.className = "ft__error ft__breakword";
    alert.textContent = message || window.scribli.languages.searchRequestFailed;
    const button = document.createElement("button");
    button.className = "b3-button b3-button--text";
    button.textContent = window.scribli.languages.retry;
    button.onclick = retry;
    target.replaceChildren(alert, button);
};

export const bindSearchButtons = (panel: Element) => {
    panel.querySelectorAll<HTMLElement>(".block__icon, .search__history-icon").forEach(button => {
        button.tabIndex = 0;
        button.setAttribute("role", "button");
        button.onkeydown = event => {
            if (!["Enter", " "].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat && !button.hasAttribute("disabled")) button.click();
        };
    });
};
