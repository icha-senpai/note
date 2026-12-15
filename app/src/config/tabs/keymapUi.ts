/// #if !BROWSER
import {ipcRenderer} from "electron";
/// #endif
import {isMac, updateHotkeyTip} from "../../protyle/util/compatibility";
import {matchHotKey} from "../../protyle/util/hotKey";
import {Constants} from "../../constants";
import {hideMessage, showMessage} from "../../dialog/message";
import {fetchPostStrict} from "../../util/fetch";
import {createSettingSaveQueue} from "../util/saveQueue";
import {setSettingSaveState} from "../util/saveStatus";
import {exportLayout} from "../../layout/util";
import {confirmDialog} from "../../dialog/confirmDialog";
import {sendGlobalShortcut, sendUnregisterGlobalShortcut} from "../../boot/globalEvent/keydown";
import {normalizeSearchText} from "../search/normalize";
import {genButtonRowHtml, genConfigGroup} from "../render/render";
import type {Plugin} from "../../plugin";
const keymapToolbarSearchStrings = (): string[] => [
    window.scribli.languages.keymapTip,
    window.scribli.languages.keymapTip2,
    window.scribli.languages.refresh,
    window.scribli.languages.reset,
];

const genKeymapToolbarHtml = () => genConfigGroup(
    genButtonRowHtml(
        "keymapRefreshBtn",
        window.scribli.languages.keymapTip,
        undefined,
        window.scribli.languages.refresh,
        "iconRefresh",
    ) + genButtonRowHtml(
        "keymapResetBtn",
        window.scribli.languages.keymapTip2,
        undefined,
        window.scribli.languages.reset,
        "iconUndo",
    ),
);

const genKeymapTabHtml = () => genKeymapToolbarHtml() + genConfigGroup(genKeymapListHtml());

const bindKeymapToolbar = (root: HTMLElement) => {
    root.querySelector("#keymapRefreshBtn")?.addEventListener("click", () => {
        if (pendingKeymap) {
            root.closest(".config__panel")?.querySelector<HTMLButtonElement>('[data-type="settings-save"] button:not(.fn__none)')?.focus();
            return;
        }
        void exportLayout({
            cb() {
                window.location.reload();
            },
            errorExit: false,
        });
    });
    root.querySelector("#keymapResetBtn")?.addEventListener("click", () => {
        confirmDialog("⚠️ " + window.scribli.languages.reset, window.scribli.languages.confirmReset, () => {
            queueKeymap(JSON.parse(JSON.stringify(Constants.SCRIBLI_KEYMAP)), () => {
                /// #if !BROWSER
                ipcRenderer.send(Constants.SCRIBLI_CMD, {
                    cmd: "writeLog",
                    msg: "user reset keymap",
                });
                /// #endif
                void exportLayout({
                    cb() {
                        window.location.reload();
                    },
                    errorExit: false,
                });
            });
        });
    });
};

export const mountKeymapTab = async (root: HTMLElement, keywords?: string) => {
    if (root.innerHTML === "") {
        root.innerHTML = genKeymapTabHtml();
        bindKeymapToolbar(root);
        const keymapList = root.querySelector("#keymapList");
        if (keymapList) {
            bindKeymapList(root);
        }
    }
    const searchElement = root.querySelector("#keymapInput") as HTMLInputElement | null;
    const searchKeymapElement = root.querySelector("#searchByKey") as HTMLInputElement | null;
    const keymapListElement = root.querySelector("#keymapList") as HTMLElement | null;
    if (!searchElement || !searchKeymapElement || !keymapListElement) {
        return;
    }
    if (!keywords) {
        searchElement.value = "";
        searchKeymapElement.value = "";
        searchKeymapElement.dataset.keymap = "";
        resetKeymapList(keymapListElement);
        return;
    }
    searchKeymapElement.value = "";
    searchKeymapElement.dataset.keymap = "";
    if (buildKeymapCommandTexts().some((text) => normalizeSearchText(text).includes(keywords))) {
        searchElement.value = keywords;
        searchKeymapList(keymapListElement, keywords, "");
    } else {
        searchElement.value = "";
        resetKeymapList(keymapListElement);
    }
};

export const collectKeymapTabSearchStrings = (): string[] => [
    window.scribli.languages.keymap,
    ...keymapToolbarSearchStrings(),
    ...buildKeymapKeywords(),
    ...buildKeymapCommandTexts(),
    ...buildKeymapPluginDisplayNames(),
];

const buildKeymapKeywords = (): string[] => [
    window.scribli.languages.search,
    window.scribli.languages.keymap,
    window.scribli.languages.clear,
    window.scribli.languages.general,
    window.scribli.languages.editor,
    window.scribli.languages.element,
    window.scribli.languages.headings,
    window.scribli.languages.list1,
    window.scribli.languages.table,
    window.scribli.languages.plugin,
    ...buildKeymapCommandTexts(),
    ...buildKeymapPluginDisplayNames(),
];

const buildKeymapCommandTexts = (): string[] => {
    const out: string[] = [];
    const pushKey = (key: string) => {
        const text = window.scribli.languages[key];
        if (text) {
            out.push(text);
        }
    };
    Object.keys(Constants.SCRIBLI_KEYMAP.general).forEach(pushKey);
    Object.keys(Constants.SCRIBLI_KEYMAP.editor.general).forEach((key) => {
        if (key === "duplicate") {
            const duplicate = window.scribli.languages.duplicate;
            const duplicateMirror = window.scribli.languages.duplicateMirror;
            if (duplicate && duplicateMirror) {
                out.push(`${duplicate} / ${duplicateMirror}`);
            }
        } else {
            pushKey(key);
        }
    });
    Object.keys(Constants.SCRIBLI_KEYMAP.editor.heading).forEach(pushKey);
    Object.keys(Constants.SCRIBLI_KEYMAP.editor.insert).forEach(pushKey);
    Object.keys(Constants.SCRIBLI_KEYMAP.editor.list).forEach(pushKey);
    Object.keys(Constants.SCRIBLI_KEYMAP.editor.table).forEach(pushKey);
    return out;
};

const buildKeymapPluginDisplayNames = (): string[] => {
    const names: string[] = [];
    window.scribli.ws.app.plugins.forEach((item) => {
        if (pluginHasKeymapItems(item) && item.displayName) {
            names.push(item.displayName);
        }
    });
    return names;
};

const pluginHasKeymapItems = (item: Plugin): boolean => {
    if (item.commands.length > 0) {
        return true;
    }
    for (const toolbarItem of item.updateProtyleToolbar([])) {
        if (typeof toolbarItem === "string" || Constants.INLINE_TYPE.concat("|").includes(toolbarItem.name)) {
            continue;
        }
        return true;
    }
    return Object.keys(item.docks).length > 0;
};

const genKeymapListHtml = () => {
    const generalHtml = genKeymapItem("general");

    const editorHtml = ([
        [window.scribli.languages.general, "general"],
        [window.scribli.languages.element, "insert"],
        [window.scribli.languages.headings, "heading"],
        [window.scribli.languages.list1, "list"],
        [window.scribli.languages.table, "table"],
    ] as const).map(([title, segment]) =>
        genKeymapToggle(title) + `<div class="b3-list__panel fn__none">${genKeymapItem("editor" + Constants.ZWSP + segment)}</div>`
    ).join("");

    const pluginHtmlParts: string[] = [];
    for (const item of window.scribli.ws.app.plugins) {
        if (!pluginHasKeymapItems(item)) {
            continue;
        }
        pluginHtmlParts.push(
            genKeymapToggle(item.displayName) + `<div class="b3-list__panel fn__none">${buildKeymapPluginCommandHtml(item)}</div>`
        );
    }
    const pluginHtml = pluginHtmlParts.join("");

    return `<div class="b3-label file-tree config-keymap config-item" id="keymapList">
    <div class="fn__flex config-wrap">
        <input id="keymapInput" class="b3-text-field fn__flex-1" placeholder="${window.scribli.languages.search}">
        <div class="fn__space"></div>
        <label class="b3-form__icon fn__flex-1 searchByKeyLabel" style="overflow: visible">
            <svg class="b3-form__icon-icon"><use xlink:href="#iconKeymap"></use></svg>
            <input id="searchByKey" style="font-family: var(--b3-font-family-kbd);font-variant-emoji: text;" data-keymap="" class="b3-form__icon-input b3-text-field fn__block" spellcheck="false" autocomplete="off" inputmode="none" readonly placeholder="${window.scribli.languages.keymap}">
        </label>
        <div class="fn__space"></div>
        <button id="clearSearchBtn" class="b3-button b3-button--outline fn__flex-center fn__size200">
            <svg><use xlink:href="#iconClose"></use></svg>
            ${window.scribli.languages.clear}
        </button>
    </div>
    <div class="fn__hr"></div>
    <div class="b3-list--empty fn__none" data-keymap-empty role="status">${window.scribli.languages.noMatchingCommands}</div>
    ${genKeymapListBlock(window.scribli.languages.general, generalHtml)}
    ${genKeymapListBlock(window.scribli.languages.editor, editorHtml, true)}
    ${genKeymapListBlock(window.scribli.languages.plugin, pluginHtml, true)}
</div>`;
};

const genKeymapRowHtml = (label: string, dataKey: string, custom: string, defaultValue: string) => {
    const keyValue = updateHotkeyTip(custom);
    const name = Lute.EscapeHTMLStr(label);
    return `<div class="b3-list-item b3-list-item--narrow b3-list-item--hide-action">
    <span class="b3-list-item__text">${label}</span>
    <button type="button" data-type="reset" class="b3-list-item__action b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.reset}: ${name}">
        <svg><use xlink:href="#iconUndo"></use></svg>
    </button>
    <button type="button" data-type="clear" class="b3-list-item__action b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.remove}: ${name}">
        <svg><use xlink:href="#iconTrashcan"></use></svg>
    </button>
    <button type="button" data-type="update" aria-label="${name}: ${keyValue}" class="config-keymap__key">${keyValue}</button>
    <input aria-label="${name}" data-key="${dataKey}" data-value="${custom}" data-default="${defaultValue}" class="b3-text-field fn__none" value="${keyValue}" spellcheck="false" autocomplete="off" inputmode="none" readonly>
</div>`;
};

const EDITOR_KEYMAP_SEGMENTS = ["general", "insert", "heading", "list", "table"] as const satisfies readonly (keyof Config.IKeymapEditor)[];

const isEditorKeymapSegment = (key: string): key is keyof Config.IKeymapEditor =>
    (EDITOR_KEYMAP_SEGMENTS as readonly string[]).includes(key);

let pendingKeymap: Config.IKeymap | undefined;
const getKeymapTemplateAndConfig = (keys: string): {
    template: Record<string, Config.IKey>;
    config: Record<string, Config.IKey>;
} => {
    const parts = keys.split(Constants.ZWSP);
    if (parts.length === 1 && parts[0] === "general") {
        return {
            template: Constants.SCRIBLI_KEYMAP.general,
            config: (pendingKeymap || window.scribli.config.keymap).general,
        };
    }
    if (parts[0] === "editor" && isEditorKeymapSegment(parts[1])) {
        return {
            template: Constants.SCRIBLI_KEYMAP.editor[parts[1]],
            config: (pendingKeymap || window.scribli.config.keymap).editor[parts[1]],
        };
    }
    return {template: {}, config: {}};
};

const genKeymapItem = (keys: string) => {
    const {template, config} = getKeymapTemplateAndConfig(keys);
    const html: string[] = [];
    for (const key of Object.keys(template)) {
        if (!window.scribli.languages[key]) {
            continue;
        }
        const item = config[key] ?? template[key];
        let keymapName = window.scribli.languages[key];
        if ("editor" + Constants.ZWSP + "general" === keys && key === "duplicate") {
            keymapName = `${window.scribli.languages.duplicate} / ${window.scribli.languages.duplicateMirror}`;
        }
        html.push(genKeymapRowHtml(keymapName, keys + Constants.ZWSP + key, item.custom, item.default));
    }
    return html.join("");
};

const genKeymapListBlock = (title: string, html: string, open = false) => {
    if (!html) {
        return "";
    }
    return `<div class="b3-list b3-list--border b3-list--background">
    ${genKeymapToggle(title, open)}
    <div class="b3-list__panel${open ? "" : " fn__none"}">${html}</div>
</div>`;
};

const genKeymapToggle = (title: string, open?: boolean) =>
    `<button type="button" aria-expanded="${!!open}" class="b3-list-item b3-list-item--narrow toggle">
    <span class="b3-list-item__toggle b3-list-item__toggle--hl">
        <svg class="b3-list-item__arrow${open ? " b3-list-item__arrow--open" : ""}"><use xlink:href="#iconRight"></use></svg>
    </span>
    <span class="b3-list-item__text ft__on-surface">${title}</span>
</button>`;

const buildKeymapPluginCommandHtml = (item: Plugin) => {
    const pluginKeyPrefix = `plugin${Constants.ZWSP}${item.name}${Constants.ZWSP}`;
    const html: string[] = [];
    for (const command of item.commands) {
        html.push(genKeymapRowHtml(
            command.langText || (item.i18n ? item.i18n[command.langKey] : "") || command.langKey,
            pluginKeyPrefix + command.langKey,
            command.customHotkey,
            command.hotkey,
        ));
    }

    for (const toolbarItem of item.updateProtyleToolbar([])) {
        if (typeof toolbarItem === "string" || Constants.INLINE_TYPE.concat("|").includes(toolbarItem.name)) {
            continue;
        }
        const toolbarKeymap = window.scribli.config.keymap.plugin[item.name][toolbarItem.name];
        html.push(genKeymapRowHtml(
            toolbarItem.tip || window.scribli.languages[toolbarItem.lang],
            pluginKeyPrefix + toolbarItem.name,
            toolbarKeymap.custom,
            toolbarKeymap.default,
        ));
    }

    for (const key of Object.keys(item.docks)) {
        const dockKeymap = window.scribli.config.keymap.plugin[item.name][key];
        html.push(genKeymapRowHtml(
            item.docks[key].config.title,
            pluginKeyPrefix + key,
            dockKeymap.custom,
            dockKeymap.default,
        ));
    }
    return html.join("");
};

const bindKeymapList = (root: HTMLElement) => {
    const searchElement = root.querySelector("#keymapInput") as HTMLInputElement;
    const searchKeymapElement = root.querySelector("#searchByKey") as HTMLInputElement;
    const keymapListElement = root.querySelector("#keymapList") as HTMLElement;
    searchElement.addEventListener("compositionend", () => {
        searchKeymapList(keymapListElement, searchElement.value, searchKeymapElement.dataset.keymap);
    });
    searchElement.addEventListener("input", (event: InputEvent) => {
        if (event.isComposing) {
            return;
        }
        searchKeymapList(keymapListElement, searchElement.value, searchKeymapElement.dataset.keymap);
    });
    searchKeymapElement.addEventListener("focus", () => {
        sendUnregisterGlobalShortcut(window.scribli.ws.app);
    });
    searchKeymapElement.addEventListener("blur", () => {
        sendGlobalShortcut(window.scribli.ws.app);
    });
    searchKeymapElement.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.key === "Tab") return;
        event.stopPropagation();
        event.preventDefault();
        if (event.key === "Escape") {
            searchKeymapElement.value = "";
            searchKeymapElement.dataset.keymap = "";
            searchKeymapList(keymapListElement, searchElement.value, "");
            searchElement.focus();
            return;
        }
        const keymapStr = getKeymapString(event);
        searchKeymapElement.value = updateHotkeyTip(keymapStr);
        searchKeymapElement.dataset.keymap = keymapStr;
        searchKeymapList(keymapListElement, searchElement.value, keymapStr);
    }, true);
    root.querySelector("#clearSearchBtn")?.addEventListener("click", () => {
        searchElement.value = "";
        searchKeymapElement.value = "";
        searchKeymapElement.dataset.keymap = "";
        resetKeymapList(keymapListElement);
        searchElement.focus();
    });
    const syncButton = (input: HTMLInputElement) => {
        const button = input.previousElementSibling;
        button.textContent = input.value;
        button.setAttribute("aria-label", `${input.getAttribute("aria-label")}: ${input.value}`);
    };
    keymapListElement.addEventListener("click", (event) => {
        let target = event.target as HTMLElement;
        while (target && !target.isEqualNode(keymapListElement)) {
            const type = target.getAttribute("data-type");
            if (type === "reset") {
                const inputElement = target.parentElement.querySelector(".b3-text-field") as HTMLInputElement;
                inputElement.value = updateHotkeyTip(inputElement.getAttribute("data-default"));
                inputElement.setAttribute("data-value", inputElement.getAttribute("data-default"));
                syncButton(inputElement);
                setKeymapFromDom(root);
                event.preventDefault();
                event.stopPropagation();
                break;
            } else if (type === "clear") {
                const inputElement = target.parentElement.querySelector(".b3-text-field") as HTMLInputElement;
                inputElement.value = "";
                syncButton(inputElement);
                inputElement.setAttribute("data-value", "");
                setKeymapFromDom(root);
                event.preventDefault();
                event.stopPropagation();
                break;
            } else if (type === "update") {
                target.classList.add("fn__none");
                const inputElement = target.nextElementSibling as HTMLInputElement;
                inputElement.classList.remove("fn__none");
                inputElement.focus();
                event.preventDefault();
                event.stopPropagation();
                break;
            } else if (target.classList.contains("b3-list-item--hide-action")) {
                const inputElement = target.querySelector(".b3-text-field") as HTMLInputElement;
                inputElement.classList.remove("fn__none");
                inputElement.focus();
                inputElement.previousElementSibling.classList.add("fn__none");
                event.preventDefault();
                event.stopPropagation();
                break;
            } else if (target.classList.contains("toggle")) {
                target.setAttribute("aria-expanded", String(target.nextElementSibling.classList.contains("fn__none")));
                if (target.nextElementSibling.classList.contains("fn__none")) {
                    target.firstElementChild.firstElementChild.classList.add("b3-list-item__arrow--open");
                    target.nextElementSibling.classList.remove("fn__none");
                } else {
                    target.firstElementChild.firstElementChild.classList.remove("b3-list-item__arrow--open");
                    target.nextElementSibling.classList.add("fn__none");
                }
                event.preventDefault();
                event.stopPropagation();
                break;
            }
            target = target.parentElement;
        }
    });
    const getKeymapInput = (target: EventTarget | null): HTMLInputElement | null =>
        target instanceof HTMLInputElement && target.hasAttribute("data-key") ? target : null;
    keymapListElement.addEventListener("keydown", (event: KeyboardEvent) => {
        const inputElement = getKeymapInput(event.target);
        if (!inputElement || event.key === "Tab") {
            return;
        }
        event.stopPropagation();
        event.preventDefault();
        if (event.key === "Escape") {
            inputElement.blur();
            (inputElement.previousElementSibling as HTMLButtonElement).focus();
            return;
        }
        if (event.repeat || event.isComposing || ["Shift", "Alt", "Meta", "Control"].includes(event.key)) return;
        const keymapStr = getKeymapString(event);
        const adoptKeymapStr = updateHotkeyTip(keymapStr);
        if (keymapStr) {
            const keys = inputElement.getAttribute("data-key").split(Constants.ZWSP);
            let hasConflict = false;
            if (["⌘", "⇧", "⌥", "⌃"].includes(keymapStr.at(-1) ?? "")) {
                hasConflict = true;
            }
            if (
                !hasConflict && (RESERVED_KEYMAPS.includes(keymapStr) || !matchHotKey(keymapStr, event) ||
                (isMac() && keys[0] === "general" && ["goToEditTabNext", "goToEditTabPrev"].includes(keys[1]) && keymapStr.includes("⌘")))
            ) {
                showMessage(`${window.scribli.languages.invalid} [${adoptKeymapStr}]`, undefined, undefined, "keymapInvalid");
                hasConflict = true;
            } else {
                hideMessage("keymapInvalid");
            }
            if (!hasConflict) {
                const conflictTips: string[] = [];
                for (const inputItem of root.querySelectorAll<HTMLInputElement>(`#keymapList input[data-value="${CSS.escape(keymapStr)}"]`)) {
                    if (inputItem === inputElement) {
                        continue;
                    }
                    const thirdElement = inputItem.parentElement;
                    const secondElement = thirdElement.parentElement.previousElementSibling;
                    const firstElement = secondElement.parentElement.previousElementSibling;
                    const tipParts: string[] = [];
                    if (firstElement?.classList.contains("b3-list-item")) {
                        tipParts.push(firstElement.textContent.trim());
                    }
                    tipParts.push(secondElement.textContent.trim());
                    tipParts.push(thirdElement.querySelector(".b3-list-item__text").textContent.trim());
                    conflictTips.push(tipParts.join("-"));
                }
                if (conflictTips.length > 0) {
                    showMessage(`${adoptKeymapStr} ${window.scribli.languages.conflict} [${conflictTips.join("] [")}]`, undefined, undefined, "keymapConflict");
                    hasConflict = true;
                } else {
                    hideMessage("keymapConflict");
                }
            }
            if (hasConflict) {
                inputElement.value = updateHotkeyTip(inputElement.getAttribute("data-value"));
                return;
            }
            inputElement.setAttribute("data-value", keymapStr);
            inputElement.value = adoptKeymapStr;
            setKeymapFromDom(root);
        }
    });
    keymapListElement.addEventListener("focusout", (event: FocusEvent) => {
        const inputElement = getKeymapInput(event.target);
        if (!inputElement) {
            return;
        }
        sendGlobalShortcut(window.scribli.ws.app);
        inputElement.classList.add("fn__none");
        syncButton(inputElement);
        inputElement.previousElementSibling.classList.remove("fn__none");
    });
    keymapListElement.addEventListener("focusin", (event: FocusEvent) => {
        if (!getKeymapInput(event.target)) {
            return;
        }
        sendUnregisterGlobalShortcut(window.scribli.ws.app);
    });
};

const RESERVED_KEYMAPS = ["⌘A", "⌘X", "⌘C", "⌘V", "⌘-", "⌘=", "⌘0", "⇧⌘V", "⌘/", "⇧↑", "⇧↓", "⇧→", "⇧←", "⇧⇥",
    "⌃D", "⇧⌘→", "⇧⌘←", "⌘Home", "⌘End", "⇧↩", "↩", "PageUp", "PageDown", "⌫", "⌦", "Escape"];

const getKeymapString = (event: KeyboardEvent) => {
    const mac = isMac();
    let keymapStr = "";
    if (mac && event.ctrlKey) {
        keymapStr += "⌃";
    }
    if (event.altKey) {
        keymapStr += "⌥";
    }
    if (event.shiftKey) {
        keymapStr += "⇧";
    }
    if ((mac && event.metaKey) || (!mac && event.ctrlKey)) {
        keymapStr += "⌘";
    }
    if (event.key !== "Shift" && event.key !== "Alt" && event.key !== "Meta" && event.key !== "Control" && event.key !== "Unidentified") {
        if (event.keyCode === 229) {
            if (event.code === "Minus") {
                keymapStr += "-";
            } else if (event.code === "Semicolon") {
                keymapStr += ";";
            } else if (event.code === "Quote") {
                keymapStr += "'";
            } else if (event.code === "Comma") {
                keymapStr += ",";
            } else if (event.code === "Period") {
                keymapStr += ".";
            } else if (event.code === "Slash") {
                keymapStr += "/";
            }
        } else {
            keymapStr += Constants.KEYCODELIST[event.keyCode] || (event.key.length > 1 ? event.key : event.key.toUpperCase());
        }
    }
    return keymapStr;
};

const resetKeymapList = (keymapListElement: HTMLElement) => {
    keymapListElement.querySelectorAll(".b3-list-item--hide-action").forEach((liElement) => {
        liElement.classList.remove("fn__none");
        liElement.parentElement.classList.remove("fn__none");
        liElement.parentElement.parentElement.classList.remove("fn__none");
        if (!liElement.nextElementSibling) {
            const panelElement = liElement.parentElement;
            const toggleElement = panelElement.previousElementSibling;
            toggleElement.classList.remove("fn__none");
            if (toggleElement.querySelector(".b3-list-item__arrow").classList.contains("b3-list-item__arrow--open")) {
                panelElement.classList.remove("fn__none");
            } else {
                panelElement.classList.add("fn__none");
            }
        }
    });
    finishKeymapListSearch(keymapListElement, false);
};

const searchKeymapList = (keymapListElement: HTMLElement, keywords: string, keymapStr: string) => {
    const keywordsLower = keywords.trim().toLowerCase();
    const keymapStrLower = keymapStr.trim().toLowerCase();
    if (!keywordsLower && !keymapStrLower) {
        resetKeymapList(keymapListElement);
        return;
    }
    keymapListElement.querySelectorAll(".b3-list-item--hide-action > .b3-list-item__text").forEach((item) => {
        const liElement = item.parentElement;
        let matchedKeymap = true;
        if (keymapStrLower) {
            const dataValue = liElement.querySelector(".b3-text-field").getAttribute("data-value") || "";
            if (!dataValue || dataValue.toLowerCase().indexOf(keymapStrLower) === -1) {
                matchedKeymap = false;
            }
        }
        if (matchedKeymap && (!keywordsLower || normalizeSearchText(item.textContent || "").includes(keywordsLower))) {
            liElement.classList.remove("fn__none");
            liElement.parentElement.classList.remove("fn__none");
            liElement.parentElement.parentElement.classList.remove("fn__none");
        } else {
            liElement.classList.add("fn__none");
        }
        if (!liElement.nextElementSibling) {
            const toggleElement = liElement.parentElement.previousElementSibling;
            if (liElement.parentElement.childElementCount === liElement.parentElement.querySelectorAll(".b3-list-item.fn__none").length) {
                toggleElement.classList.add("fn__none");
            } else {
                toggleElement.classList.remove("fn__none");
            }
        }
    });
    finishKeymapListSearch(keymapListElement, true);
};

const finishKeymapListSearch = (keymapListElement: HTMLElement, isFiltering: boolean) => {
    keymapListElement.querySelector("[data-keymap-empty]").classList.toggle("fn__none",
        !isFiltering || !!keymapListElement.querySelector(".b3-list-item--hide-action:not(.fn__none)"));
    const keymapListBlocks = keymapListElement.querySelectorAll(":scope > .b3-list");
    const editorBlock = keymapListBlocks[1] as HTMLElement | undefined;
    if (editorBlock) {
        toggleKeymapSearchItem(editorBlock, isFiltering);
    }
    const pluginBlock = keymapListBlocks[2] as HTMLElement | undefined;
    if (pluginBlock) {
        toggleKeymapSearchItem(pluginBlock, isFiltering);
    }
    keymapListElement.querySelectorAll(".toggle").forEach(toggle => {
        toggle.setAttribute("aria-expanded", String(!toggle.nextElementSibling.classList.contains("fn__none")));
    });
};

const toggleKeymapSearchItem = (editorKeymapElement: HTMLElement, isFiltering: boolean) => {
    if (!isFiltering) {
        if (editorKeymapElement.querySelector(".b3-list-item__arrow").classList.contains("b3-list-item__arrow--open")) {
            editorKeymapElement.lastElementChild.classList.remove("fn__none");
        } else {
            editorKeymapElement.lastElementChild.classList.add("fn__none");
        }
    }
    if (editorKeymapElement.querySelectorAll(".b3-list-item--hide-action.fn__none").length === editorKeymapElement.querySelectorAll(".b3-list-item--hide-action").length) {
        editorKeymapElement.firstElementChild.classList.add("fn__none");
    } else {
        editorKeymapElement.firstElementChild.classList.remove("fn__none");
    }
};

const setKeymapFromDom = (root: HTMLElement) => {
    const data: Config.IKeymap = JSON.parse(JSON.stringify(pendingKeymap || window.scribli.config.keymap));
    data.plugin ||= {};
    root.querySelectorAll("#keymapList input[data-key]").forEach((item) => {
        const keys = item.getAttribute("data-key").split(Constants.ZWSP);
        const newHotkey = item.getAttribute("data-value");
        if (keys[0] === "general") {
            data[keys[0]][keys[1]].custom = newHotkey;
        } else if (keys[0] === "editor" && isEditorKeymapSegment(keys[1])) {
            data.editor[keys[1]][keys[2]].custom = newHotkey;
        } else if (keys[0] === "plugin") {
            data.plugin[keys[1]][keys[2]].custom = newHotkey;
        }
    });
    queueKeymap(data);
};

const applyKeymap = (data: Config.IKeymap) => {
    const oldToggleWin = window.scribli.config.keymap.general.toggleWin.custom;
    window.scribli.config.keymap = data;
    for (const plugin of window.scribli.ws.app.plugins) {
        for (const command of plugin.commands) {
            const newHotkey = data.plugin?.[plugin.name]?.[command.langKey]?.custom;
            if (newHotkey === undefined) continue;
            /// #if !BROWSER
            if (command.globalCallback && command.customHotkey && command.customHotkey !== newHotkey) {
                ipcRenderer.send(Constants.SCRIBLI_CMD, {
                    cmd: "unregisterGlobalShortcut",
                    accelerator: command.customHotkey,
                });
            }
            /// #endif
            command.customHotkey = newHotkey;
        }
    }
    /// #if !BROWSER
    if (oldToggleWin !== data.general.toggleWin.custom) {
        ipcRenderer.send(Constants.SCRIBLI_CMD, {
            cmd: "unregisterGlobalShortcut",
            accelerator: oldToggleWin,
        });
    }
    sendGlobalShortcut(window.scribli.ws.app);
    /// #endif
};

const keymapQueue = createSettingSaveQueue<{data: Config.IKeymap}>({
    read: () => ({data: window.scribli.config.keymap}),
    async save(payload) {
        await fetchPostStrict("/api/setting/setKeymap", payload);
        return payload;
    },
    apply: ({data}) => applyKeymap(data),
    status(state) {
        setSettingSaveState("keymap", state, keymapQueue.retry);
        if (state === "saved") pendingKeymap = undefined;
    },
});

const queueKeymap = (data: Config.IKeymap, applied?: () => void) => {
    pendingKeymap = data;
    keymapQueue.patch("data", data, () => {
        if (pendingKeymap === data) applied?.();
    });
};
