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

package api

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/riff"
)

func study(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)
	var req model.StudyRequest
	if c.ShouldBindJSON(&req) != nil {
		ret.Code, ret.Msg = -1, "invalid study request"
		return
	}
	if req.Writes() && model.IsReadOnlyRoleContext(c) {
		ret.Code, ret.Msg = -1, "read-only account"
		return
	}
	data, err := model.Study(req)
	if err != nil {
		ret.Code, ret.Msg = -1, err.Error()
		return
	}
	ret.Data = data
}

func getRiffCardsByBlockIDs(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}
	blockIDsArg := arg["blockIDs"].([]any)
	var blockIDs []string
	for _, blockID := range blockIDsArg {
		blockIDs = append(blockIDs, blockID.(string))
	}

	blocks := model.GetFlashcardsByBlockIDs(blockIDs)
	ret.Data = map[string]any{
		"blocks": blocks,
	}
}

func batchSetRiffCardsDueTime(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	var cardDues []*model.SetFlashcardDueTime
	for _, cardDueArg := range arg["cardDues"].([]any) {
		cardDue := cardDueArg.(map[string]any)
		cardDues = append(cardDues, &model.SetFlashcardDueTime{
			ID:  cardDue["id"].(string),
			Due: cardDue["due"].(string),
		})
	}

	err := model.SetFlashcardsDueTime(cardDues)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
	}
}

func resetRiffCards(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	typ := arg["type"].(string)      // notebook, tree, deck
	id := arg["id"].(string)         // notebook ID, root ID, deck ID
	deckID := arg["deckID"].(string) // deck ID
	blockIDsArg := arg["blockIDs"]
	var blockIDs []string
	if nil != blockIDsArg {
		for _, blockID := range blockIDsArg.([]any) {
			blockIDs = append(blockIDs, blockID.(string))
		}
	}

	if value, checked := arg["previewRevision"]; checked {
		revision, _ := value.(string)
		if len(blockIDs) != 0 || arg["scheduleRevision"] != nil {
			ret.Code, ret.Msg = -1, "select a single reset scope"
			return
		}
		if err := model.ResetPreviewedFlashcards(typ, id, deckID, revision); err != nil {
			ret.Code, ret.Msg = -1, err.Error()
		}
		return
	}
	if _, checked := arg["scheduleRevision"]; checked {
		if len(blockIDs) != 1 {
			ret.Code, ret.Msg = -1, "select one card"
			return
		}
		cardID, _ := arg["cardID"].(string)
		expected, _ := arg["scheduleRevision"].(string)
		reset := &model.CardReset{CardID: cardID, ScheduleRevision: expected}
		if err := model.ResetCurrentFlashcard(deckID, blockIDs[0], reset); err != nil {
			ret.Code, ret.Msg = -1, err.Error()
			return
		}
		ret.Data = map[string]string{"scheduleRevision": reset.ScheduleRevision}
		return
	}
	if err := model.ResetFlashcards(typ, id, deckID, blockIDs); err != nil {
		ret.Code, ret.Msg = -1, err.Error()
	}
}

func getNotebookRiffCards(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	notebookID := arg["id"].(string)
	page := int(arg["page"].(float64))
	pageSize := 20
	if nil != arg["pageSize"] {
		pageSize = int(arg["pageSize"].(float64))
	}
	blockIDs, total, pageCount, revision := model.GetNotebookFlashcards(notebookID, page, pageSize)
	ret.Data = map[string]any{
		"previewRevision": revision,
		"blocks":          blockIDs,
		"total":           total,
		"pageCount":       pageCount,
	}
}

func getTreeRiffCards(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	rootID := arg["id"].(string)
	page := int(arg["page"].(float64))
	pageSize := 20
	if nil != arg["pageSize"] {
		pageSize = int(arg["pageSize"].(float64))
	}
	blockIDs, total, pageCount, revision := model.GetTreeFlashcards(rootID, page, pageSize)
	ret.Data = map[string]any{
		"previewRevision": revision,
		"blocks":          blockIDs,
		"total":           total,
		"pageCount":       pageCount,
	}
}

func getRiffCards(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	deckID := arg["id"].(string)
	page := int(arg["page"].(float64))
	pageSize := 20
	if nil != arg["pageSize"] {
		pageSize = int(arg["pageSize"].(float64))
	}
	blocks, total, pageCount, revision := model.GetDeckFlashcards(deckID, page, pageSize)
	ret.Data = map[string]any{
		"previewRevision": revision,
		"blocks":          blocks,
		"total":           total,
		"pageCount":       pageCount,
	}
}

func reviewRiffCard(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	deckID, _ := arg["deckID"].(string)
	cardID, _ := arg["cardID"].(string)
	value, ok := arg["rating"].(float64)
	if !ok || value < 1 || value > 4 || value != float64(int(value)) {
		ret.Code, ret.Msg = -1, "expected a rating from 1 to 4"
		return
	}
	rating := int(value)
	reviewedCardIDs := getReviewedCards(arg)
	if _, checked := arg["scheduleRevision"]; checked || arg["correction"] != nil {
		expected, _ := arg["scheduleRevision"].(string)
		correction, _ := arg["correction"].(bool)
		next, err := model.ReviewCurrentFlashcard(deckID, cardID, riff.Rating(rating), reviewedCardIDs, expected, correction)
		if err != nil {
			ret.Code, ret.Msg = -1, err.Error()
			return
		}
		ret.Data = map[string]string{"scheduleRevision": next}
		return
	}
	err := model.ReviewFlashcard(deckID, cardID, riff.Rating(rating), reviewedCardIDs)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
}

func skipReviewRiffCard(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	deckID := arg["deckID"].(string)
	cardID := arg["cardID"].(string)
	err := model.SkipReviewFlashcard(deckID, cardID)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
}

func getNotebookRiffDueCards(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	notebookID := arg["notebook"].(string)
	reviewedCardIDs := getReviewedCards(arg)
	cards, unreviewedCount, unreviewedNewCardCount, unreviewedOldCardCount, err := model.GetNotebookDueFlashcards(notebookID, reviewedCardIDs)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}

	ret.Data = map[string]any{
		"cards":                  cards,
		"unreviewedCount":        unreviewedCount,
		"unreviewedNewCardCount": unreviewedNewCardCount,
		"unreviewedOldCardCount": unreviewedOldCardCount,
	}
}

func getTreeRiffDueCards(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	rootID := arg["rootID"].(string)
	reviewedCardIDs := getReviewedCards(arg)
	cards, unreviewedCount, unreviewedNewCardCount, unreviewedOldCardCount, err := model.GetTreeDueFlashcards(rootID, reviewedCardIDs)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}

	ret.Data = map[string]any{
		"cards":                  cards,
		"unreviewedCount":        unreviewedCount,
		"unreviewedNewCardCount": unreviewedNewCardCount,
		"unreviewedOldCardCount": unreviewedOldCardCount,
	}
}

func getRiffDueCards(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	deckID := arg["deckID"].(string)
	reviewedCardIDs := getReviewedCards(arg)
	cards, unreviewedCount, unreviewedNewCardCount, unreviewedOldCardCount, err := model.GetDueFlashcards(deckID, reviewedCardIDs)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}

	ret.Data = map[string]any{
		"cards":                  cards,
		"unreviewedCount":        unreviewedCount,
		"unreviewedNewCardCount": unreviewedNewCardCount,
		"unreviewedOldCardCount": unreviewedOldCardCount,
	}
}

func getReviewedCards(arg map[string]any) (ret []string) {
	if nil == arg["reviewedCards"] {
		return
	}

	reviewedCardsArg := arg["reviewedCards"].([]any)
	for _, card := range reviewedCardsArg {
		c := card.(map[string]any)
		cardID := c["cardID"].(string)
		ret = append(ret, cardID)
	}
	return
}

func removeRiffCards(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	deckID := arg["deckID"].(string)
	blockIDsArg := arg["blockIDs"].([]any)
	var blockIDs []string
	for _, blockID := range blockIDsArg {
		blockIDs = append(blockIDs, blockID.(string))
	}

	transactions := []*model.Transaction{
		{
			DoOperations: []*model.Operation{
				{
					Action:   "removeFlashcards",
					DeckID:   deckID,
					BlockIDs: blockIDs,
				},
			},
		},
	}

	if value, checked := arg["scheduleRevision"]; checked {
		revision, _ := value.(string)
		if revision == "" || len(blockIDs) != 1 || deckID == "" {
			ret.Code, ret.Msg = -1, "select one card and its current schedule"
			return
		}
		transactions[0].DoOperations[0].ExpectedSchedule = revision
	}
	model.FlushTxQueue()
	if err := model.PerformTxSync(transactions[0]); err != nil {
		ret.Code, ret.Msg = -1, err.Error()
		return
	}

	if "" != deckID {
		deck := model.StudyDeckByID(deckID)
		if deck == nil {
			ret.Code, ret.Msg = -1, "study deck unavailable"
			return
		}
		ret.Data = deckData(deck)
	}

}

func addRiffCards(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	deckID, _ := arg["deckID"].(string)
	blockIDsArg, _ := arg["blockIDs"].([]any)
	var blockIDs []string
	for _, blockID := range blockIDsArg {
		id, _ := blockID.(string)
		if util.InvalidIDPattern(id, ret) {
			return
		}
		blockIDs = append(blockIDs, id)
	}
	if err := model.ValidateStudyAddition(deckID, blockIDs); err != nil {
		ret.Code, ret.Msg = -1, err.Error()
		return
	}

	transactions := []*model.Transaction{
		{
			DoOperations: []*model.Operation{
				{
					Action:   "addFlashcards",
					DeckID:   deckID,
					BlockIDs: blockIDs,
				},
			},
		},
	}

	model.FlushTxQueue()
	if err := model.PerformTxSync(transactions[0]); err != nil {
		ret.Code, ret.Msg = -1, err.Error()
		return
	}

	deck := model.StudyDeckByID(deckID)
	if deck == nil {
		ret.Code, ret.Msg = -1, "study deck unavailable"
		return
	}
	ret.Data = deckData(deck)
}

func renameRiffDeck(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	deckID := arg["deckID"].(string)
	name := arg["name"].(string)
	err := model.RenameDeck(deckID, name)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
}

func removeRiffDeck(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	deckID, _ := arg["deckID"].(string)
	name, _ := arg["name"].(string)
	revision, _ := arg["previewRevision"].(string)
	if _, checked := arg["previewRevision"]; checked && revision == "" {
		ret.Code, ret.Msg = -1, "refresh the study deck before deleting"
		return
	}
	err := model.RemovePreviewedDeck(deckID, name, revision)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
}

func createRiffDeck(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	arg, ok := util.JsonArg(c, ret)
	if !ok {
		return
	}

	name := arg["name"].(string)
	deck, err := model.CreateDeck(name)
	if err != nil {
		ret.Code = -1
		ret.Msg = err.Error()
		return
	}
	ret.Data = deckData(deck)
}

func getRiffDecks(c *gin.Context) {
	ret := gulu.Ret.NewResult()
	defer c.JSON(http.StatusOK, ret)

	decks := model.GetDecks()
	var data []any
	for _, deck := range decks {
		data = append(data, deckData(deck))
	}
	if 1 > len(data) {
		data = []any{}
	}
	ret.Data = data
}

func deckData(deck *riff.Deck) map[string]any {
	return map[string]any{
		"id":      deck.ID,
		"name":    deck.Name,
		"size":    deck.CountCards(),
		"created": time.UnixMilli(deck.Created).Format("2006-01-02 15:04:05"),
		"updated": time.UnixMilli(deck.Updated).Format("2006-01-02 15:04:05"),
	}
}
