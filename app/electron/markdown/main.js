const {app, BrowserWindow, dialog, ipcMain, safeStorage} = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const files = require("./files");
const {recoveryStore} = require("./recovery");

module.exports = (initial) => {
    const root = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, "../..");
    const lang = require(path.join(root, "appearance/langs/en.json"));
    const filters = [{name: "Markdown", extensions: files.extensions}];
    const title = `Scribli - ${lang.markdownEditor}`;
    const config = path.join(process.env.SCRIBLI_CONFIG_DIR || path.join(app.getPath("home"), ".config", "scribli"), "markdown");
    fs.mkdirSync(config, {recursive: true});
    app.setPath("userData", config);
    app.whenReady().then(() => {
        const recovery = recoveryStore(path.join(config, "drafts"), safeStorage);
        const win = new BrowserWindow({
            title, width: 1120, height: 780, minWidth: 540, minHeight: 400,
            icon: path.join(root, "stage/icon-large.png"),
            webPreferences: {preload: path.join(__dirname, "preload.js"), sandbox: true, contextIsolation: true, nodeIntegration: false},
        });
        win.removeMenu();
        win.webContents.setWindowOpenHandler(() => ({action: "deny"}));
        win.webContents.on("will-navigate", event => event.preventDefault());
        let doc = {text: ""};
        let draft = "";
        let ready = false;
        let closing = false;
        let autosave = recovery.autosave;
        const report = error => dialog.showErrorBox(title, lang[error.message] || `${lang.mdFileError}\n${error.message}`);
        const snapshot = () => ({text: doc.text, draft, name: doc.file ? path.basename(doc.file) : doc.name || lang.mdUntitled,
            file: doc.file, recoveries: recovery.list().length});
        const recover = () => {
            for (const entry of recovery.list()) {
                const item = recovery.read(entry);
                const answer = dialog.showMessageBoxSync(win, {type: "question", message: lang.mdRecoverPrompt,
                    detail: `${item.file || lang.mdUntitled}\n${new Date(entry.updated).toLocaleString()}`,
                    buttons: [lang.mdRecovery, lang.mdLater, lang.mdDiscard], cancelId: 1, defaultId: 0});
                if (answer === 1) continue;
                if (answer === 2) {
                    fs.unlinkSync(entry.file);
                    continue;
                }
                if (!canLeave()) return false;
                recovery.take(entry);
                // Recovery never binds the autosaver to a possibly changed original.
                doc = {text: null, name: `${lang.mdRecovered} - ${item.file ? path.basename(item.file) : lang.mdUntitled}`};
                draft = item.text;
                return true;
            }
            return false;
        };
        const save = as => {
            const file = as || !doc.file ? dialog.showSaveDialogSync(win, {filters, defaultPath: doc.file || lang.mdUntitled}) : doc.file;
            if (!file) return false;
            doc = files.write(doc, file, draft);
            recovery.clear();
            return true;
        };
        const canLeave = () => {
            if (draft === doc.text) return true;
            const answer = dialog.showMessageBoxSync(win, {type: "question", message: lang.mdSavePrompt,
                detail: snapshot().name, buttons: [lang.save, lang.mdDiscard, lang.cancel], cancelId: 2, defaultId: 0});
            return answer === 1 || (answer === 0 && save(false));
        };
        win.on("close", event => {
            if (!closing && ready && !win.webContents.isCrashed()) {
                event.preventDefault();
                win.webContents.send("markdown:close");
            }
        });
        win.webContents.on("render-process-gone", () => {
            ready = false;
            win.destroy();
        });
        if (initial) {
            try {
                doc = files.read(initial);
                draft = doc.text;
            } catch (error) {
                report(error);
            }
        }
        ipcMain.on("markdown:draft", (event, text) => {
            if (event.senderFrame !== win.webContents.mainFrame || typeof text !== "string" || draft === text) return;
            draft = text;
            try {
                if (draft === doc.text) recovery.clear();
                else recovery.write(doc.file, draft);
            } catch {
                event.sender.send("markdown:warning", "mdDraftError");
            }
        });
        ipcMain.handle("markdown:image", (event, reference) => {
            if (event.senderFrame !== win.webContents.mainFrame) return;
            try {
                return files.image(doc.file, reference);
            } catch {
                return null;
            }
        });
        ipcMain.handle("markdown:command", (event, action, href) => {
            if (event.senderFrame !== win.webContents.mainFrame) return;
            try {
                if (action === "init") {
                    if (!initial && !ready) {
                        try { recover(); } catch (error) { report(error); }
                    }
                    return {...snapshot(), lang, autosave};
                }
                if (action === "ready") { ready = true; return; }
                if (action === "preference") {
                    autosave = href === true;
                    recovery.autosave = autosave;
                    return;
                }
                if (action === "close") {
                    if (canLeave()) {
                        recovery.clear();
                        closing = true;
                        setImmediate(() => win.close());
                    }
                    return;
                }
                if (action === "recover") return recover() ? snapshot() : null;
                if (action === "autosave") {
                    if (!doc.file || !autosave || draft === doc.text) return;
                    return save(false) ? snapshot() : null;
                }
                if (action === "insert") {
                    if (!doc.file) throw new Error("mdImageFirst");
                    const name = dialog.showOpenDialogSync(win, {defaultPath: path.dirname(doc.file), properties: ["openFile"],
                        filters: [{name: lang.insertImage, extensions: Object.keys(files.formats).map(ext => ext.slice(1))}]})?.[0];
                    if (!name) return;
                    return files.insertImage(doc.file, name, () => dialog.showMessageBoxSync(win, {
                        message: lang.mdCopyImage, detail: name, buttons: [lang.copy, lang.cancel], cancelId: 1,
                    }) === 0);
                }
                if (action === "save" || action === "saveAs") return save(action === "saveAs") ? snapshot() : null;
                if (!["new", "open", "link"].includes(action)) return;
                let file;
                if (action === "open") file = dialog.showOpenDialogSync(win, {filters, properties: ["openFile"]})?.[0];
                if (action === "link") file = files.relativeLink(doc.file, href);
                if (action !== "new" && !file) return null;
                if (!canLeave()) return null;
                doc = file ? files.read(file) : {text: ""};
                draft = doc.text;
                recovery.clear();
                return snapshot();
            } catch (error) {
                if (action === "autosave") return {error: error.message === "mdChanged" ? "mdChanged" : "mdAutoFailed"};
                report(error);
                return null;
            }
        });
        win.loadFile(path.join(root, "stage/build/markdown/index.html")).catch(error => {
            report(error);
            win.destroy();
        });
    });
};
