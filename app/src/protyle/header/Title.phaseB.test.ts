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
    await title.flushPendingRename();
    await waitForPendingTransactions(editor, true);
    assert.equal(saved, "corrected");
});
