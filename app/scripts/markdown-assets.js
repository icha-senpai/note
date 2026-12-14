const fs = require("node:fs");
const path = require("node:path");
const {createRequire} = require("node:module");

const GRAPHVIZ_WORKER = "graphviz-worker.js";
const DIAGRAM_ASSETS = [
    ["vditor/diagrams/mermaid.min.js", "js/mermaid/mermaid.min.js"],
    ["vditor/diagrams/viz.js", "js/graphviz/viz.js"],
    ["vditor/diagrams/LICENSE.viz", "js/graphviz/LICENSE.viz"],
    ["vditor/diagrams/LICENSE.graphviz", "js/graphviz/LICENSE.graphviz"],
    ["vditor/diagrams/LICENSE.expat", "js/graphviz/LICENSE.expat"],
];
const VDITOR_VERSION = "4.0.2-alpha.14";
const appRoot = path.resolve(__dirname, "..");
const VDITOR_DIRECTORIES = ["css/content-theme", "js/i18n", "js/highlight.js", "js/katex", "js/lute"];
const REQUIRED_ASSETS = ["vditor/LICENSE", "vditor/dist/index.css", "vditor/dist/js/i18n/en_US.js",
    "vditor/licenses/KaTeX-LICENSE", "vditor/licenses/KaTeX-fonts-LICENSE", "vditor/licenses/KaTeX-mhchem-NOTICE",
    "vditor/licenses/Apache-2.0-LICENSE", "vditor/licenses/diff-match-patch-LICENSE", "vditor/licenses/Lucide-LICENSE",
    "vditor/dist/js/icons/ant.js", "vditor/dist/js/highlight.js/highlight.min.js",
    GRAPHVIZ_WORKER, ...DIAGRAM_ASSETS.map(([name]) => name),
    "vditor/dist/js/katex/katex.min.js", "vditor/dist/js/katex/katex.min.css", "vditor/dist/js/katex/mhchem.min.js", "vditor/dist/js/lute/lute.min.js"];

// Vditor resolves optional renderers, fonts, icons and languages below cdn/dist.
// Keep that layout intact so an offline document never falls back to a CDN.
const markdownAssetFiles = ({
    packageRoot = path.dirname(require.resolve("vditor/package.json")),
} = {}) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));
    if (pkg.version !== VDITOR_VERSION) throw new Error(`Expected Vditor ${VDITOR_VERSION}, found ${pkg.version}`);
    const files = ["index.html", "editor.css"].map(name => ({name, source: path.join(appRoot, "electron/markdown", name)}));
    const walk = (directory, relative) => {
        for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
            const source = path.join(directory, entry.name);
            const name = `${relative}/${entry.name}`;
            if (entry.isSymbolicLink()) throw new Error(`Linked Markdown asset is not supported: ${source}`);
            if (entry.isDirectory()) walk(source, name);
            else if (entry.isFile() && !/\.(?:map|d\.ts)$/.test(entry.name)) {
                files.push({name, source});
            }
        }
    };
    for (const directory of VDITOR_DIRECTORIES) {
        walk(path.join(packageRoot, "dist", directory), "vditor/dist/" + directory);
    }
    for (const name of ["index.css", "js/icons/ant.js"]) {
        files.push({name: "vditor/dist/" + name, source: path.join(packageRoot, "dist", name)});
    }
    for (const [name, filename] of DIAGRAM_ASSETS) {
        files.push({name, source: path.join(packageRoot, "dist", filename)});
    }
    files.push({name: GRAPHVIZ_WORKER, source: path.join(appRoot, "src/markdown", GRAPHVIZ_WORKER)});
    files.push({name: "vditor/LICENSE", source: path.join(packageRoot, "LICENSE")});
    files.push({name: "vditor/licenses/Lucide-LICENSE", source: path.join(packageRoot, "dist/js/icons/LICENSE-lucide.txt")});
    const dependencyRequire = createRequire(path.join(packageRoot, "package.json"));
    const diffRoot = path.dirname(dependencyRequire.resolve("diff-match-patch/package.json"));
    files.push({name: "vditor/licenses/diff-match-patch-LICENSE", source: path.join(diffRoot, "LICENSE")});
    files.push({name: "vditor/licenses/Apache-2.0-LICENSE", source: path.join(diffRoot, "LICENSE")});
    for (const name of ["KaTeX-LICENSE", "KaTeX-fonts-LICENSE", "KaTeX-mhchem-NOTICE"]) {
        files.push({name: "vditor/licenses/" + name, source: path.join(__dirname, "markdown-licenses", name)});
    }
    for (const name of REQUIRED_ASSETS) {
        if (!files.some(file => file.name === name)) throw new Error(`Missing Markdown asset: ${name}`);
    }
    for (const file of files) {
        if (!fs.statSync(file.source).isFile()) throw new Error(`Invalid Markdown asset: ${file.source}`);
    }
    return files.sort((a, b) => a.name.localeCompare(b.name, "en"));
};

class MarkdownAssetsPlugin {
    apply(compiler) {
        compiler.hooks.thisCompilation.tap("MarkdownAssetsPlugin", compilation => {
            compilation.hooks.processAssets.tap({
                name: "MarkdownAssetsPlugin",
                stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
            }, () => {
                for (const file of markdownAssetFiles()) {
                    compilation.fileDependencies.add(file.source);
                    compilation.emitAsset(file.name, new compiler.webpack.sources.RawSource(fs.readFileSync(file.source)),
                        {minimized: true});
                }
            });
        });
    }
}

module.exports = {MarkdownAssetsPlugin};
