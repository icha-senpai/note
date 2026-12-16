import {genUUID} from "../util/genID";
import {Constants} from "../constants";
import {initAccessibleControls} from "../util/accessibleControls";

const updateStack = (stack: HTMLElement) => {
    const list = stack.firstElementChild as HTMLElement;
    const toggle = stack.querySelector<HTMLButtonElement>(".b3-snackbars__toggle");
    const items = Array.from(list.querySelectorAll<HTMLElement>(".b3-snackbar:not([data-closing])"));
    stack.classList.toggle("b3-snackbars--show", items.length > 0);
    if (!items.length) delete stack.dataset.mode;
    const collapsed = stack.dataset.mode === "collapsed";
    const expanded = stack.dataset.mode === "expanded";
    const visible = collapsed ? 0 : expanded ? items.length : 1;
    items.forEach((item, index) => item.hidden = index >= visible);
    toggle.hidden = !items.length;
    const lang = window.scribli.languages;
    const errors = items.filter(item => item.classList.contains("b3-snackbar--error")).length;
    const summary = `${lang.notifications} (${items.length})` + (errors ? ` / ${lang.notificationErrors.replace("${x}", String(errors))}` : "");
    const canExpand = visible < items.length;
    toggle.setAttribute("aria-expanded", String(!canExpand));
    toggle.setAttribute("aria-label", `${canExpand ? lang.expand : lang.collapse} ${summary}`);
    toggle.classList.toggle("b3-snackbars__toggle--error", errors > 0);
    toggle.querySelector("span").textContent = summary;
    toggle.querySelector("use").setAttribute("href", canExpand ? "#iconDown" : "#iconUp");
};

export const initMessage = () => {
    initAccessibleControls();
    const messageElement = document.getElementById("message");
    messageElement.innerHTML = `<div id="messageList" class="fn__flex-1"></div>
<button type="button" class="b3-snackbars__toggle" aria-controls="messageList" hidden><span></span><svg aria-hidden="true"><use href="#iconDown"></use></svg></button>`;
    const toggle = messageElement.querySelector<HTMLButtonElement>(".b3-snackbars__toggle");
    toggle.onclick = () => {
        messageElement.dataset.mode = toggle.getAttribute("aria-expanded") === "true" ? "collapsed" : "expanded";
        updateStack(messageElement);
        messageElement.firstElementChild.scrollTop = 0;
    };
    messageElement.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !messageElement.contains(event.target as Node)) return;
        event.preventDefault();
        event.stopPropagation();
        messageElement.dataset.mode = "collapsed";
        updateStack(messageElement);
        toggle.focus();
    });
    messageElement.addEventListener("click", (event) => {
        let target = event.target as HTMLElement;
        while (target && !target.isEqualNode(messageElement)) {
            if (target.classList.contains("b3-snackbar__close")) {
                hideMessage(target.parentElement.getAttribute("data-id"));
                event.preventDefault();
                break;
            } else if (target.tagName === "A" || target.tagName === "BUTTON") {
                break;
            } else if (target.classList.contains("b3-snackbar")) {
                if (getSelection().rangeCount === 0 || !getSelection().getRangeAt(0).toString()) {
                    hideMessage(target.getAttribute("data-id"));
                }
                event.preventDefault();
                event.stopPropagation();
                break;
            }
            target = target.parentElement;
        }
    });

    document.querySelectorAll("#tempMessage > div").forEach((item) => {
        showMessage(item.innerHTML, parseInt(item.getAttribute("data-timeout")), item.getAttribute("data-type"), item.getAttribute("data-message-id"));
        item.remove();
    });
    if (sessionStorage.getItem("workspaceRestoreFailed")) {
        sessionStorage.removeItem("workspaceRestoreFailed");
        showMessage(window.scribli.languages._kernel[347], 0, "error");
    }
};

export const showMessage = (message: string, timeout = 6000, type = "info", messageId?: string) => {
    if (!message) {
        return;
    }

    const messagesElement = document.getElementById("message").firstElementChild;
    if (!messagesElement) {
        let tempMessages = document.getElementById("tempMessage");
        if (!tempMessages) {
            document.body.insertAdjacentHTML("beforeend", `<div style="font-size: 14px;top: 22px;position: fixed;z-index: 100;right: 30px;line-height: 20px;word-break: break-word;display: flex;flex-direction: column;align-items: flex-end;" 
id="tempMessage"></div>`);
            tempMessages = document.getElementById("tempMessage");
        }
        tempMessages.insertAdjacentHTML("beforeend", `<div style="background: white;color:#222;padding: 8px 16px;border-radius: 6px;margin-bottom: 16px;"
data-timeout="${timeout}" 
data-type="${type}" 
data-message-id="${messageId || ""}">${message}</div>`);
        return;
    }
    const id = messageId || genUUID();
    const stack = messagesElement.parentElement;
    const existing = messagesElement.querySelector<HTMLElement>(`.b3-snackbar:not([data-closing])[data-id="${CSS.escape(id)}"]`);
    const item = existing || document.createElement("div");
    const focused = messagesElement.contains(document.activeElement);
    const updatingFocused = existing?.contains(document.activeElement);
    if (focused) stack.dataset.mode = "expanded";
    window.clearTimeout(Number(item.dataset.timeoutid));
    item.dataset.id = id;
    item.className = `b3-snackbar${type === "error" ? " b3-snackbar--error" : ""}`;
    const messageVersion = message + (type === "error" ? " v" + Constants.SCRIBLI_VERSION : "");
    item.innerHTML = `<div role="${type === "error" ? "alert" : "status"}" data-type="textMenu" class="b3-snackbar__content b3-snackbar__content--close">${messageVersion}</div>
<button type="button" class="b3-snackbar__close" aria-label="${window.scribli.languages.close}"><svg aria-hidden="true"><use href="#iconCloseRound"></use></svg></button>`;
    if (timeout > 0) {
        item.dataset.timeoutid = String(window.setTimeout(() => hideMessage(id), timeout));
    } else {
        delete item.dataset.timeoutid;
    }
    const previous = messagesElement.firstElementChild as HTMLElement;
    if (!existing && previous && !previous.contains(document.activeElement) && !previous.dataset.closing && previous.innerHTML === item.innerHTML &&
        Boolean(previous.dataset.timeoutid) === (timeout > 0)) {
        window.clearTimeout(Number(previous.dataset.timeoutid));
        previous.remove();
    }
    if (!existing) messagesElement.prepend(item);
    stack.style.zIndex = (++window.scribli.zIndex).toString();
    updateStack(stack);
    if (updatingFocused) item.querySelector<HTMLButtonElement>("button.b3-snackbar__close").focus();
    if (stack.dataset.mode !== "expanded") messagesElement.scrollTop = 0;
    return id;
};

export const hideMessage = (id?: string) => {
    const messagesElement = document.getElementById("message").firstElementChild;
    if (!messagesElement) {
        return;
    }
    const stack = messagesElement.parentElement;
    let restoreFocus = false;
    // Only retire the captured nodes; a newer message can reuse the same ID during the transition.
    messagesElement.querySelectorAll<HTMLElement>(".b3-snackbar:not([data-closing])").forEach(item => {
        if (id && item.dataset.id !== id) return;
        restoreFocus ||= item.contains(document.activeElement);
        item.dataset.closing = "true";
        item.inert = true;
        item.setAttribute("aria-hidden", "true");
        item.classList.add("b3-snackbar--hide");
        window.clearTimeout(Number(item.dataset.timeoutid));
        setTimeout(() => item.remove(), Constants.TIMEOUT_INPUT);
    });
    updateStack(stack);
    if (restoreFocus) stack.querySelector<HTMLButtonElement>(".b3-snackbars__toggle:not([hidden])")?.focus();
};
