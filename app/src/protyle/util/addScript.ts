export const addScriptSync = async (path: string, id: string) => {
    if (document.getElementById(id)) {
        return false;
    }
    const xhrObj = new XMLHttpRequest();
    xhrObj.open("GET", path, false);
    xhrObj.setRequestHeader("Accept",
        "text/javascript, application/javascript, application/ecmascript, application/x-ecmascript, */*; q=0.01");
    xhrObj.send("");
    const scriptElement = document.createElement("script");
    scriptElement.type = "text/javascript";
    scriptElement.text = xhrObj.responseText;
    scriptElement.id = id;
    document.head.appendChild(scriptElement);
    if (typeof Lute === "undefined") {
        window.location.reload();
    }
};

export const addScript = (path: string, id: string, failureMessage?: string) => {
    return new Promise((resolve, reject) => {
        if (document.getElementById(id)) {
            resolve(false);
            return false;
        }
        const scriptElement = document.createElement("script");
        scriptElement.src = path;
        scriptElement.async = true;
        if (failureMessage) {
            scriptElement.onerror = () => {
                scriptElement.remove();
                reject(new Error(failureMessage));
            };
        }
        scriptElement.onload = () => {
            if (document.getElementById(id)) {
                scriptElement.remove();
                resolve(false);
                return false;
            }
            scriptElement.id = id;
            resolve(true);
        };
        document.head.appendChild(scriptElement);
    });
};
