import * as assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {ModuleKind, ScriptTarget, transpileModule} from "typescript";

test("stale socket callbacks are inert and main reconnect does not repeat boot callback", () => {
    const sockets: any[] = [];
    const timers: Array<() => void> = [];
    const calls: string[] = [];
    class Socket {
        onopen: () => void;
        onclose: (event: any) => void;
        onmessage: (event: any) => void;
        onerror: (event: any) => void;
        sent: any[] = [];
        constructor() { sockets.push(this); }
        close() { calls.push("close"); }
        send(data: string) { this.sent.push(JSON.parse(data)); }
    }
    const exports: any = {};
    const source = readFileSync("src/layout/Model.ts", "utf8");
    const js = transpileModule(source, {compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2020}}).outputText;
    runInNewContext(js, {
        exports,
        require: (name: string) => {
            switch (name) {
                case "../constants": return {Constants: {SCRIBLI_APPID: "test"}};
                case "../util/workspaceRestore": return {
                    workspaceRestoreDisconnected: () => calls.push("freeze"),
                    workspaceRestoreFrozen: () => false,
                    workspaceRestoreMessage: () => calls.push("message"),
                    workspaceRestoreOpen: () => calls.push("open"),
                };
                case "../util/workspaceEpoch": return {
                    workspaceEpoch: () => "epoch-one",
                    notifyWorkspaceEpochMismatch: () => calls.push("mismatch"),
                };
                case "../util/processMessage": return {processMessage: (value: any) => value};
                case "../util/inkwellFault": return {inkwellError: () => calls.push("error")};
                case "../util/reloadSync": return {reloadSync: () => calls.push("reload")};
                default: return {};
            }
        },
        WebSocket: Socket,
        window: {location: {protocol: "http:", host: "localhost"}, scribli: {config: {}, dialogs: []}},
        document: {getElementById: (): null => null},
        setTimeout: (callback: () => void) => timers.push(callback),
        console: {warn: (): void => undefined},
        JSON, Date,
    });
    const model = new exports.Model({app: {}});
    model.connect({id: "main", type: "main", callback: () => calls.push("boot")});
    const first = sockets[0];
    first.onopen();
    const oldClose = first.onclose, oldOpen = first.onopen, oldMessage = first.onmessage;
    oldClose({reason: ""});
    assert.deepEqual(calls.slice(0, 3), ["open", "boot", "freeze"]);
    timers.shift()();
    const second = sockets[1];
    oldOpen();
    oldClose({reason: ""});
    oldMessage({data: JSON.stringify({cmd: "workspaceRestore", data: {}})});
    second.onopen();
    assert.equal(calls.filter(call => call === "boot").length, 1);
    assert.equal(calls.filter(call => call === "freeze").length, 1);
    assert.equal(calls.includes("message"), false);
    model.send("test", {});
    assert.equal(second.sent[0].workspaceEpoch, "epoch-one");
    second.onmessage({data: JSON.stringify({data: {workspaceEpochMismatch: true}})});
    assert.ok(calls.includes("mismatch"));
});
