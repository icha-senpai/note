import {Dialog} from "../dialog";
import {fetchPost} from "../util/fetch";
import {isMobile} from "../util/functions";
import {Protyle} from "../protyle";
import {Constants} from "../constants";
import {onGet} from "../protyle/util/onGet";
import {hasClosestByAttribute, hasClosestByClassName} from "../protyle/util/hasClosest";
import {hideElements} from "../protyle/ui/hideElements";
import {fullscreen} from "../protyle/breadcrumb/action";
import {MenuItem} from "../menus/Menu";
import {escapeHtml} from "../util/escape";
import {openFile} from "../editor/util";
/// #if !BROWSER
import {ipcRenderer} from "electron";
/// #endif
import * as dayjs from "dayjs";
import {getDisplayName, movePathTo} from "../util/pathName";
import {App} from "../index";
import {resize} from "../protyle/util/resize";
import {setStorageVal} from "../protyle/util/compatibility";
import {focusByRange} from "../protyle/util/selection";
import {updateCardHV} from "./util";
import {showMessage} from "../dialog/message";
import {Menu} from "../plugin/Menu";
import {transaction} from "../protyle/wysiwyg/transaction";
import {fetchSyncPost} from "../util/fetch";
import {openSearch} from "../search/spread";

const genCardCount = (cardsData: ICardData, allIndex = 0) => {
    let newIndex = 0;
    let oldIndex = 0;
    cardsData.cards.forEach((item, index) => {
        if (index > allIndex) {
            return;
        }
        if (item.state === 0) {
            newIndex++;
        } else {
            oldIndex++;
        }
    });
    return `<span class="ariaLabel" aria-label="${window.scribli.languages.flashcardNewCard}">
    <span class="ft__error">${newIndex}</span> /
    <span class="ariaLabel ft__primary" aria-label="${window.scribli.languages.flashcardNewCard}">${cardsData.unreviewedNewCardCount}</span>
</span>
<span class="fn__space"></span>+<span class="fn__space"></span>
<span class="ariaLabel" aria-label="${window.scribli.languages.flashcardReviewCard}">
    <span class="ft__error">${oldIndex}</span> /
    <span class="ft__success">${cardsData.unreviewedOldCardCount}</span>
</span>`;
};

export const genCardHTML = (options: {
    id: string,
    cardType: TCardType,
    cardsData: ICardData,
    isTab: boolean
}) => {
    const iconsHTML = `<div class="block__icons">
        ${options.isTab ? '<div class="fn__flex-1"></div>' : `<div class="block__logo block__logo--icon">
            <svg class="block__logoicon"><use xlink:href="#iconRiffCard"></use></svg>${window.scribli.languages.riffCard}
        </div>`}
        <span class="fn__flex-1 resize__move" style="min-height: 100%"></span>
        <div data-type="count" class="ft__on-surface ft__smaller fn__flex-center${options.cardsData.cards.length === 0 ? " fn__none" : " fn__flex"}">${genCardCount(options.cardsData)}</span></div>
        <div class="fn__space"></div>
        <button data-id="${options.id || ""}" data-cardtype="${options.cardType}" data-type="filter" class="block__icon block__icon--show">
            <svg><use xlink:href="#iconFilter"></use></svg>
        </button>
        <div class="fn__space"></div>
        <div data-type="fullscreen" class="b3-tooltips b3-tooltips__sw block__icon block__icon--show" aria-label="${window.scribli.languages.fullscreen}">
            <svg><use xlink:href="#iconFullscreen"></use></svg>
        </div>
        <div class="fn__space${options.cardsData.cards.length === 0 ? " fn__none" : ""}"></div>
        <div data-type="more" class="${options.cardsData.cards.length === 0 ? "fn__none " : ""}b3-tooltips b3-tooltips__sw block__icon block__icon--show" aria-label="${window.scribli.languages.more}">
            <svg><use xlink:href="#iconMore"></use></svg>
        </div>
        <div class="fn__space${options.isTab ? " fn__none" : ""}"></div>
        <div data-type="sticktab" class="b3-tooltips b3-tooltips__sw block__icon block__icon--show${options.isTab ? " fn__none" : ""}" aria-label="${window.scribli.languages.openBy}">
            <svg><use xlink:href="#iconOpen"></use></svg>
        </div>
    </div>`;
    return `<div class="card__main">
    ${iconsHTML}
    <div class="card__block fn__flex-1 ${options.cardsData.cards.length === 0 ? "fn__none" : ""}" data-type="render"></div>
    <div class="card__empty card__empty--space${options.cardsData.cards.length === 0 ? "" : " fn__none"}" data-type="empty">
        <div>🔮</div>
        ${options.cardsData.totalCards === 0 ? `${window.scribli.languages.flashcardsEmptyAction}<div class="fn__hr"></div><button type="button" data-type="choose-note" class="b3-button b3-button--outline">${window.scribli.languages.chooseNote}</button>` : window.scribli.languages.noDueCard}
    </div>
    <div class="card__prompt"></div>
    <button type="button" data-type="edit-prompt" class="b3-button b3-button--text fn__none">${window.scribli.languages.studyEditPrompt}</button>
    <div class="fn__flex card__action fn__none">
        <button class="b3-button b3-button--cancel" disabled="disabled" data-type="-2" style="width: 25%;">
            <svg><use xlink:href="#iconLeft"></use></svg>
            ${!isMobile() ? "(p / q)" : ""}
        </button>
        <span class="fn__space"></span>
        <button data-type="-1" aria-label="${window.scribli.languages.space}/${window.scribli.languages.enterKey}" class="b3-button b3-tooltips__n b3-tooltips">
            <div class="card__icon">👀</div>
            ${window.scribli.languages.cardShowAnswer}
        </button>
        <span class="fn__space"></span>
        <button data-type="-3" aria-label="0 / x" style="width: 25%" class="b3-button b3-button--cancel b3-tooltips__n b3-tooltips">
            <div class="card__icon">💤</div>
            ${window.scribli.languages.skip}${!isMobile() ? " (0)" : ""}
        </button>
    </div>
    <div class="fn__flex card__action fn__none">
        <div>
            <button class="b3-button b3-button--cancel" disabled="disabled" style="display: flex;margin-bottom: 8px;height: 28px;padding: 0;" data-type="-2"><svg><use xlink:href="#iconLeft"></use></svg>${!isMobile() ? "(p / q)" : ""}</button>
            <button data-type="-3" aria-label="0 / x" class="b3-button b3-button--white b3-tooltips__n b3-tooltips">
                <div class="card__icon">💤</div>
                ${window.scribli.languages.skip}${!isMobile() ? " (0)" : ""}
            </button>
        </div>
        <div>
            <span></span>
            <button data-type="1" aria-label="1 / j / a" class="b3-button b3-button--error b3-tooltips__n b3-tooltips">
                <div class="card__icon">🙈</div>
                ${window.scribli.languages.cardRatingAgain}${!isMobile() ? " (1)" : ""}
            </button>
        </div>
        <div>
            <span></span>
            <button data-type="2" aria-label="2 / k / s" class="b3-button b3-button--warning b3-tooltips__n b3-tooltips">
                <div class="card__icon">😬</div>
                ${window.scribli.languages.cardRatingHard}${!isMobile() ? " (2)" : ""}
            </button>
        </div>
        <div>
            <span></span>
            <button data-type="3" aria-label="3 / l / d / ${window.scribli.languages.space} / ${window.scribli.languages.enterKey}" class="b3-button b3-button--info b3-tooltips__n b3-tooltips">
                <div class="card__icon">😊</div>
                ${window.scribli.languages.cardRatingGood}${!isMobile() ? " (3)" : ""}
            </button>
        </div>
        <div>
            <span></span>
            <button data-type="4" aria-label="4 / ; / f" class="b3-button b3-button--success b3-tooltips__n b3-tooltips">
                <div class="card__icon">🌈</div>
                ${window.scribli.languages.cardRatingEasy}${!isMobile() ? " (4)" : ""}
            </button>
        </div>
    </div>
</div>`;
};

const promptReveal = new WeakMap<Element, () => void>();
const cardRequests = new WeakMap<IProtyle, ICard>();

const editPrompt = async (current: ICard, refresh: () => void) => {
    const l = window.scribli.languages;
    const ids = {deckID: current.deckID, cardID: current.cardID};
    const load = () => fetchSyncPost("/api/riff/study", {...ids, action: "prompt"});
    const initial = await load();
    if (initial.code !== 0) {
        showMessage(initial.msg);
        return;
    }
    const dialog = new Dialog({
        title: l.studyEditPrompt,
        width: isMobile() ? "92vw" : "520px",
        content: `<div class="b3-dialog__content" data-study-editor>
            <div class="b3-label__text">${l.studyPromptNote}</div>
            <label class="b3-label">${l.studyExpected}<input class="b3-text-field fn__block" autocomplete="off"></label>
            <label class="b3-label">${l.studyHintLines}<textarea class="b3-text-field fn__block" rows="5"></textarea></label>
            <div class="ft__error" role="status"></div>
        </div><div class="b3-dialog__action">
            <button class="b3-button b3-button--cancel" data-prompt="reload">${l.studyReloadPrompt}</button>
            <div class="fn__flex-1"></div>
            <button class="b3-button b3-button--cancel" data-prompt="cancel">${l.cancel}</button>
            <button class="b3-button" data-prompt="save">${l.save}</button></div>`,
    });
    const root = dialog.element;
    const answer = root.querySelector<HTMLInputElement>("[data-study-editor] input");
    const hints = root.querySelector<HTMLTextAreaElement>("[data-study-editor] textarea");
    const status = root.querySelector<HTMLElement>('[data-study-editor] [role="status"]');
    const save = root.querySelector<HTMLButtonElement>('[data-prompt="save"]');
    const reload = root.querySelector<HTMLButtonElement>('[data-prompt="reload"]');
    let revision: string;
    const populate = (data: {promptRevision: string, prompt: {answer?: string, hints?: string[]}}) => {
        revision = data.promptRevision;
        answer.value = data.prompt.answer || "";
        hints.value = (data.prompt.hints || []).join("\n");
        status.textContent = "";
        answer.focus();
    };
    populate(initial.data);
    root.querySelector<HTMLButtonElement>('[data-prompt="cancel"]').onclick = () => dialog.destroy();
    const submit = async (read: boolean) => {
        const prompt = {answer: answer.value.trim(), hints: hints.value.split("\n").map(line => line.trim()).filter(Boolean)};
        const update = prompt.answer || prompt.hints.length ? {action: "set_prompt", prompt} : {action: "clear_prompt"};
        save.disabled = reload.disabled = true;
        try {
            const result = read ? await load() : await fetchSyncPost("/api/riff/study", {...ids, ...update, promptRevision: revision});
            if (result.code !== 0) {
                status.textContent = result.msg;
            } else if (read) {
                populate(result.data);
            } else {
                dialog.destroy();
                refresh();
            }
        } finally {
            save.disabled = reload.disabled = false;
        }
    };
    reload.onclick = () => submit(true);
    save.onclick = () => submit(false);
};

const renderPrompt = (element: Element, heading: Element) => {
    const panel = element.querySelector<HTMLElement>(".card__prompt");
    const raw = heading?.getAttribute("custom-study-prompt");
    if (!raw || !panel) return false;
    let prompt: {answer?: string; hints?: string[]};
    try {
        prompt = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw), c => c.charCodeAt(0))));
    } catch {
        return false;
    }
    const hints = Array.isArray(prompt?.hints) ? prompt.hints.filter(h => typeof h === "string").slice(0, 32) : [];
    const answer = typeof prompt?.answer === "string" ? prompt.answer : "";
    if (!answer && !hints.length) return false;
    const l = window.scribli.languages;
    for (const hint of hints) {
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = l.studyHint;
        details.append(summary, hint);
        panel.append(details);
    }
    if (answer) {
        const input = document.createElement("input");
        input.className = "b3-text-field fn__block";
        input.placeholder = l.studyTypeAnswer;
        input.setAttribute("aria-label", l.studyTypeAnswer);
        input.autocomplete = "off";
        input.spellcheck = false;
        input.onkeydown = event => {
            if (event.key !== "Enter" || event.isComposing || event.repeat) return;
            event.preventDefault();
            event.stopPropagation();
            element.querySelector<HTMLButtonElement>('.card__action button[data-type="-1"]').click();
        };
        panel.append(input);
        promptReveal.set(panel, () => {
            input.readOnly = true;
            input.blur();
            const result = document.createElement("div");
            result.setAttribute("role", "status");
            const normalize = (value: string) => value.normalize("NFC").trim().replace(/\s+/g, " ");
            const correct = normalize(input.value) === normalize(answer);
            result.textContent = correct ? l.studyMatch : `${l.studyExpected}: ${answer}`;
            result.className = correct ? "ft__primary" : "ft__error";
            panel.append(result);
        });
    }
    return true;
};

const clearPrompt = (element: Element) => {
    element.querySelector('[data-type="edit-prompt"]')?.classList.add("fn__none");
    const panel = element.querySelector(".card__prompt");
    if (panel) {
        panel.replaceChildren();
        promptReveal.delete(panel);
    }
};

const getEditor = (id: string, protyle: IProtyle, element: Element, currentCard: ICard) => {
    cardRequests.set(protyle, currentCard);
    clearPrompt(element);
    fetchPost("/api/block/getDocInfo", {
        id,
    }, (docResponse) => {
        if (cardRequests.get(protyle) !== currentCard) return;
        protyle.wysiwyg.renderCustom(docResponse.data.ial);
        fetchPost("/api/filetree/getDoc", {
            id,
            mode: 0,
            size: Constants.SIZE_GET_MAX
        }, (response) => {
            if (cardRequests.get(protyle) !== currentCard) return;
            onGet({
                updateReadonly: true,
                data: response,
                protyle,
                action: response.data.rootID === response.data.id ? [] : [Constants.CB_GET_ALL],
                afterCB: () => {
                    if (protyle.element.classList.contains("fn__none") || cardRequests.get(protyle) !== currentCard) {
                        return;
                    }
                    let hasHide = false;
                    if (!window.scribli.config.flashcard.superBlock &&
                        !window.scribli.config.flashcard.heading &&
                        !window.scribli.config.flashcard.list &&
                        !window.scribli.config.flashcard.mark) {
                        hasHide = false;
                    } else {
                        if (window.scribli.config.flashcard.superBlock) {
                            if (protyle.wysiwyg.element.querySelector(":scope > .sb")) {
                                hasHide = true;
                            }
                        }
                        if (window.scribli.config.flashcard.heading) {
                            if (protyle.wysiwyg.element.querySelector(':scope > [data-type="NodeHeading"]')) {
                                hasHide = true;
                            }
                        }
                        if (window.scribli.config.flashcard.list) {
                            if (protyle.wysiwyg.element.querySelector(".list, .li")) {
                                hasHide = true;
                            }
                        }
                        if (window.scribli.config.flashcard.mark) {
                            if (protyle.wysiwyg.element.querySelector('span[data-type~="mark"]')) {
                                hasHide = true;
                            }
                        }
                    }
                    const heading = protyle.wysiwyg.element.querySelector(`:scope > [data-type="NodeHeading"][data-node-id="${id}"][custom-riff-decks]`);
                    element.querySelector('[data-type="edit-prompt"]')?.classList.toggle("fn__none", !heading);
                    const interactive = renderPrompt(element, heading);
                    const actionElements = element.querySelectorAll(".card__action");
                    if (interactive) hasHide = true;
                    if (!hasHide) {
                        protyle.element.classList.remove("card__block--hidemark", "card__block--hideli", "card__block--hidesb", "card__block--hideh");
                        actionElements[0].classList.add("fn__none");
                        actionElements[1].querySelectorAll("button.b3-button").forEach((element, btnIndex) => {
                            if (btnIndex < 2) {
                                return;
                            }
                            element.previousElementSibling.textContent = currentCard.nextDues[btnIndex - 1];
                        });
                        actionElements[1].classList.remove("fn__none");
                    } else {
                        if (window.scribli.config.flashcard.superBlock) {
                            protyle.element.classList.add("card__block--hidesb");
                        }
                        if (interactive || window.scribli.config.flashcard.heading) {
                            protyle.element.classList.add("card__block--hideh");
                        }
                        if (window.scribli.config.flashcard.list) {
                            protyle.element.classList.add("card__block--hideli");
                        }
                        if (window.scribli.config.flashcard.mark) {
                            protyle.element.classList.add("card__block--hidemark");
                        }
                        actionElements[0].classList.remove("fn__none");
                        actionElements[1].classList.add("fn__none");
                    }
                }
            });
        });
    });

};

export const bindCardEvent = async (options: {
    app: App,
    element: Element,
    title?: string,
    cardsData: ICardData
    cardType: TCardType,
    id?: string,
    dialog?: Dialog,
    index?: number,
}) => {
    if (window.scribli.storage[Constants.LOCAL_FLASHCARD].fullscreen) {
        fullscreen(options.element.querySelector(".card__main"),
            options.element.querySelector('[data-type="fullscreen"]'));
    }
    let index = 0;
    if (typeof options.index === "number") {
        index = options.index;
    }
    const editor = new Protyle(options.app, options.element.querySelector("[data-type='render']") as HTMLElement, {
        blockId: "",
        action: [Constants.CB_GET_ALL],
        render: {
            background: false,
            gutter: true,
            breadcrumbDocName: true,
            title: true,
            hideTitleOnZoom: true,
        },
        typewriterMode: false
    });
    if (options.cardsData.cards.length > 0) {
        getEditor(options.cardsData.cards[index].blockID, editor.protyle, options.element, options.cardsData.cards[index]);
    }
    options.element.setAttribute("data-key", Constants.DIALOG_OPENCARD);
    const actionElements = options.element.querySelectorAll(".card__action");
    if (options.index === 0 || typeof options.index === "undefined") {
        actionElements[0].firstElementChild.setAttribute("disabled", "disabled");
        actionElements[1].querySelector(".b3-button").setAttribute("disabled", "disabled");
    } else {
        actionElements[0].firstElementChild.removeAttribute("disabled");
        actionElements[1].querySelector(".b3-button").removeAttribute("disabled");
    }
    const countElement = options.element.querySelector('[data-type="count"]');
    const filterElement = options.element.querySelector('[data-type="filter"]');
    const fetchNewRound = () => {
        const currentCardType = filterElement.getAttribute("data-cardtype");
        const docId = filterElement.getAttribute("data-id");
        fetchPost(currentCardType === "all" ? "/api/riff/getRiffDueCards" :
            (currentCardType === "doc" ? "/api/riff/getTreeRiffDueCards" : "/api/riff/getNotebookRiffDueCards"), {
            rootID: docId,
            deckID: docId,
            notebook: docId,
        }, async (treeCards) => {
            index = 0;
            options.cardsData = treeCards.data;
            for (let i = 0; i < options.app.plugins.length; i++) {
                options.cardsData = await options.app.plugins[i].updateCards(options.cardsData);
            }
            if (options.cardsData.cards.length > 0) {
                nextCard({
                    countElement,
                    editor,
                    actionElements,
                    index,
                    cardsData: options.cardsData
                });
            } else {
                allDone(countElement, editor, actionElements);
            }
        });
    };

    countElement.innerHTML = genCardCount(options.cardsData, index);
    const answered = new WeakSet<ICard>();
    let savingReview = false;
    options.element.firstChild.addEventListener("click", (event: MouseEvent) => {
        if (savingReview) return;
        const target = event.target as HTMLElement;
        let type = "";
        const currentCard = options.cardsData.cards[index];
        const docId = filterElement.getAttribute("data-id");
        if (typeof event.detail === "string") {
            if (["1", "j", "a"].includes(event.detail)) {
                type = "1";
            } else if (["2", "k", "s"].includes(event.detail)) {
                type = "2";
            } else if (["3", "l", "d"].includes(event.detail)) {
                type = "3";
            } else if (["4", ";", "f"].includes(event.detail)) {
                type = "4";
            } else if ([" ", "enter"].includes(event.detail)) {
                type = "-1";
            } else if (["p", "q"].includes(event.detail)) {
                type = "-2";
            } else if (["0", "x"].includes(event.detail)) {
                type = "-3";
            }
        } else {
            const fullscreenElement = hasClosestByAttribute(target, "data-type", "fullscreen");
            if (fullscreenElement) {
                fullscreen(options.element.querySelector(".card__main"),
                    options.element.querySelector('[data-type="fullscreen"]'));
                resize(editor.protyle);
                window.scribli.storage[Constants.LOCAL_FLASHCARD].fullscreen = !window.scribli.storage[Constants.LOCAL_FLASHCARD].fullscreen;
                setStorageVal(Constants.LOCAL_FLASHCARD, window.scribli.storage[Constants.LOCAL_FLASHCARD]);
                event.stopPropagation();
                event.preventDefault();
                return;
            }
            const moreElement = hasClosestByAttribute(target, "data-type", "more");
            if (moreElement && currentCard) {
                event.stopPropagation();
                event.preventDefault();
                if (filterElement.getAttribute("data-cardtype") === "all" && filterElement.getAttribute("data-id")) {
                    showMessage(window.scribli.languages.noSupportTip);
                    return;
                }
                const menu = new Menu();
                menu.addItem({
                    id: "setDueTime",
                    icon: "iconClock",
                    label: window.scribli.languages.setDueTime,
                    click() {
                        const timedialog = new Dialog({
                            title: window.scribli.languages.setDueTime,
                            content: `<div class="b3-dialog__content">
    <div class="b3-label__text">${window.scribli.languages.showCardDay}</div>
    <div class="fn__hr"></div>
    <input class="b3-text-field fn__block" value="1" type="number" step="1" min="1">
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text">${window.scribli.languages.confirm}</button>
</div>`,
                            width: isMobile() ? "92vw" : "520px",
                        });
                        const inputElement = timedialog.element.querySelector("input") as HTMLInputElement;
                        const btnsElement = timedialog.element.querySelectorAll(".b3-button");
                        timedialog.bindInput(inputElement, () => {
                            (btnsElement[1] as HTMLButtonElement).click();
                        });
                        inputElement.focus();
                        inputElement.select();
                        btnsElement[0].addEventListener("click", () => {
                            timedialog.destroy();
                        });
                        btnsElement[1].addEventListener("click", () => {
                            fetchPost("/api/riff/batchSetRiffCardsDueTime", {
                                cardDues: [{
                                    id: currentCard.cardID,
                                    due: dayjs().add(parseInt(inputElement.value), "day").format("YYYYMMDDHHmmss")
                                }]
                            }, () => {
                                actionElements[0].classList.add("fn__none");
                                actionElements[1].classList.remove("fn__none");
                                if (currentCard.state === 0) {
                                    options.cardsData.unreviewedNewCardCount--;
                                } else {
                                    options.cardsData.unreviewedOldCardCount--;
                                }
                                options.element.firstElementChild.dispatchEvent(new CustomEvent("click", {detail: "0"}));
                                options.cardsData.cards.splice(index, 1);
                                index--;
                                timedialog.destroy();
                            });
                        });
                    }
                });
                if (currentCard.state !== 0) {
                    menu.addItem({
                        id: "reset",
                        icon: "iconRefresh",
                        label: window.scribli.languages.reset,
                        click() {
                            fetchPost("/api/riff/resetRiffCards", {
                                type: filterElement.getAttribute("data-cardtype"),
                                id: docId,
                                deckID: Constants.QUICK_DECK_ID,
                                cardID: currentCard.cardID,
                                scheduleRevision: currentCard.scheduleRevision,
                                blockIDs: [currentCard.blockID],
                            }, response => {
                                if (response.data?.scheduleRevision) {
                                    currentCard.scheduleRevision = response.data.scheduleRevision;
                                    answered.delete(currentCard);
                                }
                                const minLang = window.scribli.languages._time["1m"].replace("%s", "");
                                currentCard.lapses = 0;
                                currentCard.lastReview = -62135596800000;
                                currentCard.reps = 0;
                                currentCard.state = 0;
                                currentCard.nextDues = {
                                    1: minLang,
                                    2: minLang.replace("1", "5"),
                                    3: minLang.replace("1", "10"),
                                    4: window.scribli.languages._time["1d"].replace("%s", "").replace("1", "6")
                                };
                                actionElements[1].querySelectorAll("button.b3-button").forEach((element, btnIndex) => {
                                    if (btnIndex < 2) {
                                        return;
                                    }
                                    element.previousElementSibling.textContent = currentCard.nextDues[btnIndex - 1];
                                });
                                options.cardsData.unreviewedOldCardCount--;
                                options.cardsData.unreviewedNewCardCount++;
                                countElement.innerHTML = genCardCount(options.cardsData, index);
                            });
                        }
                    });
                }
                menu.addItem({
                    id: "removeRiffCard",
                    icon: "iconTrashcan",
                    label: `${window.scribli.languages.remove} <b>${window.scribli.languages.riffCard}</b>`,
                    click() {
                        actionElements[0].classList.add("fn__none");
                        actionElements[1].classList.remove("fn__none");
                        if (currentCard.state === 0) {
                            options.cardsData.unreviewedNewCardCount--;
                        } else {
                            options.cardsData.unreviewedOldCardCount--;
                        }
                        options.element.firstElementChild.dispatchEvent(new CustomEvent("click", {detail: "0"}));
                        transaction(undefined, [{
                            action: "removeFlashcards",
                            deckID: Constants.QUICK_DECK_ID,
                            blockIDs: [currentCard.blockID]
                        }]);
                        options.cardsData.cards.splice(index, 1);
                        index--;
                    }
                });
                menu.addSeparator();
                menu.addItem({
                    id: "forgetCountAndRevisionCountAndCardStatusAndLastReviewTime",
                    iconHTML: "",
                    type: "readonly",
                    label: `<div class="fn__flex">
    <div class="fn__flex-1 ft__breakword">${window.scribli.languages.forgetCount}</div>
    <div class="fn__space"></div>
    <div>${currentCard.lapses}</div>
</div><div class="fn__flex">
    <div class="fn__flex-1 ft__breakword">${window.scribli.languages.revisionCount}</div>
    <div class="fn__space"></div>
    <div>${currentCard.reps}</div>
</div><div class="fn__flex">
    <div class="fn__flex-1 ft__breakword">${window.scribli.languages.cardStatus}</div>
    <div class="fn__space"></div>
    <div class="${currentCard.state === 0 ? "ft__primary" : "ft__success"}">${currentCard.state === 0 ? window.scribli.languages.flashcardNewCard : window.scribli.languages.flashcardReviewCard}</div>
</div><div class="fn__flex${currentCard.lastReview > 0 ? "" : " fn__none"}">
    <div class="fn__flex-1 ft__breakword" style="width: 170px;">${window.scribli.languages.lastReviewTime}</div>
    <div class="fn__space"></div>
    <div>${dayjs(currentCard.lastReview).format("YYYY-MM-DD")}</div>
</div>`,
                });
                const rect = moreElement.getBoundingClientRect();
                menu.open({
                    x: rect.left,
                    y: rect.bottom
                });
                return;
            }
            const sticktabElement = hasClosestByAttribute(target, "data-type", "sticktab");
            if (sticktabElement) {
                const stickMenu = new Menu();
                stickMenu.addItem({
                    id: "openInNewTab",
                    icon: "iconOpen",
                    label: window.scribli.languages.openInNewTab,
                    click() {
                        openFile({
                            app: options.app,
                            custom: {
                                icon: "iconRiffCard",
                                title: window.scribli.languages.spaceRepetition,
                                data: {
                                    cardsData: options.cardsData,
                                    index,
                                    cardType: filterElement.getAttribute("data-cardtype") as TCardType,
                                    id: docId,
                                    title: options.title
                                },
                                id: "scribli-card"
                            },
                        });
                        options.dialog.destroy();
                    }
                });
                stickMenu.addItem({
                    id: "insertRight",
                    icon: "iconLayoutRight",
                    label: window.scribli.languages.insertRight,
                    click() {
                        openFile({
                            app: options.app,
                            position: "right",
                            custom: {
                                icon: "iconRiffCard",
                                title: window.scribli.languages.spaceRepetition,
                                data: {
                                    cardsData: options.cardsData,
                                    index,
                                    cardType: filterElement.getAttribute("data-cardtype") as TCardType,
                                    id: docId,
                                    title: options.title
                                },
                                id: "scribli-card"
                            },
                        });
                        options.dialog.destroy();
                    }
                });
                /// #if !BROWSER
                stickMenu.addItem({
                    id: "openByNewWindow",
                    icon: "iconOpenWindow",
                    label: window.scribli.languages.openByNewWindow,
                    click() {
                        const json = [{
                            "title": window.scribli.languages.spaceRepetition,
                            "icon": "iconRiffCard",
                            "instance": "Tab",
                            "children": {
                                "instance": "Custom",
                                "customModelType": "scribli-card",
                                "customModelData": {
                                    "cardsData": options.cardsData,
                                    "index": index,
                                    "cardType": filterElement.getAttribute("data-cardtype"),
                                    "id": docId,
                                    "title": options.title
                                }
                            }
                        }];
                        ipcRenderer.send(Constants.SCRIBLI_OPEN_WINDOW, {
                            url: `${window.location.protocol}//${window.location.host}/stage/build/app/window.html?v=${Constants.SCRIBLI_VERSION}&json=${encodeURIComponent(JSON.stringify(json))}`
                        });
                        options.dialog.destroy();
                    }
                });
                /// #endif
                const rect = sticktabElement.getBoundingClientRect();
                stickMenu.open({
                    x: rect.left,
                    y: rect.bottom
                });
                event.stopPropagation();
                event.preventDefault();
                return;
            }
            const closeElement = hasClosestByAttribute(target, "data-type", "close");
            if (closeElement) {
                if (options.dialog) {
                    options.dialog.destroy();
                }
                event.stopPropagation();
                event.preventDefault();
                return;
            }
            const filterTempElement = hasClosestByAttribute(target, "data-type", "filter");
            if (filterTempElement) {
                fetchPost("/api/riff/getRiffDecks", {}, (response) => {
                    window.scribli.menus.menu.remove();
                    window.scribli.menus.menu.append(new MenuItem({
                        id: "all",
                        iconHTML: "",
                        label: window.scribli.languages.all,
                        click() {
                            filterElement.setAttribute("data-id", "");
                            filterElement.setAttribute("data-cardtype", "all");
                            fetchNewRound();
                        },
                    }).element);
                    window.scribli.menus.menu.append(new MenuItem({
                        id: "fileTree",
                        iconHTML: "",
                        label: window.scribli.languages.fileTree,
                        click() {
                            movePathTo({
                                cb: (toPath, toNotebook) => {
                                    filterElement.setAttribute("data-id", toPath[0] === "/" ? toNotebook[0] : getDisplayName(toPath[0], true, true));
                                    filterElement.setAttribute("data-cardtype", toPath[0] === "/" ? "notebook" : "doc");
                                    fetchNewRound();
                                },
                                title: window.scribli.languages.specifyPath,
                                flashcard: true
                            });
                        }
                    }).element);
                    if (options.title || response.data.length > 0) {
                        window.scribli.menus.menu.append(new MenuItem({type: "separator"}).element);
                    }
                    if (options.title) {
                        window.scribli.menus.menu.append(new MenuItem({
                            iconHTML: "",
                            label: escapeHtml(options.title),
                            click() {
                                filterElement.setAttribute("data-id", options.id);
                                filterElement.setAttribute("data-cardtype", options.cardType);
                                fetchNewRound();
                            },
                        }).element);
                        if (response.data.length > 0) {
                            window.scribli.menus.menu.append(new MenuItem({type: "separator"}).element);
                        }
                    }
                    response.data.forEach((deck: { id: string, name: string }) => {
                        window.scribli.menus.menu.append(new MenuItem({
                            iconHTML: "",
                            label: escapeHtml(deck.name),
                            click() {
                                filterElement.setAttribute("data-id", deck.id);
                                filterElement.setAttribute("data-cardtype", "all");
                                fetchNewRound();
                            },
                        }).element);
                    });
                    const filterRect = filterTempElement.getBoundingClientRect();
                    window.scribli.menus.menu.popup({x: filterRect.left, y: filterRect.bottom});
                });
                event.stopPropagation();
                event.preventDefault();
                return;
            }

            const newroundElement = hasClosestByAttribute(target, "data-type", "newround");
            if (newroundElement) {
                fetchNewRound();
                event.stopPropagation();
                event.preventDefault();
                return;
            }
        }
        if (!type) {
            const buttonElement = hasClosestByClassName(target, "b3-button");
            if (buttonElement) {
                type = buttonElement.getAttribute("data-type");
            }
        }
        if (!type || !currentCard) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        hideElements(["toolbar", "hint", "util", "gutter"], editor.protyle);
        if (type === "edit-prompt") {
            void editPrompt(currentCard, () => {
                if (options.cardsData.cards[index] === currentCard) {
                    getEditor(currentCard.blockID, editor.protyle, options.element, currentCard);
                }
            });
            return;
        }
        if (type === "-1") {
            if (actionElements[0].classList.contains("fn__none")) {
                type = "3";
            } else {
                const prompt = options.element.querySelector(".card__prompt");
                promptReveal.get(prompt)?.();
                promptReveal.delete(prompt);
                editor.protyle.element.classList.remove("card__block--hidemark", "card__block--hideli", "card__block--hidesb", "card__block--hideh");
                actionElements[0].classList.add("fn__none");
                actionElements[1].querySelectorAll("button.b3-button").forEach((element, btnIndex) => {
                    if (btnIndex < 2) {
                        return;
                    }
                    element.previousElementSibling.textContent = currentCard.nextDues[btnIndex - 1];
                });
                actionElements[1].classList.remove("fn__none");
                emitEvent(options.app, currentCard, type);
                return;
            }
        } else if (type === "-2") {
            if (index > 0) {
                index--;
                nextCard({
                    countElement,
                    editor,
                    actionElements,
                    index,
                    cardsData: options.cardsData
                });
                emitEvent(options.app, options.cardsData.cards[index + 1], type);
            }
            return;
        }
        if ("-3" === type || (["1", "2", "3", "4"].includes(type) && actionElements[0].classList.contains("fn__none"))) {
            savingReview = true;
            void fetchPost(type === "-3" ? "/api/riff/skipReviewRiffCard" : "/api/riff/reviewRiffCard", {
                deckID: currentCard.deckID,
                cardID: currentCard.cardID,
                rating: parseInt(type),
                ...(type !== "-3" && currentCard.scheduleRevision ?
                    {scheduleRevision: currentCard.scheduleRevision, correction: answered.has(currentCard)} : {}),
                reviewedCards: options.cardsData.cards
            }, response => {
                if (response.data?.scheduleRevision) {
                    currentCard.scheduleRevision = response.data.scheduleRevision;
                    answered.add(currentCard);
                }
                index++;
                if (index > options.cardsData.cards.length - 1) {
                    const currentCardType = filterElement.getAttribute("data-cardtype");
                    fetchPost(currentCardType === "all" ? "/api/riff/getRiffDueCards" :
                        (currentCardType === "doc" ? "/api/riff/getTreeRiffDueCards" : "/api/riff/getNotebookRiffDueCards"), {
                        rootID: docId,
                        deckID: docId,
                        notebook: docId,
                        reviewedCards: options.cardsData.cards
                    }, async (result) => {
                        emitEvent(options.app, options.cardsData.cards[index - 1], type);
                        index = 0;
                        options.cardsData = result.data;
                        for (let i = 0; i < options.app.plugins.length; i++) {
                            options.cardsData = await options.app.plugins[i].updateCards(options.cardsData);
                        }
                        if (options.cardsData.cards.length === 0) {
                            if (options.cardsData.unreviewedCount > 0) {
                                newRound(countElement, editor, actionElements, result.data.unreviewedCount);
                            } else {
                                allDone(countElement, editor, actionElements);
                            }
                        } else {
                            nextCard({
                                countElement,
                                editor,
                                actionElements,
                                index,
                                cardsData: options.cardsData
                            });
                        }
                    });
                    return;
                }
                nextCard({
                    countElement,
                    editor,
                    actionElements,
                    index,
                    cardsData: options.cardsData
                });
                emitEvent(options.app, options.cardsData.cards[index - 1], type);
            }).finally(() => { savingReview = false; });
        }
    });
    return editor;
};

const emitEvent = (app: App, card: ICard, type: string) => {
    app.plugins.forEach(item => {
        item.eventBus.emit("click-flashcard-action", {
            type,
            card
        });
    });
};

export const openCard = (app: App) => {
    if (window.scribli.config.readonly) {
        return;
    }
    fetchPost("/api/riff/getRiffDueCards", {deckID: ""}, (cardsResponse) => {
        openCardByData(app, cardsResponse.data, "all");
    });
};

export const openCardByData = async (app: App, cardsData: ICardData, cardType: TCardType, id?: string, title?: string) => {
    const exit = window.scribli.dialogs.find(item => {
        if (item.element.getAttribute("data-key") === Constants.DIALOG_OPENCARD) {
            item.destroy();
            return true;
        }
    });
    if (exit) {
        return;
    }
    let lastRange: Range;
    if (getSelection().rangeCount > 0) {
        lastRange = getSelection().getRangeAt(0);
    }
    for (let i = 0; i < app.plugins.length; i++) {
        cardsData = await app.plugins[i].updateCards(cardsData);
    }
    if (cardsData.cards.length === 0 && cardType === "all") {
        const decks = await fetchSyncPost("/api/riff/getRiffDecks", {});
        if (decks.code === 0) {
            cardsData.totalCards = decks.data.reduce((total: number, deck: {size: number}) => total + deck.size, 0);
        }
    }
    const dialog = new Dialog({
        hideCloseIcon: true,
        positionId: Constants.DIALOG_OPENCARD,
        content: genCardHTML({id, cardType, cardsData, isTab: false}),
        width: isMobile() ? "100vw" : "80vw",
        height: isMobile() ? "100dvh" : "70vh",
        destroyCallback() {
            if (editor) {
                editor.destroy();
            }
            if (lastRange) {
                focusByRange(lastRange);
            }
        },
        resizeCallback(type: string) {
            if (type !== "d" && type !== "t" && editor) {
                editor.resize();
            }
        }
    });
    (dialog.element.querySelector(".b3-dialog__scrim") as HTMLElement).style.backgroundColor = "var(--b3-theme-surface)";
    (dialog.element.querySelector(".b3-dialog__container") as HTMLElement).style.maxWidth = "1024px";
    const editor = await bindCardEvent({
        app,
        element: dialog.element,
        cardsData,
        title,
        id,
        cardType,
        dialog
    });
    editor.resize();
    dialog.editors = {
        card: editor
    };
    dialog.element.querySelector('[data-type="choose-note"]')?.addEventListener("click", () => {
        dialog.destroy();
        openSearch({app, hotkey: Constants.DIALOG_SEARCH, key: ""});
    });
    const focusElement = dialog.element.querySelector(".block__icons button.block__icon") as HTMLElement;
    focusElement.focus();
    const range = document.createRange();
    range.selectNodeContents(focusElement);
    range.collapse();
    focusByRange(range);
    updateCardHV();
};

const nextCard = (options: {
    countElement: Element,
    editor: Protyle,
    actionElements: NodeListOf<Element>,
    index: number,
    cardsData: ICardData
}) => {
    options.editor.protyle.element.classList.remove("fn__none");
    options.editor.protyle.element.nextElementSibling.classList.add("fn__none");
    options.countElement.innerHTML = genCardCount(options.cardsData, options.index);
    options.countElement.classList.remove("fn__none");
    if (options.index === 0) {
        options.actionElements[0].firstElementChild.setAttribute("disabled", "disabled");
        options.actionElements[1].querySelector(".b3-button").setAttribute("disabled", "disabled");
    } else {
        options.actionElements[0].firstElementChild.removeAttribute("disabled");
        options.actionElements[1].querySelector(".b3-button").removeAttribute("disabled");
    }
    getEditor(options.cardsData.cards[options.index].blockID, options.editor.protyle,
        hasClosestByAttribute(options.countElement, "data-key", Constants.DIALOG_OPENCARD) as HTMLElement,
        options.cardsData.cards[options.index]);
};

const allDone = (countElement: Element, editor: Protyle, actionElements: NodeListOf<Element>) => {
    clearPrompt(editor.protyle.element.parentElement);
    countElement.classList.add("fn__none");
    editor.protyle.element.classList.add("fn__none");
    const emptyElement = editor.protyle.element.nextElementSibling;
    emptyElement.innerHTML = `<div>🔮</div>${window.scribli.languages.noDueCard}`;
    emptyElement.classList.remove("fn__none");
    actionElements[0].classList.add("fn__none");
    actionElements[1].classList.add("fn__none");
    const moreElement = countElement.parentElement.querySelector('[data-type="more"]');
    moreElement.classList.add("fn__none");
    moreElement.previousElementSibling.classList.add("fn__none");
};

const newRound = (countElement: Element, editor: Protyle, actionElements: NodeListOf<Element>, unreviewedCount: number) => {
    clearPrompt(editor.protyle.element.parentElement);
    countElement.classList.add("fn__none");
    editor.protyle.element.classList.add("fn__none");
    const emptyElement = editor.protyle.element.nextElementSibling;
    emptyElement.innerHTML = `<div>♻️ </div>
<span>${window.scribli.languages.continueReview2.replace("${count}", unreviewedCount)}</span>
<div class="fn__hr"></div>
<button data-type="newround" class="b3-button fn__size200">${window.scribli.languages.continueReview1}</button>`;
    emptyElement.classList.remove("fn__none");
    actionElements[0].classList.add("fn__none");
    actionElements[1].classList.add("fn__none");
};
