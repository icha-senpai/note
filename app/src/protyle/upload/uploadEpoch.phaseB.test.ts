import * as assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {ModuleKind, ScriptTarget, transpileModule} from "typescript";
import * as epoch from "../../util/workspaceEpoch";

test("custom upload only signals epoch mismatches from the original local target", () => {
    const originalWindow = globalThis.window;
    const fakeWindow: any = {
        location: {origin: "http://localhost", href: "http://localhost/index.html"},
        scribli: {languages: {uploading: "Uploading", _kernel: {28: "Offline"}}},
    };
    (globalThis as any).window = fakeWindow;
    const sockets: any[] = [];
    const errors: string[] = [];
    let mismatches = 0;
    class XHR {
        static DONE = 4;
        readyState = 0;
        status = 0;
        responseText = "";
        upload = {};
        headers: Record<string, string> = {};
        onreadystatechange: () => void;
        url = "";
        constructor() { sockets.push(this); }
        open(_method: string, url: string) { this.url = url; }
        setRequestHeader(name: string, value: string) { this.headers[name.toLowerCase()] = value; }
        send() {}
        finish(response: string) {
            this.responseText = response;
            this.status = 409;
            this.readyState = 4;
            this.onreadystatechange();
        }
    }
    class Form { append() {} }
    class DataItem {}
    try {
        epoch.initializeWorkspaceEpoch("current");
        epoch.onWorkspaceEpochMismatch(() => mismatches++);
        const exports: any = {};
        const source = readFileSync("src/protyle/upload/index.ts", "utf8");
        const js = transpileModule(source, {compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2020}}).outputText;
        runInNewContext(js, {
            exports,
            require: (name: string) => {
                switch (name) {
                    case "../../util/workspaceEpoch": return epoch;
                    case "../../constants": return {Constants: {SIZE_UPLOAD_TIP_SIZE: 100}};
                    case "../../dialog/message": return {showMessage: () => "msg", hideMessage: (): void => undefined};
                    case "../../dialog/confirmDialog": return {confirmDialog: (_title: string, _message: string, accept: () => void) => accept()};
                    default: return {};
                }
            },
            window: fakeWindow,
            document: {body: {contains: () => true}},
            XMLHttpRequest: XHR,
            DataTransferItem: DataItem,
            FormData: Form,
            JSON,
        });
        const protyle: any = {
            options: {upload: {
                url: "https://remote.example/api/upload",
                token: "upload-token",
                max: 100,
                filename: (value: string) => value,
                extraData: {},
                fieldName: "file",
                error: (value: string) => errors.push(value),
            }},
            upload: {element: {style: {}}},
            wysiwyg: {element: {}},
            element: {},
            block: {rootID: "root"},
        };
        const payload = JSON.stringify({code: -1, data: {workspaceEpochMismatch: true}});
        const file = {name: "draft.txt", size: 1, type: "text/plain"};
        exports.uploadFiles(protyle, [file]);
        assert.equal(sockets[0].headers["x-upload-token"], "upload-token");
        assert.equal(sockets[0].headers["x-scribli-workspace-epoch"], undefined);
        protyle.options.upload.url = "/upload";
        sockets[0].finish(payload);
        assert.equal(mismatches, 0);
        assert.equal(errors[0], payload);
        exports.uploadFiles(protyle, [file]);
        assert.equal(sockets[1].headers["x-scribli-workspace-epoch"], "current");
        assert.equal(sockets[1].headers["x-upload-token"], "upload-token");
        protyle.options.upload.url = "https://remote.example/api/upload";
        sockets[1].finish(payload);
        assert.equal(mismatches, 1);
        assert.equal(errors[1], payload);
        protyle.options.upload.url = "/upload";
        exports.uploadFiles(protyle, [file]);
        sockets[2].finish("not json");
        assert.equal(mismatches, 1);
        assert.equal(errors[2], "not json");
        epoch.onWorkspaceEpochMismatch(() => { throw new Error("handler error"); });
        exports.uploadFiles(protyle, [file]);
        sockets[3].finish(payload);
        assert.equal(errors[3], payload);
    } finally {
        globalThis.window = originalWindow;
    }
});
