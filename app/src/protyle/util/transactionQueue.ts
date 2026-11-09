const transactionQueues = new WeakMap<IProtyle, {tail: Promise<void>, failure?: unknown, pending: number}>();
const pendingEditors = new Set<IProtyle>();
let queueFailure: unknown;

export const queueTransaction = (protyle: IProtyle, task: () => Promise<void>) => {
    const state = transactionQueues.get(protyle) || {tail: Promise.resolve(), pending: 0};
    const currentTransaction = state.tail.catch(() => undefined).then(task);
    state.tail = currentTransaction;
    state.pending++;
    transactionQueues.set(protyle, state);
    pendingEditors.add(protyle);
    void currentTransaction.then(() => {
        if (--state.pending === 0) {
            pendingEditors.delete(protyle);
        }
    }, error => {
        state.failure = error;
        queueFailure = error;
        if (--state.pending === 0) {
            pendingEditors.delete(protyle);
        }
    });
    return currentTransaction;
};

export const getPendingTransactionEditors = () => Array.from(pendingEditors);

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
