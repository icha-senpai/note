import * as assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {ModuleKind, ScriptTarget, transpileModule} from "typescript";

const deferred = <T>() => {
    let resolve: (value: T) => void;
    const promise = new Promise<T>(res => { resolve = res; });
    return {promise, resolve};
};

const fixture = () => {
    let next: () => Promise<any>;
    let inkwellErrors = 0;
    let initializedEpoch = "";
    const exports: any = {};
    const source = readFileSync("src/util/fetch.ts", "utf8");
    const js = transpileModule(source, {compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2020}}).outputText;
    runInNewContext(js, {
        exports,
        require: (name: string) => {
            switch (name) {
                case "../constants": return {Constants: {}};
                case "electron": return {ipcRenderer: {send: (): void => undefined}};
                case "./processMessage": return {processMessage: (response: any) => response.code === 0 && response};
                case "./inkwellFault": return {inkwellError: () => inkwellErrors++};
                case "./workspaceEpoch": return {
                    initializeWorkspaceEpoch: (value: string) => { initializedEpoch = value; },
                    workspaceRequest: () => next(),
                };
                default: throw new Error(name);
            }
        },
        fetch: () => next(),
        FormData: class {},
        window: {scribli: {reqIds: {}}, location: {reload: (): void => undefined}},
        location: {port: "0"},
        console: {warn: (): void => undefined},
        Promise, setTimeout,
    });
    return {
        api: exports,
        setFetch: (fn: () => Promise<any>) => { next = fn; },
        inkwellErrors: () => inkwellErrors,
        epoch: () => initializedEpoch,
    };
};

const response = (data: any) => ({
    status: 200,
    headers: {get: () => "application/json"},
    json: async () => data,
});

test("successful getConf initializes epoch before running the callback", async () => {
    const f = fixture();
    f.setFetch(async () => response({code: 0, msg: "", data: {workspaceEpoch: "boot-epoch"}}));
    let callback = false;
    await f.api.fetchPost("/api/system/getConf", {}, () => {
        assert.equal(f.epoch(), "boot-epoch");
        callback = true;
    });
    assert.equal(callback, true);
});

test("strict persistence rejects nonzero, network, JSON and abort failures", async () => {
    for (const mode of ["code", "network", "json", "abort"]) {
        const f = fixture();
        const sequence = f.api.requestFailureSequence();
        if (mode === "code") {
            f.setFetch(async () => response({code: -1, msg: "save failed", data: null}));
        } else if (mode === "network") {
            f.setFetch(async () => { throw new Error("Failed to fetch"); });
        } else if (mode === "json") {
            f.setFetch(async () => ({...response(null), json: async () => { throw new Error("Unexpected end of JSON input"); }}));
        } else {
            f.setFetch(async () => { throw Object.assign(new Error("aborted"), {name: "AbortError"}); });
        }
        await assert.rejects(f.api.fetchPostStrict("/api/transactions", {}));
        await assert.rejects(f.api.drainPendingRequests(sequence), /request failed/);
        if (mode === "network" || mode === "json") {
            assert.equal(f.inkwellErrors(), 1);
        }
    }
});

test("drain includes sync requests but excludes restore control", async () => {
    const f = fixture();
    const pending = deferred<any>();
    f.setFetch(() => pending.promise);
    const sequence = f.api.requestFailureSequence();
    const request = f.api.fetchSyncPost("/api/test/read");
    let drained = false;
    const drain = f.api.drainPendingRequests(sequence).then(() => { drained = true; });
    await Promise.resolve();
    assert.equal(drained, false);
    pending.resolve(response({code: 0, msg: "", data: {}}));
    await Promise.all([request, drain]);
    assert.equal(drained, true);

    const control = deferred<any>();
    f.setFetch(() => control.promise);
    const initiating = f.api.fetchPost("/api/repo/checkoutRepo", {id: "snapshot"});
    await f.api.drainPendingRequests(f.api.requestFailureSequence());
    control.resolve(response({code: 0, msg: "", data: {}}));
    await initiating;
});
