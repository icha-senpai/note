import {App} from "../index";
import {Constants} from "../constants";
import { ipcRenderer } from "electron";

export const closeWindow = async (app: App) => {
    for (let i = 0; i < app.plugins.length; i++) {
        const plugin = app.plugins[i];
        try {
            await plugin.onunload();
        } catch (e) {
            console.error(e);
        }
        try {
            await plugin.inkwell?.destroy();
        } catch (e) {
            console.error(e);
        }
    }
    ipcRenderer.send(Constants.SCRIBLI_CMD, "destroy");
};
