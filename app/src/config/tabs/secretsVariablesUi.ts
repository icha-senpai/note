import {bindPasswordIconaToggle} from "../render/fragments";
import {Dialog} from "../../dialog";
import {confirmDialog} from "../../dialog/confirmDialog";
import {Constants} from "../../constants";
import {isMobile} from "../../util/functions";
import {secretsConfigApi, variablesConfigApi} from "./secretsVariablesRuntime";

interface NamedItem {
    name: string;
    value: string;
}

// The API replaces the whole list. Include unacknowledged changes in subsequent edits.
const drafts: Partial<Record<"secrets" | "variables", NamedItem[]>> = {};
const currentItems = (key: keyof typeof drafts) => drafts[key] ?? window.scribli.config[key].items;


export const getSecretsBlockKeywords = (): string[] => [
    window.scribli.languages.secrets,
    window.scribli.languages.secretsTip,
    window.scribli.languages.addSecret,
    window.scribli.languages.secretName,
    window.scribli.languages.secretValue,
    window.scribli.languages.noSecretConfigured,
];

export const genSecretsBlockHtml = (): string => `<div class="b3-label config-item" id="secretsBlock">
    <div class="b3-label__text">${window.scribli.languages.secretsTip}</div>
    <div class="fn__hr--small"></div>
    <div id="secretList"></div>
    <div class="fn__hr"></div>
    <div class="config-wrap">
        <button class="b3-button b3-button--outline fn__flex-center fn__size200" data-type="addSecret">
            <svg><use xlink:href="#iconAdd"></use></svg>
            ${window.scribli.languages.addSecret}
        </button>
    </div>
</div>`;

export const mountSecretsBlock = (root: HTMLElement) => {
    const block = root.querySelector("#secretsBlock");
    if (!block) {
        return;
    }
    renderSecretList(root);

    block.addEventListener("click", (event) => {
        const target = event.target as HTMLElement;
        const actionEl = target.closest<HTMLElement>("[data-type]");
        const type = actionEl?.dataset.type;
        if (type === "addSecret") {
            openItemDialog({
                root,
                existingName: null,
                kind: "secret",
            });
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (type === "editSecret") {
            openItemDialog({
                root,
                existingName: getSecretName(actionEl),
                kind: "secret",
            });
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (type === "deleteSecret") {
            event.preventDefault();
            event.stopPropagation();
            const name = getSecretName(actionEl);
            if (!name) {
                return;
            }
            showDeleteConfirm(name, () => {
                saveSecrets(root, currentItems("secrets").filter((item) => item.name !== name));
            });
        }
    });
};

const renderSecretList = (root: HTMLElement) => {
    const listEl = root.querySelector("#secretList");
    if (!listEl) {
        return;
    }
    renderNamedItemList({
        listEl,
        items: currentItems("secrets"),
        addType: "addSecret",
        editType: "editSecret",
        deleteType: "deleteSecret",
        dataAttr: "data-secret-name",
        emptyTextKey: window.scribli.languages.noSecretConfigured,
    });
};

const saveSecrets = (root: HTMLElement, items: Config.ISecret[]) => {
    drafts.secrets = items;
    renderSecretList(root);
    secretsConfigApi.patch("items", items, () => {
        if (drafts.secrets === items) delete drafts.secrets;
    });
};

const getSecretName = (el: HTMLElement): string | undefined =>
    el.closest<HTMLElement>("[data-secret-name]")?.dataset.secretName;

// endregion


export const getVariablesBlockKeywords = (): string[] => [
    window.scribli.languages.variables,
    window.scribli.languages.variablesTip,
    window.scribli.languages.addVariable,
    window.scribli.languages.variableName,
    window.scribli.languages.variableValue,
    window.scribli.languages.noVariableConfigured,
];

export const genVariablesBlockHtml = (): string => `<div class="b3-label config-item" id="variablesBlock">
    <div class="b3-label__text">${window.scribli.languages.variablesTip}</div>
    <div class="fn__hr--small"></div>
    <div id="variableList"></div>
    <div class="fn__hr"></div>
    <div class="config-wrap">
        <button class="b3-button b3-button--outline fn__flex-center fn__size200" data-type="addVariable">
            <svg><use xlink:href="#iconAdd"></use></svg>
            ${window.scribli.languages.addVariable}
        </button>
    </div>
</div>`;

export const mountVariablesBlock = (root: HTMLElement) => {
    const block = root.querySelector("#variablesBlock");
    if (!block) {
        return;
    }
    renderVariableList(root);

    block.addEventListener("click", (event) => {
        const target = event.target as HTMLElement;
        const actionEl = target.closest<HTMLElement>("[data-type]");
        const type = actionEl?.dataset.type;
        if (type === "addVariable") {
            openItemDialog({
                root,
                existingName: null,
                kind: "variable",
            });
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (type === "editVariable") {
            openItemDialog({
                root,
                existingName: getVariableName(actionEl),
                kind: "variable",
            });
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (type === "deleteVariable") {
            event.preventDefault();
            event.stopPropagation();
            const name = getVariableName(actionEl);
            if (!name) {
                return;
            }
            showDeleteConfirm(name, () => {
                saveVariables(root, currentItems("variables").filter((item) => item.name !== name));
            });
        }
    });
};

const renderVariableList = (root: HTMLElement) => {
    const listEl = root.querySelector("#variableList");
    if (!listEl) {
        return;
    }
    renderNamedItemList({
        listEl,
        items: currentItems("variables"),
        addType: "addVariable",
        editType: "editVariable",
        deleteType: "deleteVariable",
        dataAttr: "data-variable-name",
        emptyTextKey: window.scribli.languages.noVariableConfigured,
    });
};

const saveVariables = (root: HTMLElement, items: Config.IVariable[]) => {
    drafts.variables = items;
    renderVariableList(root);
    variablesConfigApi.patch("items", items, () => {
        if (drafts.variables === items) delete drafts.variables;
    });
};

const getVariableName = (el: HTMLElement): string | undefined =>
    el.closest<HTMLElement>("[data-variable-name]")?.dataset.variableName;

// endregion


interface RenderNamedItemListOptions {
    listEl: Element;
    items: NamedItem[];
    addType: string;
    editType: string;
    deleteType: string;
    dataAttr: string;
    emptyTextKey: string;
}

const renderNamedItemList = (options: RenderNamedItemListOptions) => {
    const {listEl, items, editType, deleteType, dataAttr, emptyTextKey} = options;
    if (items.length === 0) {
        listEl.innerHTML = `<div class="b3-label__text">${emptyTextKey}</div>`;
        return;
    }
    const html = items.map((item) => {
        const name = Lute.EscapeHTMLStr(item.name);
        return `<div class="b3-list-item b3-list-item--narrow" ${dataAttr}="${name}">
    <span class="b3-list-item__text">${name}</span>
    <button type="button" data-type="${editType}" class="b3-list-item__action b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.edit}: ${name}">
        <svg><use xlink:href="#iconSettings"></use></svg>
    </button>
    <button type="button" data-type="${deleteType}" class="b3-list-item__action b3-list-item__action--warning b3-tooltips b3-tooltips__w" aria-label="${window.scribli.languages.delete}: ${name}">
        <svg><use xlink:href="#iconTrashcan"></use></svg>
    </button>
</div>`;
    }).join("");
    listEl.innerHTML = `<div class="b3-list b3-list--border b3-list--background">${html}</div>`;
};

interface OpenItemDialogOptions {
    root: HTMLElement;
    existingName: string | null;
    kind: "secret" | "variable";
}

const openItemDialog = (options: OpenItemDialogOptions) => {
    const {root, existingName, kind} = options;
    const isNew = !existingName;
    const isSecret = kind === "secret";
    const configItems = currentItems(isSecret ? "secrets" : "variables");
    const existing = existingName ? configItems.find((item) => item.name === existingName) : undefined;
    if (!isNew && !existing) {
        return;
    }
    const initial: NamedItem = isNew ? {name: "", value: ""} : existing;

    const titleKey = isNew
        ? (isSecret ? window.scribli.languages.addSecret : window.scribli.languages.addVariable)
        : (isSecret ? window.scribli.languages.secrets : window.scribli.languages.variables);
    const valueKey = isSecret ? window.scribli.languages.secretValue : window.scribli.languages.variableValue;
    const nameRequiredKey = isSecret
        ? window.scribli.languages.secretNameRequired
        : window.scribli.languages.variableNameRequired;
    const nameDuplicateKey = isSecret
        ? window.scribli.languages.secretNameDuplicate
        : window.scribli.languages.variableNameDuplicate;

    const valueInputHtml = isSecret
        ? `<div class="b3-form__icona fn__block">
    <input id="itemValue" type="password" class="b3-text-field b3-form__icona-input" spellcheck="false" value="${Lute.EscapeHTMLStr(initial.value)}">
    <svg class="b3-form__icona-icon" data-action="togglePassword" style="user-select: none;">
        <use xlink:href="#iconEye"></use>
    </svg>
</div>`
        : `<input class="b3-text-field fn__block" id="itemValue" type="text" spellcheck="false" value="${Lute.EscapeHTMLStr(initial.value)}"/>`;

    const dialog = new Dialog({
        title: titleKey,
        width: isMobile() ? "92vw" : "520px",
        content: `<div class="b3-dialog__content">
    <div class="b3-label b3-label--inner">
        <label class="config-name" for="itemName">${isSecret ? window.scribli.languages.secretName : window.scribli.languages.variableName}</label>
        <div class="b3-label__text">${isSecret ? window.scribli.languages.secretNameTip : window.scribli.languages.variableNameTip}</div>
        <div class="fn__hr"></div>
        <input class="b3-text-field fn__block" id="itemName" type="text" spellcheck="false" value="${Lute.EscapeHTMLStr(initial.name)}"/>
        <div id="itemNameError" role="alert" class="ft__error"></div>
    </div>
    <div class="b3-label b3-label--inner">
        <label class="config-name" for="itemValue">${valueKey}</label>
        <div class="fn__hr"></div>
        ${valueInputHtml}
    </div>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text">${window.scribli.languages.confirm}</button>
</div>`,
    });

    dialog.element.setAttribute("data-key", Constants.DIALOG_AIPROVIDER);
    if (isSecret) {
        bindPasswordIconaToggle(dialog.element, "itemValue");
    }
    const nameInput = dialog.element.querySelector<HTMLInputElement>("#itemName");
    const valueInput = dialog.element.querySelector<HTMLInputElement>("#itemValue");
    const error = dialog.element.querySelector("#itemNameError");
    nameInput.setAttribute("aria-describedby", error.id);
    nameInput.addEventListener("input", () => {
        nameInput.removeAttribute("aria-invalid");
        error.textContent = "";
    });
    nameInput.select();

    const btns = dialog.element.querySelectorAll(".b3-dialog__action .b3-button");
    btns[0].addEventListener("click", () => dialog.destroy());
    [nameInput, valueInput].forEach(input => input.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (input === nameInput) valueInput.focus();
        else (btns[1] as HTMLButtonElement).click();
    }));
    btns[1].addEventListener("click", () => {
        const next: NamedItem = {
            ...initial,
            name: nameInput.value.trim(),
            value: valueInput.value,
        };
        if (!next.name || configItems.some((item) => item.name === next.name && item.name !== existingName)) {
            error.textContent = next.name ? nameDuplicateKey : nameRequiredKey;
            nameInput.setAttribute("aria-invalid", "true");
            nameInput.focus();
            return;
        }
        const nextItems = isNew
            ? [...configItems, next]
            : configItems.map((item) => item.name !== existingName ? item : next);
        if (isSecret) {
            saveSecrets(root, nextItems);
        } else {
            saveVariables(root, nextItems);
        }
        dialog.destroy();
    });
};

const showDeleteConfirm = (title: string, onConfirm: () => void) => {
    confirmDialog(
        window.scribli.languages.deleteOpConfirm,
        window.scribli.languages.confirmDeleteTip.replace("${x}", Lute.EscapeHTMLStr(title)),
        onConfirm,
        undefined,
        true,
    );
};

// endregion
