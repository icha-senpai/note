import * as assert from "node:assert/strict";
import {test} from "node:test";
import {getPendingTransactionEditors, hasPausedWrites, queueTransaction, retryPausedWrites, waitForEditorSave, waitForPendingTransactions} from "./transactionQueue";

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

test("repeatedly rejected insertion holds dependent writes until a successful retry", async () => {
    const editor = {} as IProtyle;
    const calls: string[] = [];
    const insert = queueTransaction(editor, async () => {
        calls.push("insert");
        if (calls.length < 3) throw new Error("rejected");
    }, [{action: "insert", id: "new"}]);
    const edit = queueTransaction(editor, async () => { calls.push("edit"); }, [{action: "update", id: "new"}]);
    await Promise.allSettled([insert, edit]);
    assert.deepEqual(calls, ["insert"]);
    await retryPausedWrites(editor);
    assert.deepEqual(calls, ["insert", "insert"]);
    assert.equal(hasPausedWrites(editor), true);
    await assert.rejects(waitForEditorSave(editor));
    await retryPausedWrites(editor);
    await waitForEditorSave(editor);
    assert.deepEqual(calls, ["insert", "insert", "insert", "edit"]);
});

test("closing requires the failed paragraph itself to be saved, not a title or sibling", async () => {
    const editor = {} as IProtyle;
    const update: IOperation = {action: "update", id: "first"};
    const success = async (): Promise<void> => undefined;
    await assert.rejects(queueTransaction(editor, async () => { throw new Error("rejected"); }, [update]));
    await queueTransaction(editor, success, [{action: "update", id: "second"}]);
    await queueTransaction(editor, success);
    await assert.rejects(waitForEditorSave(editor), /rejected/);
    await queueTransaction(editor, success, [update]);
    await waitForEditorSave(editor);
    await assert.rejects(waitForPendingTransactions(editor, true), /rejected/);
});
