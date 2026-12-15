// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

const metadata = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--locked", "--offline"], {
    cwd: __dirname, encoding: "utf8", maxBuffer: 16 << 20,
}));
const notices = [fs.readFileSync(path.join(__dirname, "NOTICE.txt"), "utf8")];
for (const pkg of metadata.packages) {
    if (!pkg.source) continue;
    const root = path.dirname(pkg.manifest_path);
    const licenses = fs.readdirSync(root, {withFileTypes: true})
        .filter(file => file.isFile() && /^(licen[cs]e|copying|notice)/i.test(file.name));
    if (!licenses.length && !["onenote_parser", "onenote_parser-macros"].includes(pkg.name)) {
        throw new Error(`Missing license notice for ${pkg.name}`);
    }
    notices.push(`${pkg.name} ${pkg.version} - ${pkg.license}`);
    for (const file of licenses) notices.push(fs.readFileSync(path.join(root, file.name), "utf8"));
}
fs.writeFileSync(process.argv[2], notices.join("\n\n"));
