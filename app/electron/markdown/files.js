const fs = require("node:fs");
const path = require("node:path");
const {randomUUID} = require("node:crypto");

const limit = 16 * 1024 * 1024;
const extensions = ["md", "markdown", "mdown"];

function localPath(name) {
    const file = path.resolve(name);
    if (/^[\\/]{2}/.test(file) || !extensions.includes(path.extname(file).slice(1).toLowerCase())) {
        throw new Error("mdInvalid");
    }
    return file;
}

function relativeLink(source, href) {
    if (!source) throw new Error("mdRelative");
    const name = decodeURIComponent(href.split(/[?#]/)[0]);
    if (!name || path.isAbsolute(name) || /[:\0]/.test(name)) throw new Error("mdInvalid");
    return localPath(path.resolve(path.dirname(source), name));
}

function read(name) {
    const file = localPath(name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > limit) throw new Error("mdInvalid");
    const bytes = fs.readFileSync(file);
    const raw = bytes.toString("utf8");
    if (raw.includes("\0") || !Buffer.from(raw).equals(bytes)) throw new Error("mdInvalid");
    return {file, bytes, text: raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"),
        bom: raw.startsWith("\uFEFF"), eol: raw.match(/\r\n?|\n/)?.[0] || "\n"};
}

function write(doc, name, text) {
    const file = localPath(name);
    const same = doc.file && path.relative(doc.file, file) === "";
    const bytes = Buffer.from((doc.bom ? "\uFEFF" : "") + text.replace(/\n/g, doc.eol || "\n"));
    if (bytes.length > limit || text.includes("\0")) throw new Error("mdInvalid");
    const temp = path.join(path.dirname(file), `.scribli-${randomUUID()}.tmp`);
    const fd = fs.openSync(temp, "wx", 0o600);
    try {
        try {
            fs.writeFileSync(fd, bytes);
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        if (same && (!fs.existsSync(file) || !read(file).bytes.equals(doc.bytes))) throw new Error("mdChanged");
        if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) throw new Error("mdInvalid");
        fs.renameSync(temp, file);
    } finally {
        if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
    return {...doc, file, text, bytes};
}

const formats = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
    ".avif": "image/avif", ".bmp": "image/bmp", ".ico": "image/x-icon", ".svg": "image/svg+xml"};

function readImage(file) {
    const mime = formats[path.extname(file).toLowerCase()];
    const stat = fs.statSync(file);
    if (!mime || !stat.isFile() || stat.size > limit) throw new Error("mdImageError");
    return {mime, bytes: fs.readFileSync(file)};
}

const outside = relative => relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative);

// Only the native picker supplies selected. Never expand the preview root to an arbitrary parent.
function insertImage(source, selected, confirmCopy) {
    const root = fs.realpathSync(path.dirname(source));
    const file = fs.realpathSync(selected);
    const {bytes} = readImage(file);
    let relative = path.relative(root, file);
    if (outside(relative)) {
        if (!confirmCopy()) return;
        const ext = path.extname(file);
        relative = `${path.basename(file, ext)}-${randomUUID()}${ext}`;
        fs.writeFileSync(path.join(root, relative), bytes, {flag: "wx", flush: true});
    }
    return relative.split(path.sep).map(encodeURIComponent).join("/");
}

function image(source, reference) {
    if (!source || !reference) throw new Error("mdImageFirst");
    const name = decodeURIComponent(reference.split(/[?#]/)[0]);
    if (path.isAbsolute(name) || /[:\0]/.test(name)) throw new Error("mdImageError");
    const root = fs.realpathSync(path.dirname(source));
    const file = fs.realpathSync(path.resolve(root, name));
    if (outside(path.relative(root, file))) throw new Error("mdImageError");
    return readImage(file);
}

module.exports = {extensions, read, write, relativeLink, image, insertImage, formats};
