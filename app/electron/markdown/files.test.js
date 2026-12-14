const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {read, write, relativeLink, image, insertImage} = require("./files");

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scribli-md-"));
    const file = path.join(dir, "sample.md");
    t.after(() => {
        fs.unlinkSync(file);
        fs.rmdirSync(dir);
    });
    return file;
}

test("Markdown saves retain BOM and CRLF and do not replace external edits", t => {
    const file = fixture(t);
    fs.writeFileSync(file, "\uFEFF# One\r\n\r\nTwo");
    const doc = read(file);
    assert.equal(doc.text, "# One\n\nTwo");
    const saved = write(doc, file, "# One\n\nThree");
    assert.equal(fs.readFileSync(file, "utf8"), "\uFEFF# One\r\n\r\nThree");
    fs.writeFileSync(file, "external");
    assert.throws(() => write(saved, file, "local"), /mdChanged/);
    assert.equal(fs.readFileSync(file, "utf8"), "external");
});

test("Markdown refuses lossy text conversion and resolves only relative document links", t => {
    const file = fixture(t);
    fs.writeFileSync(file, Buffer.from([0xff, 0xfe, 0x61, 0]));
    assert.throws(() => read(file), /mdInvalid/);
    assert.equal(relativeLink(file, "folder/a%20b.md#intro"), path.join(path.dirname(file), "folder", "a b.md"));
    for (const link of ["https://example.org/a.md", "file:///a.md", "//host/a.md", "run.exe"]) {
        assert.throws(() => relativeLink(file, link), /mdInvalid/);
    }
});

test("image previews resolve encoded paths below the document folder only", t => {
    const file = fixture(t);
    fs.writeFileSync(file, "");
    const folder = path.join(path.dirname(file), "photos");
    const pic = path.join(folder, "a b.png");
    fs.mkdirSync(folder);
    const nested = path.join(folder, "nested");
    fs.mkdirSync(nested);
    fs.writeFileSync(pic, "sample");
    try {
        assert.equal(image(file, "photos/a%20b.png").bytes.toString(), "sample");
        const source = path.join(nested, "x.md");
        assert.throws(() => image(source, "../a%20b.png"), /mdImageError/);
        assert.equal(insertImage(source, pic, () => false), undefined);
        const link = insertImage(source, pic, () => true);
        assert.equal(image(source, link).bytes.toString(), "sample");
        fs.unlinkSync(path.join(nested, decodeURIComponent(link)));
        assert.throws(() => image(file, "https://example.org/img.png"));
        assert.throws(() => image(file, "sample.md"));
    } finally {
        fs.unlinkSync(pic);
        fs.rmdirSync(nested);
        fs.rmdirSync(folder);
    }
});
