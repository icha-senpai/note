// Scribli - Refactor your thinking
// Copyright (c) 2020-present, Scribli
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

package model

import (
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/icha-senpai/note/inkwell/sql"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/logging"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
	"github.com/icha-senpai/note/third_party/forks/riff"
	"github.com/open-spaced-repetition/go-fsrs/v3"
)

// Sync reloads the decks before clearing the storage flag. Never wait for it
// while holding the lock that reload needs.
func lockStudyDecks() {
	for {
		waitForSyncingStorages()
		deckLock.Lock()
		if !isSyncingStorages() {
			return
		}
		deckLock.Unlock()
	}
}

func GetFlashcardsByBlockIDs(blockIDs []string) (ret []*Block) {
	lockStudyDecks()
	defer deckLock.Unlock()

	ret = []*Block{}
	deck := Decks[builtinDeckID]
	if nil == deck {
		return
	}

	cards := deck.GetCardsByBlockIDs(blockIDs)
	blocks, _, _ := getCardsBlocks(cards, 1, math.MaxInt, nil)

	for _, blockID := range blockIDs {
		found := false
		for _, block := range blocks {
			if blockID == block.ID {
				found = true
				ret = append(ret, block)
				break
			}
		}
		if !found {
			ret = append(ret, &Block{
				ID:      blockID,
				Content: Conf.Language(180),
			})
		}
	}
	return
}

type SetFlashcardDueTime struct {
	ID  string `json:"id"`
	Due string `json:"due"`
}

func SetFlashcardsDueTime(cardDues []*SetFlashcardDueTime) (err error) {
	// Add internal Inkwell API `/api/riff/batchSetRiffCardsDueTime`

	lockStudyDecks()
	defer deckLock.Unlock()

	deck := Decks[builtinDeckID]
	if nil == deck {
		return
	}

	for _, cardDue := range cardDues {
		card := deck.GetCard(cardDue.ID)
		if nil == card {
			continue
		}

		due, parseErr := time.ParseInLocation("20060102150405", cardDue.Due, time.Local)
		if nil != parseErr {
			logging.LogErrorf("parse due time [%s] failed: %s", cardDue.Due, err)
			err = parseErr
			return
		}

		card.SetDue(due)
	}

	if err = deck.Save(); err != nil {
		logging.LogErrorf("save deck [%s] failed: %s", builtinDeckID, err)
	}
	return
}

func ResetFlashcards(typ, id, deckID string, blockIDs []string) error {
	return resetFlashcards(typ, id, deckID, blockIDs, nil, "")
}

func ResetPreviewedFlashcards(typ, id, deckID, revision string) error {
	if revision == "" || deckID == "" {
		return errors.New("refresh the study preview before resetting")
	}
	return resetFlashcards(typ, id, deckID, nil, nil, revision)
}

// Include every card in the scope, independent of page size and display order.
func previewRevision(deckID string, cards []riff.Card) string {
	revisions := make([]string, len(cards))
	for i, card := range cards {
		revisions[i] = scheduleRevision(deckID, card)
	}
	sort.Strings(revisions)
	return resourceHash([]byte(deckID + ":" + strings.Join(revisions, ":")))
}

type CardReset struct {
	CardID           string
	ScheduleRevision string
}

func ResetCurrentFlashcard(deckID, blockID string, reset *CardReset) error {
	if reset == nil || reset.ScheduleRevision == "" || !ast.IsNodeIDPattern(reset.CardID) || !ast.IsNodeIDPattern(deckID) || !ast.IsNodeIDPattern(blockID) {
		return errors.New("select one card and its current schedule")
	}
	return resetFlashcards("", "", deckID, []string{blockID}, reset, "")
}

func resetFlashcards(typ, id, deckID string, blockIDs []string, reset *CardReset, revision string) error {
	FlushTxQueue()
	release, err := util.TryWorkspaceWrite()
	if err != nil {
		return err
	}
	defer release()
	tx := &Transaction{}
	defer func() {
		if tx.study != nil {
			tx.study.abort()
		}
	}()
	if err = tx.beginStudy(); err != nil {
		return err
	}
	if isSyncingStorages() {
		return errors.New("study storage is syncing")
	}
	if len(blockIDs) == 0 {
		switch typ {
		case "notebook", "tree":
			if !ast.IsNodeIDPattern(id) {
				return errors.New("invalid study source")
			}
			if deckID == "" {
				deckID = builtinDeckID
			}
			if typ == "tree" {
				_, blockIDs = getTreeSubTreeChildBlocks(id)
			} else {
				_, blockIDs = getBoxBlocks(id)
			}
			if len(blockIDs) == 0 {
				return errors.New("study source unavailable")
			}
		case "deck":
			if deckID == "" {
				deckID = id
			}
			if deckID == "" || id != "" && deckID != id {
				return errors.New("select one study deck")
			}
		default:
			return errors.New("invalid study scope")
		}
	}
	ids := []string{deckID}
	if deckID == "" {
		ids = tx.study.ids()
	}
	for _, key := range ids {
		d, e := tx.study.deck(key, false)
		if e != nil {
			return e
		}
		selected := blockIDs
		if len(selected) == 0 {
			selected = d.GetBlockIDs()
		}
		cards := d.GetCardsByBlockIDs(selected)
		if revision != "" && previewRevision(key, cards) != revision {
			return errors.New("study deck changed; refresh before resetting")
		}
		if reset != nil && (len(cards) != 1 || cards[0].ID() != reset.CardID || scheduleRevision(key, cards[0]) != reset.ScheduleRevision) {
			return errors.New("study card changed; refresh before resetting")
		}
		for _, card := range cards {
			if _, e = studyBlockRoots([]string{card.BlockID()}); e != nil {
				return e
			}
			tx.study.reset(key, card)
			if reset != nil {
				reset.ScheduleRevision = scheduleRevision(key, card)
			}
		}
	}
	if err = tx.study.install(); err != nil {
		return err
	}
	if err = tx.study.finalize(); err != nil {
		return err
	}
	tx.study = nil
	IncSync()
	return nil
}

// Reset the scheduler, not the membership or its review-log identity.
func (s *studyMutation) reset(id string, card riff.Card) {
	fresh := fsrs.NewCard()
	card.SetImpl(&fresh)
	card.SetNextDues(nil)
	s.dirty[id] = true
}

func GetFlashcardNotebooks() (ret []*Box) {
	deck := Decks[builtinDeckID]
	if nil == deck {
		return
	}

	deckBlockIDs := deck.GetBlockIDs()
	boxes := Conf.GetOpenedBoxes()
	for _, box := range boxes {

		if IsEncryptedBox(box.ID) {
			continue
		}
		newFlashcardCount, dueFlashcardCount, flashcardCount := countBoxFlashcard(box.ID, deck, deckBlockIDs)
		if 0 < flashcardCount {
			box.NewFlashcardCount = newFlashcardCount
			box.DueFlashcardCount = dueFlashcardCount
			box.FlashcardCount = flashcardCount
			ret = append(ret, box)
		}
	}
	return
}

func countTreeFlashcard(rootID string, deck *riff.Deck, deckBlockIDs []string) (newFlashcardCount, dueFlashcardCount, flashcardCount int) {
	blockIDsMap, blockIDs := getTreeSubTreeChildBlocks(rootID)
	for _, deckBlockID := range deckBlockIDs {
		if blockIDsMap[deckBlockID] {
			flashcardCount++
		}
	}
	if 1 > flashcardCount {
		return
	}

	newFlashCards := deck.GetNewCardsByBlockIDs(blockIDs)
	newFlashcardCount = len(newFlashCards)
	newDueFlashcards := deck.GetDueCardsByBlockIDs(blockIDs)
	dueFlashcardCount = len(newDueFlashcards)
	return
}

func countBoxFlashcard(boxID string, deck *riff.Deck, deckBlockIDs []string) (newFlashcardCount, dueFlashcardCount, flashcardCount int) {
	blockIDsMap, blockIDs := getBoxBlocks(boxID)
	for _, deckBlockID := range deckBlockIDs {
		if blockIDsMap[deckBlockID] {
			flashcardCount++
		}
	}
	if 1 > flashcardCount {
		return
	}

	newFlashCards := deck.GetNewCardsByBlockIDs(blockIDs)
	newFlashcardCount = len(newFlashCards)
	newDueFlashcards := deck.GetDueCardsByBlockIDs(blockIDs)
	dueFlashcardCount = len(newDueFlashcards)
	return
}

var (
	Decks    = map[string]*riff.Deck{}
	deckLock = sync.Mutex{}
)

func GetNotebookFlashcards(boxID string, page, pageSize int) (blocks []*Block, total, pageCount int, revision string) {
	lockStudyDecks()
	defer deckLock.Unlock()
	blocks = []*Block{}

	deck := Decks[builtinDeckID]
	if nil == deck {
		return
	}
	_, blockIDs := getBoxBlocks(boxID)
	cards := deck.GetCardsByBlockIDs(blockIDs)

	revision = previewRevision(builtinDeckID, cards)
	blocks, total, pageCount = getCardsBlocks(cards, page, pageSize, nil)
	return
}

func GetTreeFlashcards(rootID string, page, pageSize int) (blocks []*Block, total, pageCount int, revision string) {
	lockStudyDecks()
	defer deckLock.Unlock()
	blocks = []*Block{}
	cards := getTreeSubTreeFlashcards(rootID)
	revision = previewRevision(builtinDeckID, cards)
	blocks, total, pageCount = getCardsBlocks(cards, page, pageSize, nil)
	return
}

func getTreeSubTreeFlashcards(rootID string) (ret []riff.Card) {
	deck := Decks[builtinDeckID]
	if nil == deck {
		return
	}

	var allBlockIDs []string
	deckBlockIDs := deck.GetBlockIDs()
	treeBlockIDsMap, _ := getTreeSubTreeChildBlocks(rootID)
	for _, blockID := range deckBlockIDs {
		if treeBlockIDsMap[blockID] {
			allBlockIDs = append(allBlockIDs, blockID)
		}
	}
	allBlockIDs = gulu.Str.RemoveDuplicatedElem(allBlockIDs)
	ret = deck.GetCardsByBlockIDs(allBlockIDs)
	return
}

func getTreeFlashcards(rootID string) (ret []riff.Card) {
	deck := Decks[builtinDeckID]
	if nil == deck {
		return
	}

	var allBlockIDs []string
	deckBlockIDs := deck.GetBlockIDs()
	treeBlockIDsMap, _ := getTreeBlocks(rootID)
	for _, blockID := range deckBlockIDs {
		if treeBlockIDsMap[blockID] {
			allBlockIDs = append(allBlockIDs, blockID)
		}
	}
	allBlockIDs = gulu.Str.RemoveDuplicatedElem(allBlockIDs)
	ret = deck.GetCardsByBlockIDs(allBlockIDs)
	return
}

func GetDeckFlashcards(deckID string, page, pageSize int) (blocks []*Block, total, pageCount int, revision string) {
	lockStudyDecks()
	defer deckLock.Unlock()
	blocks = []*Block{}
	var cards []riff.Card
	owners := make(map[riff.Card]*riff.Deck)
	if "" == deckID {
		for _, deck := range Decks {
			blockIDs := deck.GetBlockIDs()
			for _, card := range deck.GetCardsByBlockIDs(blockIDs) {
				owners[card] = deck
				cards = append(cards, card)
			}
		}
	} else {
		deck := Decks[deckID]
		if nil == deck {
			return
		}

		blockIDs := deck.GetBlockIDs()
		cards = append(cards, deck.GetCardsByBlockIDs(blockIDs)...)
		revision = previewRevision(deckID, cards)
		for _, card := range cards {
			owners[card] = deck
		}
	}

	blocks, total, pageCount = getCardsBlocks(cards, page, pageSize, owners)
	return
}

func getCardsBlocks(cards []riff.Card, page, pageSize int, owners map[riff.Card]*riff.Deck) (blocks []*Block, total, pageCount int) {
	// sort by due date asc
	sort.Slice(cards, func(i, j int) bool {
		due1 := cards[i].(*riff.FSRSCard).C.Due
		due2 := cards[j].(*riff.FSRSCard).C.Due
		if due1.Equal(due2) {
			// Improve flashcard management sorting
			cid1 := cards[i].ID()
			cid2 := cards[j].ID()
			return cid1 < cid2
		}
		return due1.Before(due2)
	})

	total = len(cards)
	pageCount = int(math.Ceil(float64(total) / float64(pageSize)))
	start := (page - 1) * pageSize
	end := page * pageSize
	if start > len(cards) {
		start = len(cards)
	}
	if end > len(cards) {
		end = len(cards)
	}

	cards = cards[start:end]
	if 1 > len(cards) {
		blocks = []*Block{}
		return
	}

	var blockIDs []string
	for _, card := range cards {
		blockIDs = append(blockIDs, card.BlockID())
	}

	sqlBlocks := sql.GetBlocks(blockIDs)
	blocks = fromSQLBlocks(&sqlBlocks, "", 36)
	if 1 > len(blocks) {
		blocks = []*Block{}
		return
	}

	for i, b := range blocks {
		if nil == b {
			b = &Block{
				ID:      blockIDs[i],
				Content: Conf.Language(180),
			}
			blocks[i] = b
		}

		b.RiffCardID = cards[i].ID()
		b.RiffCard = getRiffCard(cards[i].(*riff.FSRSCard).C)
		deckID := builtinDeckID
		if owner := owners[cards[i]]; owner != nil {
			deckID = owner.ID
			b.RiffDeckID, b.RiffDeckName = owner.ID, owner.Name
		}
		b.RiffCard.ScheduleRevision = scheduleRevision(deckID, cards[i])
	}
	return
}

func getRiffCard(card *fsrs.Card) *RiffCard {
	due := card.Due
	if due.IsZero() {
		due = time.Now()
	}

	return &RiffCard{
		Due:        due,
		Reps:       card.Reps,
		Lapses:     card.Lapses,
		State:      card.State,
		LastReview: card.LastReview,
	}
}

var (
	reviewCardCache = map[string]riff.Card{}

	skipCardCache = map[string]riff.Card{}
)

// NextDues are volatile UI predictions, not part of the persisted schedule.
func scheduleRevision(deckID string, card riff.Card) string {
	schedule := *card.Impl().(*fsrs.Card)
	schedule.Due = schedule.Due.UTC()
	schedule.LastReview = schedule.LastReview.UTC()
	parts := []any{deckID, card.ID(), card.BlockID(), schedule}
	if c, ok := card.(*riff.FSRSCard); ok && c.PausedUntil != 0 {
		parts = append(parts, c.PausedUntil)
	}
	data, err := json.Marshal(parts)
	if err != nil {
		return ""
	}
	return resourceHash(data)
}

type reviewedSchedule struct {
	riff.Card
	after string
}

func ReviewFlashcard(deckID, cardID string, rating riff.Rating, reviewedCardIDs []string) error {
	return reviewFlashcard(deckID, cardID, rating, reviewedCardIDs, "", false, nil)
}

func ReviewCurrentFlashcard(deckID, cardID string, rating riff.Rating, reviewedCardIDs []string, expected string, correction bool) (string, error) {
	if expected == "" {
		return "", errors.New("refresh the card schedule before rating")
	}
	var after string
	err := reviewFlashcard(deckID, cardID, rating, reviewedCardIDs, expected, correction, &after)
	if err != nil {
		return "", err
	}
	return after, nil
}

func reviewFlashcard(deckID, cardID string, rating riff.Rating, reviewedCardIDs []string, expected string, correction bool, after *string) (err error) {
	if util.ReadOnly {
		return errors.New("workspace is read-only")
	}
	if rating < riff.Again || rating > riff.Easy {
		return errors.New("invalid deck or review rating")
	}
	release, err := util.TryWorkspaceWrite()
	if err != nil {
		return err
	}
	defer release()
	tx := &Transaction{}
	defer func() {
		if tx.study != nil {
			tx.study.abort()
		}
	}()
	if err = tx.beginStudy(); err != nil {
		return err
	}
	deck, err := tx.study.deck(deckID, false)
	if err != nil {
		return err
	}
	card := deck.GetCard(cardID)
	if nil == card {
		return errors.New("study card unavailable")
	}
	if bt := treenode.GetBlockTree(card.BlockID()); bt == nil || IsEncryptedBox(bt.BoxID) {
		return errors.New("study source unavailable")
	}

	if c, ok := card.(*riff.FSRSCard); ok && c.Paused(time.Now()) {
		return errors.New("resume the paused card before rating")
	}
	current := scheduleRevision(deckID, card)
	cached, _ := reviewCardCache[cardID].(*reviewedSchedule)
	if current == "" || expected != "" && current != expected {
		return errors.New("study card changed; refresh before rating")
	}
	var original riff.Card
	if correction || expected == "" && cached != nil {
		if cached == nil || cached.after != current {
			return errors.New("study card changed; reopen the review session")
		}
		original = cached.Card
		copy := original.Clone()
		if copy == nil {
			return errors.New("cannot stage study review")
		}
		deck.SetCard(copy)
	} else {
		original = card.Clone()
		if original == nil {
			return errors.New("cannot stage study review")
		}
	}
	if err = tx.study.appendReview(deck.Review(cardID, rating)); err != nil {
		return err
	}
	next := scheduleRevision(deckID, deck.GetCard(cardID))
	if next == "" {
		return errors.New("invalid resulting study schedule")
	}
	tx.study.dirty[deckID] = true
	if err = tx.study.install(); err != nil {
		return err
	}
	if err = tx.study.commitLocked(); err != nil {
		return err
	}
	tx.study = nil
	defer syncLock.Unlock()
	defer deckLock.Unlock()
	IncSync()
	if after != nil {
		*after = next
	}
	delete(skipCardCache, cardID)
	if expected != "" && reviewedCardIDs == nil {
		// An independent review must not reset another session's correction cache.
		delete(reviewCardCache, cardID)
		return nil
	}
	reviewCardCache[cardID] = &reviewedSchedule{Card: original, after: next}
	if expected != "" {
		// A back-step within the displayed batch can still correct the
		// previous answer even when every other due card is already on screen.
		return nil
	}

	// Only session counts are needed here; do not format every pending
	// card's intervals after the review has already committed.
	cfg := Conf.Flashcard
	_, unreviewedCount, _, _ := getDeckDueCards(deck, reviewedCardIDs, nil, cfg.NewCardLimit, cfg.ReviewCardLimit, cfg.ReviewMode)
	if 1 > unreviewedCount {

		reviewCardCache = map[string]riff.Card{}
		skipCardCache = map[string]riff.Card{}
	}
	return
}

func SkipReviewFlashcard(deckID, cardID string) (err error) {
	lockStudyDecks()
	defer deckLock.Unlock()

	deck := Decks[deckID]
	if deck == nil {
		return errors.New("study deck unavailable")
	}
	card := deck.GetCard(cardID)
	if nil == card {
		return
	}

	skipCardCache[cardID] = card
	return
}

type Flashcard struct {
	ScheduleRevision string                 `json:"scheduleRevision"`
	DeckID           string                 `json:"deckID"`
	CardID           string                 `json:"cardID"`
	BlockID          string                 `json:"blockID"`
	Lapses           int                    `json:"lapses"`
	Reps             int                    `json:"reps"`
	State            riff.State             `json:"state"`
	LastReview       int64                  `json:"lastReview"`
	NextDues         map[riff.Rating]string `json:"nextDues"`
}

func newFlashcard(card riff.Card, deckID string, now time.Time) *Flashcard {
	nextDues := map[riff.Rating]string{}
	for rating, due := range card.NextDues() {
		nextDues[rating] = strings.TrimSpace(util.HumanizeDiffTime(due, now, Conf.Lang))
	}

	return &Flashcard{
		ScheduleRevision: scheduleRevision(deckID, card),
		DeckID:           deckID,
		CardID:           card.ID(),
		BlockID:          card.BlockID(),
		Lapses:           card.GetLapses(),
		Reps:             card.GetReps(),
		State:            card.GetState(),
		LastReview:       card.GetLastReview().UnixMilli(),
		NextDues:         nextDues,
	}
}

func GetNotebookDueFlashcards(boxID string, reviewedCardIDs []string) (ret []*Flashcard, unreviewedCount, unreviewedNewCardCount, unreviewedOldCardCount int, err error) {
	lockStudyDecks()
	defer deckLock.Unlock()

	entries, err := os.ReadDir(filepath.Join(util.DataDir, boxID))
	if err != nil {
		logging.LogErrorf("read dir failed: %s", err)
		return
	}

	var rootIDs []string
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}

		if !strings.HasSuffix(entry.Name(), ".sy") {
			continue
		}

		rootIDs = append(rootIDs, strings.TrimSuffix(entry.Name(), ".sy"))
	}

	var treeBlockIDs []string
	for _, rootID := range rootIDs {
		_, blockIDs := getTreeSubTreeChildBlocks(rootID)
		treeBlockIDs = append(treeBlockIDs, blockIDs...)
	}
	treeBlockIDs = gulu.Str.RemoveDuplicatedElem(treeBlockIDs)

	deck := Decks[builtinDeckID]
	if nil == deck {
		logging.LogWarnf("builtin deck not found")
		return
	}

	cards, unreviewedCnt, unreviewedNewCardCnt, unreviewedOldCardCnt := getDeckDueCards(deck, reviewedCardIDs, treeBlockIDs, Conf.Flashcard.NewCardLimit, Conf.Flashcard.ReviewCardLimit, Conf.Flashcard.ReviewMode)
	now := time.Now()
	for _, card := range cards {
		ret = append(ret, newFlashcard(card, builtinDeckID, now))
	}
	if 1 > len(ret) {
		ret = []*Flashcard{}
	}
	unreviewedCount = unreviewedCnt
	unreviewedNewCardCount = unreviewedNewCardCnt
	unreviewedOldCardCount = unreviewedOldCardCnt
	return
}

func GetTreeDueFlashcards(rootID string, reviewedCardIDs []string) (ret []*Flashcard, unreviewedCount, unreviewedNewCardCount, unreviewedOldCardCount int, err error) {
	lockStudyDecks()
	defer deckLock.Unlock()

	deck := Decks[builtinDeckID]
	if nil == deck {
		return
	}

	_, treeBlockIDs := getTreeSubTreeChildBlocks(rootID)
	newCardLimit := Conf.Flashcard.NewCardLimit
	reviewCardLimit := Conf.Flashcard.ReviewCardLimit

	ial := sql.GetBlockAttrs(rootID)
	if newCardLimitStr := ial["custom-riff-new-card-limit"]; "" != newCardLimitStr {
		var convertErr error
		newCardLimit, convertErr = strconv.Atoi(newCardLimitStr)
		if nil != convertErr {
			logging.LogWarnf("invalid new card limit [%s]: %s", newCardLimitStr, convertErr)
		}
	}
	if reviewCardLimitStr := ial["custom-riff-review-card-limit"]; "" != reviewCardLimitStr {
		var convertErr error
		reviewCardLimit, convertErr = strconv.Atoi(reviewCardLimitStr)
		if nil != convertErr {
			logging.LogWarnf("invalid review card limit [%s]: %s", reviewCardLimitStr, convertErr)
		}
	}

	cards, unreviewedCnt, unreviewedNewCardCnt, unreviewedOldCardCnt := getDeckDueCards(deck, reviewedCardIDs, treeBlockIDs, newCardLimit, reviewCardLimit, Conf.Flashcard.ReviewMode)
	now := time.Now()
	for _, card := range cards {
		ret = append(ret, newFlashcard(card, builtinDeckID, now))
	}
	if 1 > len(ret) {
		ret = []*Flashcard{}
	}
	unreviewedCount = unreviewedCnt
	unreviewedNewCardCount = unreviewedNewCardCnt
	unreviewedOldCardCount = unreviewedOldCardCnt
	return
}

func getTreeSubTreeChildBlocks(rootID string) (treeBlockIDsMap map[string]bool, treeBlockIDs []string) {
	treeBlockIDsMap = map[string]bool{}
	root := treenode.GetBlockTree(rootID)
	if nil == root {
		return
	}
	if IsBoxDoc(root.BoxID, rootID) {
		return getBoxBlocks(root.BoxID)
	}

	bts := treenode.GetBlockTreesByPathPrefix(root.BoxID, strings.TrimSuffix(root.Path, ".sy"))
	for _, bt := range bts {
		treeBlockIDsMap[bt.ID] = true
		treeBlockIDs = append(treeBlockIDs, bt.ID)
	}
	return
}

func getTreeBlocks(rootID string) (treeBlockIDsMap map[string]bool, treeBlockIDs []string) {
	treeBlockIDsMap = map[string]bool{}
	bts := treenode.GetBlockTreesByRootID(rootID)
	for _, bt := range bts {
		treeBlockIDsMap[bt.ID] = true
		treeBlockIDs = append(treeBlockIDs, bt.ID)
	}
	return
}

func getBoxBlocks(boxID string) (blockIDsMap map[string]bool, blockIDs []string) {
	blockIDsMap = map[string]bool{}
	bts := treenode.GetBlockTreesByBoxID(boxID)
	for _, bt := range bts {
		blockIDsMap[bt.ID] = true
		blockIDs = append(blockIDs, bt.ID)
	}
	return
}

func GetDueFlashcards(deckID string, reviewedCardIDs []string) (ret []*Flashcard, unreviewedCount, unreviewedNewCardCount, unreviewedOldCardCount int, err error) {
	lockStudyDecks()
	defer deckLock.Unlock()

	if "" == deckID {
		ret, unreviewedCount, unreviewedNewCardCount, unreviewedOldCardCount = getAllDueFlashcards(reviewedCardIDs)
		return
	}

	ret, unreviewedCount, unreviewedNewCardCount, unreviewedOldCardCount = getDueFlashcards(deckID, reviewedCardIDs)
	return
}

func getDueFlashcards(deckID string, reviewedCardIDs []string) (ret []*Flashcard, unreviewedCount, unreviewedNewCardCount, unreviewedOldCardCount int) {
	deck := Decks[deckID]
	if nil == deck {
		logging.LogWarnf("deck not found [%s]", deckID)
		return
	}

	cards, unreviewedCnt, unreviewedNewCardCnt, unreviewedOldCardCnt := getDeckDueCards(deck, reviewedCardIDs, nil, Conf.Flashcard.NewCardLimit, Conf.Flashcard.ReviewCardLimit, Conf.Flashcard.ReviewMode)
	now := time.Now()
	for _, card := range cards {
		ret = append(ret, newFlashcard(card, deckID, now))
	}
	if 1 > len(ret) {
		ret = []*Flashcard{}
	}
	unreviewedCount = unreviewedCnt
	unreviewedNewCardCount = unreviewedNewCardCnt
	unreviewedOldCardCount = unreviewedOldCardCnt
	return
}

func getAllDueFlashcards(reviewedCardIDs []string) (ret []*Flashcard, unreviewedCount, unreviewedNewCardCount, unreviewedOldCardCount int) {
	now := time.Now()
	for _, deck := range Decks {
		if deck.ID != builtinDeckID {

			// Alt+0 flashcard review entry no longer returns to card deck flashcards
			continue
		}

		cards, unreviewedCnt, unreviewedNewCardCnt, unreviewedOldCardCnt := getDeckDueCards(deck, reviewedCardIDs, nil, Conf.Flashcard.NewCardLimit, Conf.Flashcard.ReviewCardLimit, Conf.Flashcard.ReviewMode)
		unreviewedCount += unreviewedCnt
		unreviewedNewCardCount += unreviewedNewCardCnt
		unreviewedOldCardCount += unreviewedOldCardCnt
		for _, card := range cards {
			ret = append(ret, newFlashcard(card, deck.ID, now))
		}
	}
	if 1 > len(ret) {
		ret = []*Flashcard{}
	}
	return
}

func (tx *Transaction) doRemoveFlashcards(operation *Operation) (ret *TxErr) {
	if err := tx.beginStudy(); err != nil {
		return &TxErr{code: TxErrCodePushMsg, msg: err.Error()}
	}

	if isSyncingStorages() {
		ret = &TxErr{code: TxErrCodeDataIsSyncing}
		return
	}

	deckID := operation.DeckID
	blockIDs := operation.BlockIDs

	if operation.removeDeck {
		if deckID == builtinDeckID {
			return &TxErr{code: TxErrCodePushMsg, msg: "cannot delete the built-in deck"}
		}
		deck, err := tx.study.deck(deckID, false)
		if err != nil {
			return &TxErr{code: TxErrCodePushMsg, msg: err.Error()}
		}
		blockIDs = deck.GetBlockIDs()
		if operation.ExpectedSchedule != "" && (operation.expectedDeckName != deck.Name ||
			operation.ExpectedSchedule != previewRevision(deckID, deck.GetCardsByBlockIDs(blockIDs))) {
			return &TxErr{code: TxErrCodePushMsg, msg: "study deck changed; refresh before deleting"}
		}
		if len(blockIDs) > 0 {
			if err = tx.removeBlocksDeckAttr(blockIDs, deckID); err != nil {
				return &TxErr{code: TxErrCodePushMsg, msg: err.Error()}
			}
		}
		for _, ext := range []string{".deck", ".cards"} {
			tx.study.sources["storage/riff/"+deckID+ext].Deleted = true
		}
		return nil
	}
	if operation.ExpectedSchedule != "" {
		deck, err := tx.study.deck(deckID, false)
		if err != nil {
			return &TxErr{code: TxErrCodePushMsg, msg: err.Error()}
		}
		cards := deck.GetCardsByBlockIDs(blockIDs)
		if len(blockIDs) != 1 || len(cards) != 1 || scheduleRevision(deckID, cards[0]) != operation.ExpectedSchedule {
			return &TxErr{code: TxErrCodePushMsg, msg: "study card changed; refresh before removing"}
		}
	}
	if err := tx.removeBlocksDeckAttr(blockIDs, deckID); err != nil {
		return &TxErr{code: TxErrCodeWriteTree, msg: err.Error(), id: deckID}
	}

	ids := []string{deckID}
	if deckID == "" {
		ids = tx.study.ids()
	}
	for _, id := range ids {
		deck, err := tx.study.deck(id, false)
		if err != nil {
			return &TxErr{code: TxErrCodePushMsg, msg: err.Error()}
		}
		for _, card := range deck.GetCardsByBlockIDs(blockIDs) {
			deck.RemoveCard(card.ID())
			tx.study.dirty[id] = true
		}
	}
	return
}

func (tx *Transaction) removeBlocksDeckAttr(blockIDs []string, deckID string) (err error) {
	blockRoots, err := studyBlockRoots(blockIDs)
	if err != nil {
		return err
	}

	trees := map[string]*parse.Tree{}
	for _, blockID := range blockIDs {
		rootID := blockRoots[blockID]

		tree := trees[rootID]
		if nil == tree {
			tree, _ = tx.loadTree(blockID)
		}
		if nil == tree {
			return ErrBlockNotFound
		}
		trees[rootID] = tree

		node := treenode.GetNodeInTree(tree, blockID)
		if nil == node {
			return ErrBlockNotFound
		}

		oldAttrs := parse.IAL2Map(node.KramdownIAL)

		deckAttrs := node.IALAttr(NodeAttrRiffDecks)
		var deckIDs []string
		if "" != deckID {
			for dID := range strings.SplitSeq(deckAttrs, ",") {
				if dID != deckID && dID != "" {
					deckIDs = append(deckIDs, dID)
				}
			}
		}

		deckIDs = gulu.Str.RemoveDuplicatedElem(deckIDs)
		val := strings.Join(deckIDs, ",")
		val = strings.TrimPrefix(val, ",")
		val = strings.TrimSuffix(val, ",")
		if "" == val {
			node.RemoveIALAttr(NodeAttrRiffDecks)
		} else {
			node.SetIALAttr(NodeAttrRiffDecks, val)
		}

		if err = tx.study.track(tree, node, oldAttrs); err != nil {
			return err
		}
	}

	return
}

func studyBlockRoots(ids []string) (map[string]string, error) {
	if len(ids) == 0 {
		return nil, errors.New("select a study source")
	}
	roots := map[string]string{}
	for _, id := range ids {
		bt := treenode.GetBlockTree(id)
		if bt == nil || IsEncryptedBox(bt.BoxID) {
			return nil, errors.New("study requires an available source outside encrypted notebooks")
		}
		roots[id] = bt.RootID
	}
	return roots, nil
}

func ValidateStudyAddition(deckID string, ids []string) error {
	deckLock.Lock()
	defer deckLock.Unlock()
	if deckID != builtinDeckID && Decks[deckID] == nil {
		return errors.New("study deck unavailable")
	}
	_, err := studyBlockRoots(ids)
	return err
}

func (tx *Transaction) doAddFlashcards(operation *Operation) (ret *TxErr) {
	if err := tx.beginStudy(); err != nil {
		return &TxErr{code: TxErrCodePushMsg, msg: err.Error()}
	}

	if isSyncingStorages() {
		ret = &TxErr{code: TxErrCodeDataIsSyncing}
		return
	}

	deckID := operation.DeckID
	blockIDs := operation.BlockIDs

	blockRoots, err := studyBlockRoots(blockIDs)
	if err != nil {
		return &TxErr{code: TxErrCodePushMsg, msg: err.Error()}
	}
	deck, err := tx.study.deck(deckID, true)
	if err != nil {
		return &TxErr{code: TxErrCodePushMsg, msg: err.Error()}
	}

	trees := map[string]*parse.Tree{}
	for _, blockID := range blockIDs {
		rootID := blockRoots[blockID]

		tree := trees[rootID]
		if nil == tree {
			tree, _ = tx.loadTree(blockID)
		}
		if tree == nil || IsEncryptedBox(tree.Box) || treenode.GetNodeInTree(tree, blockID) == nil {
			return &TxErr{code: TxErrCodeBlockNotFound, id: blockID}
		}
		trees[rootID] = tree
	}
	for _, blockID := range blockIDs {
		tree := trees[blockRoots[blockID]]
		node := treenode.GetNodeInTree(tree, blockID)

		oldAttrs := parse.IAL2Map(node.KramdownIAL)

		deckAttrs := node.IALAttr(NodeAttrRiffDecks)
		deckIDs := strings.Split(deckAttrs, ",")
		deckIDs = append(deckIDs, deckID)
		deckIDs = gulu.Str.RemoveDuplicatedElem(deckIDs)
		val := strings.Join(deckIDs, ",")
		val = strings.TrimPrefix(val, ",")
		val = strings.TrimSuffix(val, ",")
		node.SetIALAttr(NodeAttrRiffDecks, val)

		if err = tx.study.track(tree, node, oldAttrs); err != nil {
			return &TxErr{code: TxErrCodePushMsg, msg: err.Error()}
		}
	}

	for _, blockID := range blockIDs {
		cards := deck.GetCardsByBlockID(blockID)
		if 0 < len(cards) {

			continue
		}

		deck.AddCard(ast.NewNodeID(), blockID)
		tx.study.dirty[deckID] = true
	}
	return
}

func LoadFlashcards() {
	deckLock.Lock()
	defer deckLock.Unlock()
	loadFlashcardsLocked()
}

func loadFlashcardsLocked() {
	if err := finishStudySwap(); err != nil {
		logging.LogErrorf("study recovery pending: %s", err)
		return
	}
	if err := recoverStudyMutation(); err != nil {
		logging.LogErrorf("study transaction recovery blocked: %s", err)
		return
	}
	loadActiveFlashcardsLocked()
}

func loadActiveFlashcardsLocked() error {
	reviewCardCache = map[string]riff.Card{}
	skipCardCache = map[string]riff.Card{}
	Decks = map[string]*riff.Deck{}
	riffSavePath := getRiffDir()
	if err := os.MkdirAll(riffSavePath, 0755); err != nil {
		logging.LogErrorf("create riff dir [%s] failed: %s", riffSavePath, err)
		return err
	}

	entries, err := os.ReadDir(riffSavePath)
	if err != nil {
		logging.LogErrorf("read riff dir failed: %s", err)
		return err
	}
	var failed error
	for _, entry := range entries {
		name := entry.Name()
		if before, ok := strings.CutSuffix(name, ".deck"); ok {
			deckID := before
			deck, loadErr := riff.LoadDeck(riffSavePath, deckID, Conf.Flashcard.RequestRetention, Conf.Flashcard.MaximumInterval, Conf.Flashcard.Weights)
			if nil != loadErr {
				logging.LogErrorf("load deck [%s] failed: %s", name, loadErr)
				failed = loadErr
				continue
			}

			if 0 == deck.Created {
				deck.Created = time.Now().Unix()
			}
			if 0 == deck.Updated {
				deck.Updated = deck.Created
			}

			Decks[deckID] = deck
		}
	}
	return failed
}

const builtinDeckID = "20230218211946-2kw8jgx"

func RenameDeck(deckID, name string) (err error) {
	lockStudyDecks()
	defer deckLock.Unlock()

	deck := Decks[deckID]
	if deck == nil {
		return errors.New("study deck unavailable")
	}
	return deck.Rename(name)
}

func StudyDeckByID(id string) *riff.Deck {
	deckLock.Lock()
	defer deckLock.Unlock()
	return Decks[id]
}

func RemoveDeck(deckID string) error {
	return RemovePreviewedDeck(deckID, "", "")
}

func RemovePreviewedDeck(deckID, name, revision string) error {
	FlushTxQueue()
	return PerformTxSync(&Transaction{DoOperations: []*Operation{{
		Action: "removeFlashcards", DeckID: deckID, removeDeck: true,
		expectedDeckName: name, ExpectedSchedule: revision,
	}}})
}

func CreateDeck(name string) (deck *riff.Deck, err error) {
	lockStudyDecks()
	defer deckLock.Unlock()
	deckID := ast.NewNodeID()
	deck, err = createDeck0(name, deckID)
	return
}

func createDeck0(name string, deckID string) (deck *riff.Deck, err error) {
	riffSavePath := getRiffDir()
	deck, err = riff.LoadDeck(riffSavePath, deckID, Conf.Flashcard.RequestRetention, Conf.Flashcard.MaximumInterval, Conf.Flashcard.Weights)
	if err != nil {
		logging.LogErrorf("load deck [%s] failed: %s", deckID, err)
		return
	}
	deck.Name = name
	err = deck.Save()
	if err != nil {
		logging.LogErrorf("save deck [%s] failed: %s", deckID, err)
		return
	}
	Decks[deckID] = deck
	return
}

func GetDecks() (decks []*riff.Deck) {
	deckLock.Lock()
	defer deckLock.Unlock()

	for _, deck := range Decks {
		if deck.ID == builtinDeckID {
			continue
		}

		decks = append(decks, deck)
	}
	if 1 > len(decks) {
		decks = []*riff.Deck{}
	}

	sort.Slice(decks, func(i, j int) bool {
		return decks[i].Updated > decks[j].Updated
	})
	return
}

func getRiffDir() string {
	return filepath.Join(util.DataDir, "storage", "riff")
}

func getDeckIDs() (deckIDs []string) {
	for deckID := range Decks {
		deckIDs = append(deckIDs, deckID)
	}
	return
}

func getDeckDueCards(deck *riff.Deck, reviewedCardIDs, blockIDs []string, newCardLimit, reviewCardLimit, reviewMode int) (ret []riff.Card, unreviewedCount, unreviewedNewCardCountInRound, unreviewedOldCardCountInRound int) {
	ret = []riff.Card{}
	var retNew, retOld []riff.Card

	dues := deck.Dues()
	toChecks := map[string]riff.Card{}
	for _, c := range dues {
		if 0 < len(blockIDs) && !gulu.Str.Contains(c.BlockID(), blockIDs) {
			continue
		}

		toChecks[c.BlockID()] = c
	}
	var toCheckBlockIDs []string
	var tmp []riff.Card
	for bID := range toChecks {
		toCheckBlockIDs = append(toCheckBlockIDs, bID)
	}
	checkResult := treenode.ExistBlockTrees(toCheckBlockIDs)
	for bID, exists := range checkResult {
		if exists {
			tmp = append(tmp, toChecks[bID])
		}
	}
	dues = tmp

	reviewedCardCount := len(reviewedCardIDs)
	if 1 > reviewedCardCount {

		reviewCardCache = map[string]riff.Card{}
		skipCardCache = map[string]riff.Card{}
	}

	newCount := 0
	reviewCount := 0
	for _, reviewedCard := range reviewCardCache {
		if riff.New == reviewedCard.GetState() {
			newCount++
		} else {
			reviewCount++
		}
	}

	for _, c := range dues {
		if nil != skipCardCache[c.ID()] {
			continue
		}

		if 0 < len(reviewedCardIDs) {
			if !gulu.Str.Contains(c.ID(), reviewedCardIDs) {
				unreviewedCount++
				if riff.New == c.GetState() {
					if newCount < newCardLimit {
						unreviewedNewCardCountInRound++
					}
				} else {
					if reviewCount < reviewCardLimit {
						unreviewedOldCardCountInRound++
					}
				}
			}
		} else {
			unreviewedCount++
			if riff.New == c.GetState() {
				if newCount < newCardLimit {
					unreviewedNewCardCountInRound++
				}
			} else {
				if reviewCount < reviewCardLimit {
					unreviewedOldCardCountInRound++
				}
			}
		}

		if riff.New == c.GetState() {
			if newCount >= newCardLimit {
				continue
			}

			newCount++
			retNew = append(retNew, c)
		} else {
			if reviewCount >= reviewCardLimit {
				continue
			}

			reviewCount++
			retOld = append(retOld, c)
		}

		ret = append(ret, c)
	}

	switch reviewMode {
	case 1:
		ret = nil
		ret = append(ret, retNew...)
		ret = append(ret, retOld...)
	case 2:
		ret = nil
		ret = append(ret, retOld...)
		ret = append(ret, retNew...)
	}
	return
}

const (
	NodeAttrRiffDecks = "custom-riff-decks"
)
