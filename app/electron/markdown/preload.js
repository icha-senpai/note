const {contextBridge, ipcRenderer} = require("electron");

contextBridge.exposeInMainWorld("markdown", {
    command: (action, href) => ipcRenderer.invoke("markdown:command", action, href),
    draft: text => ipcRenderer.send("markdown:draft", text),
    image: reference => ipcRenderer.invoke("markdown:image", reference),
    onClose: callback => ipcRenderer.on("markdown:close", () => callback()),
    onWarning: callback => ipcRenderer.on("markdown:warning", (_, key) => callback(key)),
});
