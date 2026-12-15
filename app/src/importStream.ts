// Index byte ranges without retaining the source. CSV quotes and record
// delimiters are ASCII bytes, including when UTF-8 sequences span chunks.
export interface TablePart {start: number; end: number; first: number; last: number}

// Fixed blocks keep the identity stable across different stream chunk sizes.
export const streamIdentity = async (file: Blob, separator: number, active: () => boolean) => {
    let chain = new Uint8Array([1, separator]);
    const block = 1024 * 1024;
    for (let start = 0; start < file.size; start += block) {
        if (!active()) throw new Error("Cancelled");
        const bytes = await new Blob([chain, file.slice(start, start + block)]).arrayBuffer();
        chain = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    }
    return Array.from(chain, n => n.toString(16).padStart(2, "0")).join("");
};
export const indexTable = async (file: Blob, separator: number, active: () => boolean, error: string) => {
    const reader = file.stream().getReader();
    const parts: TablePart[] = [];
    let offset = 0;
    let header = 0;
    let start = 0;
    let first = 1;
    let row = 0;
    let fields = 1;
    let quoted = false;
    let previous = 0;
    let length = 0;
    const record = () => {
        if (!length || (length === 1 && previous === 13)) {
            length = 0;
            return;
        }
        length = 0;
        if (!header) {
            header = start = offset;
            return;
        }
        if (offset - start + header > 7340032 || (row - first + 2) * fields > 10000) {
            if (row < first) throw new Error(error);
            const end = lastEnd;
            parts.push({start, end, first, last: row});
            if (parts.length >= 10000) throw new Error(error);
            start = end;
            first = row + 1;
        }
        if (offset - start + header > 7340032) throw new Error(error);
        row++;
        lastEnd = offset;
    };
    let lastEnd = 0;
    try {
        while (active()) {
            const {done, value} = await reader.read();
            if (done) break;
            for (const byte of value) {
                offset++;
                if (byte === 34) quoted = !quoted;
                if (!quoted && byte === separator && !header) fields++;
                if (!quoted && byte === 10) record();
                else length++;
                previous = byte;
            }
        }
        if (!active()) throw new Error("Cancelled");
        if (length) record();
        if (quoted || !row || fields > 256) throw new Error(error);
        parts.push({start, end: lastEnd, first, last: row});
        return {header, parts};
    } finally {
        await reader.cancel();
    }
};
