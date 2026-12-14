const fs = require("node:fs");
const path = require("node:path");
const {randomUUID} = require("node:crypto");

function atomicWrite(file, bytes) {
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
        fs.writeFileSync(temp, bytes, {flag: "wx", mode: 0o600, flush: true});
        fs.renameSync(temp, file);
    } finally {
        if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
}

function active(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code !== "ESRCH";
    }
}

// Each independent editor owns one encrypted draft. Never consume another live window's file.
function recoveryStore(directory, storage, pid = process.pid) {
    fs.mkdirSync(directory, {recursive: true});
    const current = path.join(directory, `${pid}-${randomUUID()}.draft`);
    const preference = path.join(directory, "autosave");
    const list = () => fs.readdirSync(directory).flatMap(name => {
        const match = /^(\d+)-[a-f0-9-]{36}\.draft$/.exec(name);
        if (!match || active(Number(match[1]))) return [];
        const file = path.join(directory, name);
        try {
            return [{file, updated: fs.statSync(file).mtimeMs}];
        } catch {
            return [];
        }
    }).sort((a, b) => b.updated - a.updated);
    const write = (file, text) => {
        if (!storage.isEncryptionAvailable()) throw new Error("mdDraftError");
        atomicWrite(current, storage.encryptString(JSON.stringify({file, text})));
    };
    return {
        get autosave() {
            return !fs.existsSync(preference) || fs.readFileSync(preference, "utf8") !== "off";
        },
        set autosave(value) { atomicWrite(preference, value ? "on" : "off"); },
        list, write,
        clear() {
            if (fs.existsSync(current)) fs.unlinkSync(current);
        },
        read(entry) {
            const data = JSON.parse(storage.decryptString(fs.readFileSync(entry.file)));
            if (typeof data.text !== "string") throw new Error("mdDraftError");
            return data;
        },
        take(entry) {
            // Claim by rename, not read/delete: two simultaneous launches cannot both claim it.
            fs.renameSync(entry.file, current);
        },
    };
}

module.exports = {recoveryStore};
