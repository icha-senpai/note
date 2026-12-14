import {Constants} from "../constants";
import type {Tab} from "./Tab";
import type {App} from "../index";
import {inkwellError} from "../util/inkwellFault";
import {processMessage} from "../util/processMessage";
import {reloadSync} from "../util/reloadSync";
import {workspaceRestoreDisconnected, workspaceRestoreFrozen, workspaceRestoreMessage, workspaceRestoreOpen} from "../util/workspaceRestore";
import {notifyWorkspaceEpochMismatch, workspaceEpoch} from "../util/workspaceEpoch";

interface IConnectOptions {
    id: string,
    type?: TWS,
    callback?: () => void,
    msgCallback?: (data: IWebSocketData) => void
}

export class Model {
    public ws: WebSocket;
    public reqId: number;

    public parent:

        Tab;
    public app: App;

    constructor(options: {
        app: App,
    }) {
        this.app = options.app;
    }

    public connect(options: IConnectOptions) {
        const websocketURL = `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/ws`;
        const ws = new WebSocket(`${websocketURL}?app=${Constants.SCRIBLI_APPID}&id=${options.id}${options.type ? "&type=" + options.type : ""}`);
        ws.onopen = () => {
            if (this.ws !== ws) {
                return;
            }
            const recover = () => {
                if (this.ws !== ws) {
                    return;
                }
                const logElement = document.getElementById("errorLog");
                if (logElement) {
                    reloadSync(this.app, {upsertRootIDs: [], removeRootIDs: []});
                    window.scribli.dialogs.find(item => {
                        if (item.element.id === "errorLog") {
                            item.destroy();
                            return true;
                        }
                    });
                }
            };
            if (options.type === "main") {
                workspaceRestoreOpen(ws, recover);
            } else {
                recover();
            }
            if (options.callback) {
                options.callback.call(this);
            }
        };
        ws.onmessage = (event) => {
            if (this.ws !== ws) {
                return;
            }
            const data = JSON.parse(event.data);
            if (data.data?.workspaceEpochMismatch === true) {
                notifyWorkspaceEpochMismatch();
                return;
            }
            if (options.type === "main" && data.cmd === "workspaceRestore") {
                workspaceRestoreMessage(data.data, ws);
                return;
            }
            if (workspaceRestoreFrozen()) {
                return;
            }
            if (options.msgCallback &&
                window.scribli.config) {
                options.msgCallback.call(this, processMessage(data));
            }
        };
        ws.onclose = (ev) => {
            if (this.ws !== ws) {
                return;
            }
            if (options.type === "main" && 0 > ev.reason.indexOf("close websocket")) {
                workspaceRestoreDisconnected();
            }
            if (0 <= ev.reason.indexOf("unauthenticated")) {
                return;
            }

            if (0 > ev.reason.indexOf("close websocket")) {
                console.warn("WebSocket is closed. Reconnect will be attempted in 3 second.", ev);
                setTimeout(() => {
                    if (this.ws !== ws) {
                        return;
                    }
                    this.connect({
                        id: options.id,
                        type: options.type,
                        msgCallback: options.msgCallback
                    });
                }, 3000);
            }
        };
        ws.onerror = (err: Event & { target: { url: string, readyState: number } }) => {
            if (this.ws === ws && err.target.url.endsWith("&type=main") && err.target.readyState === 3) {
                inkwellError();
            }
        };
        if (this.ws) {
            this.ws.onclose = null;
            this.ws.close();
        }
        this.ws = ws;
    }

    public send(cmd: string, param: Record<string, unknown>, process = false) {
        if (!this.ws) {
            return;
        }
        this.reqId = process ? 0 : Date.now();
        this.ws.send(JSON.stringify({
            cmd,
            reqId: this.reqId,
            param,
            workspaceEpoch: workspaceEpoch(),
            // pushMode
        }));
    }
}
