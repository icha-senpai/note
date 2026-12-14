"use strict";

const {execFile} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path").win32;
const {promisify} = require("node:util");

// Read structured event fields, not localized messages. Never pass workspace paths to the shell.
const query = `
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$filter = @{LogName='Microsoft-Windows-Windows Defender/Operational'; Id=1117,1121,1123,1127; StartTime=(Get-Date).AddDays(-1)}
$rows = @(Get-WinEvent -FilterHashtable $filter -MaxEvents 512 -ErrorAction SilentlyContinue | ForEach-Object {
    $row = @{event=$_.Id; record=$_.RecordId; time=$_.TimeCreated.ToUniversalTime().Ticks.ToString()}
    foreach ($field in ([xml]$_.ToXml()).Event.EventData.Data) {
        if ($field.Name -in 'Path','Process Name','Action ID','Action Name','Error Code') {
            $row[$field.Name] = $field.InnerText
        }
    }
    $row
})
ConvertTo-Json -InputObject $rows -Compress`;

async function readEvents() {
    const {stdout} = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query],
        {windowsHide: true, timeout: 10000});
    return JSON.parse(stdout.replace(/^\uFEFF/, ""));
}

function affected(event, roots, executables) {
    if (event.event === 1117) {
        if (event["Error Code"] && Number(event["Error Code"]) !== 0) return false;
        const action = event["Action Name"];
        if (action ? !/^(quarantine|remove|block)$/i.test(action) : !["2", "3", "10"].includes(event["Action ID"])) return false;
    } else if ([1121, 1123, 1127].includes(event.event)) {
        const processName = event["Process Name"];
        if (processName && executables.some(file => path.relative(file, processName) === "")) return true;
    } else {
        return false;
    }
    return (event.Path || "").split(";").some(resource => {
        const file = resource.trim().replace(/^(?:file|containerfile):_?/i, "");
        return path.isAbsolute(file) && roots.some(root => {
            const relative = path.relative(root, file);
            return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith("..\\");
        });
    });
}

function monitorDefender(stateFile, roots, executables, notify, read = readEvents) {
    let seen = new Set();
    if (fs.existsSync(stateFile)) {
        try {
            seen = new Set(JSON.parse(fs.readFileSync(stateFile, "utf8")));
        } catch {
            // Missing notification history does not imply a Defender action.
        }
    }
    const check = async () => {
        const events = await read();
        const matches = events.filter(event => affected(event, roots(), executables));
        const keys = matches.map(event => `${event.record}:${event.time}`);
        if (!keys.some(key => !seen.has(key))) return;
        notify();
        seen = new Set([...seen, ...keys].slice(-1024));
        fs.writeFileSync(stateFile, JSON.stringify([...seen]));
    };
    // An inaccessible log is not evidence of a block.
    const poll = () => check().catch(() => {});
    setInterval(poll, 5 * 60 * 1000).unref();
    return poll;
}

module.exports = {affected, monitorDefender, readEvents};
