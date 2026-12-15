"use strict";

const {randomInt} = require("node:crypto");
const net = require("node:net");

// Some Windows ephemeral ranges include ports Chromium refuses to navigate to.
module.exports = async function availablePort(exclude) {
    for (let attempt = 0; attempt < 25; attempt++) {
        const port = randomInt(12000, 48000);
        if (port === exclude) continue;
        try {
            await new Promise((resolve, reject) => {
                const server = net.createServer();
                server.once("error", reject);
                server.listen(port, "127.0.0.1", () => server.close(resolve));
            });
            return port;
        } catch (error) {
            if (error.code !== "EADDRINUSE" && error.code !== "EACCES") throw error;
        }
    }
    throw new Error("Could not find an available local port for Scribli");
};
