import {Dialog} from "../../dialog";
import {fetchSyncPost} from "../../util/fetch";
import {isBrowser} from "../../util/functions";

interface Placement {
    pinnedVersion?: {id: string; created: string};
    versions?: Array<{id: string; created: string}>;
    versionPages?: number;
    selectedMarkdown?: string;
    id: string;
    source: string;
    mode: "live" | "pinned";
    markdown: string;
    liveMarkdown: string;
    hash: string;
    liveHash: string;
    missing: boolean;
    html: string;
}

interface Response {
    nextPage?: number;
    embed: Placement;
    plan: string;
    revision: string;
    objects: Array<{title: string; id: string}>;
}

const request = async (protyle: IProtyle, action: string, args: object): Promise<Response> => {
    const result = await fetchSyncPost(isBrowser() ? "/api/knowledge/call" : "/api/knowledge/desktop", {
        notebook: protyle.notebookId, action, ...args,
    });
    if (result.code !== 0 || !result.data) throw new Error(result.msg || window.scribli.languages.refExpired);
    return result.data;
};

export const editReusableEmbed = (protyle: IProtyle, placement?: Placement) => {
    const l = window.scribli.languages;
    const doc = protyle.block.rootID;
    const box = protyle.notebookId;
    let version = 0;
    let closed = false;
    const close = (event: CustomEvent<string>) => { if (event.detail === box) dialog.destroy(); };
    const dialog = new Dialog({
        title: l.reusableEmbed,
        width: "min(720px, 92vw)",
        content: `<div class="b3-dialog__content reusable-editor">
            <div data-picker>
                <input class="b3-text-field fn__block" aria-label="${l.embedFind}" placeholder="${l.embedFind}">
                <select class="b3-select fn__block" aria-label="${l.embedSource}"></select>
                <button type="button" class="b3-button b3-button--text" data-more>${l.next}</button>
            </div>
            <select class="b3-select" aria-label="${l.embedMode}">
                <option value="live">${l.embedLive}</option>
                <option value="pinned">${l.embedPinned}</option>
            </select>
            <div data-history>
                <select class="b3-select" aria-label="${l.embedVersions}"></select>
                <button type="button" class="b3-button b3-button--text" data-prev>${l.previous}</button>
                <button type="button" class="b3-button b3-button--text" data-next>${l.next}</button>
            </div>
            <p role="status" aria-live="polite"></p>
            <div data-old><strong>${l.embedStored}</strong> <time></time><pre></pre></div>
            <strong data-label>${l.embedLatest}</strong><pre data-latest></pre>
        </div>
        <div class="b3-dialog__action"><button class="b3-button b3-button--cancel">${l.cancel}</button>
        <button class="b3-button" disabled>${placement ? l.embedApply : l.embedInsert}</button></div>`,
        destroyCallback: () => {
            closed = true;
            window.removeEventListener("scribli:closeNotebook", close);
        },
    });
    window.addEventListener("scribli:closeNotebook", close);
    const root = dialog.element;
    const search = root.querySelector("input");
    const [source, mode, versions] = Array.from(root.querySelectorAll("select"));
    const [more, prev, next, cancel, save] = Array.from(root.querySelectorAll("button"));
    const history = root.querySelector<HTMLElement>("[data-history]");
    let page = 1;
    const status = root.querySelector("[role=status]");
    const latest = root.querySelector("[data-latest]");
    const old = root.querySelector<HTMLElement>("[data-old]");
    root.querySelector<HTMLElement>("[data-picker]").hidden = !!placement;
    old.hidden = placement?.mode !== "pinned";
    if (placement?.pinnedVersion) {
        const time = old.querySelector("time");
        const date = new Date(Number(placement.pinnedVersion.created) * 1000);
        time.dateTime = date.toISOString();
        time.textContent = date.toLocaleString();
        time.title = placement.pinnedVersion.id;
    }
    mode.value = placement?.mode || "live";
    const args = () => ({document: doc, object: placement?.id, target: placement?.source || source.value, embedMode: mode.value,
        embedVersions: mode.value === "pinned", embedVersion: mode.value === "pinned" ? versions.value : "", page});
    const preview = async (find = false, sourcePage = 1) => {
        const current = ++version;
        history.hidden = mode.value !== "pinned";
        save.disabled = true;
        latest.textContent = "";
        status.textContent = l.loading;
        try {
            if (find) {
                const term = search.value.trim().replace(/^scribli:\/\/blocks\//, "").split(/[?#]/)[0];
                const results = await request(protyle, "embed_sources", {search: term, page: sourcePage});
                if (closed || current !== version) return;
                if (sourcePage === 1) source.replaceChildren();
                source.append(...results.objects.map(o => new Option(`${o.title.slice(0, 90)} / ${o.id}`, o.id)));
                more.classList.toggle("fn__none", !results.nextPage);
                more.onclick = () => preview(true, results.nextPage);
                if (results.objects.some(o => o.id === term)) source.value = term;
                if (!source.value) throw new Error(l.refExpired);
            }
            const input = args();
            const data = await request(protyle, "preview_embed", input);
            if (closed || current !== version) return;
            old.querySelector("pre").textContent = data.embed.markdown;
            if (input.embedVersions) {
                versions.replaceChildren(new Option(l.embedLatest, ""), ...(data.embed.versions || []).map(v =>
                    new Option(new Date(Number(v.created) * 1000).toLocaleString(), v.id)));
                versions.value = input.embedVersion;
                prev.disabled = page === 1;
                next.disabled = page >= (data.embed.versionPages || 0);
            }
            root.querySelector("[data-label]").textContent = input.embedVersion ? versions.selectedOptions[0].text : l.embedLatest;
            latest.textContent = data.embed.selectedMarkdown || data.embed.liveMarkdown;
            status.textContent = mode.value === "live" ? l.embedLiveTip : l.embedPinTip;
            save.disabled = false;
            save.onclick = async () => {
                if (closed || current !== version) return;
                save.disabled = source.disabled = mode.disabled = search.disabled = versions.disabled = true;
                history.inert = true;
                try {
                    await request(protyle, "apply_embed", {...input, revision: data.revision, plan: data.plan});
                    if (!closed) dialog.destroy();
                } catch (error) {
                    status.textContent = error.message;
                    source.disabled = mode.disabled = search.disabled = versions.disabled = false;
                    history.inert = false;
                }
            };
        } catch (error) {
            if (current === version && !closed) status.textContent = error.message;
        }
    };
    cancel.onclick = () => dialog.destroy();
    let timer: number;
    search.oninput = () => {
        version++;
        source.replaceChildren();
        more.classList.add("fn__none");
        page = 1;
        versions.value = "";
        save.disabled = true;
        clearTimeout(timer);
        timer = window.setTimeout(() => { if (!closed) void preview(true); }, 240);
    };
    const selectPage = (target: number) => {
        page = target;
        versions.value = "";
        void preview();
    };
    prev.onclick = () => selectPage(page - 1);
    next.onclick = () => selectPage(page + 1);
    source.onchange = mode.onchange = () => selectPage(1);
    versions.onchange = () => preview();
    void preview(!placement);
};

export const renderReusableEmbed = (protyle: IProtyle, item: HTMLElement, done?: () => void) => {
    const l = window.scribli.languages;
    const object = item.dataset.nodeId;
    const doc = protyle.block.rootID;
    const content = document.createElement("div");
    content.contentEditable = "false";
    content.className = "protyle-wysiwyg__embed reusable-placement";
    item.firstElementChild.after(content);
    item.querySelector(".protyle-icons")?.classList.add("fn__none");
    let seq = 0;
    const load = async () => {
        const current = ++seq;
        const button = (text: string, action: () => void) => {
            const b = document.createElement("button");
            b.className = "b3-button b3-button--text";
            b.textContent = text;
            b.onclick = event => {
                event.stopPropagation();
                action();
            };
            return b;
        };
        try {
            const data = await request(protyle, "embed", {document: doc, object});
            if (seq !== current || content.parentElement !== item || doc !== protyle.block.rootID) return;
            const e = data.embed;
            const body = document.createElement("div");
            body.innerHTML = e.html;
            const bar = document.createElement("div");
            bar.className = "fn__flex fn__flex-wrap";
            bar.append(e.mode === "live" ? l.embedLive : l.embedPinned);
            if (e.pinnedVersion) {
                bar.append(` / ${new Date(Number(e.pinnedVersion.created) * 1000).toLocaleString()}`);
            }
            if (e.missing) bar.append(` / ${l.refExpired}`);
            else {
                if (e.hash !== e.liveHash) bar.append(` / ${l.embedChanged}`);
                bar.append(button(l.embedOpen, () => window.openFileByURL(`scribli://blocks/${e.source}?focus=1`)));
                if (!protyle.disabled) bar.append(button(l.embedReview, () => editReusableEmbed(protyle, e)));
            }
            bar.append(button(l.refresh, load));
            content.replaceChildren(bar, body);
        } catch (error) {
            if (seq === current) content.replaceChildren(error.message, button(l.refresh, load));
        } finally {
            item.style.height = "";
            done?.();
        }
    };
    let timer: number;
    content.addEventListener("scribli:embedChange", () => {
        clearTimeout(timer);
        timer = window.setTimeout(() => { if (content.isConnected) void load(); }, 400);
    });
    void load();
};
