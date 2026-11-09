import * as assert from "node:assert/strict";
import {test} from "node:test";
import {initializeWorkspaceEpoch, onWorkspaceEpochMismatch, waitForWorkspaceEpoch, workspaceEpoch, workspaceEpochHeaders, workspaceRequest} from "./workspaceEpoch";

test("epoch is immutable, scoped to local paths, preserves headers and signals only epoch conflicts", async () => {
    const originalWindow = globalThis.window;
    const originalFetch = globalThis.fetch;
    (globalThis as any).window = {location: {origin: "http://localhost", href: "http://localhost/index.html"}};
    try {
        initializeWorkspaceEpoch("one");
        initializeWorkspaceEpoch("two");
        assert.equal(await waitForWorkspaceEpoch(), "one");
        assert.equal(workspaceEpoch(), "one");
        const local = workspaceEpochHeaders("/api/transactions", {"X-Test": "test"});
        assert.equal(local.get("X-Scribli-Workspace-Epoch"), "one");
        assert.equal(local.get("X-Test"), "test");
        assert.equal(workspaceEpochHeaders("/upload").get("X-Scribli-Workspace-Epoch"), "one");
        assert.equal(workspaceEpochHeaders("https://remote.example/api/save").has("X-Scribli-Workspace-Epoch"), false);
        let mismatches = 0;
        onWorkspaceEpochMismatch(() => mismatches++);
        globalThis.fetch = async () => new Response(JSON.stringify({code: -1, data: {workspaceEpochMismatch: true}}), {status: 409});
        await workspaceRequest("https://remote.example/api/save", {method: "POST"});
        await workspaceRequest("/unrelated", {method: "POST"});
        assert.equal(mismatches, 0);
        await workspaceRequest("/api/transactions", {method: "POST", body: "{}"});
        assert.equal(mismatches, 1);
        await workspaceRequest("/upload", {method: "POST"});
        assert.equal(mismatches, 2);
        const explicit = workspaceEpochHeaders("https://remote.example/api/save", {"X-Scribli-Workspace-Epoch": "caller", "X-Custom": "kept"});
        assert.equal(explicit.get("X-Scribli-Workspace-Epoch"), "caller");
        assert.equal(explicit.get("X-Custom"), "kept");
        globalThis.fetch = async () => new Response(JSON.stringify({code: -1}), {status: 409});
        await workspaceRequest("/api/transactions", {method: "POST"});
        assert.equal(mismatches, 2);
        globalThis.fetch = async () => new Response("not json", {status: 409});
        const invalid = await workspaceRequest("/api/transactions", {method: "POST"});
        assert.equal(await invalid.text(), "not json");
        assert.equal(mismatches, 2);
    } finally {
        globalThis.window = originalWindow;
        globalThis.fetch = originalFetch;
    }
});
