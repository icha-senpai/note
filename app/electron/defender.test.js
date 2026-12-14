"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {test} = require("node:test");
const {affected, monitorDefender} = require("./defender");

const roots = ["C:\\Notes", "C:\\Apps\\Scribli"];
const executables = ["C:\\Apps\\Scribli\\resources\\inkwell\\Inkwell.exe"];
const removal = {record: 14, time: "123", event: 1117, Path: "file:_c:\\NOTES\\data\\report.sy", "Action ID": "3"};

test("Defender notifications require a matching file and completed action", () => {
    for (const action of ["Quarantine", "Block", "Remove"]) {
        assert.ok(affected({...removal, "Action Name": action}, roots, executables));
    }
    for (const change of [{event: 1116}, {event: 1124}, {"Action ID": "9"}, {"Action Name": "Allow"},
        {"Error Code": "0x80070005"}, {Path: "C:\\Notes-old\\report.sy"}, {Path: "C:\\Notes\\..\\Other\\report.sy"},
        {Path: "D:\\Notes\\report.sy"}, {Path: ""}]) {
        assert.equal(affected({...removal, ...change}, roots, executables), false);
    }
});

test("controlled folder blocks require the actual executable or a workspace target", () => {
    const block = {event: 1123, Path: "C:\\Other\\export.pdf", "Process Name": executables[0]};
    assert.ok(affected(block, roots, executables));
    assert.equal(affected({...block, "Process Name": "D:\\Inkwell.exe"}, roots, executables), false);
    assert.equal(affected({...block, event: 1124}, roots, executables), false);
});

test("inaccessible logs stay quiet and repeated records only notify once across launches", async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scribli-notices-"));
    const state = path.join(dir, "notices.json");
    t.after(() => {
        fs.unlinkSync(state);
        fs.rmdirSync(dir);
    });
    let count = 0;
    let events;
    const start = () => monitorDefender(state, () => roots, executables, () => count++, async () => {
        if (!events) throw new Error("unavailable");
        return events;
    });
    const poll = start();
    await poll();
    assert.equal(count, 0);
    events = [removal];
    await poll();
    await poll();
    await start()();
    assert.deepEqual(JSON.parse(fs.readFileSync(state, "utf8")), ["14:123"]);
    assert.equal(count, 1);
    events.push({...removal, record: 15});
    await poll();
    assert.equal(count, 2);
});
