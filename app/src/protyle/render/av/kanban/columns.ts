import {Menu} from "../../../../plugin/Menu";
import {openColorPicker} from "../../../../util/colorPicker";
import {confirmDialog} from "../../../../dialog/confirmDialog";
import {showMessage} from "../../../../dialog/message";
import {escapeAttr, escapeHtml} from "../../../../util/escape";
import {fetchSyncPost} from "../../../../util/fetch";
import {Constants} from "../../../../constants";
import {transaction} from "../../../wysiwyg/transaction";
import * as dayjs from "dayjs";
import {deleteDatabaseOption} from "../undo";

type ColumnOption = NonNullable<IAVColumn["options"]>[number];

interface ColumnContext {
    data: IAV;
    key: IAVColumn;
    values: IAVCellValue[];
}

type ColumnSave = {callback: () => void; onError: (error: unknown) => void};

const changeColumns = (protyle: IProtyle, blockElement: HTMLElement, doOperations: IOperation[], undoOperations: IOperation[], save?: ColumnSave) => {
    if (!blockElement.isConnected || protyle.disabled || protyle.options.history || blockElement.dataset.avType !== "kanban") return;
    const updated = dayjs().format("YYYYMMDDHHmmss");
    transaction(protyle, [...doOperations, {
        action: "doUpdateUpdated", id: blockElement.dataset.nodeId, data: updated,
    }], [...undoOperations, {
        action: "doUpdateUpdated", id: blockElement.dataset.nodeId, data: blockElement.getAttribute("updated") || updated,
    }], save);
};

const getColumnContext = async (blockElement: HTMLElement, includeValues = false): Promise<ColumnContext> => {
    const id = blockElement.dataset.avId;
    const responses = await Promise.all([
        fetchSyncPost("/api/av/renderAttributeView", {
            id,
            blockID: blockElement.dataset.nodeId,
            viewID: blockElement.getAttribute(Constants.CUSTOM_SY_AV_VIEW),
            ignoreRows: true,
        }),
        includeValues ? fetchSyncPost("/api/av/getAttributeView", {id}) :
            fetchSyncPost("/api/av/getAttributeViewKeysByAvID", {avID: id}),
    ]);
    if (responses.some(response => response.code !== 0)) {
        throw new Error(responses.find(response => response.code !== 0).msg);
    }
    const data = responses[0].data as IAV;
    const keyValues: Array<{key: IAVColumn, values?: IAVCellValue[]}> = includeValues ? responses[1].data.av.keyValues :
        (responses[1].data as IAVColumn[]).map(key => ({key}));
    const column = keyValues.find(item => item.key.id === data.view.group?.field);
    if (!column || !["select", "mSelect"].includes(column.key.type)) {
        throw new Error(window.scribli.languages.kanbanColumnUnavailable);
    }
    return {data, key: column.key, values: column.values || []};
};

const optionOperation = (context: ColumnContext, option: ColumnOption, name: string, color = option.color): IOperation => ({
    action: "updateAttrViewColOption",
    avID: context.data.id,
    id: context.key.id,
    data: {oldName: option.name, newName: name, newColor: color, newDesc: option.desc || ""},
});

const addOptions = (protyle: IProtyle, blockElement: HTMLElement, context: ColumnContext, added: ColumnOption[], save?: ColumnSave) => {
    const existing = context.key.options || [];
    const doOperations: IOperation[] = [{
        action: "updateAttrViewColOptions",
        avID: context.data.id,
        id: context.key.id,
        data: [...existing, ...added],
    }, {
        action: "setAttrViewGroup",
        avID: context.data.id,
        blockID: blockElement.dataset.nodeId,
        data: {...context.data.view.group, hideEmpty: false},
    }];
    const undoOperations: IOperation[] = added.map(option => ({
        action: "removeAttrViewColOption",
        avID: context.data.id,
        id: context.key.id,
        data: option.name,
    }));
    undoOperations.push({
        action: "setAttrViewGroup",
        avID: context.data.id,
        blockID: blockElement.dataset.nodeId,
        data: context.data.view.group,
    });
    changeColumns(protyle, blockElement, doOperations, undoOperations, save);
};

const deleteColumn = async (protyle: IProtyle, blockElement: HTMLElement, keyID: string, name: string) => {
    await deleteDatabaseOption(protyle, blockElement.dataset.avId, blockElement.dataset.nodeId, keyID, name);
};

// A board refresh replaces the entire header, including any live column editor.
export const captureColumnEditors = (block: HTMLElement) => {
    const active = document.activeElement as HTMLElement;
    const button = block.contains(active) && active.matches('button[data-type^="av-kanban-"]') ? active : null;
    const drafts = Array.from(block.querySelectorAll<HTMLInputElement>(".av__kanban-column-input"), input => {
        input.dataset.refreshing = "true";
        return {input, focused: document.activeElement === input, start: input.selectionStart, end: input.selectionEnd};
    });
    return () => {
        if (button && !button.isConnected) {
            const replacement = Array.from(block.querySelectorAll<HTMLElement>('button[data-type^="av-kanban-"]'))
                .find(item => item.dataset.type === button.dataset.type && item.dataset.optionName === button.dataset.optionName);
            replacement?.focus({preventScroll: true});
        }
        for (const {input, focused, start, end} of drafts) {
            delete input.dataset.refreshing;
            const name = input.dataset.optionName;
            if (input.dataset.submitted && block.querySelector(`[data-type="av-kanban-rename-column"][data-option-name="${CSS.escape(input.dataset.submitted)}"]`)) {
                continue;
            }
            const control = block.querySelector<HTMLElement>(name === undefined ? '[data-type="av-kanban-add-column"]' :
                `[data-type="av-kanban-rename-column"][data-option-name="${CSS.escape(name)}"]`);
            if (!control) continue;
            control.replaceWith(input);
            if (focused) {
                input.focus({preventScroll: true});
                input.setSelectionRange(start, end);
            }
        }
    };
};

const editColumnName = (protyle: IProtyle, blockElement: HTMLElement, button: HTMLElement, oldName?: string) => {
    if (!button.isConnected || protyle.disabled || protyle.options.history) {
        return;
    }
    const input = document.createElement("input");
    input.className = "b3-text-field av__kanban-column-input";
    input.setAttribute("aria-label", window.scribli.languages.kanbanColumnName);
    input.placeholder = window.scribli.languages.kanbanColumnName;
    input.value = oldName || "";
    if (oldName !== undefined) input.dataset.optionName = oldName;
    button.replaceWith(input);
    input.focus();
    input.select();
    let saving = false;
    let cancelled = false;
    let submitted = false;
    const restore = () => {
        cancelled = true;
        const focused = document.activeElement === input;
        input.replaceWith(button);
        if (focused && button.isConnected) button.focus();
    };
    const failed = () => {
        saving = submitted = input.readOnly = false;
        delete input.dataset.submitted;
        input.removeAttribute("aria-busy");
        if (!input.isConnected || cancelled) return;
        input.setAttribute("aria-invalid", "true");
        if (document.activeElement === document.body) input.focus();
    };
    const handlers = {callback: restore, onError: failed};
    const save = async () => {
        if (saving || cancelled) {
            return;
        }
        const name = input.value.trim();
        if (!name || name === oldName) {
            restore();
            return;
        }
        saving = true;
        input.removeAttribute("aria-invalid");
        input.readOnly = true;
        input.setAttribute("aria-busy", "true");
        try {
            const context = await getColumnContext(blockElement);
            if (cancelled) return;
            if (protyle.disabled || protyle.options.history || !input.isConnected) {
                restore();
                return;
            }
            if (/^_@.*@_$/.test(name) || context.key.options?.some(option => option.name === name)) {
                showMessage(window.scribli.languages.kanbanColumnNameInvalid);
                failed();
                return;
            }
            if (oldName !== undefined) {
                const option = context.key.options?.find(item => item.name === oldName);
                if (!option) {
                    restore();
                    return;
                }
                submitted = true;
                input.dataset.submitted = name;
                changeColumns(protyle, blockElement, [optionOperation(context, option, name)], [
                    optionOperation(context, {...option, name}, oldName),
                ], handlers);
            } else {
                submitted = true;
                input.dataset.submitted = name;
                addOptions(protyle, blockElement, context, [{name, color: String((context.key.options?.length || 0) % 14 + 1)}], handlers);
            }
        } catch (error) {
            if (cancelled) return;
            showMessage(error.message);
            failed();
        }
    };
    input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
    input.addEventListener("blur", () => {
        if (!input.dataset.refreshing && !input.hasAttribute("aria-invalid")) void save();
    });
    input.addEventListener("keyup", event => event.stopPropagation());
    input.addEventListener("click", event => event.stopPropagation());
    input.addEventListener("keydown", event => {
        event.stopPropagation();
        if (event.isComposing) {
            return;
        }
        if (event.key === "Escape") {
            event.preventDefault();
            if (!submitted) restore();
        } else if (event.key === "Enter") {
            event.preventDefault();
            if (!event.repeat) void save();
        }
    });
};

const openColumnMenu = async (protyle: IProtyle, blockElement: HTMLElement, opener: HTMLElement) => {
    const {optionName: name, groupId} = opener.dataset;
    const currentButton = () => blockElement.querySelector<HTMLElement>(
        `[data-type="av-kanban-column-menu"][data-group-id="${CSS.escape(groupId)}"][data-option-name="${CSS.escape(name)}"]`);
    let cancelled = false;
    const cancel = () => { cancelled = true; };
    document.addEventListener("pointerdown", cancel, true);
    document.addEventListener("keydown", cancel, true);
    let context: ColumnContext;
    try {
        context = await getColumnContext(blockElement);
    } catch (error) {
        if (!cancelled) throw error;
        return;
    } finally {
        document.removeEventListener("pointerdown", cancel, true);
        document.removeEventListener("keydown", cancel, true);
    }
    const button = currentButton();
    if (cancelled || protyle.disabled || protyle.options.history || !button?.isConnected ||
        blockElement.querySelector<HTMLElement>(".av__views .item--focus")?.dataset.id !== context.data.viewID) return;
    const option = context.key.options?.find(item => item.name === name);
    if (!option) {
        return;
    }
    const menu = new Menu("av-kanban-column");
    menu.addItem({
        icon: "iconEdit",
        label: window.scribli.languages.rename,
        click() {
            const title = currentButton()?.parentElement.querySelector<HTMLElement>('[data-type="av-kanban-rename-column"]');
            if (title) editColumnName(protyle, blockElement, title, name);
        },
    });
    menu.addItem({
        icon: "iconPaintBucket",
        label: window.scribli.languages.color,
        submenu: [...Array.from({length: 14}, (_, index) => ({
            label: window.scribli.languages.kanbanColumnColor.replace("${x}", String(index + 1)),
            iconHTML: `<span class="color__square" style="color:var(--b3-font-color${index + 1});background-color:var(--b3-font-background${index + 1})">A</span>`,
            checked: option.color === String(index + 1),
            click() {
                changeColumns(protyle, blockElement, [optionOperation(context, option, name, String(index + 1))], [optionOperation(context, option, name)]);
            },
        })), {icon: "iconPaintBucket", label: window.scribli.languages.customColor, click() {
            openColorPicker({color: option.color, onApply(newColor) {
                changeColumns(protyle, blockElement, [optionOperation(context, option, name, newColor)], [optionOperation(context, option, name)]);
            }});
        }}],
    });
    const groups = context.data.view.groups;
    const index = groups.findIndex(group => group.id === button.dataset.groupId);
    const visibleGroups = groups.filter(group => group.groupHidden === 0 && ["select", "mSelect"].includes(group.groupValue.type));
    const visibleIndex = visibleGroups.findIndex(group => group.id === button.dataset.groupId);
    const moveColumn = (offset: number) => {
        const neighbour = visibleGroups[visibleIndex + offset];
        if (!neighbour || visibleIndex < 0) return;
        // A background refresh replaces the menu opener. Only accept a
        // replacement if both columns are still adjacent in the same view.
        const current = Array.from(blockElement.querySelectorAll<HTMLElement>('[data-type="av-kanban-column-menu"]'));
        const at = current.findIndex(item => item.dataset.groupId === button.dataset.groupId && item.dataset.optionName === name);
        if (at < 0 || current[at + offset]?.dataset.groupId !== neighbour.id ||
            blockElement.querySelector<HTMLElement>(".av__views .item--focus")?.dataset.id !== context.data.viewID) {
            showMessage(window.scribli.languages.kanbanMoveChanged);
            return;
        }
        const neighbourIndex = groups.findIndex(group => group.id === neighbour.id);
        const previousID = offset > 0 ? neighbour.id : (groups[neighbourIndex - 1]?.id || "");
        changeColumns(protyle, blockElement, [{
            action: "sortAttrViewGroup",
            avID: context.data.id,
            viewID: context.data.viewID,
            blockID: blockElement.dataset.nodeId,
            id: button.dataset.groupId,
            previousID,
        }], [{
            action: "sortAttrViewGroup",
            avID: context.data.id,
            blockID: blockElement.dataset.nodeId,
            id: button.dataset.groupId,
            previousID: groups[index - 1]?.id || "",
        }]);
    };
    menu.addItem({icon: "iconLeft", label: window.scribli.languages.kanbanMoveLeft, disabled: visibleIndex <= 0, click() { moveColumn(-1); }});
    menu.addItem({icon: "iconRight", label: window.scribli.languages.kanbanMoveRight, disabled: visibleIndex < 0 || visibleIndex >= visibleGroups.length - 1, click() { moveColumn(1); }});
    menu.addSeparator();
    menu.addItem({
        icon: "iconTrashcan",
        label: window.scribli.languages.kanbanDeleteColumn,
        warning: true,
        click() {
            confirmDialog(window.scribli.languages.kanbanDeleteColumn,
                window.scribli.languages.kanbanDeleteColumnConfirm.replace("${x}", escapeHtml(name)), () => {
                    void deleteColumn(protyle, blockElement, context.key.id, name).catch(error => showMessage(error.message));
                }, undefined, true);
        },
    });
    const rect = button.getBoundingClientRect();
    menu.open({x: rect.left, y: rect.bottom, h: rect.height});
};

export const getKanbanColumnActionsHTML = (data: IAV, editable: boolean) => {
    const key = (data.view as IAVKanban).fields.find(field => field.id === data.view.group?.field);
    if (!editable || !key || !["select", "mSelect"].includes(key.type)) {
        return "";
    }
    const hasColumns = data.view.groups.some(group => ["select", "mSelect"].includes(group.groupValue.type));
    return `<div class="av__kanban-column-actions">
    <button type="button" class="b3-button b3-button--outline" data-type="av-kanban-add-column"><svg><use xlink:href="#iconAdd"></use></svg>${window.scribli.languages.kanbanAddColumn}</button>
    ${hasColumns ? "" : `<button type="button" class="b3-button b3-button--outline" data-type="av-kanban-starter" data-view-id="${escapeAttr(data.viewID)}" data-key-id="${escapeAttr(key.id)}">${window.scribli.languages.kanbanStarter}</button>`}
</div>`;
};

export const getKanbanColumnTitleHTML = (group: IAVView, nameHTML: string, editable: boolean) => {
    const option = group.groupValue.mSelect?.[0];
    if (!editable || !["select", "mSelect"].includes(group.groupValue.type) || !option) {
        return {title: `<span class="av__group-name fn__ellipsis">${nameHTML}</span>`, menu: ""};
    }
    return {
        title: `<span class="av__group-name av__kanban-column-label fn__ellipsis">${nameHTML}</span><button type="button" class="av__group-name av__kanban-column-name fn__ellipsis" data-type="av-kanban-rename-column" data-option-name="${escapeAttr(escapeHtml(option.content))}" aria-label="${escapeAttr(escapeHtml(window.scribli.languages.kanbanRenameColumn.replace("${x}", option.content)))}">${nameHTML}</button>`,
        menu: `<button type="button" class="av__group-icon av__kanban-column-menu" data-type="av-kanban-column-menu" data-group-id="${escapeAttr(group.id)}" data-option-name="${escapeAttr(escapeHtml(option.content))}" aria-label="${escapeAttr(escapeHtml(window.scribli.languages.kanbanColumnMenu.replace("${x}", option.content)))}"><svg><use xlink:href="#iconMore"></use></svg></button>`,
    };
};

const pendingStarters = new WeakSet<HTMLElement>();

export const kanbanColumnAction = (protyle: IProtyle, blockElement: HTMLElement, target: HTMLElement, type: string) => {
    if (type === "av-kanban-add-column" || type === "av-kanban-rename-column") {
        editColumnName(protyle, blockElement, target, type === "av-kanban-rename-column" ? target.dataset.optionName : undefined);
    } else if (type === "av-kanban-column-menu") {
        void openColumnMenu(protyle, blockElement, target).catch(error => showMessage(error.message));
    } else if (type === "av-kanban-starter") {
        if (pendingStarters.has(blockElement)) return;
        pendingStarters.add(blockElement);
        target.setAttribute("aria-busy", "true");
        const finish = () => {
            pendingStarters.delete(blockElement);
            target.removeAttribute("aria-busy");
        };
        void getColumnContext(blockElement).then(context => {
            const current = blockElement.querySelector<HTMLElement>('[data-type="av-kanban-starter"]');
            if (protyle.disabled || protyle.options.history || !current?.isConnected || context.key.options?.length ||
                current.dataset.viewId !== target.dataset.viewId || current.dataset.keyId !== target.dataset.keyId ||
                context.data.viewID !== target.dataset.viewId || context.key.id !== target.dataset.keyId) {
                return finish();
            }
            addOptions(protyle, blockElement, context, [
                {name: window.scribli.languages.kanbanTodo, color: "1"},
                {name: window.scribli.languages.kanbanInProgress, color: "2"},
                {name: window.scribli.languages.kanbanDone, color: "3"},
            ], {callback: finish, onError: finish});
        }).catch(error => {
            finish();
            showMessage(error.message);
        });
    }
};
