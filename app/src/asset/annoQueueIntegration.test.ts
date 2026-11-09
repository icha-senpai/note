import * as assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {ModuleKind, ScriptTarget, transpileModule} from "typescript";
import {AnnotationSaveQueue, parseAnnotationConfig, serializeAnnotationConfig} from "./annotationSave";

test("viewer queues load independent baselines and reset on file reuse", async () => {
    const loads = new Map<string, (result: any) => void>();
    const saves: any[] = [];
    let failures = 0;
    let startDisposedSave: () => void;
    let finishDisposedSave: (result: {code: number, msg: string}) => void;
    const disposedSaveStarted = new Promise<void>(resolve => { startDisposedSave = resolve; });
    const fetchSyncPost = (url: string, data: any) => {
        if (url.endsWith("/getFileAnnotation")) {
            return new Promise(resolve => loads.set(data.path, resolve));
        }
        saves.push(data);
        if (data.path === "assets/disposed.pdf.sya") {
            startDisposedSave();
            return new Promise(resolve => { finishDisposedSave = resolve; });
        }
        if (data.path === "assets/save-fail.pdf.sya") {
            return Promise.resolve({code: -1, msg: "conflict"});
        }
        return Promise.resolve({code: 0, msg: ""});
    };
    const source = readFileSync("src/asset/anno.ts", "utf8") +
        "\nexport const __test = {getConfig, saveConfig, annotationStates, activeAnnotationQueues};";
    const js = transpileModule(source, {compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2020}}).outputText;
    const exports: any = {};
    runInNewContext(js, {
        exports,
        require: (name: string) => {
            if (name === "../util/fetch") {
                return {fetchSyncPost};
            }
            if (name === "../dialog/message") {
                return {showMessage: () => failures++};
            }
            if (name === "./annotationSave") {
                return {AnnotationSaveQueue, parseAnnotationConfig, serializeAnnotationConfig};
            }
            return {};
        },
        window: {scribli: {languages: {settingsSaveFailed: "save failed"}}},
        location: {origin: "http://localhost"},
        Promise,
    });
    const makeViewer = (file: string) => ({
        appConfig: {file: "http://localhost/" + file, mainContainer: {querySelectorAll: (): never[] => []}},
    });
    const a = makeViewer("assets/a.pdf?box=box-a");
    const b = makeViewer("assets/b.pdf");
    assert.equal(exports.__test.getConfig(a), undefined);
    assert.equal(exports.__test.getConfig(b), undefined);
    exports.__test.saveConfig(a, {new: {}});
    assert.equal(saves.length, 0);
    loads.get("assets/a.pdf.sya?box=box-a")({code: 0, data: {data: "{\"a\":{\"value\":1,\"large\":9007199254740993}}"}});
    loads.get("assets/b.pdf.sya")({code: 0, data: {data: "{\"b\":{\"value\":2}}"}});
    await Promise.resolve();
    const aConfig = exports.__test.getConfig(a);
    const bConfig = exports.__test.getConfig(b);
    aConfig.a.value = 3;
    bConfig.b.value = 4;
    exports.__test.saveConfig(a, aConfig);
    exports.__test.saveConfig(b, bConfig);
    await exports.flushAnnotationSaves();
    assert.equal(saves[0].path, "assets/a.pdf.sya?box=box-a");
    assert.equal(saves[0].baseData, "{\"a\":{\"value\":1,\"large\":9007199254740993}}");
    assert.equal(saves[0].data, "{\"a\":{\"value\":3,\"large\":9007199254740993}}");
    assert.equal(saves[1].baseData, "{\"b\":{\"value\":2}}");
    a.appConfig.file = "http://localhost/assets/c.pdf";
    assert.equal(exports.__test.getConfig(a), undefined);
    loads.get("assets/c.pdf.sya")({code: 1});
    await Promise.resolve();
    const cConfig = exports.__test.getConfig(a);
    cConfig.c = {value: 5};
    exports.__test.saveConfig(a, cConfig);
    await exports.flushAnnotationSaves();
    assert.equal(saves[2].baseData, "{}");
    assert.equal(saves[2].path, "assets/c.pdf.sya");
    assert.equal(failures, 1);
    const failed = makeViewer("assets/failed.pdf");
    assert.equal(exports.__test.getConfig(failed), undefined);
    loads.get("assets/failed.pdf.sya")({code: -1, msg: "read failed"});
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(exports.__test.getConfig(failed), undefined);
    exports.__test.saveConfig(failed, {new: {}});
    assert.equal(saves.length, 3);
    assert.equal(failures, 3);
    const reused = makeViewer("assets/old.pdf");
    assert.equal(exports.__test.getConfig(reused), undefined);
    reused.appConfig.file = "http://localhost/assets/new.pdf";
    assert.equal(exports.__test.getConfig(reused), undefined);
    loads.get("assets/old.pdf.sya")({code: 0, data: {data: "{\"old\":{}}"}});
    await Promise.resolve();
    assert.equal(exports.__test.getConfig(reused), undefined);
    loads.get("assets/new.pdf.sya")({code: 0, data: {data: "{\"new\":{}}"}});
    await Promise.resolve();
    const newConfig = exports.__test.getConfig(reused);
    newConfig.new.value = 1;
    exports.__test.saveConfig(reused, newConfig);
    await exports.flushAnnotationSaves();
    assert.equal(saves[3].path, "assets/new.pdf.sya");
    assert.equal(saves[3].baseData, "{\"new\":{}}");
    const disposed = makeViewer("assets/disposed.pdf");
    assert.equal(exports.__test.getConfig(disposed), undefined);
    loads.get("assets/disposed.pdf.sya")({code: 1});
    await Promise.resolve();
    const disposedConfig = exports.__test.getConfig(disposed);
    disposedConfig.a = {};
    const disposedQueue = exports.__test.annotationStates.get(disposed).queue;
    exports.__test.saveConfig(disposed, disposedConfig);
    await disposedSaveStarted;
    exports.disposeAnnotationSaves(disposed);
    let flushed = false;
    const flushing = exports.flushAnnotationSaves().then(() => { flushed = true; });
    await Promise.resolve();
    assert.equal(flushed, false);
    finishDisposedSave({code: 0, msg: ""});
    await flushing;
    await Promise.resolve();
    assert.equal(exports.__test.activeAnnotationQueues.has(disposedQueue), false);
    const saveFailed = makeViewer("assets/save-fail.pdf");
    assert.equal(exports.__test.getConfig(saveFailed), undefined);
    loads.get("assets/save-fail.pdf.sya")({code: 0, data: {data: "{\"a\":{\"color\":\"old\"}}"}});
    await Promise.resolve();
    const failedConfig = exports.__test.getConfig(saveFailed);
    failedConfig.a.color = "red";
    exports.__test.saveConfig(saveFailed, failedConfig);
    await assert.rejects(exports.flushAnnotationSaves(), /conflict/);
    assert.equal(failures, 4);
    failedConfig.a.color = "blue";
    exports.__test.saveConfig(saveFailed, failedConfig);
    await assert.rejects(exports.flushAnnotationSaves(), /conflict/);
    assert.equal(saves.length, 6);
    assert.equal(exports.__test.getConfig(saveFailed).a.color, "blue");
    assert.equal(failures, 4);
    exports.disposeAnnotationSaves(a);
    exports.disposeAnnotationSaves(b);
    exports.disposeAnnotationSaves(failed);
    exports.disposeAnnotationSaves(reused);
    exports.disposeAnnotationSaves(saveFailed);
    const drafts = exports.getAnnotationDrafts();
    assert.ok(drafts.some((draft: {path: string, data: string}) =>
        draft.path === "assets/save-fail.pdf.sya" && draft.data.includes("\"blue\"")));
});
