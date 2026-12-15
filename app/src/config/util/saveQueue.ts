import {mergeRecordByDottedPath} from "./dotPath";

export type SettingSaveState = "saving" | "saved" | "failed" | "idle";

export const createSettingSaveQueue = <T>(options: {
    read: () => T;
    save: (data: T) => Promise<T>;
    apply: (data: T) => void;
    status: (state: SettingSaveState) => void;
}) => {
    let running = false;
    let base: T;
    const pending: Array<{path: string, value: unknown, applied?: (data: T) => void, rejected?: (error: unknown) => void}> = [];
    const flush = async () => {
        if (running || pending.length === 0) {
            return;
        }
        running = true;
        options.status("saving");
        try {
            while (pending.length > 0) {
                const batch = pending.splice(0);
                let payload = base;
                batch.forEach(edit => {
                    payload = mergeRecordByDottedPath(payload as Record<string, unknown>, edit.path, edit.value) as T;
                });
                try {
                    base = await options.save(payload);
                } catch (error) {
                    // Dialog edits are retried by the dialog, not by a later unrelated settings save.
                    const waiting = [...batch, ...pending.splice(0)];
                    waiting.forEach(edit => {
                        if (edit.rejected) edit.rejected(error);
                        else pending.push(edit);
                    });
                    options.status(pending.length ? "failed" : "idle");
                    return;
                }
                options.apply(base);
                batch.forEach(edit => edit.applied?.(base));
            }
            options.status("saved");
        } finally {
            running = false;
        }
    };
    const patchMany = (edits: Array<{path: string, value: unknown}>, applied?: (data: T) => void) => {
        if (edits.length === 0) { return; }
        if (!running && pending.length === 0) {
            base = options.read();
        }
        pending.push(...edits.map((edit, index) => ({...edit, applied: index === edits.length - 1 ? applied : undefined})));
        void flush();
    };
    return {
        patch(path: string, value: unknown, applied?: (data: T) => void) { patchMany([{path, value}], applied); },
        patchConfirmed(path: string, value: unknown) {
            return new Promise<void>((resolve, rejected) => {
                if (!running && !pending.length) base = options.read();
                pending.push({path, value, applied: () => resolve(), rejected});
                void flush();
            });
        },
        patchMany,
        retry() { void flush(); },
        apply(data: T) { base = data; options.apply(data); },
    };
};
