import {escapeHtml} from "../util/escape";

export const manuscriptMenu = (name: string, populate: (add: (id: string, label: string, icon: string, run: () => void) => void,
    separate: () => void) => void) => {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "manuscript-more";
    trigger.title = window.scribli.languages.more;
    trigger.setAttribute("aria-label", `${trigger.title}: ${name}`);
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    trigger.innerHTML = "<svg><use xlink:href=\"#iconMore\"></use></svg>";
    trigger.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        const menu = window.scribli.menus.menu;
        const expanded = trigger.getAttribute("aria-expanded") === "true";
        menu.remove();
        if (expanded) return;
        populate((id, label, icon, run) => {
            menu.addItem({id: `writer-${id}`, label: escapeHtml(label), icon, click: () => {
                if (trigger.isConnected && !trigger.closest("[inert]")) run();
            }});
        }, () => menu.addItem({type: "separator"}));
        const rect = trigger.getBoundingClientRect();
        trigger.setAttribute("aria-expanded", "true");
        menu.removeCB = () => trigger.setAttribute("aria-expanded", "false");
        menu.popup({x: rect.left, y: rect.bottom, h: rect.height});
        if (!event.detail) menu.element.querySelector(".b3-menu__item")?.classList.add("b3-menu__item--current");
    };
    return trigger;
};
