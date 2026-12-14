const {spawn} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const {createInterface} = require("node:readline");

// Use Codex's MCP client directly. No model turn, personal profile or persisted grant.
module.exports = async (dir, port, token) => {
    const home = fs.mkdtempSync(path.join(dir, "codex-"));
    const env = {CODEX_HOME: home, SCRIBLI_FIXTURE_TOKEN: token};
    for (const key of ["SystemRoot", "PATH", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "ComSpec"]) {
        if (process.env[key]) env[key] = process.env[key];
    }
    fs.writeFileSync(path.join(home, "config.toml"), [
        'model_provider = "fixture"',
        'model = "local-fixture"',
        "[model_providers.fixture]",
        'name = "Local only"',
        'base_url = "http://127.0.0.1:1/v1"',
        "[analytics]",
        "enabled = false",
        "[mcp_servers.scribli]",
        `url = "http://127.0.0.1:${Number(port)}/mcp/openai"`,
        'bearer_token_env_var = "SCRIBLI_FIXTURE_TOKEN"',
    ].join("\n"));
    const child = spawn(process.env.SCRIBLI_TEST_CODEX, ["app-server"], {
        cwd: home, env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
    });
    let seq = 0;
    const pending = new Map();
    const close = () => {
        child.stdin.end();
        child.kill();
        for (const fail of pending.values()) fail(null);
    };
    child.once("error", close);
    child.once("exit", () => {
        for (const fail of pending.values()) fail(null);
    });
    createInterface({input: child.stdout}).on("line", line => {
        const message = JSON.parse(line);
        if (!message.method) pending.get(message.id)?.(message);
    });
    const send = message => child.stdin.write(JSON.stringify({...message, jsonrpc: "2.0"}) + "\n");
    const request = (method, params) => new Promise((resolve, reject) => {
        const id = ++seq;
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`Codex timeout: ${method}`));
        }, 15000);
        pending.set(id, message => {
            clearTimeout(timer);
            pending.delete(id);
            if (!message || message.error) reject(new Error(`Codex ${method} failed (${message?.error?.code || "exit"})`));
            else resolve(message.result);
        });
        send({method, params, id});
    });
    try {
        await request("initialize", {clientInfo: {name: "scribli_test", version: "1"}, capabilities: {experimentalApi: true}});
        send({method: "initialized"});
        const {thread} = await request("thread/start", {cwd: home, ephemeral: true});
        const threadId = thread.id;
        const status = await request("mcpServerStatus/list", {threadId, serverName: "scribli"});
        const server = status.data.find(item => item.name === "scribli");
        if (!server || server.toolsError) throw new Error("Codex discovery failed");
        return {
            names: Object.keys(server.tools).sort(),
            call: async (tool, args) => {
                const reply = await request("mcpServer/tool/call", {threadId, server: "scribli", tool, arguments: args});
                if (reply.isError) throw new Error(`Codex ${tool} returned a tool error`);
                return reply.structuredContent;
            },
            close,
        };
    } catch (error) {
        close();
        throw error;
    }
};
