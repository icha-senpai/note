import * as assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {ModuleKind, ScriptTarget, transpileModule} from "typescript";
import {queueTransaction, waitForPendingTransactions} from "../util/transactionQueue";

test("an invalid title vetoes preparation until corrected without poisoning persistence", async () => {
    const exports: any = {};
    let valid = false;
    let saved = "";
    const js = transpileModule(readFileSync("src/protyle/header/Title.ts", "utf8"), {
        compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2020},
    }).outputText;
    runInNewContext(js, {
        exports,
        require: (name: string) => {
            if (name === "../../editor/rename") {
                return {validateName: () => valid, replaceFileName: (s: string) => s};
            }
            if (name === "../util/selection") {
                return {getSelectionOffset: () => ({start: 0, end: 0}), focusByOffset: (): void => undefined};
            }
            if (name === "../../dialog/tooltip") {
                return {hideTooltip: (): void => undefined};
            }
            if (name === "../util/transactionQueue") {
                return {queueTransaction};
            }
            if (name === "../../util/fetch") {
                return {fetchPostStrict: async (_url: string, data: {title: string}) => { saved = data.title; }};
            }
            if (name === "../../constants") {
                return {Constants: {SIZE_TITLE: 500, TIMEOUT_INPUT: 256}};
            }
            return {};
        },
        window: {setTimeout: () => 1},
        clearTimeout: (): void => undefined,
        Promise,
    });
    const title = Object.create(exports.Title.prototype);
    title.editElement = {textContent: "bad"};
    title.setTitle = (): void => undefined;
    const editor = {} as IProtyle;
    assert.equal(title.rename(editor), false);
    await assert.rejects(title.flushPendingRename(), /invalid title/);
    valid = true;
    title.editElement.textContent = "corrected";
    title.rename(editor);
    const saving = title.flushPendingRename();
    assert.equal(title.flushPendingRename(), saving, "locking must await an already submitted rename");
    await saving;
    await waitForPendingTransactions(editor, true);
    assert.equal(saved, "corrected");
});

test("locking waits for the title and cannot lock another document or a failed rename", async () => {
    const exports: any = {};
    const locked: string[] = [];
    const surface = new EventTarget();
    let canceledResizes = 0;
    surface.addEventListener("cancel-media-resize", () => canceledResizes++);
    let errors = 0;
    const js = transpileModule(readFileSync("src/protyle/breadcrumb/action.ts", "utf8"), {
        compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2020},
    }).outputText;
    runInNewContext(js, {
        exports,
        Event,
        window: {scribli: {config: {editor: {readOnly: false}}, languages: {}}},
        require: () => ({
            Constants: {CUSTOM_SY_READONLY: "readonly"},
            fetchPostStrict: (_url: string, data: {id: string}) => locked.push(data.id),
            showMessage: () => errors++,
        }),
    });
    const target = {querySelector: () => ({getAttribute: () => "#iconUnlock"})};
    let finish: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const editor = {
        block: {rootID: "first"},
        wysiwyg: {element: surface},
        element: {isConnected: true, getAttribute: () => ""},
        title: {prepareLock: () => pending},
    };
    const request = exports.updateReadonly(target, editor);
    await exports.updateReadonly(target, editor);
    assert.equal(canceledResizes, 1, "cancel a pending resize immediately, without repeating it while the title is saving");
    assert.deepEqual(locked, []);
    editor.block.rootID = "second";
    finish();
    await request;
    assert.deepEqual(locked, []);
    editor.title.prepareLock = () => Promise.reject(new Error("failed"));
    await exports.updateReadonly(target, editor, true);
    assert.equal(errors, 1);
    assert.deepEqual(locked, []);
    editor.title.prepareLock = () => Promise.resolve();
    await exports.updateReadonly(target, editor);
    assert.deepEqual(locked, ["second"]);
});
