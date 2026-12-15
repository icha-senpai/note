import {Dialog} from "../dialog";
import {confirmDialog} from "../dialog/confirmDialog";
import {fetchSyncPost} from "../util/fetch";

interface StudyBackup {
    id: string;
    name: string;
    created: string;
    revision: string;
    cards: number;
    reviews: number;
    bytes: number;
}

interface StudyResult {
    sourceScan?: string;
    index?: {version: number; current: boolean; damaged?: boolean};
    activity?: {
        activeDays: number; reviews: number; overdue: number; new: number;
        history: Array<{date: string; reviews: number; again: number; hard: number; good: number; easy: number}>;
        forecast: Array<{date: string; due: number}>;
    };
    backup?: StudyBackup;
    previous?: StudyBackup;
    backups?: StudyBackup[];
    changedSchedules: number;
    mergedRevision?: string;
    mergedReviews?: number;
    reviewDiff?: {liveOnly: number; backupOnly: number; changed: number; unchanged: number};
    plan?: string;
    revision: string;
    decks: Array<{id: string; name: string; cards: number; due: number; reviews: number}>;
    storedCards: number;
    storedReviews: number;
    bytes: number;
    unavailableCards: number;
    unlinkedReviews: number;
    cards: Array<{id: string; blockID: string; notebook: string; document: string; deckID: string; due: string; reps: number; lapses: number; reviews: number; pausedUntil?: number}>;
    reviews: Array<{cardID: string; blockID: string; deckID: string; rating: number; reviewed: number; scheduledDays: number; elapsedDays: number}>;
    nextPage?: number;
    total: number;
}

export const openStudyHistory = () => {
    const l = window.scribli.languages;
    const ratings = ["", l.cardRatingAgain, l.cardRatingHard, l.cardRatingGood, l.cardRatingEasy];
    let seq = 0;
    let revision = "";
    let cardID = "";
    let sourceID = "";
    let sourceScan = "";
    let page = 1;
    const dialog = new Dialog({
        title: l.studyHistory,
        width: "min(920px, 94vw)",
        height: "min(680px, 86vh)",
        destroyCallback: () => { seq++; },
        content: `<div class="b3-dialog__content study-history">
            <div class="fn__flex fn__flex-wrap">
                <select class="b3-select" aria-label="${l.flashcardDeck}"></select>
                <select class="b3-select" aria-label="${l.studyView}">
                    <option value="cards">${l.studySchedules}</option>
                    <option value="history">${l.studyReviews}</option>
                    <option value="activity">${l.studyActivity}</option>
                </select>
                <button class="b3-button b3-button--text" data-refresh>${l.refresh}</button>
                <button class="b3-button b3-button--text fn__none" data-all>${l.studyAllCards}</button>
            </div>
            <form class="fn__flex" data-source-filter>
                <input class="b3-text-field fn__flex-1" type="search" placeholder="${l.studySource}" aria-label="${l.studySource}">
                <button class="b3-button b3-button--text" type="submit">${l.search}</button>
                <button class="b3-button b3-button--text" type="reset">${l.studyAllSources}</button>
            </form>
            <p aria-live="polite" role="status"></p>
            <div class="ft__error" role="alert"></div>
            <section hidden data-activity>
                <label>${l.studyWindow} <select class="b3-select">
                    <option>7</option><option selected>14</option><option>30</option><option>90</option>
                </select></label>
                <p data-totals></p>
                <div class="fn__flex fn__flex-wrap">
                    <div class="fn__flex-center" data-index></div>
                    <button class="b3-button b3-button--text" data-upgrade>${l.studyUpgrade}</button>
                    <button class="b3-button b3-button--text" data-rebuild>${l.studyRebuild}</button>
                    <button class="b3-button b3-button--text" data-downgrade>${l.studyDowngrade}</button>
                </div>
            </section>
            <details>
                <summary>${l.studyBackups}</summary>
                <p>${l.studyBackupScope}</p>
                <div class="fn__flex fn__flex-wrap">
                    <input class="b3-text-field" maxlength="64" aria-label="${l.studyBackupName}" placeholder="${l.studyBackupName}">
                    <button type="button" class="b3-button b3-button--outline" data-save>${l.studySaveBackup}</button>
                </div>
                <div class="fn__hr"></div>
                <div class="fn__flex fn__flex-wrap">
                    <select class="b3-select fn__flex-1" style="min-width:0" aria-label="${l.studyBackups}"></select>
                    <button type="button" class="b3-button b3-button--outline" data-preview>${l.studyPreviewRestore}</button>
                </div>
                <div class="fn__flex fn__flex-wrap">
                    <select class="b3-select" data-schedules aria-label="${l.studyScheduleChoice}">
                        <option value="">${l.studyScheduleChoice}</option>
                        <option value="live">${l.studyKeepLive}</option>
                        <option value="backup">${l.studyKeepBackup}</option>
                    </select>
                    <button type="button" class="b3-button b3-button--outline" data-combine disabled>${l.studyPreviewMerge}</button>
                </div>
                <p role="status" aria-live="polite"></p>
                <button type="button" class="b3-button fn__none" data-restore>${l.studyApplyRestore}</button>
            </details>
            <div style="overflow:auto"><table class="b3-table fn__block"></table></div>
            <div class="fn__flex fn__flex-center">
                <button class="b3-button b3-button--text" data-prev>${l.previous}</button>
                <span></span><button class="b3-button b3-button--text" data-next>${l.next}</button>
            </div>
        </div>`,
    });
    const root = dialog.element.querySelector<HTMLElement>(".study-history");
    const filter = root.querySelector<HTMLFormElement>("[data-source-filter]");
    const input = filter.querySelector("input");
    const [deck, view] = Array.from(root.querySelectorAll("select"));
    const [refresh, all, prev, next] = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-refresh],[data-all],[data-prev],[data-next]"));
    const backups = root.querySelector("details");
    const selector = backups.querySelector("select");
    const name = backups.querySelector("input");
    const [save, preview, combine, restore] = Array.from(backups.querySelectorAll("button"));
    const schedules = backups.querySelector<HTMLSelectElement>("[data-schedules]");
    const report = backups.querySelector("p[role=status]");
    let review: {backupID: string; revision: string; plan: string; schedules?: string};
    const invalidate = () => {
        review = undefined;
        restore.classList.add("fn__none");
        report.textContent = "";
    };
    selector.onchange = schedules.onchange = () => {
        invalidate();
        combine.disabled = !selector.value || !schedules.value;
    };
    const status = root.querySelector("[role=status]");
    const alert = root.querySelector("[role=alert]");
    const table = root.querySelector("table");
    const activity = root.querySelector<HTMLElement>("[data-activity]");
    const days = activity.querySelector("select");
    const [upgrade, rebuild, downgrade] = Array.from(activity.querySelectorAll("button"));
    const load = async (target = 1): Promise<void> => {
        invalidate();
        activity.hidden = true;
        const current = ++seq;
        const deckID = deck.value;
        const action = view.value;
        status.textContent = l.loading;
        alert.textContent = "";
        table.replaceChildren();
        all.classList.toggle("fn__none", !cardID);
        next.disabled = prev.disabled = true;
        root.querySelector("span").textContent = "";
        const result = await fetchSyncPost("/api/riff/study", {action, deckID, revision, page: target, cardID, days: Number(days.value),
            sourceID, sourceScan: target > 1 ? sourceScan : ""});
        if (current !== seq) return;
        if (result.code !== 0) {
            status.textContent = "";
            alert.textContent = result.msg;
            return;
        }
        const data: StudyResult = result.data;
        sourceScan = data.sourceScan || "";
        revision = data.revision;
        page = target;
        const names = new Map(data.decks.map(d => [d.id, d.name]));
        deck.replaceChildren(new Option(l.studyAllDecks, ""));
        for (const d of data.decks) deck.add(new Option(`${d.name} (${d.due} ${l.flashcardDueCard})`, d.id));
        deck.value = deckID;
        status.textContent = `${l.studyStored}: ${data.storedCards} ${l.riffCard} / ${data.storedReviews} ${l.studyReviews}`;
        if (sourceID) status.textContent += ` · ${l.studyFiltered}: ${sourceID}`;
        if (data.unavailableCards || data.unlinkedReviews) {
            alert.textContent = `${l.studyUnavailable}: ${data.unavailableCards} / ${l.studyUnlinked}: ${data.unlinkedReviews}`;
        }
        const row = (items: Array<string | HTMLElement>, heading = false) => {
            const tr = table.insertRow();
            for (const item of items) {
                const cell = document.createElement(heading ? "th" : "td");
                cell.append(item);
                tr.append(cell);
            }
        };
        const source = (id: string) => {
            const link = document.createElement("a");
            link.href = `scribli://blocks/${id}`;
            link.textContent = id;
            return link;
        };
        if (action === "activity") {
            const stats = data.activity;
            const indexed = data.index.version === 2;
            activity.hidden = false;
            activity.querySelector("[data-totals]").textContent = `${l.studyReviews}: ${stats.reviews} / ${l.studyActiveDays}: ${stats.activeDays} / ${l.studyOverdue}: ${stats.overdue} / ${l.flashcardNewCard}: ${stats.new}`;
            activity.querySelector("[data-index]").textContent = !indexed ? l.studyNative : data.index.damaged ? l.studyDamaged : data.index.current ? l.studyIndexed : l.studyOutdated;
            upgrade.classList.toggle("fn__none", indexed || window.scribli.config.readonly || !data.storedCards);
            rebuild.classList.toggle("fn__none", !indexed || data.index.damaged || data.index.current || window.scribli.config.readonly);
            downgrade.classList.toggle("fn__none", !indexed || window.scribli.config.readonly);
            row([l.studyReviewed, l.studyReviews, ...ratings.slice(1), l.studyForecast, l.flashcardDueCard], true);
            stats.history.forEach((day, i) => {
                const future = stats.forecast[i];
                row([day.date, String(day.reviews), String(day.again), String(day.hard), String(day.good), String(day.easy), future.date, String(future.due)]);
            });
            return;
        } else if (action === "cards") {
            row([l.flashcardDeck, l.agentCatBlock, l.flashcardDueCard, l.studyRepetitions, l.studyLapses, l.studyReviews, l.studyAvailability, l.reset], true);
            for (const c of data.cards) {
                const history = document.createElement("button");
                history.className = "b3-button b3-button--text";
                history.textContent = String(c.reviews);
                history.setAttribute("aria-label", `${l.studyReviews}: ${c.id}`);
                history.onclick = () => {
                    cardID = c.id;
                    view.value = "history";
                    void load();
                };
                const restart = document.createElement("button");
                restart.className = "b3-button b3-button--text";
                restart.textContent = l.studyReset;
                restart.disabled = !c.reps || window.scribli.config.readonly;
                const paused = c.pausedUntil < 0 || c.pausedUntil * 1000 > Date.now();
                const toggle = document.createElement("button");
                toggle.className = "b3-button b3-button--text";
                toggle.textContent = paused ? l.studyResume : l.studyPause;
                toggle.disabled = window.scribli.config.readonly;
                const change = async (operation: string, title: string, tip: string) => {
                    const args = {deckID: c.deckID, cardID: c.id, revision};
                    const preview = await fetchSyncPost("/api/riff/study", {action: `preview_${operation}`, ...args});
                    if (current !== seq) return;
                    if (preview.code !== 0) {
                        alert.textContent = preview.msg;
                        return;
                    }
                    confirmDialog(title, `${tip}<br>${c.blockID}<br>${l.studyReviews}: ${c.reviews}`, async () => {
                        if (current !== seq) return;
                        const result = await fetchSyncPost("/api/riff/study", {action: operation, ...args, plan: preview.data.plan});
                        if (result.code !== 0) {
                            alert.textContent = result.msg;
                            return;
                        }
                        revision = "";
                        await load();
                        if (backups.open) await manage("backups");
                    });
                };
                restart.onclick = () => change("reset", l.studyReset, `${l.studyResetTip}<br>${l.studyRepetitions}: ${c.reps} → 0 / ${l.studyLapses}: ${c.lapses} → 0`);
                toggle.onclick = () => change(paused ? "resume" : "pause", toggle.textContent, l.studyPauseTip);
                const origin = document.createElement("div");
                origin.append(source(c.blockID));
                for (const [label, id] of [[l.studySameNotebook, c.notebook], [l.studySameDocument, c.document]]) {
                    if (!id) continue;
                    const bySource = document.createElement("button");
                    bySource.className = "b3-button b3-button--text";
                    bySource.textContent = label;
                    bySource.title = id;
                    bySource.onclick = () => {
                        input.value = id;
                        filter.requestSubmit();
                    };
                    origin.append(bySource);
                }
                const due = paused ? (c.pausedUntil < 0 ? l.studyPaused : `${l.studyBuried} ${new Date(c.pausedUntil * 1000).toLocaleString()}`) : new Date(c.due).toLocaleString();
                row([names.get(c.deckID), origin, due, String(c.reps), String(c.lapses), history, toggle, restart]);
            }
        } else {
            row([l.flashcardDeck, l.agentCatBlock, l.studyReviewed, l.studyRating, l.studyScheduled, l.studyElapsed], true);
            for (const r of data.reviews) {
                row([names.get(r.deckID), source(r.blockID), new Date(r.reviewed * 1000).toLocaleString(),
                    ratings[r.rating], String(r.scheduledDays), String(r.elapsedDays)]);
            }
        }
        prev.disabled = page === 1;
        next.disabled = !data.nextPage;
        root.querySelector("span").textContent = data.total ? `${(page - 1) * 50 + 1}-${Math.min(data.total, page * 50)} / ${data.total}` : l.studyEmpty;
    };
    days.onchange = () => load();
    const changeIndex = async (action: "migrate" | "rollback_migration" | "refresh_index") => {
        const current = seq;
        const apply = async (plan?: string) => {
            if (current !== seq) return;
            const response = await fetchSyncPost("/api/riff/study", {action, revision, plan});
            if (response.code !== 0) {
                alert.textContent = response.msg;
                return;
            }
            await load();
            if (backups.open) await manage("backups");
        };
        if (action === "refresh_index") return apply();
        const migrate = action === "migrate";
        const preview = await fetchSyncPost("/api/riff/study", {action: migrate ? "preview_migration" : "preview_rollback", revision});
        if (current !== seq) return;
        if (preview.code !== 0) {
            alert.textContent = preview.msg;
            return;
        }
        const data: StudyResult = preview.data;
        confirmDialog(migrate ? l.studyUpgrade : l.studyDowngrade,
            `${migrate ? l.studyUpgradeTip : l.studyDowngradeTip}<br>${l.studyStored}: ${data.storedCards} ${l.riffCard} / ${data.storedReviews} ${l.studyReviews} / ${data.bytes} B`,
            () => apply(data.plan));
    };
    upgrade.onclick = () => changeIndex("migrate");
    rebuild.onclick = () => changeIndex("refresh_index");
    downgrade.onclick = () => changeIndex("rollback_migration");
    prev.onclick = () => load(page - 1);
    next.onclick = () => load(page + 1);
    const reset = () => {
        cardID = "";
        void load();
    };
    all.onclick = reset;
    filter.onsubmit = event => {
        event.preventDefault();
        sourceID = input.value.trim().replace(/^scribli:\/\/blocks\/(\d{14}-[a-z0-9]{7})(?:\?.*)?$/, "$1");
        reset();
    };
    filter.onreset = () => {
        sourceID = "";
        reset();
    };
    deck.onchange = view.onchange = reset;
    refresh.onclick = () => {
        revision = "";
        deck.value = "";
        reset();
    };
    const manage = async (action: "backups" | "backup" | "preview_restore" | "restore" | "preview_merge" | "merge") => {
        const applying = action === "restore" || action === "merge";
        if (applying && !review) return;
        const merging = action === "preview_merge";
        const args = applying ? review : {backupID: selector.value, revision, name: name.value, schedules: merging ? schedules.value : undefined};
        invalidate();
        const current = seq;
        save.disabled = preview.disabled = selector.disabled = combine.disabled = schedules.disabled = true;
        try {
            const response = await fetchSyncPost("/api/riff/study", {action, ...args});
            if (response.code !== 0) throw new Error(response.msg);
            const data: StudyResult = response.data;
            if (action === "preview_restore" || merging) {
                if (current !== seq || !backups.open) return;
                report.textContent = `${l.studyChanged}: ${data.changedSchedules}. ${l.studyReviews}: ${data.storedReviews} → ${merging ? data.mergedReviews || 0 : data.backup.reviews}. `;
                const diff = data.reviewDiff;
                if (merging) {
                    report.append(`${l.studyBackupOnly}: ${diff.backupOnly}. ${schedules.selectedOptions[0].text}. `);
                } else if (diff) {
                    report.append(`${l.studyLiveOnly}: ${diff.liveOnly}. ${l.studyBackupOnly}: ${diff.backupOnly}. ${l.studyReplaced}: ${diff.changed}. ${l.studyUnchanged}: ${diff.unchanged}. `);
                }
                if ((merging ? data.mergedRevision : data.backup.revision) === data.revision) {
                    report.append(merging ? l.studyNoMerge : l.studyIdentical);
                    return;
                }
                report.append(merging ? l.studyMergeWarning : l.studyRestoreWarning);
                if (window.scribli.config.readonly) return;
                review = {backupID: data.backup.id, revision: data.revision, plan: data.plan, schedules: args.schedules};
                restore.textContent = merging ? l.studyApplyMerge : l.studyApplyRestore;
                restore.classList.remove("fn__none");
                return;
            }
            if (applying) {
                revision = "";
                cardID = deck.value = "";
                await load();
            }
            const list = action === "backups" ? response : await fetchSyncPost("/api/riff/study", {action: "backups"});
            if (list.code !== 0) throw new Error(list.msg);
            selector.replaceChildren();
            for (const b of (list.data as StudyResult).backups || []) {
                selector.add(new Option(`${b.name} / ${new Date(b.created).toLocaleString()} / ${b.cards} ${l.riffCard} / ${b.reviews} ${l.studyReviews} / ${b.bytes} B`, b.id));
            }
            schedules.value = "";
            if (applying) {
                selector.value = data.previous.id;
                report.textContent = `${l.studyRecovered}: ${data.previous.name}`;
            } else if (action === "backup") {
                selector.value = data.backup.id;
                name.value = "";
                report.textContent = `${l.studySaved}: ${data.backup.name}`;
            }
        } catch (error) {
            report.textContent = error.message;
        } finally {
            save.disabled = window.scribli.config.readonly;
            selector.disabled = preview.disabled = !selector.value;
            schedules.disabled = !selector.value;
            combine.disabled = !selector.value || !schedules.value;
        }
    };
    backups.ontoggle = () => {
        if (backups.open) void manage("backups");
        else invalidate();
    };
    save.onclick = () => manage("backup");
    preview.onclick = () => manage("preview_restore");
    combine.onclick = () => manage("preview_merge");
    restore.onclick = () => manage(review?.schedules ? "merge" : "restore");
    void load();
};
