import {Dialog} from "../dialog";
import {confirmDialog} from "../dialog/confirmDialog";
import {Constants} from "../constants";
import {hasClosestByClassName} from "../protyle/util/hasClosest";
import {renderAssetsPreview} from "../asset/renderAssets";
import {Protyle} from "../protyle";
import {disabledProtyle, onGet} from "../protyle/util/onGet";
import * as dayjs from "dayjs";
import {fetchPost, fetchPostStrict} from "../util/fetch";
import {escapeAttr, escapeHtml} from "../util/escape";
import {isMobile} from "../util/functions";
import {showDiff} from "./diff";
import {saveExportFile, setStorageVal} from "../protyle/util/compatibility";
import {App} from "../index";
import {resizeSide} from "./resizeSide";
import {isSupportCSSHL, searchMarkRender} from "../protyle/render/searchMarkRender";
import {pathPosix} from "../util/pathName";
import {openSetting} from "../config";

let historyEditor: Protyle;
const repoRequests = new WeakMap<Element, number>();
const docRequests = new WeakMap<Element, symbol>();

const clearRepoComparison = (element: Element) => {
    const button = element.querySelector(".b3-button[data-type='compare']");
    button.setAttribute("disabled", "disabled");
    button.removeAttribute("data-ids");
};

const renderDoc = (element: HTMLElement, currentPage: number) => {
    const previousElement = element.querySelector('[data-type="docprevious"]');
    const nextElement = element.querySelector('[data-type="docnext"]');
    element.setAttribute("data-page", currentPage.toString());
    const request = Symbol();
    docRequests.set(element, request);
    const active = () => element.isConnected && docRequests.get(element) === request;
    previousElement.setAttribute("disabled", "disabled");
    nextElement.setAttribute("disabled", "disabled");
    const pageBtn = element.querySelector<HTMLButtonElement>('button[data-type="jumpHistoryPage"]');
    pageBtn.disabled = true;
    const pageElement = element.querySelector("[data-type=docCount]");
    pageElement.textContent = window.scribli.languages.loading;
    pageBtn.textContent = `${currentPage}`;

    const inputElement = element.querySelector(".b3-text-field") as HTMLInputElement;
    const opElement = element.querySelector('.b3-select[data-type="opselect"]') as HTMLSelectElement;
    const typeElement = element.querySelector('.b3-select[data-type="typeselect"]') as HTMLSelectElement;
    const notebookElement = element.querySelector('.b3-select[data-type="notebookselect"]') as HTMLSelectElement;
    const docElement = element.querySelector('.history__text[data-type="docPanel"]');
    const assetElement = element.querySelector('.history__text[data-type="assetPanel"]');
    const mdElement = element.querySelector('.history__text[data-type="mdPanel"]') as HTMLTextAreaElement;
    const listElement = element.querySelector(".b3-list");
    element.querySelector(".protyle-title__input").classList.add("fn__none");
    assetElement.classList.add("fn__none");
    mdElement.classList.add("fn__none");
    docElement.classList.add("fn__none");
    if (typeElement.value === "2" || typeElement.value === "4") {
        notebookElement.setAttribute("disabled", "disabled");
        if (window.scribli.storage[Constants.LOCAL_HISTORY].type !== 2 && window.scribli.storage[Constants.LOCAL_HISTORY].type !== 4) {
            opElement.value = "all";
        }
        if (typeElement.value === "4") {
            opElement.querySelector('option[value="update"]').classList.add("fn__none");
            opElement.querySelector('option[value="sync"]').classList.add("fn__none");
        } else {
            opElement.querySelector('option[value="update"]').classList.remove("fn__none");
            opElement.querySelector('option[value="sync"]').classList.remove("fn__none");
        }
        opElement.querySelector('option[value="clean"]').classList.remove("fn__none");
        opElement.querySelector('option[value="delete"]').classList.add("fn__none");
        opElement.querySelector('option[value="format"]').classList.add("fn__none");
        opElement.querySelector('option[value="replace"]').classList.add("fn__none");
        opElement.querySelector('option[value="outline"]').classList.add("fn__none");
    } else {
        notebookElement.removeAttribute("disabled");
        if (window.scribli.storage[Constants.LOCAL_HISTORY].type === 2 || window.scribli.storage[Constants.LOCAL_HISTORY].type === 4) {
            opElement.value = "all";
        }
        opElement.querySelector('option[value="clean"]').classList.add("fn__none");
        opElement.querySelector('option[value="update"]').classList.remove("fn__none");
        opElement.querySelector('option[value="delete"]').classList.remove("fn__none");
        opElement.querySelector('option[value="format"]').classList.remove("fn__none");
        opElement.querySelector('option[value="sync"]').classList.remove("fn__none");
        opElement.querySelector('option[value="replace"]').classList.remove("fn__none");
        opElement.querySelector('option[value="outline"]').classList.remove("fn__none");
    }
    window.scribli.storage[Constants.LOCAL_HISTORY].notebookId = notebookElement.value;
    window.scribli.storage[Constants.LOCAL_HISTORY].type = parseInt(typeElement.value);
    window.scribli.storage[Constants.LOCAL_HISTORY].operation = opElement.value;
    setStorageVal(Constants.LOCAL_HISTORY, window.scribli.storage[Constants.LOCAL_HISTORY]);
    listElement.replaceChildren();
    void fetchPostStrict("/api/history/searchHistory", {
        notebook: notebookElement.value,
        query: inputElement.value,
        page: currentPage,
        op: opElement.value,
        type: parseInt(typeElement.value)
    }, (response) => {
        if (!active()) return;
        if (currentPage > 1) previousElement.removeAttribute("disabled");
        pageBtn.disabled = response.data.pageCount < 2;
        if (currentPage < response.data.pageCount) {
            nextElement.removeAttribute("disabled");
        } else {
            nextElement.setAttribute("disabled", "disabled");
        }
        pageBtn.setAttribute("data-totalpage", (response.data.pageCount || 1).toString());
        pageElement.textContent = window.scribli.languages.pageCountAndHistoryCount.replace("${x}", response.data.pageCount).replace("${y}", response.data.totalCount ?? 0);
        if (response.data.histories.length === 0) {
            listElement.innerHTML = `<li class="b3-list--empty">${window.scribli.languages.emptyContent}</li>`;
            return;
        }
        let logsHTML = "";
        response.data.histories.forEach((item: string) => {
            logsHTML += `<li class="b3-list-item" data-type="toggle" data-created="${item}">
    <span class="b3-list-item__toggle b3-list-item__toggle--hl"><svg class="b3-list-item__arrow"><use xlink:href="#iconRight"></use></svg></span>
    <span style="padding-left: 4px" class="b3-list-item__text">${dayjs(parseInt(item) * 1000).format("YYYY-MM-DD HH:mm:ss")}</span>
</li>`;
        });
        listElement.innerHTML = logsHTML;
    }).catch(() => {
        if (!active()) return;
        pageElement.textContent = "";
        listElement.innerHTML = `<li class="b3-list--empty"><p role="alert">${window.scribli.languages.fileHistoryLoadFailed}</p><button class="b3-button">${window.scribli.languages.retry}</button></li>`;
        listElement.querySelector("button").onclick = () => renderDoc(element, currentPage);
    });
};

const renderRepoItem = (response: IWebSocketData, element: Element, type: string) => {
    if (response.data.snapshots.length === 0) {
        element.lastElementChild.innerHTML = `<li class="b3-list--empty">${window.scribli.languages.emptyContent}</li>`;
        return;
    }
    let actionHTML = "";
    if (type === "getRepoTagSnapshots") {
        actionHTML = `<button class="b3-list-item__action b3-tooltips b3-tooltips__w" data-type="rollback" aria-label="${window.scribli.languages.rollback}"><svg><use xlink:href="#iconUndo"></use></svg></button>
<button class="b3-list-item__action b3-tooltips b3-tooltips__w" data-type="removeRepoTagSnapshot" aria-label="${window.scribli.languages.remove}"><svg><use xlink:href="#iconTrashcan"></use></svg></button>`;
    } else if (type === "getRepoSnapshots") {
        actionHTML = `<button class="b3-list-item__action b3-tooltips b3-tooltips__w" data-type="genTag" aria-label="${window.scribli.languages.tagSnapshot}"><svg><use xlink:href="#iconTag"></use></svg></button>
<button class="b3-list-item__action b3-tooltips b3-tooltips__w" data-type="rollback" aria-label="${window.scribli.languages.rollback}"><svg><use xlink:href="#iconUndo"></use></svg></button>`;
    }
    let repoHTML = "";
    const isPhone = isMobile();
    const selectId: { id: string, time: string }[] = ["getRepoTagSnapshots", "getRepoSnapshots"].includes(type) ?
        JSON.parse(element.querySelector(".b3-button[data-type='compare']").getAttribute("data-ids") || "[]") : [];
    response.data.snapshots.forEach((item: {
        memo: string,
        id: string,
        hCreated: string,
        count: number,
        hSize: string,
        systemID: string,
        systemName: string,
        systemOS: string,
        tag: string,
        typesCount: { type: string, count: number }[]
    }) => {
        let statHTML = "";
        if (item.typesCount) {
            statHTML = `<div class="b3-list-item__meta${isPhone ? " fn__none" : ""}">
${window.scribli.languages.fileCount} ${escapeHtml(String(item.count))}<span class="fn__space"></span>`;
            item.typesCount.forEach(subItem => {
                statHTML += `${escapeHtml(subItem.type)} ${escapeHtml(String(subItem.count))}<span class="fn__space"></span>`;
            });
            statHTML += "</div>";
        }
        const infoHTML = `<div${isPhone ? ' style="padding-top:8px"' : ""}>
    <span data-type="hCreated">${escapeHtml(item.hCreated)}</span>
    <span class="fn__space"></span>
    ${escapeHtml(item.hSize)}
    <span class="fn__space"></span>
    ${escapeHtml(item.systemOS)}${(item.systemName && item.systemOS) ? "/" : ""}${escapeHtml(item.systemName)}
    <span class="fn__space"></span>
    <span class="b3-chip b3-chip--secondary b3-chip--small${item.tag ? "" : " fn__none"}">${escapeHtml(item.tag)}</span>
</div>
<div class="b3-list-item__meta${isPhone ? " fn__none" : ""}">
    ${escapeHtml(item.memo)}
    <span class="fn__space"></span>
    <code class="fn__code">${escapeHtml(item.id.substring(0, 7))}</code>
</div>
${statHTML}`;
        const hasSelected = selectId.find(subItem => subItem.id === item.id);
        repoHTML += `<li class="b3-list-item b3-list-item--hide-action${hasSelected ? " b3-list-item--focus" : ""}" data-type="repoitem" data-id="${escapeAttr(escapeHtml(item.id))}" data-tag="${escapeAttr(escapeHtml(item.tag))}">
<div class="fn__flex-1" role="checkbox" tabindex="0" aria-checked="${Boolean(hasSelected)}">${infoHTML}</div>
${actionHTML}
</li>`;
    });
    element.lastElementChild.innerHTML = `${repoHTML}`;
};

const renderRepoSearchResult = (response: IWebSocketData, element: Element) => {
    if (response.data.files.length === 0) {
        element.lastElementChild.innerHTML = `<li class="b3-list--empty">${window.scribli.languages.emptyContent}</li>`;
        return;
    }
    let html = "";
    response.data.files.forEach((item: {
        fileID: string,
        indexID: string,
        title: string,
        hPath: string,
        path: string,
        hSize: string,
        updated: number
    }) => {
        html += `<li class="b3-list-item b3-list-item--hide-action" data-type="searchFileItem" data-id="${escapeAttr(escapeHtml(item.fileID))}" data-snapshot="${escapeAttr(escapeHtml(item.indexID))}" data-created="${escapeAttr(escapeHtml(String(item.updated)))}">
    <div class="fn__flex-1">
        <span class="b3-list-item__text">${escapeHtml(item.title)}</span>
        <div class="b3-list-item__meta">
            ${escapeHtml(item.hPath)}
            <span class="fn__space"></span>
            ${escapeHtml(item.hSize)}
            <span class="fn__space"></span>
            ${dayjs(item.updated).format("YYYY-MM-DD HH:mm:ss")}
        </div>
    </div>
    <button class="b3-list-item__action b3-tooltips b3-tooltips__w" data-type="view" aria-label="${window.scribli.languages.cardPreview}">
        <svg><use xlink:href="#iconEye"></use></svg>
    </button>
    <button class="b3-list-item__action b3-tooltips b3-tooltips__w" data-type="saveAs" aria-label="${window.scribli.languages.saveAs}">
        <svg><use xlink:href="#iconDownload"></use></svg>
    </button>
    <button class="b3-list-item__action b3-tooltips b3-tooltips__w" data-type="rollback" aria-label="${window.scribli.languages.rollback}">
        <svg><use xlink:href="#iconUndo"></use></svg>
    </button>
</li>`;
    });
    element.lastElementChild.innerHTML = html;
};

const repoCriteria = new WeakMap<Element, string>();

const renderRepo = async (element: Element, requestedPage: number) => {
    if (!element.isConnected) {
        return;
    }
    const generation = (repoRequests.get(element) || 0) + 1;
    repoRequests.set(element, generation);
    const active = () => element.isConnected && repoRequests.get(element) === generation;
    const selectValue = (element.querySelector(".b3-select") as HTMLSelectElement).value;
    const searchInput = element.querySelector('[data-type="repoSearch"]') as HTMLInputElement;
    const startInput = element.querySelector('[data-type="repoStartDate"]') as HTMLInputElement;
    const endInput = element.querySelector('[data-type="repoEndDate"]') as HTMLInputElement;
    const startDate = startInput.value, endDate = endInput.value;
    const keyword = searchInput.value.trim();
    const tagged = selectValue === "getRepoTagSnapshots";
    const searching = !tagged && keyword !== "";
    const criteria = JSON.stringify([selectValue, keyword, startDate, endDate]);
    let currentPage = Number.isFinite(requestedPage) ? Math.max(1, Math.floor(requestedPage)) : 1;
    const criteriaChanged = repoCriteria.has(element) && repoCriteria.get(element) !== criteria;
    if (criteriaChanged) {
        clearRepoComparison(element);
        currentPage = 1;
    }
    repoCriteria.set(element, criteria);

    const previousElement = element.querySelector('[data-type="previous"]');
    const nextElement = element.querySelector('[data-type="next"]');
    const pageBtn = element.querySelector('button[data-type="jumpRepoPage"]') as HTMLButtonElement;
    const pageElement = element.querySelector('[data-type="repoCount"]');
    const listElement = element.lastElementChild;
    if (criteriaChanged) {
        pageBtn.setAttribute("data-totalpage", "0");
    }
    const previousPageCount = Number(pageBtn.getAttribute("data-totalpage")) || 0;
    searchInput.parentElement.classList.toggle("fn__none", tagged);
    [previousElement, nextElement, pageBtn].forEach(item => item.classList.toggle("fn__none", tagged));
    previousElement.setAttribute("disabled", "disabled");
    nextElement.setAttribute("disabled", "disabled");
    pageBtn.disabled = true;
    pageBtn.textContent = `${currentPage}`;
    element.setAttribute("data-init", "true");
    element.setAttribute("data-page", currentPage.toString());
    pageElement.classList.add("fn__none");

    startInput.setCustomValidity("");
    endInput.setCustomValidity("");
    const invalidInput = [startInput, endInput].find(input => input.validity.badInput || !input.checkValidity());
    const reversed = startDate !== "" && endDate !== "" && startDate > endDate;
    if (invalidInput || reversed) {
        clearRepoComparison(element);
        const invalid = invalidInput || endInput;
        invalid.setCustomValidity(window.scribli.languages._kernel[349]);
        invalid.reportValidity();
        listElement.innerHTML = `<li class="b3-list--empty">${escapeHtml(window.scribli.languages._kernel[349])}</li>`;
        return;
    }

    listElement.innerHTML = '<li style="position: relative;height: 100%;"><div class="fn__loading"><img width="64px" src="/stage/loading-pure.svg"></div></li>';
    let pageCount = 0;
    let succeeded = false;
    try {
        const endpoint = searching ? "searchRepoFile" : selectValue;
        const payload = tagged ? {startDate, endDate} :
            searching ? {keyword, page: currentPage, startDate, endDate} : {page: currentPage, startDate, endDate};
        await fetchPostStrict(`/api/repo/${endpoint}`, payload, (response) => {
            if (!active()) {
                return;
            }
            pageCount = tagged ? 0 : response.data.pageCount;
            if (!tagged && currentPage > Math.max(pageCount, 1)) {
                void renderRepo(element, Math.max(pageCount, 1));
                return;
            }
            succeeded = true;
            pageBtn.setAttribute("data-totalpage", String(pageCount));
            pageElement.textContent = tagged ?
                window.scribli.languages.snapshotCount.replace("${x}", String(response.data.totalCount)) :
                (searching ? window.scribli.languages.pageCountAndSnapshotFileCount : window.scribli.languages.pageCountAndSnapshotCount)
                    .replace("${x}", String(pageCount)).replace("${y}", String(response.data.totalCount));
            pageElement.classList.remove("fn__none");
            if (searching) {
                renderRepoSearchResult(response, element);
            } else {
                renderRepoItem(response, element, selectValue);
            }
        });
    } catch {
        if (active()) {
            listElement.innerHTML = `<li class="b3-list--empty">${escapeHtml(window.scribli.languages.snapshotHistoryLoadFailed)}</li>`;
        }
    } finally {
        if (active() && !tagged) {
            const availablePages = succeeded ? pageCount : previousPageCount;
            if (currentPage > 1) {
                previousElement.removeAttribute("disabled");
            }
            if (currentPage < availablePages) {
                nextElement.removeAttribute("disabled");
            }
            pageBtn.disabled = availablePages < 2;
        }
    }
};

const refreshRepo = (element: Element) => {
    void renderRepo(element, Number(element.getAttribute("data-page")) || 1);
};

const editSnapshot = (repoElement: Element, trigger: HTMLElement, id?: string) => {
    const lang = window.scribli.languages;
    const title = id ? lang.tagSnapshot : lang.snapshotMemo;
    const editor = new Dialog({
        title, width: "min(520px, 92vw)",
        content: `<div class="b3-dialog__content">
    ${id ? `<input class="b3-text-field fn__block" value="${dayjs().format("YYYYMMDDHHmmss")}" placeholder="${lang.tagSnapshotTip}">` :
        `<textarea class="b3-text-field fn__block" placeholder="${lang.snapshotMemoTip}"></textarea>`}
    <div role="alert" class="ft__error ft__breakword"></div>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${lang.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text">${id ? lang.tagSnapshot : lang.confirm}</button>
</div>`,
        destroyCallback: () => {
            if (trigger.isConnected) trigger.focus();
            else repoElement.querySelector<HTMLElement>('[data-type="repoRefresh"]')?.focus();
        },
    });
    editor.element.setAttribute("data-key", id ? Constants.DIALOG_SNAPSHOTTAG : Constants.DIALOG_SNAPSHOTMEMO);
    const input = editor.element.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
    input.setAttribute("aria-label", title);
    const [cancel, save] = Array.from(editor.element.querySelectorAll("button"));
    const alert = editor.element.querySelector('[role="alert"]');
    editor.bindInput(input, () => save.click());
    if (id) input.select();
    cancel.onclick = () => editor.destroy();
    save.onclick = async () => {
        const name = input.value.trim();
        if (id && !name) {
            alert.textContent = lang.snapshotTagRequired;
            input.focus();
            return;
        }
        editor.setCloseDisabled(true);
        input.disabled = cancel.disabled = save.disabled = true;
        alert.textContent = "";
        save.textContent = lang.loading;
        try {
            if (id) await fetchPostStrict("/api/repo/tagSnapshot", {id, name});
            else await fetchPostStrict("/api/repo/createSnapshot", {memo: input.value});
            editor.destroy();
            refreshRepo(repoElement);
        } catch (error) {
            editor.setCloseDisabled(false);
            input.disabled = cancel.disabled = save.disabled = false;
            alert.textContent = error instanceof TypeError ? lang.snapshotSaveFailed : error.message;
            save.textContent = lang.retry;
            input.focus();
        }
    };
};

const bindRepoFilters = (repoElement: Element) => {
    repoElement.addEventListener("keydown", (event: KeyboardEvent) => {
        const target = event.target as HTMLElement;
        if (!target.matches('[data-type="repoitem"] > [role="checkbox"]') || !["Enter", " "].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) target.click();
    });
    const repoSelectElement = repoElement.querySelector(".b3-select") as HTMLSelectElement;
    const searchFileElement = repoElement.querySelector('[data-type="repoSearch"]') as HTMLInputElement;
    const startDateElement = repoElement.querySelector('[data-type="repoStartDate"]') as HTMLInputElement;
    const endDateElement = repoElement.querySelector('[data-type="repoEndDate"]') as HTMLInputElement;
    const searchRepo = () => {
        clearRepoComparison(repoElement);
        void renderRepo(repoElement, 1);
    };
    repoSelectElement.addEventListener("change", () => {
        searchFileElement.value = "";
        searchRepo();
    });
    searchFileElement.nextElementSibling.addEventListener("click", searchRepo);
    startDateElement.addEventListener("change", searchRepo);
    endDateElement.addEventListener("change", searchRepo);
    searchFileElement.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            searchRepo();
        }
    });
    repoElement.querySelector('[data-type="repoClear"]').addEventListener("click", () => {
        searchFileElement.value = "";
        startDateElement.value = "";
        endDateElement.value = "";
        searchRepo();
    });
    repoElement.querySelector('[data-type="repoRefresh"]').addEventListener("click", () => refreshRepo(repoElement));
};

const reviewNotebookRecovery = async (historyPath: string, name: string, time: string, trigger: HTMLButtonElement) => {
    const l = window.scribli.languages;
    trigger.disabled = true;
    const list = trigger.closest("ul[data-type=notebook]");
    list.querySelector("[data-recovery-error]")?.remove();
    const failed = (error: Error) => {
        list.querySelector("[data-recovery-error]")?.remove();
        const message = document.createElement("li");
        message.className = "ft__error ft__breakword";
        message.dataset.recoveryError = "";
        message.setAttribute("role", "alert");
        message.textContent = error instanceof TypeError ? l.notebookRestoreFailed : error.message;
        trigger.closest("li").after(message);
        if (trigger.isConnected) trigger.focus();
    };
    await fetchPostStrict("/api/history/previewNotebookRestore", {historyPath}, response => {
        if (!trigger.isConnected || list.classList.contains("fn__none") || !trigger.closest(".b3-dialog--open")) return;
        const data = response.data;
        if (response.code || !data) return;
        const details = [
            `<strong>${escapeHtml(name)}</strong> / ${escapeHtml(time)}`,
            escapeHtml(data.notebook),
            l.notebookRestoreCounts.replace("${docs}", data.documents).replace("${files}", data.files).replace("${bytes}", data.bytes.toLocaleString()),
            data.verified ? l.notebookRestoreVerified : l.notebookRestoreLegacy,
            data.encrypted ? l.notebookRestoreLocked : "",
        ].filter(Boolean).join("<br>");
        if (data.occupied) {
            const occupied = new Dialog({title: l.notebookRestorePreview, width: "min(520px, 92vw)",
                content: `<div class="b3-dialog__content ft__breakword">${details}<p role="alert">${l.notebookRestoreOccupied}</p></div>
<div class="b3-dialog__action"><button class="b3-button">${l.close}</button></div>`,
                destroyCallback: () => trigger.focus()});
            const close = occupied.element.querySelector("button");
            close.onclick = () => occupied.destroy();
            close.focus();
            return;
        }
        confirmDialog(l.notebookRestorePreview, `${details}<p>${data.closed ? l.notebookRestoreClosed : l.notebookRestoreConfirm}</p>`, () => {
            trigger.disabled = true;
            void fetchPostStrict("/api/history/rollbackNotebookHistory", {historyPath, plan: data.plan})
                .finally(() => trigger.disabled = false).catch(failed);
        }, () => trigger.focus());
    }).finally(() => trigger.disabled = false).catch(failed);
};

const renderRmNotebook = (element: HTMLElement) => {
    element.setAttribute("data-init", "true");
    element.textContent = window.scribli.languages.loading;
    void fetchPostStrict("/api/history/getNotebookHistory", {}, (response) => {
        if (response.data.histories.length === 0) {
            element.innerHTML = `<li class="b3-list--empty">${window.scribli.languages.emptyContent}</li>`;
            return;
        }
        let logsHTML = "";
        response.data.histories.forEach((item: {
            items: { path: string, title: string }[],
            hCreated: string
        }, index: number) => {
            logsHTML += `<li class="b3-list-item" style="padding-left: 0" data-type="rmtoggle" tabindex="0" role="button" aria-expanded="${index === 0}">
    <span style="padding-left: 8px" class="b3-list-item__toggle"><svg class="b3-list-item__arrow${index === 0 ? " b3-list-item__arrow--open" : ""}${item.items.length > 0 ? "" : " fn__hidden"}"><use xlink:href="#iconRight"></use></svg></span>
    <span class="b3-list-item__text">${item.hCreated}</span>
</li>`;
            if (item.items.length > 0) {
                logsHTML += `<ul class="${index === 0 ? "" : "fn__none"}">`;
                item.items.forEach((docItem) => {
                    logsHTML += `<li data-type="notebook" data-path="${escapeAttr(docItem.path)}" class="b3-list-item" style="padding-left: 32px">
    <span class="b3-list-item__text">${escapeHtml(docItem.title)}</span>
    <span class="fn__space"></span>
    <button type="button" class="b3-list-item__action b3-tooltips b3-tooltips__w" data-type="rollback" aria-label="${window.scribli.languages.notebookRestorePreview}">
        <svg><use xlink:href="#iconUndo"></use></svg>
    </button>
</li>`;
                });
                logsHTML += "</ul>";
            }
        });
        element.innerHTML = logsHTML;
        element.querySelectorAll<HTMLElement>('[data-type="rmtoggle"]').forEach(toggle => {
            toggle.onkeydown = event => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) toggle.click();
            };
        });
    }).catch(error => {
        element.removeAttribute("data-init");
        element.innerHTML = `<li><p role="alert" class="ft__error"></p><button class="b3-button">${window.scribli.languages.retry}</button></li>`;
        element.querySelector("p").textContent = error instanceof TypeError ? window.scribli.languages.notebookRestoreFailed : error.message;
        element.querySelector("button").onclick = () => renderRmNotebook(element);
    });
};

export const openHistory = (app: App, tab: "doc" | "notebook" | "repo" = "doc", options?: {operation: string}) => {
    if (window.scribli.config.readonly) {
        return;
    }
    const exitDialog = window.scribli.dialogs.find((item) => {
        if (item.element.querySelector("#historyContainer")) {
            item.destroy();
            return true;
        }
    });
    if (exitDialog) {
        return;
    }

    const localHistory = window.scribli.storage[Constants.LOCAL_HISTORY];
    if (options) { Object.assign(localHistory, {operation: options.operation, type: 0, notebookId: "%"}); }
    let notebookSelectHTML = `<option value='%' ${localHistory.notebookId === "%" ? "selected" : ""}>${window.scribli.languages.allNotebooks}</option>`;
    window.scribli.notebooks.forEach((item) => {
        if (!item.closed) {
            notebookSelectHTML += ` <option value="${item.id}"${item.id === localHistory.notebookId ? " selected" : ""}>${escapeHtml(item.name)}</option>`;
        }
    });

    const contentHTML = `<div class="fn__flex-column" style="height: 100%;">
    <div class="layout-tab-bar fn__flex" role="tablist" aria-label="${window.scribli.languages.dataHistory}" ${isMobile() ? "" : 'style="border-radius: var(--b3-border-radius-b) var(--b3-border-radius-b) 0 0"'}>
        <div data-type="doc" class="item item--full item--focus"><span class="fn__flex-1"></span><span class="item__text">${window.scribli.languages.fileHistory}</span><span class="fn__flex-1"></span></div>
        <div data-type="notebook" style="min-width: 160px" class="item item--full"><span class="fn__flex-1"></span><span class="item__text">${window.scribli.languages.removedNotebook}</span><span class="fn__flex-1"></span></div>
        <div data-type="repo" class="item item--full"><span class="fn__flex-1"></span><span class="item__text">${window.scribli.languages.dataSnapshot}</span><span class="fn__flex-1"></span></div>
    </div>
    <div class="fn__flex-1 fn__flex" id="historyContainer">
        <div data-type="doc" class="history__repo fn__block" data-init="true">
            <div class="history__action">
                <div class="block__icons">
                    <button data-type="docprevious" class="block__icon block__icon--show b3-tooltips b3-tooltips__e" disabled aria-label="${window.scribli.languages.previousLabel}"><svg><use xlink:href='#iconLeft'></use></svg></button>
                    <button class="b3-button b3-button--text ft__selectnone" data-type="jumpHistoryPage" aria-label="${window.scribli.languages.historyPage}" data-totalpage="1">1</button>
                    <button data-type="docnext" class="block__icon block__icon--show b3-tooltips b3-tooltips__e" disabled aria-label="${window.scribli.languages.nextLabel}"><svg><use xlink:href='#iconRight'></use></svg></button>
                    <span class="fn__space"></span>
                    <span data-type="docCount" role="status" class="ft__on-surface fn__flex-shrink ft__selectnone"></span>
                    <span class="fn__space"></span>
                    <div class="fn__flex-1"></div>
                    <div class="b3-form__icon">
                        <svg class="b3-form__icon-icon"><use xlink:href="#iconSearch"></use></svg>
                        <input aria-label="${window.scribli.languages.search}" class="b3-text-field b3-form__icon-input ${isMobile() ? "fn__size96" : "fn__size200"}" placeholder="${window.scribli.languages.search}">
                    </div>
                    <span class="fn__space"></span>
                    <select data-type="typeselect" aria-label="${window.scribli.languages.historySearchType}" class="b3-select ${isMobile() ? "fn__size96" : "fn__size200"}">
                        <option value="0" ${localHistory.type === 0 ? "selected" : ""}>${window.scribli.languages.docName}</option>
                        <option value="1" ${localHistory.type === 1 ? "selected" : ""}>${window.scribli.languages.docNameAndContent}</option>
                        <option value="2" ${localHistory.type === 2 ? "selected" : ""}>${window.scribli.languages.assets}</option>
                        <option value="4" ${localHistory.type === 4 ? "selected" : ""}>${window.scribli.languages.database}</option>
                    </select>
                    <span class="fn__space"></span>
                    <select data-type="opselect" aria-label="${window.scribli.languages.historyOperation}" class="b3-select${isMobile() ? " fn__size96" : ""}">
                        <option value="all" ${localHistory.operation === "all" ? "selected" : ""}>${window.scribli.languages.allOp}</option>
                        <option value="clean" ${localHistory.operation === "clean" ? "selected" : ""}>${window.scribli.languages.historyClean}</option>
                        <option value="update" ${localHistory.operation === "update" ? "selected" : ""}>${window.scribli.languages.historyUpdate}</option>
                        <option value="delete" ${localHistory.operation === "delete" ? "selected" : ""}>${window.scribli.languages.historyDelete}</option>
                        <option value="format" ${localHistory.operation === "format" ? "selected" : ""}>${window.scribli.languages.historyFormat}</option>
                        <option value="sync" ${localHistory.operation === "sync" ? "selected" : ""}>${window.scribli.languages.historySync}</option>
                        <option value="replace" ${localHistory.operation === "replace" ? "selected" : ""}>${window.scribli.languages.historyReplace}</option>
                        <option value="outline" ${localHistory.operation === "outline" ? "selected" : ""}>${window.scribli.languages.historyOutline}</option>
                    </select>
                    <span class="fn__space"></span>
                    <select data-type="notebookselect" aria-label="${window.scribli.languages.historyNotebook}" class="b3-select ${isMobile() ? "fn__size96" : "fn__size200"}">
                        ${notebookSelectHTML}
                    </select>
                    <span class="fn__space"></span>
                    <button data-type="rebuildIndex" class="b3-button b3-button--outline">${window.scribli.languages.rebuildHistoryIndex}</button>
                </div>
            </div>
            <div class="fn__flex fn__flex-1 history__panel">
                <ul class="b3-list b3-list--background history__side" ${isMobile() ? "" : `style="width: ${localHistory.sideWidth}"`}>
                    <li class="b3-list--empty">${window.scribli.languages.emptyContent}</li>
                </ul>
                <div class="history__resize"></div>
                <div class="fn__flex-column fn__flex-1">
                    <div class="protyle-title__input ft__center ft__breakword fn__none"></div>
                    <div class="fn__flex-1 history__text fn__none" data-type="assetPanel"></div>
                    <textarea class="fn__flex-1 history__text fn__none" data-type="mdPanel"></textarea>
                    <div class="fn__flex-1 history__text fn__none" style="padding: 0" data-type="docPanel"></div>
                </div>
            </div>
        </div>
        <ul data-type="notebook" style="padding: 8px 0;" class="fn__none b3-list b3-list--background">
            <li class="b3-list--empty">${window.scribli.languages.emptyContent}</li>
        </ul>
        <div data-type="repo" class="fn__none history__repo">
            <div class="history__action">
                <div class="block__icons">
                    <button data-type="previous" class="block__icon block__icon--show b3-tooltips b3-tooltips__e" disabled aria-label="${window.scribli.languages.previousLabel}"><svg><use xlink:href='#iconLeft'></use></svg></button>
                    <button class="b3-button b3-button--text ft__selectnone" data-type="jumpRepoPage" aria-label="${window.scribli.languages.historyPage}" data-totalpage="1">1</button>
                    <button data-type="next" class="block__icon block__icon--show b3-tooltips b3-tooltips__e" disabled aria-label="${window.scribli.languages.nextLabel}"><svg><use xlink:href='#iconRight'></use></svg></button>
                    <span class="fn__space"></span>
                    <span data-type="repoCount" class="ft__on-surface fn__flex-shrink ft__selectnone fn__none"></span>
                    <span class="fn__space"></span>
                    <div class="fn__flex-1"></div>
                    <div class="b3-form__icon fn__none">
                       <svg class="b3-form__icon-icon"><use xlink:href="#iconSearch"></use></svg>
                       <input data-type="repoSearch" aria-label="${window.scribli.languages.searchFileName}" class="b3-text-field b3-form__icon-input fn__size200" style="padding-right: 70px;" placeholder="${window.scribli.languages.searchFileName}">
                       <button class="b3-button b3-button--text" style="position: absolute;right: 0;top: 0;">${window.scribli.languages.search}</button>
                    </div>
                    <span class="fn__space"></span>
                    <select aria-label="${window.scribli.languages.historySnapshotType}" class="b3-select ${isMobile() ? "fn__size96" : "fn__size200"}">
                        <option value="getRepoSnapshots">${window.scribli.languages.localSnapshot}</option>
                        <option value="getRepoTagSnapshots">${window.scribli.languages.localTagSnapshot}</option>
                    </select>
                    <span class="fn__space"></span>
                    <button class="b3-button b3-button--outline" disabled data-type="compare">${window.scribli.languages.compare}</button>
                    <span class="fn__space"></span>
                    <button class="b3-button b3-button--outline" data-type="genRepo">
                        <svg><use xlink:href="#iconAdd"></use></svg>${window.scribli.languages.createSnapshot}
                    </button>
                </div>
                <div class="block__icons">
                    <label>${window.scribli.languages.snapshotDateFrom} <input data-type="repoStartDate" type="date" class="b3-text-field"></label>
                    <span class="fn__space"></span>
                    <label>${window.scribli.languages.snapshotDateTo} <input data-type="repoEndDate" type="date" class="b3-text-field"></label>
                    <span class="fn__space"></span>
                    <span class="block__icon block__icon--show b3-tooltips b3-tooltips__n" aria-label="${escapeAttr(escapeHtml(window.scribli.languages.snapshotDateTimeZone))}"><svg><use xlink:href="#iconHelp"></use></svg></span>
                    <span class="fn__space"></span>
                    <button class="b3-button b3-button--outline" data-type="repoClear"><svg><use xlink:href="#iconClose"></use></svg>${window.scribli.languages.clear}</button>
                    <span class="fn__space"></span>
                    <button class="b3-button b3-button--outline" data-type="repoRefresh"><svg><use xlink:href="#iconRefresh"></use></svg>${window.scribli.languages.refresh}</button>
                </div>
            </div>
            <ul class="b3-list b3-list--background fn__flex-1" style="padding: 8px 0">
                <li class="b3-list--empty">${window.scribli.languages.emptyContent}</li>
            </ul>
        </div>
    </div>
</div>`;

    const dialog = new Dialog({
        content: contentHTML,
        width: "90vw",
        height: "80vh",
        containerClassName: "b3-dialog__container--theme",
        destroyCallback() {
            historyEditor = undefined;
        }
    });
    dialog.element.setAttribute("data-key", Constants.DIALOG_HISTORY);
    bindEvent(app, dialog.element, dialog);
    if (tab !== "doc") {
        dialog.element.querySelector(`.layout-tab-bar [data-type="${tab}"]`)?.dispatchEvent(new MouseEvent("click", {bubbles: true}));
    } else {
        dialog.element.querySelector("input").focus();
    }
    resizeSide(dialog.element.querySelector(".history__resize"), dialog.element.querySelector(".history__side"), "sideWidth");
};

const bindEvent = (app: App, element: Element, dialog?: Dialog) => {
    const tabs = Array.from(element.querySelectorAll<HTMLElement>('[role="tablist"] > .item'));
    const selectTab = (active: HTMLElement) => {
        tabs.forEach(tab => {
            tab.tabIndex = tab === active ? 0 : -1;
            tab.setAttribute("aria-selected", String(tab === active));
        });
    };
    tabs.forEach((tab, index) => {
        tab.setAttribute("role", "tab");
        const panel = element.querySelector<HTMLElement>(`#historyContainer > [data-type="${tab.dataset.type}"]`);
        panel.id = `history-panel-${tab.dataset.type}`;
        panel.setAttribute("role", "tabpanel");
        panel.setAttribute("aria-label", tab.textContent.trim());
        tab.setAttribute("aria-controls", panel.id);
        tab.onkeydown = event => {
            if (event.isComposing) return;
            const next = {ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
                Home: 0, End: tabs.length - 1, Enter: index, " ": index}[event.key];
            if (next === undefined) return;
            event.preventDefault();
            event.stopPropagation();
            tabs[next].focus();
            tabs[next].click();
        };
    });
    selectTab(tabs[0]);
    const firstPanelElement = element.querySelector("#historyContainer [data-type=doc]") as HTMLElement;
    firstPanelElement.querySelectorAll(".b3-select").forEach((itemElement) => {
        itemElement.addEventListener("change", () => {
            renderDoc(firstPanelElement, 1);
        });
    });
    firstPanelElement.querySelector(".b3-text-field").addEventListener("input", (event: KeyboardEvent) => {
        if (!event.isComposing) {
            renderDoc(firstPanelElement, 1);
        }
    });
    firstPanelElement.querySelector(".b3-text-field").addEventListener("compositionend", () => {
        renderDoc(firstPanelElement, 1);
    });
    const docElement = firstPanelElement.querySelector('.history__text[data-type="docPanel"]') as HTMLElement;
    const assetElement = firstPanelElement.querySelector('.history__text[data-type="assetPanel"]');
    const mdElement = firstPanelElement.querySelector('.history__text[data-type="mdPanel"]') as HTMLTextAreaElement;
    const titleElement = firstPanelElement.querySelector(".protyle-title__input") as HTMLElement;
    renderDoc(firstPanelElement, 1);
    historyEditor = new Protyle(app, docElement, {
        blockId: "",
        history: {
            created: ""
        },
        action: [Constants.CB_GET_HISTORY],
        render: {
            background: false,
            gutter: false,
            breadcrumb: false,
            breadcrumbDocName: false,
        },
        typewriterMode: false,
    });
    disabledProtyle(historyEditor.protyle);
    const repoElement = element.querySelector('#historyContainer [data-type="repo"]');
    const historyElement = element.querySelector('#historyContainer [data-type="doc"]');
    const repoSelectElement = repoElement.querySelector(".b3-select") as HTMLSelectElement;
    bindRepoFilters(repoElement);
    element.addEventListener("click", (event) => {
        let target = event.target as HTMLElement;
        while (target && !target.isEqualNode(element)) {
            const type = target.getAttribute("data-type");
            if (tabs.includes(target)) {
                selectTab(target);
                target.parentElement.querySelector(".item--focus").classList.remove("item--focus");
                Array.from(element.querySelector("#historyContainer").children).forEach((item: HTMLElement) => {
                    if (item.getAttribute("data-type") === type) {
                        item.classList.remove("fn__none");
                        item.classList.add("fn__block");
                        target.classList.add("item--focus");
                        if (item.getAttribute("data-init") !== "true") {
                            if (type === "notebook") {
                                renderRmNotebook(item);
                            } else if (type === "repo") {
                                const missingKey = !window.scribli.config.repo.key;
                                item.querySelector(".history__action").classList.toggle("fn__none", missingKey);
                                if (missingKey) {
                                    item.lastElementChild.innerHTML = `<li class="b3-list--empty"><p>${window.scribli.languages._kernel[26]}</p><button class="b3-button">${window.scribli.languages.historyOpenSync}</button></li>`;
                                    item.lastElementChild.querySelector("button").onclick = () => openSetting(app, "sync");
                                } else {
                                    renderRepo(item, 1);
                                }
                            }
                        }
                    } else {
                        item.classList.add("fn__none");
                        item.classList.remove("fn__block");
                    }
                });
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (target.classList.contains("b3-list-item__action") && type === "rollback" && !window.scribli.config.readonly) {
                const liElement = target.closest(".b3-list-item");
                const dataType = target.parentElement.getAttribute("data-type") || liElement.getAttribute("data-type");
                let name;
                let time;
                if (dataType === "notebook") {
                    name = target.previousElementSibling.previousElementSibling.textContent.trim();
                    time = target.parentElement.parentElement.previousElementSibling.textContent.trim();
                    event.stopPropagation();
                    event.preventDefault();
                    void reviewNotebookRecovery(liElement.getAttribute("data-path"), name, time, target as HTMLButtonElement);
                    return;
                } else if (dataType === "repoitem") {
                    name = window.scribli.languages.workspaceData;
                    time = (isMobile() ? target.parentElement.parentElement : target.parentElement).querySelector("span[data-type='hCreated']").textContent.trim();
                } else if (dataType === "searchFileItem") {
                    name = liElement.querySelector(".b3-list-item__text").textContent.trim();
                    time = dayjs(parseInt(liElement.getAttribute("data-created"))).format("YYYY-MM-DD HH:mm:ss");
                } else {
                    name = target.previousElementSibling.previousElementSibling.textContent.trim();
                    time = dayjs(parseInt(target.parentElement.getAttribute("data-created")) * 1000).format("YYYY-MM-DD HH:mm:ss");
                }
                const isDeletedDoc = target.parentElement.getAttribute("data-type") === "doc" && target.closest('[data-op="delete"]');
                const snapshotItem = dataType === "repoitem" || dataType === "searchFileItem";
                const confirmName = snapshotItem ? escapeHtml(name) : name;
                const confirmTime = snapshotItem ? escapeHtml(time) : time;
                confirmDialog(isDeletedDoc ? window.scribli.languages.restore : "⚠️ " + window.scribli.languages.rollback,
                    (isDeletedDoc ? window.scribli.languages.restoreDeletedConfirm : window.scribli.languages.rollbackConfirm).replace("${name}", confirmName).replace("${time}", confirmTime),
                    () => {
                        if (dataType === "assets") {
                            fetchPost("/api/history/rollbackAssetsHistory", {
                                historyPath: target.parentElement.getAttribute("data-path")
                            });
                        } else if (dataType === "doc") {
                            fetchPost("/api/history/rollbackDocHistory", {
                                historyPath: target.parentElement.getAttribute("data-path")
                            });
                        } else if (dataType === "av") {
                            fetchPost("/api/history/rollbackAttributeViewHistory", {
                                historyPath: target.parentElement.getAttribute("data-path")
                            });
                        } else if (dataType === "searchFileItem") {
                            fetchPost("/api/repo/rollbackRepoSnapshotFile", {
                                id: liElement.getAttribute("data-id")
                            });
                        } else {
                            fetchPost("/api/repo/checkoutRepo", {
                                id: target.parentElement.getAttribute("data-id")
                            });
                        }
                    });
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (type === "saveAs") {
                const liElement = target.closest(".b3-list-item") as HTMLElement;
                const fileId = liElement.getAttribute("data-id");
                fetchPost("/api/repo/exportRepoFile", {id: fileId}, (response) => {
                    saveExportFile(response.data.path);
                });
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (type === "view") {
                const liElement = target.closest(".b3-list-item");
                const snapshotId = liElement.getAttribute("data-snapshot") || "";
                const dialog = new Dialog({
                    title: liElement.querySelector(".b3-list-item__text").textContent.trim(),
                    content: '<div class="b3-dialog__content"><div style="border-radius: var(--b3-border-radius-b);"></div></div>',
                    width: isMobile() ? "100vw" : "80vw",
                    height: isMobile() ? "100dvh" : "70vh",
                    disableAnimation: true,
                });
                const contentElement = dialog.element.querySelector(".b3-dialog__content");
                fetchPost("/api/repo/openRepoSnapshotFile", {id: liElement.getAttribute("data-id")}, (response) => {
                    const type = pathPosix().extname(response.data.content).toLowerCase();
                    if (Constants.SCRIBLI_ASSETS_IMAGE.concat(Constants.SCRIBLI_ASSETS_AUDIO).concat(Constants.SCRIBLI_ASSETS_VIDEO).includes(type)) {
                        contentElement.firstElementChild.innerHTML = renderAssetsPreview(response.data.content);
                    } else if (response.data.displayInText) {
                        contentElement.innerHTML = '<textarea readonly class="b3-text-field fn__block" style="height: 100%"></textarea>';
                        (contentElement.firstElementChild as HTMLTextAreaElement).value = response.data.content || response.data.title;
                    } else {
                        const viewEditor = new Protyle(app, contentElement.firstElementChild as HTMLElement, {
                            blockId: "",
                            action: [Constants.CB_GET_HISTORY],
                            history: {
                                snapshot: snapshotId
                            },
                            render: {
                                background: false,
                                gutter: false,
                                breadcrumb: false,
                                breadcrumbDocName: false,
                            },
                            typewriterMode: false
                        });
                        disabledProtyle(viewEditor.protyle);
                        onGet({
                            data: response,
                            protyle: viewEditor.protyle,
                            action: [Constants.CB_GET_HISTORY, Constants.CB_GET_HTML],
                        });
                    }
                });
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (type === "more") {
                target.parentElement.parentElement.querySelectorAll(".b3-list-item__meta").forEach(item => {
                    item.classList.toggle("fn__none");
                });
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (type === "toggle") {
                const iconElement = target.firstElementChild.firstElementChild;
                if (iconElement.classList.contains("b3-list-item__arrow--open")) {
                    target.nextElementSibling.classList.add("fn__none");
                    iconElement.classList.remove("b3-list-item__arrow--open");
                } else {
                    if (target.nextElementSibling && target.nextElementSibling.tagName === "UL") {
                        target.nextElementSibling.classList.remove("fn__none");
                        iconElement.classList.add("b3-list-item__arrow--open");
                    } else {
                        const inputElement = firstPanelElement.querySelector(".b3-text-field") as HTMLInputElement;
                        const opElement = firstPanelElement.querySelector('.b3-select[data-type="opselect"]') as HTMLSelectElement;
                        const typeElement = firstPanelElement.querySelector('.b3-select[data-type="typeselect"]') as HTMLSelectElement;
                        const notebookElement = firstPanelElement.querySelector('.b3-select[data-type="notebookselect"]') as HTMLSelectElement;
                        const created = target.getAttribute("data-created");
                        fetchPost("/api/history/getHistoryItems", {
                            notebook: notebookElement.value,
                            query: inputElement.value,
                            op: opElement.value,
                            type: parseInt(typeElement.value),
                            created
                        }, (response) => {
                            iconElement.classList.add("b3-list-item__arrow--open");
                            let html = "";
                            let ariaLabel = "";
                            response.data.items.forEach((docItem: {
                                title: string,
                                path: string,
                                op: string,
                                notebook: string
                            }) => {
                                let chipClass = " b3-chip b3-chip--list ";
                                if (docItem.op === "clean") {
                                    chipClass += "b3-chip--primary ";
                                    ariaLabel = window.scribli.languages.historyClean;
                                } else if (docItem.op === "update") {
                                    chipClass += "b3-chip--info ";
                                    ariaLabel = window.scribli.languages.historyUpdate;
                                } else if (docItem.op === "delete") {
                                    chipClass += "b3-chip--error ";
                                    ariaLabel = window.scribli.languages.historyDelete;
                                } else if (docItem.op === "format") {
                                    chipClass += "b3-chip--pink ";
                                    ariaLabel = window.scribli.languages.historyFormat;
                                } else if (docItem.op === "sync") {
                                    chipClass += "b3-chip--success ";
                                    ariaLabel = window.scribli.languages.historySync;
                                } else if (docItem.op === "replace") {
                                    chipClass += "b3-chip--secondary ";
                                    ariaLabel = window.scribli.languages.historyReplace;
                                } else if (docItem.op === "outline") {
                                    chipClass += "b3-chip--warning ";
                                    ariaLabel = window.scribli.languages.historyOutline;
                                }
                                html += `<li data-op="${docItem.op}" data-notebook-id="${docItem.notebook}" data-created="${created}" data-type="${typeElement.value === "4" ? "av" : (typeElement.value === "2" ? "assets" : "doc")}" data-path="${docItem.path}" class="b3-list-item b3-list-item--hide-action" style="padding-left: 22px">
    <span class="${opElement.value === "all" ? "" : "fn__none"}${chipClass}ariaLabel" data-position="6south" aria-label="${ariaLabel}">${docItem.op.substring(0, 1).toUpperCase()}</span>
    <span class="b3-list-item__text" title="${escapeAttr(docItem.title)}">${escapeHtml(docItem.title)}</span>
    <span class="fn__space"></span>
    <span class="b3-list-item__action ariaLabel" data-type="rollback" data-position="6south" aria-label="${docItem.op === "delete" && !["2", "4"].includes(typeElement.value) ? window.scribli.languages.restore : window.scribli.languages.rollback}">
        <svg><use xlink:href="#iconUndo"></use></svg>
    </span>
</li>`;
                            });
                            target.insertAdjacentHTML("afterend", `<ul>${html}</ul>`);
                        });
                    }
                }
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (type === "rmtoggle") {
                if (target.nextElementSibling?.tagName !== "UL") break;
                target.setAttribute("aria-expanded", String(!target.nextElementSibling.classList.toggle("fn__none")));
                target.firstElementChild.firstElementChild.classList.toggle("b3-list-item__arrow--open");
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (target.classList.contains("b3-list-item") && type === "repoitem" &&
                ["getRepoSnapshots", "getRepoTagSnapshots"].includes(repoSelectElement.value)) {
                const btnElement = element.querySelector(".b3-button[data-type='compare']");
                const idJSON: {id: string, time: string}[] = JSON.parse(btnElement.getAttribute("data-ids") || "[]");
                const id = target.getAttribute("data-id");
                const selected = idJSON.findIndex(item => item.id === id);
                if (selected >= 0) {
                    idJSON.splice(selected, 1);
                } else {
                    if (idJSON.length === 2) idJSON.shift();
                    idJSON.push({id, time: target.querySelector('[data-type="hCreated"]').textContent});
                }
                target.parentElement.querySelectorAll<HTMLElement>('[data-type="repoitem"]').forEach(row => {
                    const checked = idJSON.some(item => item.id === row.dataset.id);
                    row.classList.toggle("b3-list-item--focus", checked);
                    row.querySelector('[role="checkbox"]').setAttribute("aria-checked", String(checked));
                });

                if (idJSON.length === 2) {
                    btnElement.removeAttribute("disabled");
                } else {
                    btnElement.setAttribute("disabled", "disabled");
                }
                btnElement.setAttribute("data-ids", JSON.stringify(idJSON));
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (target.classList.contains("b3-list-item") && ["assets", "doc", "av"].includes(type)) {
                const dataPath = target.getAttribute("data-path");
                if (type === "assets") {
                    assetElement.classList.remove("fn__none");
                    assetElement.innerHTML = renderAssetsPreview(dataPath);
                } else if (type === "doc") {
                    const k = (firstPanelElement.querySelector(".b3-text-field") as HTMLInputElement).value;
                    fetchPost("/api/history/getDocHistoryContent", {
                        historyPath: dataPath,
                        highlight: !isSupportCSSHL(),
                        k
                    }, (response) => {
                        if (response.data.isLargeDoc) {
                            mdElement.value = response.data.content;
                            mdElement.classList.remove("fn__none");
                            docElement.classList.add("fn__none");
                        } else {
                            mdElement.classList.add("fn__none");
                            docElement.classList.remove("fn__none");
                            historyEditor.protyle.options.history.created = target.dataset.created;
                            onGet({
                                data: response,
                                protyle: historyEditor.protyle,
                                action: [Constants.CB_GET_HISTORY, Constants.CB_GET_HTML],
                            });
                            searchMarkRender(historyEditor.protyle, k.split(" "));
                        }
                    });
                } else if (type === "av") {
                    mdElement.classList.add("fn__none");
                    docElement.classList.remove("fn__none");
                    historyEditor.protyle.options.history.created = target.dataset.created;
                    onGet({
                        data: {
                            data: {
                                content: `<div class="av" data-node-id="${Lute.NewNodeID()}" data-av-id="${target.querySelector(".b3-list-item__text").textContent}" data-type="NodeAttributeView" data-av-type="table"><div spellcheck="true"></div><div class="protyle-attr" contenteditable="false">${Constants.ZWSP}</div></div>`,
                                id: Lute.NewNodeID(),
                                rootID: Lute.NewNodeID(),
                            },
                            msg: "",
                            code: 0
                        },
                        protyle: historyEditor.protyle,
                        action: [Constants.CB_GET_HISTORY, Constants.CB_GET_HTML],
                    });
                }
                titleElement.classList.remove("fn__none");
                titleElement.textContent = target.querySelector(".b3-list-item__text").textContent;
                let currentItem = hasClosestByClassName(target, "b3-list") as HTMLElement;
                if (currentItem) {
                    currentItem = currentItem.querySelector(".b3-list-item--focus");
                    if (currentItem) {
                        currentItem.classList.remove("b3-list-item--focus");
                    }
                }
                target.classList.add("b3-list-item--focus");
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (type === "genRepo") {
                editSnapshot(repoElement, target);
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (type === "removeRepoTagSnapshot") {
                const tag = target.parentElement.getAttribute("data-tag");
                confirmDialog(window.scribli.languages.deleteOpConfirm, `${window.scribli.languages.confirmDelete} <i>${escapeHtml(tag)}</i>?`, () => {
                    fetchPost("/api/repo/" + type, {tag}, () => {
                        refreshRepo(repoElement);
                    });
                }, undefined, true);
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (type === "genTag") {
                editSnapshot(repoElement, target, target.parentElement.getAttribute("data-id"));
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if ((type === "previous" || type === "next") && target.getAttribute("disabled") !== "disabled") {
                const currentPage = parseInt(repoElement.getAttribute("data-page"));
                renderRepo(repoElement, type === "previous" ? currentPage - 1 : currentPage + 1);
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (type === "jumpRepoPage" && target.getAttribute("disabled") !== "disabled") {
                const currentPage = parseInt(repoElement.getAttribute("data-page"));
                const totalPage = parseInt(target.getAttribute("data-totalpage") || "1");

                if (totalPage > 1) {
                    confirmDialog(
                        window.scribli.languages.jumpToPage.replace("${x}", totalPage),
                        `<input class="b3-text-field fn__block" type="number" min="1" max="${totalPage}" value="${currentPage}">`,
                        (confirmD) => {
                            const inputElement = confirmD.element.querySelector(".b3-text-field") as HTMLInputElement;
                            if (inputElement.value === "") {
                                return;
                            }
                            let page = Number(inputElement.value);
                            page = Number.isFinite(page) ? Math.max(1, Math.min(Math.floor(page), totalPage)) : 1;
                            renderRepo(repoElement, page);
                        }
                    );
                }
            } else if (type === "jumpHistoryPage") {
                const currentPage = parseInt(historyElement.getAttribute("data-page"));
                const totalPage = parseInt(target.getAttribute("data-totalpage") || "1");

                if (totalPage > 1) {
                    confirmDialog(
                        window.scribli.languages.jumpToPage.replace("${x}", totalPage),
                        `<input class="b3-text-field fn__block" type="number" min="1" max="${totalPage}" value="${currentPage}">`,
                        (confirmD) => {
                            const inputElement = confirmD.element.querySelector(".b3-text-field") as HTMLInputElement;
                            if (inputElement.value === "") {
                                return;
                            }
                            let page = parseInt(inputElement.value);
                            page = Math.max(1, Math.min(page, totalPage));
                            renderDoc(firstPanelElement, page);
                        }
                    );
                }
            } else if ((type === "docprevious" || type === "docnext") && target.getAttribute("disabled") !== "disabled") {
                const currentPage = parseInt(firstPanelElement.getAttribute("data-page"));
                renderDoc(firstPanelElement, type === "docprevious" ? currentPage - 1 : currentPage + 1);
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (type === "rebuildIndex") {
                fetchPost("/api/history/reindexHistory");
                if (dialog) {
                    dialog.destroy();
                }
                event.stopPropagation();
                event.preventDefault();
                break;
            } else if (type === "compare" && !target.getAttribute("disabled")) {
                showDiff(app, JSON.parse(target.getAttribute("data-ids") || "[]"));
                event.stopPropagation();
                event.preventDefault();
                break;
            }
            target = target.parentElement;
        }
    });
};
