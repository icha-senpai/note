let epoch = "";
let resolveEpoch: (epoch: string) => void;
const initialized = new Promise<string>(resolve => { resolveEpoch = resolve; });
let mismatchHandler: () => void;

export const initializeWorkspaceEpoch = (value: unknown) => {
    if (!epoch && typeof value === "string" && value) {
        epoch = value;
        resolveEpoch(epoch);
    }
};

export const workspaceEpoch = () => epoch;
export const waitForWorkspaceEpoch = () => initialized;
export const onWorkspaceEpochMismatch = (handler: () => void) => { mismatchHandler = handler; };
export const notifyWorkspaceEpochMismatch = () => { mismatchHandler?.(); };

export const isWorkspaceEpochTarget = (url: string): boolean => {
    const target = new URL(url, window.location.href);
    return target.origin === window.location.origin &&
        (target.pathname.startsWith("/api/") || target.pathname === "/upload");
};

export const workspaceEpochHeaders = (url: string, headers?: HeadersInit): Headers => {
    const result = new Headers(headers);
    if (epoch && isWorkspaceEpochTarget(url)) {
        result.set("X-Scribli-Workspace-Epoch", epoch);
    }
    return result;
};

export const workspaceRequest = async (url: string, init: RequestInit): Promise<Response> => {
    const response = await fetch(url, {...init, headers: workspaceEpochHeaders(url, init.headers)});
    if (response.status === 409 && isWorkspaceEpochTarget(url)) {
        try {
            const data = await response.clone().json();
            if (data?.data?.workspaceEpochMismatch === true) {
                notifyWorkspaceEpochMismatch();
            }
        } catch {
            return response;
        }
    }
    return response;
};
