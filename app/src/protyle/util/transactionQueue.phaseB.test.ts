import * as assert from "node:assert/strict";
import {test} from "node:test";
import {getPendingTransactionEditors, queueTransaction, waitForPendingTransactions} from "./transactionQueue";

test("body and title tasks drain in order and include detached editors", async () => {
    const editor = {} as IProtyle;
    let finishBody: () => void;
    let bodyStarted: () => void;
    const started = new Promise<void>(resolve => { bodyStarted = resolve; });
    const body = new Promise<void>(resolve => { finishBody = resolve; });
    const order: string[] = [];
    const first = queueTransaction(editor, async () => {
        order.push("body");
        bodyStarted();
        await body;
    });
    const second = queueTransaction(editor, async () => { order.push("title"); });
    assert.deepEqual(getPendingTransactionEditors(), [editor]);
    await started;
    assert.deepEqual(order, ["body"]);
    finishBody();
    await Promise.all([first, second, waitForPendingTransactions(editor, true)]);
    assert.deepEqual(order, ["body", "title"]);
    assert.deepEqual(getPendingTransactionEditors(), []);
});

test("strict drain latches an earlier failure even after a later success", async () => {
    const editor = {} as IProtyle;
    const failure = new Error("save failed");
    void queueTransaction(editor, async () => { throw failure; });
    await queueTransaction(editor, async () => undefined);
    await waitForPendingTransactions(editor);
    await assert.rejects(waitForPendingTransactions(editor, true), /save failed/);
});
