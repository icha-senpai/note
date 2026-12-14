const {createMarkdownEditor} = require("../../src/markdown/editor");
const {MARKDOWN_RENDER_BYTES, markdownByteLength} = require("../../src/markdown/limits");

const $ = selector => document.querySelector(selector);
const host = $("#editor");
const bridge = window.markdown;
const autosave = $("#autosave");
const images = new Set();
let editor, doc, lang, busy, timer, draft, blocked, outline, pending, generation = 0;

function status(message = "") {
    const dirty = draft !== doc.text;
    document.title = `${dirty ? "* " : ""}${doc.name} - Scribli`;
    $("footer > span").textContent = `${dirty ? lang.mdUnsaved + " - " : ""}${doc.file || doc.name}`;
    $("footer output").textContent = message || (blocked ? lang.mdAutoFailed : markdownByteLength(draft) > MARKDOWN_RENDER_BYTES ? lang.mdLargePreview : "");
    $("footer small").textContent = `${draft.match(/\S+/g)?.length || 0} ${lang.mdWords}`;
    $("[data-action=recover]").hidden = !doc.recoveries;
}

function accept(snapshot) {
    if (snapshot.composing) return false;
    if (draft !== snapshot.content) {
        draft = snapshot.content;
        bridge.draft(draft);
        status();
    }
    return true;
}

function schedule() {
    clearTimeout(timer);
    if (!busy && !blocked && !pending && autosave.checked && doc.file && draft !== doc.text) {
        timer = setTimeout(() => command("autosave"), 500);
    }
}

function view(mode) {
    host.dataset.view = mode;
    document.querySelectorAll("nav button").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.mode === mode)));
    $("[data-action=outline]").disabled = !["ir", "wysiwyg"].includes(mode);
}

function switchMode(mode) {
    if (!accept(editor.flush())) return;
    const large = markdownByteLength(draft) > MARKDOWN_RENDER_BYTES;
    if (large && mode !== "sv") return status(lang.mdLargePreview);
    editor.setMode(["split", "preview"].includes(mode) ? "sv" : mode);
    editor.setPreview(mode !== "sv" && !large);
    view(mode);
    if (mode !== "preview") editor.focus();
}

function releaseResources() {
    generation++;
    images.forEach(url => URL.revokeObjectURL(url));
    images.clear();
}

async function resolveImage(reference) {
    const current = generation;
    const image = await bridge.image(reference);
    if (!image || current !== generation) return;
    const url = URL.createObjectURL(new Blob([image.bytes], {type: image.mime}));
    images.add(url);
    return url;
}

async function command(action, href) {
    if (busy || !editor) return;
    if (!accept(editor.flush())) return status(lang.mdPending);
    clearTimeout(timer);
    if (action === "find" || action === "replace") {
        if (host.dataset.view === "preview") switchMode("split");
        editor.openFind();
        if (action === "replace") host.querySelector(".vditor-find button[aria-expanded=false]")?.click();
        return schedule();
    }
    if (action === "outline") {
        editor.setOutline(!outline);
        return schedule();
    }
    if (action === "autosave" && (!autosave.checked || blocked || draft === doc.text || !doc.file)) return;
    busy = true;
    const saving = ["save", "saveAs", "autosave"].includes(action);
    if (action !== "autosave") host.inert = true;
    try {
        const result = await bridge.command(action, href);
        if (result?.error) {
            if (saving) blocked = true;
            status(lang[result.error] || lang.mdFileError);
            return;
        }
        if (action === "insert") {
            if (result) editor.insertImage(result);
            return;
        }
        if (!result) return;
        const prior = doc;
        doc = result;
        blocked = false;
        if (!saving) {
            releaseResources();
            draft = doc.draft;
            editor.setValue(draft);
            switchMode(host.dataset.view || "wysiwyg");
        } else if (prior.file !== doc.file) {
            releaseResources();
            editor.refreshResources();
        }
        status();
    } finally {
        busy = host.inert = false;
        schedule();
    }
}

async function start() {
    doc = await bridge.command("init");
    lang = doc.lang;
    draft = doc.draft;
    autosave.checked = doc.autosave;
    autosave.onchange = () => {
        bridge.command("preference", autosave.checked);
        schedule();
    };
    for (const item of document.querySelectorAll("[data-label]")) item.textContent = lang[item.dataset.label];
    status(lang.mdLoading);
    const dark = matchMedia("(prefers-color-scheme: dark)");
    editor = await createMarkdownEditor({
        element: host, initialValue: draft, mode: "wysiwyg", theme: dark.matches ? "dark" : "light",
        cdn: new URL("./vditor", location.href).href, lang: "en_US", resolveResource: resolveImage,
        onEdit: accept,
        onEditPending(value) {pending = value; schedule();},
        onModeChange(mode) {view(mode === "sv" ? "split" : mode);},
        onContentTooLarge() {status(lang.mdInvalid);},
        onOutlineChange(state) {
            outline = state.enabled;
            $("[data-action=outline]").setAttribute("aria-pressed", String(outline));
        },
        onDocumentLink(href) {if (/\.(md|markdown|mdown)([?#].*)?$/i.test(href)) command("link", href);},
    });
    dark.onchange = () => editor.setTheme(dark.matches ? "dark" : "light");
    $("header").inert = false;
    $("header").onclick = event => {
        const button = event.target.closest("button");
        if (!button || busy) return;
        if (button.dataset.mode) switchMode(button.dataset.mode);
        else command(button.dataset.action);
    };
    document.addEventListener("keydown", event => {
        if (!(event.ctrlKey || event.metaKey) || event.isComposing) return;
        const action = {n: "new", o: "open", s: event.shiftKey ? "saveAs" : "save", f: "find", h: "replace"}[event.key.toLowerCase()];
        if (!action) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        command(action);
    }, true);
    bridge.onClose(() => command("close"));
    bridge.onWarning(key => status(lang[key]));
    view(markdownByteLength(draft) > MARKDOWN_RENDER_BYTES ? "sv" : "wysiwyg");
    status();
    editor.focus();
    await bridge.command("ready");
}

start().catch(error => {
    console.error(error);
    $("footer output").textContent = lang?.mdInitializationError || error.message;
});
