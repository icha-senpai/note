const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {recoveryStore} = require("./recovery");

test("draft claim is exclusive, active editors are hidden, failed writes retain the prior draft", t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scribli-recovery-"));
    const codec = {isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString()};
    const old = recoveryStore(dir, codec, 2147483647);
    const current = recoveryStore(dir, codec);
    t.after(() => {
        current.clear();
        old.clear();
        fs.rmdirSync(dir);
    });
    old.write("notes.md", "draft");
    codec.isEncryptionAvailable = () => false;
    assert.throws(() => old.write("notes.md", "other"), /mdDraftError/);
    const [entry] = current.list();
    assert.deepEqual(current.read(entry), {file: "notes.md", text: "draft"});
    current.take(entry);
    assert.deepEqual(old.list(), []);
    assert.throws(() => old.take(entry), /ENOENT/);
});
