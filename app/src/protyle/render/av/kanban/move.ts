import {fetchSyncPost, RejectedSave} from "../../../../util/fetch";
import {Menu} from "../../../../plugin/Menu";
import {Constants} from "../../../../constants";
import {getSavedDatabase} from "../undo";
import {transaction} from "../../../wysiwyg/transaction";
import {showMessage} from "../../../../dialog/message";
import * as dayjs from "dayjs";

export const openMoveToColumnMenu = async (protyle: IProtyle, block: HTMLElement, cards: HTMLElement[], position: IPosition) => {
    const avID = block.dataset.avId;
    const viewID = block.getAttribute(Constants.CUSTOM_SY_AV_VIEW);
    const isCurrent = () => block.isConnected && !protyle.disabled && !protyle.options.history &&
        block.dataset.avType === "kanban" && block.getAttribute(Constants.CUSTOM_SY_AV_VIEW) === viewID;
    if (!isCurrent()) return;
    const response = await fetchSyncPost("/api/av/renderAttributeView", {
        id: avID, blockID: block.dataset.nodeId,
        viewID, ignoreRows: true,
    });
    if (response.code !== 0 || !isCurrent()) { return; }
    const data = response.data as IAV;
    const keyID = data.view.group?.field;
    const saved = await getSavedDatabase(avID);
    const column = saved.keyValues.find(item => item.key.id === keyID);
    if (!isCurrent() || !column || !["select", "mSelect"].includes(column.key.type)) { return; }
    const rows = cards.map(card => ({
        id: card.dataset.id,
        group: data.view.groups.find(group => group.id === card.closest<HTMLElement>(".av__body")?.dataset.groupId)?.groupValue.mSelect?.[0]?.content,
    }));
    const move = async (name?: string) => {
        if (!isCurrent()) { return; }
        const current = await getSavedDatabase(avID);
        const values = current.keyValues.find(item => item.key.id === keyID);
        if (!values || !isCurrent()) { return; }
        const option = name ? values.key.options.find(item => item.name === name) : null;
        // Don't overwrite a card reassigned while the destination menu was open.
        const original = new Map(column.values?.map(value => [value.blockID, value.mSelect?.map(item => item.content) || []]));
        const latest = new Map(values.values?.map(value => [value.blockID, value]));
        if ((name && !option) || rows.some(row => {
            const before = original.get(row.id) || [];
            const after = latest.get(row.id)?.mSelect || [];
            return before.length !== after.length || before.some((value, index) => value !== after[index].content);
        })) {
            showMessage(window.scribli.languages.kanbanMoveChanged);
            return;
        }
        const doOperations: IOperation[] = [];
        const undoOperations: IOperation[] = [];
        const visited = new Set<string>();
        rows.forEach(row => {
            if (visited.has(row.id)) { return; }
            visited.add(row.id);
            const value = latest.get(row.id);
            const oldValue: IAVCellValue = value || {id: Lute.NewNodeID(), keyID, blockID: row.id, type: values.key.type, mSelect: []};
            if (!option && !oldValue.mSelect?.length || option && row.group === name && oldValue.mSelect?.some(item => item.content === name)) return;
            const selected = values.key.type === "mSelect" && option ? (oldValue.mSelect || []).filter(item => item.content !== row.group && item.content !== name) : [];
            const nextValue = {...oldValue, mSelect: option ? [...selected, {content: option.name, color: option.color}] : []};
            doOperations.push({action: "updateAttrViewCell", avID, id: oldValue.id, keyID, rowID: row.id, data: nextValue});
            undoOperations.push({action: "updateAttrViewCell", avID, id: oldValue.id, keyID, rowID: row.id, data: oldValue});
        });
        if (doOperations.length === 0) { return; }
        const updated = dayjs().format("YYYYMMDDHHmmss");
        transaction(protyle, [...doOperations, {action: "doUpdateUpdated", id: block.dataset.nodeId, data: updated}],
            [...undoOperations, {action: "doUpdateUpdated", id: block.dataset.nodeId, data: block.getAttribute("updated") || updated}], {
                onError: error => {
                    if (error instanceof RejectedSave && isCurrent() && (document.activeElement === document.body ||
                        window.scribli.menus.menu.element.contains(document.activeElement) || block.contains(document.activeElement))) {
                        block.querySelector<HTMLElement>(`.av__gallery-item[data-id="${CSS.escape(rows[0].id)}"]`)?.focus();
                    }
                },
            });
    };
    const menu = new Menu("av-kanban-move");
    (column.key.options || []).forEach(option => {
        menu.addItem({label: option.name, icon: "iconRight", click() { void move(option.name).catch(error => showMessage(error.message)); }});
    });
    menu.addSeparator();
    menu.addItem({label: window.scribli.languages.kanbanUncategorized, icon: "iconRemove", click() { void move().catch(error => showMessage(error.message)); }});
    menu.open({x: position.x, y: position.y});
};
