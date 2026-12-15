import {Constants} from "../constants";
/// #if !BROWSER
import {ipcRenderer} from "electron";
/// #endif
import {processMessage} from "./processMessage";
import {inkwellError} from "./inkwellFault";
import {initializeWorkspaceEpoch, workspaceRequest} from "./workspaceEpoch";

const pendingRequests = new Set<Promise<unknown>>();
export class RejectedSave extends Error {}
let requestFailures = 0;

const trackRequest = <T>(promise: Promise<T>, url: string): Promise<T> => {
    if (["/api/repo/checkoutRepo", "/api/repo/rollbackRepoSnapshotFile",
        "/api/repo/getWorkspaceRestoreState"].includes(url)) {
        return promise;
    }
    pendingRequests.add(promise);
    void promise.then(() => pendingRequests.delete(promise), () => pendingRequests.delete(promise));
    return promise;
};

export const requestFailureSequence = () => requestFailures;

export const drainPendingRequests = async (sequence: number) => {
    while (pendingRequests.size > 0) {
        await Promise.allSettled(Array.from(pendingRequests));
    }
    if (requestFailures !== sequence) {
        throw new Error("request failed during restore preparation");
    }
};

const getFetchErrorResponse = (response: Response): IWebSocketData => ({
    data: null,
    msg: response.statusText,
    code: -response.status,
});

export const fetchPost = (
    url: string,
    data?: any,
    cb?: (response: IWebSocketData) => void,
    headers?: Record<string, string>,
    failCallback?: (response: IWebSocketData) => void,
    signal?: AbortSignal,
    strict = false) => {
    const init: RequestInit = {
        method: "POST",
    };
    if (data) {
        if (["/api/search/searchRefBlock",
            "/api/block/getRecentUpdatedBlocks", "/api/search/fullTextSearchBlock"].includes(url)) {
            window.scribli.reqIds[url] = Date.now();
            data.reqId = window.scribli.reqIds[url];
        }
        if (url === "/api/transactions") {
            data.reqId = Date.now();
        }
        if (data instanceof FormData) {
            init.body = data;
        } else {
            init.body = JSON.stringify(data);
        }
    }
    if (headers) {
        init.headers = headers;
    }
    if (signal) {
        init.signal = signal;
    }
    let isGetFile202 = false;
    const request = workspaceRequest(url, init).then((response) => {
        switch (response.status) {
            case 403:
            case 404:
                return getFetchErrorResponse(response);
            case 401:
                setTimeout(() => {
                    window.location.reload();
                }, 3000);
                return getFetchErrorResponse(response);
            default:
                if (response.status === 202 && url === "/api/file/getFile") {
                    isGetFile202 = true;
                }
                if (response.headers.get("content-type")?.indexOf("application/json") > -1) {
                    return response.json();
                } else {
                    return response.text();
                }
        }
    }).then((response: IWebSocketData) => {
        if (failCallback && url === "/api/file/getFile" && isGetFile202) {
            failCallback(response);
            return;
        }
        if (typeof response === "string") {
            if (strict) {
                throw new Error("invalid persistence response");
            }
            if (cb) {
                cb(response);
            }
            return;
        }
        if (["/api/search/searchRefBlock",
            "/api/block/getRecentUpdatedBlocks", "/api/search/fullTextSearchBlock"].includes(url)) {
            if (response.data.reqId && window.scribli.reqIds[url] && window.scribli.reqIds[url] > response.data.reqId) {
                return;
            }
        }
        if (typeof response === "object" && typeof response.msg === "string" && typeof response.code === "number") {
            if (url === "/api/system/getConf" && response.code === 0) {
                initializeWorkspaceEpoch(response.data?.workspaceEpoch);
            }
            if (response.code !== 0) {
                if (strict) {
                    processMessage(response);
                    throw new RejectedSave(response.msg || "persistence request failed");
                }
                requestFailures++;
            }
            if (processMessage(response) && cb) {
                cb(response);
            }
        } else {
            if (strict) {
                throw new Error("invalid persistence response");
            }
            if (cb) {
                cb(response);
            }
        }
    }).catch((e) => {
        requestFailures++;
        if (strict) {
            if (e?.name !== "AbortError") {
                console.warn("fetch post failed [" + e + "], url [" + url + "]");
                const recoverable = data?.transactions?.[0]?.doOperations?.some((op: IOperation) =>
                    ["insert", "move", "delete", "append"].includes(op.action));
                if (url === "/api/transactions" && !recoverable && (e.message === "Failed to fetch" || e.message === "Unexpected end of JSON input")) {
                    inkwellError();
                }
            }
            throw e;
        }
        if (e?.name === "AbortError") {
            return;
        }
        if (failCallback && url === "/api/file/getFile") {
            failCallback({
                data: null,
                msg: e.message,
                code: 400,
            });
            return;
        }
        console.warn("fetch post failed [" + e + "], url [" + url + "]");
        if (url === "/api/transactions" && (e.message === "Failed to fetch" || e.message === "Unexpected end of JSON input")) {
            inkwellError();
            return;
        }
        /// #if !BROWSER
        if (url === "/api/system/exit" || url === "/api/system/setWorkspaceDir" || (
            ["/api/system/setUILayout"].includes(url) && data.errorExit
        )) {
            ipcRenderer.send(Constants.SCRIBLI_QUIT, location.port);
        }
        /// #endif
    });
    return trackRequest(request, url);
};

export const fetchPostStrict = (
    url: string, data?: any, cb?: (response: IWebSocketData) => void,
    headers?: Record<string, string>, signal?: AbortSignal) =>
    fetchPost(url, data, cb, headers, undefined, signal, true);

export const fetchSyncPost = (url: string, data?: any, headers?: Record<string, string>, inlineErrors = false) => {
    const request = (async () => {
    const init: RequestInit = {
        method: "POST",
    };
    if (headers) {
        init.headers = headers;
    }
    if (data) {
        if (data instanceof FormData) {
            init.body = data;
        } else {
            init.body = JSON.stringify(data);
        }
    }
    const res = await workspaceRequest(url, init);
    const res2 = await res.json() as IWebSocketData;
    if (!inlineErrors || res2.cmd || res2.code >= 0) processMessage(res2);
    if (res2?.code !== 0) {
        requestFailures++;
    }
    return res2;
    })().catch(error => {
        requestFailures++;
        throw error;
    });
    return trackRequest(request, url);
};

export const fetchGet = <T extends IWebSocketData | IObject | string = IWebSocketData | IObject | string>(url: string, cb: (response: T) => void) => {
    fetch(url).then((response) => {
        if (response.headers.get("content-type")?.indexOf("application/json") > -1) {
            return response.json();
        } else {
            return response.text();
        }
    }).then((response) => {
        cb(response as T);
    });
};
