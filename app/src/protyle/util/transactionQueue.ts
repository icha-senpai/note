const transactionQueues = new WeakMap<IProtyle, {tail: Promise<void>, failure?: unknown, pending: number}>();
const pendingEditors = new Set<IProtyle>();
const failedUpdates = new WeakMap<IProtyle, Set<string>>();
const pausedWrites = new WeakMap<IProtyle, Array<() => Promise<void>>>();
const structuralWrites = new WeakMap<IProtyle, number>();
let queueFailure: unknown;

const recoveryOwners = new WeakMap<IProtyle, IProtyle>();
const revisions = new WeakMap<IProtyle, number>();
export const storedRevision = (editor: IProtyle) => revisions.get(editor) || 0;
export const noteStoredChange = (editor: IProtyle) => {
    revisions.set(editor, storedRevision(editor) + 1);
    editor.element.dispatchEvent(new Event("scribli:stored-change"));
};
export const linkMoveRecovery = (source: IProtyle, owner: IProtyle) => recoveryOwners.set(source, owner);
export const releaseMoveRecovery = (source: IProtyle) => recoveryOwners.delete(source);
export const recoveryOwner = (editor: IProtyle) => recoveryOwners.get(editor) || editor;
export const hasPausedWrites = (editor: IProtyle) => pausedWrites.has(recoveryOwner(editor));
export const hasPendingStructure = (editor: IProtyle) => !!structuralWrites.get(editor);
export const discardPausedWrites = (editor: IProtyle) => {
    pausedWrites.delete(editor);
    failedUpdates.delete(editor);
    const state = transactionQueues.get(editor);
    if (state && !state.pending) state.tail = Promise.resolve();
};

export const retryPausedWrites = async (editor: IProtyle) => {
    const writes = pausedWrites.get(editor);
    if (!writes) return [];
    pausedWrites.delete(editor);
    return Promise.allSettled(writes.map(write => write()));
};

export const queueTransaction = (protyle: IProtyle, task: () => Promise<void>, operations: IOperation[] = []): Promise<void> => {
    const updates = operations.filter(op => op.action === "update" && op.id).map(op => op.id);
    const structural = operations.some(op => ["insert", "move", "delete", "append"].includes(op.action));
    if (structural) structuralWrites.set(protyle, (structuralWrites.get(protyle) || 0) + 1);
    const state = transactionQueues.get(protyle) || {tail: Promise.resolve(), pending: 0};
    const currentTransaction: Promise<void> = state.tail.catch(() => undefined).then(async () => {
        const paused = pausedWrites.get(protyle);
        if (paused && operations.length) {
            paused.push(() => queueTransaction(protyle, task, operations));
            throw state.failure;
        }
        try {
            await task();
        } catch (error) {
            if (structural) {
                pausedWrites.set(protyle, [() => queueTransaction(protyle, task, operations)]);
            }
            throw error;
        }
    });
    state.tail = currentTransaction;
    state.pending++;
    transactionQueues.set(protyle, state);
    pendingEditors.add(protyle);
    const finish = () => {
        if (structural) structuralWrites.set(protyle, structuralWrites.get(protyle) - 1);
        if (--state.pending === 0) pendingEditors.delete(protyle);
    };
    void currentTransaction.then(() => {
        const failed = failedUpdates.get(protyle);
        if (failed) {
            updates.forEach(id => failed.delete(id));
            operations.forEach(op => {
                if (op.action === "delete") failed.delete(op.id);
            });
        }
        finish();
    }, error => {
        if (updates.length) {
            const failed = failedUpdates.get(protyle) || new Set<string>();
            updates.forEach(id => failed.add(id));
            failedUpdates.set(protyle, failed);
        }
        state.failure = error;
        queueFailure = error;
        finish();
    });
    return currentTransaction;
};

export const getPendingTransactionEditors = () => Array.from(pendingEditors);

// Window close can be retried after a corrected edit; restore still checks every prior failure.
export const waitForEditorSave = async (protyle: IProtyle) => {
    if (recoveryOwners.has(protyle)) throw new Error("Unresolved block move");
    const state = transactionQueues.get(protyle);
    if (!state) return;
    do {
        await state.tail;
    } while (state.pending > 0);
    if (hasPausedWrites(protyle) || failedUpdates.get(protyle)?.size) throw state.failure;
};

export const failedBlockID = (protyle: IProtyle): string | undefined => failedUpdates.get(protyle)?.values().next().value;

export const assertNoTransactionFailure = () => {
    if (queueFailure) {
        throw queueFailure;
    }
};

export const waitForPendingTransactions = async (protyle: IProtyle, strict = false) => {
    const state = transactionQueues.get(protyle);
    if (state) {
        await state.tail.catch(() => undefined);
    }
    if (strict && (state?.failure || queueFailure)) {
        throw state?.failure || queueFailure;
    }
};
