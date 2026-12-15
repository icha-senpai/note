import {strict as assert} from "node:assert";
import {test} from "node:test";
import {indexTable, streamIdentity} from "./importStream";

test("resume identity binds later bytes and the selected delimiter", async () => {
    const prefix = "a".repeat(1024 * 1024);
    const digest = (tail: string, separator = 44) => streamIdentity(new Blob([prefix, tail]), separator, () => true);
    assert.notEqual(await digest("b"), await digest("c"));
    assert.notEqual(await digest("b"), await digest("b", 9));
});

test("streaming boundaries preserve quoted newlines, UTF-8 and the last unterminated line", async () => {
    const header = "title,note\r\n";
    const rows = Array.from({length: 10001}, (_, i) => `${i},\"caf\u00e9 \"\"note\"\"\nline\"`);
    const body = rows.join("\r\n");
    const file = new Blob([header, body]);
    const result = await indexTable(file, 44, () => true, "invalid");
    assert.deepEqual(result.parts.map(p => p.last), [5000, 10000, 10001]);
    assert.equal((await Promise.all(result.parts.map(p => file.slice(p.start, p.end).text()))).join(""), body);
    await assert.rejects(indexTable(new Blob(["x,y\n1,\"bad"]), 44, () => true, "invalid"), /invalid/);
});
