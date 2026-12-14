import {confirmDialog} from "./dialog/confirmDialog";
import {fetchPost} from "./util/fetch";
import {escapeHtml} from "./util/escape";

interface Removal {
    operation: "clean" | "item_remove" | "key_remove";
    notebook?: string;
    id?: string;
    keyID?: string;
    itemIDs?: string;
    removeRelationDest?: boolean;
}

export const reviewRemoval = (args: Removal, label: string, done: () => void) => {
    const lang = window.scribli.languages;
    fetchPost("/api/av/previewRemoval", args, response => {
        const {plan, rows, fields, links, bound, ids} = response.data;
        const impact = [escapeHtml(label), `${lang.databaseRecords}: ${rows} / ${lang.databaseFields}: ${fields}`,
            `${lang.removalLinks}: ${links} / ${lang.removalBound}: ${bound}`,
            `${lang.removalScope}: ${ids.length}`, lang.removalHistory];
        confirmDialog(lang.deleteOpConfirm, impact.join("<br>"), () => {
            fetchPost("/api/av/applyRemoval", {...args, plan}, done);
        }, undefined, true);
    });
};
