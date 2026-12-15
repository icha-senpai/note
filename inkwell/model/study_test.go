// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/dejavu"
	"github.com/icha-senpai/note/third_party/forks/dejavu/cloud"
	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
	"github.com/icha-senpai/note/third_party/forks/eventbus"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/riff"
	"github.com/vmihailenco/msgpack/v5"
)

func TestStudySnapshotCompatibility(t *testing.T) {
	file := entity.NewFile("/storage/riff/logs/202601.msgpack", 42, 1700000000123)
	file.Chunks = []string{"first"}
	if !file.ValidID() {
		t.Fatal("legacy snapshot refused")
	}
	file.ID = file.StudyID()
	if !file.ValidID() || file.ID == "" {
		t.Fatal("current snapshot refused")
	}
	file.Chunks[0] = "second"
	if file.ValidID() {
		t.Fatal("same-time content substitution not detected")
	}
	file.Path = "/notebook/document.sy"
	if file.StudyID() != "" {
		t.Fatal("changed document object format")
	}
}

func TestStudyDivergentReviewPreview(t *testing.T) {
	files := func(month string, logs ...riff.Log) map[string][]byte {
		raw, err := msgpack.Marshal(logs)
		if err != nil {
			t.Fatal(err)
		}
		return map[string][]byte{"logs/" + month + ".msgpack": raw}
	}
	same := riff.Log{ID: ast.NewNodeID(), CardID: ast.NewNodeID(), Rating: riff.Good}
	old := same
	old.ID = ast.NewNodeID()
	corrected := old
	corrected.Rating = riff.Hard
	live := files("202610", same, corrected, riff.Log{ID: ast.NewNodeID()})
	backup := files("202611", old, same, riff.Log{ID: ast.NewNodeID()})
	diff, err := compareStudyReviews(live, backup)
	if err != nil || *diff != (StudyReviewDiff{Unchanged: 1, Changed: 1, BackupOnly: 1, LiveOnly: 1}) {
		t.Fatal(diff, err)
	}
	if _, err := mergeStudyFiles(live, backup, "live"); err == nil {
		t.Fatal("merged conflicting versions of a review")
	}
	extended, err := msgpack.Marshal([]map[string]any{{"ID": ast.NewNodeID(), "CardID": same.CardID, "Rating": riff.Good, "future": "retain"}})
	if err != nil {
		t.Fatal(err)
	}
	merged, err := mergeStudyFiles(live, map[string][]byte{"logs/202610.msgpack": extended}, "live")
	if err != nil || !bytes.Contains(merged["logs/202610.msgpack"], []byte("retain")) {
		t.Fatal("lost unknown log metadata", err)
	}
}

func TestStudyOfflineReconciliation(t *testing.T) {
	for _, backend := range []string{"folder", "webdav", "s3"} {
		t.Run(backend, func(t *testing.T) {
			f := setupFileOperationTest(t)
			Conf.Flashcard, Conf.Sync = conf.NewFlashcard(), conf.NewSync()
			old, review, skip := Decks, reviewCardCache, skipCardCache
			t.Cleanup(func() { Decks, reviewCardCache, skipCardCache = old, review, skip })
			LoadFlashcards()
			d, err := CreateDeck("Offline")
			must := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			must(err)
			id := ast.NewNodeID()
			d.AddCard(id, f.childID)
			must(d.Save())
			other := t.TempDir()
			dir := filepath.Join(other, "storage", "riff")
			must(os.CopyFS(other, os.DirFS(util.DataDir)))
			peer, err := riff.LoadDeck(dir, d.ID, Conf.Flashcard.RequestRetention, Conf.Flashcard.MaximumInterval, Conf.Flashcard.Weights)
			must(err)
			for _, deck := range []*riff.Deck{d, peer} {
				rating := riff.Good
				if deck == peer {
					rating = riff.Hard
				}
				log := deck.Review(id, rating)
				must(deck.Save())
				must(deck.SaveLog(log))
			}
			instant := time.Now().Truncate(time.Second)
			for _, root := range []string{dir, getRiffDir()} {
				must(filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
					if err != nil || info.IsDir() {
						return err
					}
					return os.Chtimes(path, instant, instant)
				}))
			}
			_, liveRev, err := studyFiles()
			must(err)
			_, remoteRev, err := readStudyFiles(dir, true)
			must(err)
			provider := syncFixture(t, backend)
			ctx := map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone}
			repo := func(data, device string) *dejavu.Repo {
				base := t.TempDir()
				r, err := dejavu.NewRepo(data, filepath.Join(base, "repo"), filepath.Join(base, "history"), filepath.Join(base, "temp"), device, "test", "windows", bytes.Repeat([]byte{3}, 32), nil, provider())
				must(err)
				_, err = r.Index("Offline reviews", true, ctx)
				must(err)
				return r
			}
			sender := repo(other, "remote")
			_, err = sender.SyncUpload(ctx)
			must(err)
			receiver := repo(util.DataDir, "local")
			receiver.BeforeSyncUpload = checkStudyUpload
			if _, err = receiver.SyncUpload(ctx); err == nil || !strings.Contains(err.Error(), "remote study files changed") {
				t.Fatal("upload replaced unseen reviews", err)
			}
			manual := backend == "webdav"
			receiver.BeforeSyncCheckout = preserveStudySync(receiver, manual)
			if manual {
				_, _, err = receiver.SyncDownload(ctx)
			} else {
				_, _, err = receiver.Sync(ctx)
			}
			must(err)
			LoadFlashcards()
			run := func(req StudyRequest) *StudyResult {
				t.Helper()
				res, err := Study(req)
				must(err)
				return res
			}
			active := run(StudyRequest{Action: "inventory"})
			generations := map[string]string{}
			for _, b := range run(StudyRequest{Action: "backups"}).Backups {
				generations[b.Revision] = b.ID
			}
			if generations[liveRev] == "" || generations[remoteRev] == "" {
				t.Fatal("missing pre-sync generation", generations, liveRev, remoteRev)
			}
			source := generations[remoteRev]
			if active.Revision == remoteRev || manual {
				source = generations[liveRev]
			}
			req := StudyRequest{Action: "preview_merge", Revision: active.Revision, BackupID: source, Schedules: "live"}
			preview := run(req)
			if preview.MergedReviews != 2 || preview.ReviewDiff.BackupOnly != 1 {
				t.Fatal("incorrect union", preview)
			}
			req.Plan, req.Action, req.Schedules = preview.Plan, "merge", "backup"
			if _, err := Study(req); err == nil {
				t.Fatal("accepted unreviewed schedule switch")
			}
			req.Schedules = "live"
			merged := run(req)
			if merged.Revision != preview.MergedRevision || merged.Previous.Revision != active.Revision || merged.StoredReviews != 2 {
				t.Fatal("merge lost generation", merged)
			}
			if _, err := Study(req); err == nil {
				t.Fatal("accepted stale merge")
			}
			undo := StudyRequest{Action: "preview_restore", Revision: merged.Revision, BackupID: merged.Previous.ID}
			undo.Plan = run(undo).Plan
			undo.Action = "restore"
			if run(undo).Revision != active.Revision {
				t.Fatal("undo did not recover exact pre-merge bytes")
			}
		})
	}
}

func TestStudyBackupRollbackAndLegacySync(t *testing.T) {
	for _, backend := range []string{"folder", "webdav", "s3"} {
		t.Run(backend, func(t *testing.T) { checkStudySync(t, syncFixture(t, backend)) })
	}
}

func checkStudySync(t *testing.T, provider func() cloud.Cloud) {
	f := setupFileOperationTest(t)
	Conf.Flashcard, Conf.Sync = conf.NewFlashcard(), conf.NewSync()
	old, review, skip := Decks, reviewCardCache, skipCardCache
	t.Cleanup(func() { Decks, reviewCardCache, skipCardCache = old, review, skip })
	LoadFlashcards()
	d, err := CreateDeck("Preserved")
	if err != nil {
		t.Fatal(err)
	}
	id := ast.NewNodeID()
	d.AddCard(id, f.childID)
	if err = d.Save(); err != nil {
		t.Fatal(err)
	}
	run := func(req StudyRequest) *StudyResult {
		t.Helper()
		res, e := Study(req)
		if e != nil {
			t.Fatal(req.Action, e)
		}
		return res
	}
	first := run(StudyRequest{Action: "inventory"})
	b := run(StudyRequest{Action: "backup", Name: "Before review", Revision: first.Revision}).Backup
	if b.Cards != 1 || b.Reviews != 0 {
		t.Fatal(b)
	}
	// A legacy writer knows only the native deck, cards and monthly logs.
	legacy, err := riff.LoadDeck(getRiffDir(), d.ID, Conf.Flashcard.RequestRetention, Conf.Flashcard.MaximumInterval, Conf.Flashcard.Weights)
	if err != nil {
		t.Fatal(err)
	}
	log := legacy.Review(id, riff.Good)
	if err = legacy.Save(); err != nil {
		t.Fatal(err)
	}
	if err = legacy.SaveLog(log); err != nil {
		t.Fatal(err)
	}
	LoadFlashcards()
	now := run(StudyRequest{Action: "inventory"})
	req := StudyRequest{Action: "preview_restore", Revision: now.Revision, BackupID: b.ID}
	plan := run(req)
	if plan.ChangedSchedules != 1 || now.StoredReviews != 1 {
		t.Fatal(plan)
	}
	req.Action, req.Plan = "restore", plan.Plan
	after := run(req)
	if after.Revision != first.Revision || after.Previous.Revision != now.Revision || Decks[d.ID].GetCard(id).GetReps() != 0 {
		t.Fatal("rollback did not restore baseline")
	}
	if _, e := Study(req); e == nil {
		t.Fatal("accepted stale restore")
	}
	req = StudyRequest{Action: "preview_restore", Revision: first.Revision, BackupID: after.Previous.ID}
	req.Plan = run(req).Plan
	req.Action = "restore"
	if back := run(req); back.Revision != now.Revision || back.StoredReviews != 1 || Decks[d.ID].GetCard(id).GetReps() != 1 {
		t.Fatal("lost review on undo")
	}
	ctx := map[string]any{eventbus.CtxPushMsg: eventbus.CtxPushMsgToNone}
	repository := func(data, device string) *dejavu.Repo {
		base := t.TempDir()
		repo, e := dejavu.NewRepo(data, filepath.Join(base, "repo"), filepath.Join(base, "history"), filepath.Join(base, "temp"), device, "test", "windows", bytes.Repeat([]byte{3}, 32), nil, provider())
		if e != nil {
			t.Fatal(e)
		}
		if _, e = repo.Index("Study", true, ctx); e != nil {
			t.Fatal(e)
		}
		return repo
	}
	sender := repository(util.DataDir, "study")
	up, e := sender.PreviewSync(ctx)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = sender.SyncUploadChecked(ctx, up); e != nil {
		t.Fatal(e)
	}
	dest := t.TempDir()
	dir := filepath.Join(dest, "storage", "riff")
	if e = os.MkdirAll(dir, 0700); e != nil {
		t.Fatal(e)
	}
	seed, e := os.ReadFile(filepath.Join(getRiffDir(), d.ID+".deck"))
	if e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(filepath.Join(dir, d.ID+".deck"), seed, 0600); e != nil {
		t.Fatal(e)
	}
	receiver := repository(dest, "legacy")
	down, e := receiver.PreviewSync(ctx)
	if e != nil {
		t.Fatal(e)
	}
	if _, _, e = receiver.SyncDownloadChecked(ctx, down); e != nil {
		t.Fatal(e)
	}
	_, synced, e := readStudyFiles(dir, true)
	if e != nil || synced != now.Revision {
		t.Fatal("legacy sync lost study data", e)
	}
	received, e := riff.LoadDeck(dir, d.ID, Conf.Flashcard.RequestRetention, Conf.Flashcard.MaximumInterval, Conf.Flashcard.Weights)
	if e != nil || received.GetCard(id).GetReps() != 1 {
		t.Fatal("legacy reader lost schedule", e)
	}
	if e = os.WriteFile(filepath.Join(studyBackupDir(), b.ID, "riff", d.ID+".cards"), []byte("damaged"), 0600); e != nil {
		t.Fatal(e)
	}
	if _, e = Study(StudyRequest{Action: "preview_restore", Revision: now.Revision, BackupID: b.ID}); e == nil {
		t.Fatal("accepted damaged backup")
	}
	if run(StudyRequest{Action: "inventory"}).Revision != now.Revision {
		t.Fatal("damaged backup affected live files")
	}
}

func TestStudyMembershipRollbackAndReset(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Flashcard, Conf.Sync = conf.NewFlashcard(), conf.NewSync()
	old, review, skip := Decks, reviewCardCache, skipCardCache
	t.Cleanup(func() { Decks, reviewCardCache, skipCardCache = old, review, skip })
	LoadFlashcards()
	d, err := CreateDeck("Research")
	if err != nil {
		t.Fatal(err)
	}
	id := ast.NewNodeID()
	d.AddCard(id, f.childID)
	log := d.Review(id, riff.Good)
	if err = d.Save(); err != nil {
		t.Fatal(err)
	}
	if err = d.SaveLog(log); err != nil {
		t.Fatal(err)
	}
	_, baseline, err := studyFiles()
	if err != nil {
		t.Fatal(err)
	}
	source := filepath.Join(util.DataDir, f.box.ID, f.sourcePath)
	before, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	check := func() {
		t.Helper()
		if _, rev, e := studyFiles(); e != nil || rev != baseline {
			t.Fatal("study files changed", e)
		}
		if data, e := os.ReadFile(source); e != nil || !bytes.Equal(before, data) {
			t.Fatal("source changed", e)
		}
		if card := Decks[d.ID].GetCard(id); card == nil || card.GetReps() != 1 {
			t.Fatal("reviewed card lost in memory")
		}
		if _, e := os.Stat(studyJournalPath()); !os.IsNotExist(e) {
			t.Fatal("pending recovery", e)
		}
	}
	remove := &Operation{Action: "removeFlashcards", BlockIDs: []string{f.childID}, DeckID: d.ID}
	stale := *remove
	stale.ExpectedSchedule = "older review"
	if err = PerformTxSync(&Transaction{DoOperations: []*Operation{&stale}}); err == nil {
		t.Fatal("stale removal accepted")
	}
	check()
	if err = ResetPreviewedFlashcards("deck", d.ID, d.ID, previewRevision(d.ID, nil)); err == nil {
		t.Fatal("reset accepted after card added")
	}
	check()
	add := &Operation{Action: "addFlashcards", BlockIDs: []string{f.sourceID}, DeckID: d.ID}
	bad := &Operation{Action: "addFlashcards", BlockIDs: []string{ast.NewNodeID()}, DeckID: d.ID}
	if err = PerformTxSync(&Transaction{DoOperations: []*Operation{remove, add, bad}}); err == nil {
		t.Fatal("missing source accepted")
	}
	check()
	if runtime.GOOS == "windows" {
		// Windows denies replacement of this open file after the document
		// and .cards writes have succeeded.
		held, e := os.Open(filepath.Join(getRiffDir(), d.ID+".deck"))
		if e != nil {
			t.Fatal(e)
		}
		time.Sleep(3 * time.Millisecond)
		err = PerformTxSync(&Transaction{DoOperations: []*Operation{remove, add}})
		held.Close()
		if err == nil {
			t.Fatal("expected a sharing violation")
		}
		check()
	}
	tx := &Transaction{m: &sync.Mutex{}}
	if err = tx.begin(); err != nil {
		t.Fatal(err)
	}
	if e := tx.doAddFlashcards(add); e != nil {
		tx.rollback()
		t.Fatal(e)
	}
	if err = tx.study.install(); err != nil {
		tx.rollback()
		t.Fatal(err)
	}
	// Restart after all replacements but before the commit marker.
	tx.study.journaled = false
	tx.rollback()
	LoadFlashcards()
	check()
	if err = ResetFlashcards("deck", d.ID, d.ID, nil); err != nil {
		t.Fatal(err)
	}
	got, err := Study(StudyRequest{Action: "history", CardID: id})
	if err != nil || len(got.Reviews) != 1 || got.Reviews[0].ID != log.ID || Decks[d.ID].GetCard(id).GetReps() != 0 {
		t.Fatal("reset detached history", err)
	}
	if data, e := os.ReadFile(source); e != nil || !bytes.Equal(before, data) {
		t.Fatal("reset rewrote document", e)
	}
	tx = &Transaction{m: &sync.Mutex{}}
	if err = tx.begin(); err != nil {
		t.Fatal(err)
	}
	if e := tx.doAddFlashcards(add); e != nil {
		tx.rollback()
		t.Fatal(e)
	}
	if err = tx.study.install(); err != nil {
		tx.rollback()
		t.Fatal(err)
	}
	competing := append(bytes.Clone(before), '\n')
	if err = os.WriteFile(source, competing, 0600); err != nil {
		tx.rollback()
		t.Fatal(err)
	}
	if err = tx.study.finalize(); err == nil {
		t.Fatal("committed over competing edit")
	}
	tx.rollback()
	if err = recoverStudyMutation(); err == nil {
		t.Fatal("ignored recovery conflict")
	}
	if data, e := os.ReadFile(source); e != nil || !bytes.Equal(competing, data) {
		t.Fatal("overwrote competing edit", e)
	}
	if _, e := Study(StudyRequest{Action: "inventory"}); e == nil {
		t.Fatal("reported consistent inventory during conflict")
	}
}

func TestCheckedReviewAndCorrection(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Flashcard, Conf.Sync = conf.NewFlashcard(), conf.NewSync()
	old, review, skip := Decks, reviewCardCache, skipCardCache
	t.Cleanup(func() { Decks, reviewCardCache, skipCardCache = old, review, skip })
	LoadFlashcards()
	d, err := CreateDeck("Two readers")
	if err != nil {
		t.Fatal(err)
	}
	a, b := ast.NewNodeID(), ast.NewNodeID()
	d.AddCard(a, f.childID)
	d.AddCard(b, f.sourceID)
	if err = d.Save(); err != nil {
		t.Fatal(err)
	}
	card := func(id string) *StudyCard {
		t.Helper()
		r, e := Study(StudyRequest{Action: "cards", CardID: id})
		if e != nil || len(r.Cards) != 1 || r.Cards[0].ScheduleRevision == "" {
			t.Fatal("schedule unavailable", e)
		}
		return r.Cards[0]
	}
	first, second := card(a), card(b)
	rate := func(expected string, correction bool) (string, error) {
		return ReviewCurrentFlashcard(d.ID, a, riff.Good, []string{a, b}, expected, correction)
	}
	after, err := rate(first.ScheduleRevision, false)
	if err != nil || after != card(a).ScheduleRevision {
		t.Fatal("review did not match persisted schedule", err)
	}
	other := StudyRequest{Action: "review", DeckID: d.ID, CardID: b, Rating: 2, ScheduleRevision: second.ScheduleRevision}
	if _, err = Study(other); err != nil {
		t.Fatal("unrelated review blocked", err)
	}
	_, before, _ := studyFiles()
	if _, err = rate(first.ScheduleRevision, false); err == nil {
		t.Fatal("duplicate rating")
	}
	if _, err = Study(other); err == nil {
		t.Fatal("duplicate independent review")
	}
	if _, got, e := studyFiles(); e != nil || got != before {
		t.Fatal("rejected input changed study files", e)
	}
	corrected, err := ReviewCurrentFlashcard(d.ID, a, riff.Hard, []string{a, b}, after, true)
	if err != nil {
		t.Fatal("correction unavailable", err)
	}
	if c := card(a); c.Reps != 1 || c.Reviews != 2 || c.ScheduleRevision != corrected {
		t.Fatal("correction advanced twice", c)
	}
	// Another writer changes only the saved due time, leaving the session cache intact.
	external := Decks[d.ID]
	external.GetCard(a).SetDue(time.Now().Add(48 * time.Hour))
	if err = external.Save(); err != nil {
		t.Fatal(err)
	}
	_, before, _ = studyFiles()
	if _, err = rate(corrected, true); err == nil {
		t.Fatal("overwrote another writer's schedule")
	}
	if err = ReviewFlashcard(d.ID, a, riff.Easy, []string{a, b}); err == nil {
		t.Fatal("legacy cached correction overwrote a new schedule")
	}
	if _, got, e := studyFiles(); e != nil || got != before {
		t.Fatal("conflict rewrote study files", e)
	}
	latest := card(a)
	LoadFlashcards()
	if _, err = rate(latest.ScheduleRevision, true); err == nil {
		t.Fatal("missing correction became a fresh rating")
	}
	if _, err = rate(latest.ScheduleRevision, false); err != nil || card(a).Reps != 2 {
		t.Fatal("refreshed rating failed", err)
	}
	reset := &CardReset{CardID: a, ScheduleRevision: latest.ScheduleRevision}
	if err = ResetCurrentFlashcard(d.ID, f.childID, reset); err == nil || card(a).Reps != 2 {
		t.Fatal("stale reset accepted")
	}
	reset.ScheduleRevision = card(a).ScheduleRevision
	if err = ResetCurrentFlashcard(d.ID, f.childID, reset); err != nil || reset.ScheduleRevision != card(a).ScheduleRevision {
		t.Fatal("reset revision mismatch", err)
	}
	if _, err = rate(reset.ScheduleRevision, false); err != nil || card(a).Reps != 1 {
		t.Fatal("cannot rate after reset", err)
	}
}

func TestStudyDeckDeletionRollback(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("requires Windows file sharing semantics")
	}
	f := setupFileOperationTest(t)
	Conf.Flashcard, Conf.Sync = conf.NewFlashcard(), conf.NewSync()
	old, review, skip := Decks, reviewCardCache, skipCardCache
	t.Cleanup(func() { Decks, reviewCardCache, skipCardCache = old, review, skip })
	LoadFlashcards()
	d, err := CreateDeck("Field notes")
	if err != nil {
		t.Fatal(err)
	}
	if err = PerformTxSync(&Transaction{DoOperations: []*Operation{{Action: "addFlashcards", DeckID: d.ID, BlockIDs: []string{f.childID}}}}); err != nil {
		t.Fatal(err)
	}
	d = Decks[d.ID]
	revision := previewRevision(d.ID, d.GetCardsByBlockIDs(d.GetBlockIDs()))
	if RemovePreviewedDeck(d.ID, "Old name", revision) == nil || RemovePreviewedDeck(d.ID, d.Name, "stale") == nil {
		t.Fatal("stale confirmation accepted")
	}
	files := map[string][]byte{}
	for _, path := range []string{filepath.Join(util.DataDir, f.box.ID, f.sourcePath), filepath.Join(getRiffDir(), d.ID+".cards"), filepath.Join(getRiffDir(), d.ID+".deck")} {
		files[path], err = os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
	}
	held, err := os.Open(filepath.Join(getRiffDir(), d.ID+".deck"))
	if err != nil {
		t.Fatal(err)
	}
	err = RemovePreviewedDeck(d.ID, d.Name, revision)
	held.Close()
	if err == nil || Decks[d.ID] == nil {
		t.Fatal("locked metadata should prevent deletion")
	}
	for path, before := range files {
		if after, e := os.ReadFile(path); e != nil || !bytes.Equal(before, after) {
			t.Fatal("incomplete rollback", path, e)
		}
	}
	if err = RemovePreviewedDeck(d.ID, d.Name, revision); err != nil {
		t.Fatal(err)
	}
	LoadFlashcards()
	if Decks[d.ID] != nil {
		t.Fatal("deleted deck returned")
	}
	for path := range files {
		if filepath.Ext(path) == ".sy" {
			if data, e := os.ReadFile(path); e != nil || bytes.Contains(data, []byte(d.ID)) {
				t.Fatal("membership not cleared", e)
			}
		} else if _, e := os.Stat(path); !os.IsNotExist(e) {
			t.Fatal("deck file survived", path)
		}
	}
}

func TestStudyDeckRenameFailureAndRetry(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("requires Windows file sharing semantics")
	}
	setupFileOperationTest(t)
	Conf.Flashcard, Conf.Sync = conf.NewFlashcard(), conf.NewSync()
	old, review, skip := Decks, reviewCardCache, skipCardCache
	t.Cleanup(func() { Decks, reviewCardCache, skipCardCache = old, review, skip })
	LoadFlashcards()
	deck, err := CreateDeck("Before")
	if err != nil {
		t.Fatal(err)
	}
	updated := deck.Updated
	held, err := os.Open(filepath.Join(getRiffDir(), deck.ID+".deck"))
	if err != nil {
		t.Fatal(err)
	}
	err = RenameDeck(deck.ID, "After")
	held.Close()
	if err == nil || deck.Name != "Before" || deck.Updated != updated {
		t.Fatal("failed rename changed live deck metadata", err, deck.Name, deck.Updated)
	}
	if err = RenameDeck(deck.ID, "After"); err != nil || deck.Name != "After" {
		t.Fatal("retry did not rename deck", err)
	}
}

func TestReviewFailurePreservesScheduleAndRetry(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Flashcard, Conf.Sync = conf.NewFlashcard(), conf.NewSync()
	old, review, skip := Decks, reviewCardCache, skipCardCache
	t.Cleanup(func() { Decks, reviewCardCache, skipCardCache = old, review, skip })
	LoadFlashcards()
	deck, err := CreateDeck("Retry")
	if err != nil {
		t.Fatal(err)
	}
	id := ast.NewNodeID()
	deck.AddCard(id, f.childID)
	if err = deck.Save(); err != nil {
		t.Fatal(err)
	}
	if err = ReviewFlashcard(deck.ID, id, riff.Good, nil); err != nil {
		t.Fatal(err)
	}
	first, err := Study(StudyRequest{Action: "history", CardID: id})
	if err != nil || len(first.Reviews) != 1 {
		t.Fatal(first, err)
	}
	logPath := filepath.Join(getRiffDir(), "logs", time.Unix(first.Reviews[0].Reviewed, 0).Format("200601")+".msgpack")
	if runtime.GOOS == "windows" {
		held, e := os.Open(logPath)
		if e != nil {
			t.Fatal(e)
		}
		err = ReviewFlashcard(deck.ID, id, riff.Easy, nil)
		held.Close()
		if err == nil {
			t.Fatal("expected locked log to reject review")
		}
		_, rev, e := readStudyFiles(getRiffDir(), true)
		if e != nil || rev != first.Revision || Decks[deck.ID].GetCard(id).GetReps() != 1 {
			t.Fatal("history failure advanced schedule", e)
		}
	}
	if err = ReviewFlashcard(deck.ID, id, riff.Hard, nil); err != nil {
		t.Fatal(err)
	}
	got, err := Study(StudyRequest{Action: "history", CardID: id})
	if err != nil || len(got.Reviews) != 2 || Decks[deck.ID].GetCard(id).GetReps() != 2 {
		t.Fatal("retry did not apply exactly once", got, err)
	}
	if err = os.WriteFile(logPath, []byte{0xc1}, 0600); err != nil {
		t.Fatal(err)
	}
	_, before, _ := studyFiles()
	if err = ReviewFlashcard(deck.ID, id, riff.Easy, nil); err == nil {
		t.Fatal("overwrote malformed review history")
	}
	if _, after, e := studyFiles(); e != nil || before != after {
		t.Fatal("rejected review changed study files", e)
	}
}

func TestStudyInterruptedSwitch(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Flashcard = conf.NewFlashcard()
	old, review, skip := Decks, reviewCardCache, skipCardCache
	t.Cleanup(func() { Decks, reviewCardCache, skipCardCache = old, review, skip })
	LoadFlashcards()
	d, err := CreateDeck("Recovery")
	if err != nil {
		t.Fatal(err)
	}
	card := ast.NewNodeID()
	d.AddCard(card, f.childID)
	if err = d.Save(); err != nil {
		t.Fatal(err)
	}
	files, rev, err := studyFiles()
	if err != nil {
		t.Fatal(err)
	}
	pending := filepath.Join(studyBackupDir(), ".pending")
	if err = os.MkdirAll(pending, 0700); err != nil {
		t.Fatal(err)
	}
	before := &StudyBackup{Version: 1, ID: ast.NewNodeID(), Revision: rev, Cards: 1}
	if err = writeStudyManifest(pending, before); err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(getRiffDir(), filepath.Join(pending, "riff")); err != nil {
		t.Fatal(err)
	}
	LoadFlashcards()
	if _, got, e := studyFiles(); e != nil || got != rev || Decks[d.ID].GetCard(card) == nil {
		t.Fatal("restart did not reopen original generation", e)
	}
	d = Decks[d.ID]
	d.AddCard(ast.NewNodeID(), f.sourceID)
	if err = d.Save(); err != nil {
		t.Fatal(err)
	}
	modified, _, err := studyFiles()
	if err != nil {
		t.Fatal(err)
	}
	if _, err = studyScheduleDiff(modified, files); err == nil {
		t.Fatal("restore would orphan a new card")
	}
}

func TestStudyIndexMigrationPreservesLaterReviews(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Flashcard, Conf.Sync = conf.NewFlashcard(), conf.NewSync()
	old, review, skip := Decks, reviewCardCache, skipCardCache
	t.Cleanup(func() { Decks, reviewCardCache, skipCardCache = old, review, skip })
	LoadFlashcards()
	d, err := CreateDeck("Activity")
	if err != nil {
		t.Fatal(err)
	}
	id := ast.NewNodeID()
	d.AddCard(id, f.childID)
	d.AddCard(ast.NewNodeID(), f.sourceID)
	if err = d.Save(); err != nil {
		t.Fatal(err)
	}
	if err = ReviewFlashcard(d.ID, id, riff.Good, nil); err != nil {
		t.Fatal(err)
	}
	run := func(req StudyRequest) *StudyResult {
		t.Helper()
		res, e := Study(req)
		if e != nil {
			t.Fatal(req.Action, e)
		}
		return res
	}
	initial := run(StudyRequest{Action: "activity"})
	if initial.Activity.New != 1 || initial.Activity.Reviews != 1 || initial.Index.Version != 1 {
		t.Fatal(initial)
	}
	req := StudyRequest{Action: "preview_migration", Revision: initial.Revision}
	req.Plan = run(req).Plan
	req.Action = "migrate"
	if err = os.WriteFile(studyBackupDir()+".test", []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" {
		// A blocked backup directory must not activate the index.
		if err = os.Rename(studyBackupDir(), studyBackupDir()+".saved"); err != nil {
			t.Fatal(err)
		}
		if err = os.Rename(studyBackupDir()+".test", studyBackupDir()); err != nil {
			t.Fatal(err)
		}
		if _, e := Study(req); e == nil {
			t.Fatal("activated without backup")
		}
		if err = os.Rename(studyBackupDir(), studyBackupDir()+".test"); err != nil {
			t.Fatal(err)
		}
		if err = os.Rename(studyBackupDir()+".saved", studyBackupDir()); err != nil {
			t.Fatal(err)
		}
	}
	migrated := run(req)
	if migrated.Backup.Revision != initial.Revision || migrated.Index.BackupID != migrated.Backup.ID {
		t.Fatal(migrated)
	}
	indexed := run(StudyRequest{Action: "activity", Days: 7})
	if !indexed.Index.Current || len(indexed.Activity.History) != 7 || indexed.Activity.History[0].Good != 1 || indexed.Revision != initial.Revision {
		t.Fatal(indexed)
	}
	req = StudyRequest{Action: "preview_rollback", Revision: initial.Revision}
	req.Plan = run(req).Plan
	req.Action = "rollback_migration"
	if err = ReviewFlashcard(d.ID, id, riff.Again, nil); err != nil {
		t.Fatal(err)
	}
	if _, e := Study(req); e == nil {
		t.Fatal("accepted stale downgrade")
	}
	live := run(StudyRequest{Action: "activity", CardID: id})
	if live.Index.Current || live.Activity.New != 0 || live.Activity.Reviews != 2 {
		t.Fatal(live)
	}
	run(StudyRequest{Action: "refresh_index", Revision: live.Revision})
	if !run(StudyRequest{Action: "activity"}).Index.Current {
		t.Fatal("index not refreshed")
	}
	if err = os.WriteFile(studyIndexPath(), []byte("damaged"), 0600); err != nil {
		t.Fatal(err)
	}
	fallback := run(StudyRequest{Action: "activity"})
	if !fallback.Index.Damaged || fallback.Index.Current || fallback.Activity.Reviews != 2 {
		t.Fatal("damaged index hid native history")
	}
	if _, e := Study(StudyRequest{Action: "refresh_index", Revision: live.Revision}); e == nil {
		t.Fatal("overwrote damaged index")
	}
	req.Revision = live.Revision
	req.Action = "preview_rollback"
	req.Plan = run(req).Plan
	req.Action = "rollback_migration"
	run(req)
	final := run(StudyRequest{Action: "activity"})
	if final.Index.Version != 1 || final.Activity.Reviews != 2 || final.Revision != live.Revision {
		t.Fatal(final)
	}
}

func TestStudyCalendarBoundaries(t *testing.T) {
	today := time.Date(2026, time.December, 31, 23, 59, 59, 0, time.Local)
	a := newStudyActivity(7, today)
	for _, delta := range []int{-1, 0, 1, 6, 7} {
		a.recordCard(&StudyCard{State: riff.Review, Due: today.AddDate(0, 0, delta).UTC()})
	}
	a.recordCard(&StudyCard{State: riff.New})
	a.recordReview(&riff.Log{Rating: riff.Good, Reviewed: today.AddDate(0, 0, -7).Unix()})
	a.recordReview(&riff.Log{Rating: riff.Easy, Reviewed: today.AddDate(0, 0, -6).Unix()})
	a.recordReview(&riff.Log{Rating: riff.Again, Reviewed: today.Unix()})
	if a.New != 1 || a.Overdue != 1 || a.Forecast[0].Due != 1 || a.Forecast[1].Date != "2027-01-01" || a.Forecast[1].Due != 1 || a.Forecast[6].Due != 1 {
		t.Fatal(a)
	}
	if a.Reviews != 2 || a.ActiveDays != 2 || a.History[0].Again != 1 || a.History[6].Easy != 1 {
		t.Fatal(a)
	}
}

func TestStudyReloadAndHistory(t *testing.T) {
	f := setupFileOperationTest(t)
	Conf.Flashcard = conf.NewFlashcard()
	old, review, skip := Decks, reviewCardCache, skipCardCache
	t.Cleanup(func() { Decks, reviewCardCache, skipCardCache = old, review, skip })
	LoadFlashcards()
	d, err := CreateDeck("Study")
	if err != nil {
		t.Fatal(err)
	}
	id := ast.NewNodeID()
	d.AddCard(id, f.childID)
	card := d.GetCard(id)
	reviewCardCache[id], skipCardCache[id] = card.Clone(), card.Clone()
	due := time.Now().Add(72 * time.Hour).Truncate(time.Second)
	card.SetDue(due)
	if err = d.Save(); err != nil {
		t.Fatal(err)
	}
	for i := range 51 {
		if err = d.SaveLog(&riff.Log{ID: ast.NewNodeID(), CardID: id, Rating: riff.Good, Reviewed: 1700000000 + int64(i)}); err != nil {
			t.Fatal(err)
		}
	}
	LoadFlashcards()
	if len(reviewCardCache)+len(skipCardCache) != 0 {
		t.Fatal("stale session survived reload")
	}
	cards, err := Study(StudyRequest{Action: "cards"})
	if err != nil || len(cards.Cards) != 1 || !cards.Cards[0].Due.Equal(due) || cards.Cards[0].Reviews != 51 {
		t.Fatal(cards, err)
	}
	req := StudyRequest{Action: "history", CardID: id, Revision: cards.Revision}
	for _, source := range []string{f.box.ID, f.sourceID, f.childID} {
		filter := req
		filter.SourceID = source
		first, err := Study(filter)
		if err != nil || first.Total != 51 || first.SourceScan == "" {
			t.Fatal(first, err)
		}
		filter.Page = 2
		if _, err := Study(filter); err == nil {
			t.Fatal("accepted unbound continuation")
		}
		filter.SourceScan = first.SourceScan
		if last, err := Study(filter); err != nil || len(last.Reviews) != 1 {
			t.Fatal(last, err)
		}
		filter.SourceID = ast.NewNodeID()
		if _, err := Study(filter); err == nil {
			t.Fatal("changed source between pages")
		}
	}
	page, err := Study(req)
	if err != nil || page.NextPage != 2 || len(page.Reviews) != 50 || page.Reviews[0].Reviewed != 1700000050 {
		t.Fatal(page, err)
	}
	req.Page = 2
	last, err := Study(req)
	if err != nil || len(last.Reviews) != 1 || last.Reviews[0].Reviewed != 1700000000 {
		t.Fatal(last, err)
	}
	if err = d.SaveLog(&riff.Log{ID: ast.NewNodeID(), CardID: ast.NewNodeID(), Rating: riff.Easy, Reviewed: 1700000060}); err != nil {
		t.Fatal(err)
	}
	if _, err = Study(req); err == nil {
		t.Fatal("accepted a stale history page")
	}
	summary, err := Study(StudyRequest{Action: "inventory"})
	if err != nil || summary.UnlinkedReviews != 1 || summary.StoredReviews != 52 {
		t.Fatal(summary, err)
	}
	if err = os.WriteFile(filepath.Join(getRiffDir(), "logs", "200001.msgpack"), []byte{0xc1}, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = Study(StudyRequest{Action: "inventory"}); err == nil {
		t.Fatal("reported partial history as complete")
	}
}
