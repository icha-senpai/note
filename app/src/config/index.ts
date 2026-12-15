import {initSettingSearch, switchSettingTab} from "./search/dialog";
import {bindSettingSaveDelegation} from "./setting/save";
import {Dialog} from "../dialog";
import {Constants} from "../constants";
import {focusByRange} from "../protyle/util/selection";
import {getSettingTabDefs} from "./setting/tabs";
import {clearAccessTabElement} from "./tabs/accessRuntime";
import {clearSyncTabElement} from "./tabs/syncRuntime";
import type {TSettingTab} from "./setting/tabs";
import type {App} from "../index";
import {bindSettingSaveStatus} from "./util/saveStatus";

const openSettingDialog = (app: App, initialTab: TSettingTab = "editor") => {
    window.scribli.dialogs.find((item) => item.element.querySelector(".config__tab-container"))?.destroy();
    let range: Range;
    if (getSelection().rangeCount > 0) {
        range = getSelection().getRangeAt(0);
    }
    const tabListItems: string[] = [];
    const tabPanels: string[] = [];
    for (const def of getSettingTabDefs()) {
        const isActive = def.id === initialTab;
        tabListItems.push(`<li role="tab" id="settings-tab-${def.id}" aria-controls="settings-panel-${def.id}" aria-selected="${isActive}" tabindex="${isActive ? 0 : -1}" data-name="${def.id}" class="b3-list-item${isActive ? " b3-list-item--focus" : ""}${def.hidden ? " fn__none" : ""}"><svg class="b3-list-item__graphic"><use xlink:href="#${def.icon}"></use></svg><span class="b3-list-item__text">${def.title}</span></li>`);
        tabPanels.push(`<div role="tabpanel" id="settings-panel-${def.id}" aria-labelledby="settings-tab-${def.id}" class="config__tab-container${isActive ? "" : " fn__none"}" data-name="${def.id}"></div>`);
    }
    const cleanup: Array<() => void> = [];
    const dialog = new Dialog({
        content: `<div class="fn__flex-1 fn__flex config__panel" style="overflow: hidden;position: relative">
    <div class="config__side b3-list b3-list--background">
        <div class="config__tab-head">
            <div class="config__tab-title resize__move">
                <svg class="b3-list-item__graphic"><use xlink:href="#iconSettings"></use></svg>
                <span class="b3-list-item__text">${window.scribli.languages.config}</span>
            </div>
            <input placeholder="${window.scribli.languages.search}" class="b3-text-field fn__block">
            <div class="ft__smaller fn__flex fn__flex-wrap" data-type="settings-save" role="status" aria-live="polite"><span data-type="save-status"></span><button type="button" class="b3-button b3-button--text fn__none">${window.scribli.languages.retry}</button></div>
        </div>
        <ul class="config__tab-scroll" role="tablist" aria-label="${window.scribli.languages.config}" aria-orientation="vertical">
            ${tabListItems.join("")}
        </ul>
    </div>
    <div class="config__tab-wrap">
        ${tabPanels.join("")}
    </div>
</div>`,
        width: "max(70vw, min(90vw, 900px))",
        height: "90vh",
        destroyCallback() {
            cleanup.forEach(clear => clear());
            clearSyncTabElement();
            clearAccessTabElement();
            if (range) {
                focusByRange(range);
            }
        },
    });
    dialog.element.setAttribute("data-key", Constants.DIALOG_SETTING);

    const tabWrap = dialog.element.querySelector(".config__tab-wrap") as HTMLElement;
    bindSettingSaveDelegation(tabWrap);
    cleanup.push(bindSettingSaveStatus(dialog.element.querySelector('[data-type="settings-save"]')));
    initSettingSearch(dialog.element, app);
    // Loading an editor behind Settings must not redirect keystrokes into the document.
    const keepSettingsFocus = (event: FocusEvent) => {
        const target = event.target as HTMLElement;
        if (window.scribli.dialogs.at(-1) === dialog && dialog.element.style.pointerEvents !== "none" &&
            !dialog.element.contains(target) && target.closest(".protyle-wysiwyg, .protyle-title__input")) {
            const previous = event.relatedTarget as HTMLElement;
            const control = previous && dialog.element.contains(previous) ? previous :
                dialog.element.querySelector<HTMLInputElement>(".config__tab-head input");
            control.focus({preventScroll: true});
        }
    };
    document.addEventListener("focusin", keepSettingsFocus);
    cleanup.push(() => document.removeEventListener("focusin", keepSettingsFocus));
    (dialog.element.querySelector(".b3-dialog__container") as HTMLElement).style.maxWidth = "1280px";
    const tabs = dialog.element.querySelectorAll<HTMLElement>(".config__side .b3-list-item");
    tabs.forEach(item => {
        item.addEventListener("keydown", event => {
            if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
                !["ArrowDown", "ArrowUp", "Home", "End", "Enter", " "].includes(event.key)) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            const visible = Array.from(tabs).filter(tab => tab.getClientRects().length);
            let index = visible.indexOf(item);
            if (index < 0) return;
            if (event.key === "Home") index = 0;
            if (event.key === "End") index = visible.length - 1;
            if (event.key === "ArrowDown") index = (index + 1) % visible.length;
            if (event.key === "ArrowUp") index = (index + visible.length - 1) % visible.length;
            visible[index].focus();
            if (visible[index] !== item) visible[index].click();
        });
        item.addEventListener("click", () => {
            const tabId = item.getAttribute("data-name") as TSettingTab;
            switchSettingTab(dialog.element, app, tabId);
        });
    });
    switchSettingTab(dialog.element, app, initialTab);
    return dialog;
};

export const openSetting = (app: App, tab?: TSettingTab) => {
    return openSettingDialog(app, tab);
};
