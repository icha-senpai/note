const path = require("node:path");
const {EsbuildPlugin} = require("esbuild-loader");
const {MarkdownAssetsPlugin} = require("./scripts/markdown-assets");

module.exports = (_, argv) => ({
    name: "markdown",
    target: "web",
    entry: "./electron/markdown/editor.js",
    watch: argv.mode === "development",
    devtool: false,
    output: {path: path.resolve(__dirname, "stage/build/markdown"), filename: "editor.js", publicPath: "./"},
    resolve: {extensions: [".ts", ".js"]},
    module: {rules: [{test: /\.ts$/, loader: "esbuild-loader", options: {target: "es2021"}}]},
    optimization: {minimizer: [new EsbuildPlugin({target: "es2021"})]},
    plugins: [new MarkdownAssetsPlugin()],
});
