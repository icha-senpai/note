// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/icha-senpai/note/inkwell/filesys"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
	"github.com/icha-senpai/note/third_party/forks/riff"
	"github.com/klauspost/compress/zstd"
	"github.com/open-spaced-repetition/go-fsrs/v3"
	"google.golang.org/protobuf/encoding/protowire"
)

type ankiEntry struct {
	prompt      ankiPrompt
	pausedUntil int64
	deck        string
	schedule    fsrs.Card
	reviews     []riff.Log
}

func ankiReviews(ctx context.Context, c *sql.Conn) (map[int64][]riff.Log, error) {
	out := map[int64][]riff.Log{}
	var exists bool
	if err := c.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='revlog')`).Scan(&exists); err != nil || !exists {
		return out, err
	}
	// Anki ease 0 is a manual reschedule, not an answer. Negative intervals
	// are learning steps in seconds; the native day count for those is zero.
	rows, err := c.QueryContext(ctx, `SELECT id,cid,ease,ivl,type FROM revlog WHERE ease<>0 ORDER BY id LIMIT 250001`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		var stamp, id, interval int64
		var ease, kind int
		if err = rows.Scan(&stamp, &id, &ease, &interval, &kind); err != nil {
			return nil, err
		}
		count++
		if count > 250000 || stamp < 0 || stamp > 253402214400000 || ease < 1 || ease > 4 || interval > 365000 {
			return nil, errors.New("invalid Anki review or more than 250000 answers")
		}
		state := riff.Review
		prev := out[id]
		var elapsed uint64
		if len(prev) > 0 {
			elapsed = uint64(stamp/1000-prev[len(prev)-1].Reviewed) / 86400
		}
		switch kind {
		case 0:
			state = riff.Learning
			if len(prev) == 0 {
				state = riff.New
			}
		case 2:
			state = riff.Relearning
		}
		out[id] = append(prev, riff.Log{Rating: riff.Rating(ease), Reviewed: stamp / 1000, State: state, ScheduledDays: uint64(max(interval, 0)), ElapsedDays: elapsed})
	}
	return out, rows.Err()
}

func ankiPart(f *zip.File, limit uint64) ([]byte, error) {
	if f == nil || f.UncompressedSize64 > limit {
		return nil, errors.New("missing or oversized Anki component")
	}
	r, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer r.Close()
	return io.ReadAll(io.LimitReader(r, int64(limit)+1))
}

var ankiSound = regexp.MustCompile(`\[sound:([^\]]+)\]`)

func ankiClozeFields(parts []string, ord int) ([]string, error) {
	front, err := renderCloze(parts[0], ord, false)
	if err != nil {
		return nil, err
	}
	back, err := renderCloze(parts[0], ord, true)
	if err != nil {
		return nil, err
	}
	return append([]string{front, back}, parts[1:]...), nil
}

func decompressAnki(data []byte, limit int64) ([]byte, error) {
	r, err := zstd.NewReader(bytes.NewReader(data), zstd.WithDecoderMaxMemory(128<<20), zstd.WithDecoderConcurrency(1))
	if err != nil {
		return nil, err
	}
	defer r.Close()
	out, err := io.ReadAll(io.LimitReader(r, limit+1))
	if int64(len(out)) > limit {
		return nil, errors.New("expanded Anki data exceeds limit")
	}
	return out, err
}

// Anki's current media index is a protobuf repeated entry; the entry's
// position, not its filename, is the numeric member in the archive.
func ankiMediaIndex(data []byte) (map[string]string, error) {
	files := map[string]string{}
	bad := errors.New("invalid Anki media index")
	for len(data) > 0 {
		num, typ, n := protowire.ConsumeTag(data)
		if n < 0 || num != 1 || typ != protowire.BytesType {
			return nil, bad
		}
		entry, size := protowire.ConsumeBytes(data[n:])
		if size < 0 {
			return nil, bad
		}
		data = data[n+size:]
		var name string
		for len(entry) > 0 {
			field, kind, k := protowire.ConsumeTag(entry)
			if k < 0 {
				return nil, bad
			}
			entry = entry[k:]
			length := protowire.ConsumeFieldValue(field, kind, entry)
			if length < 0 {
				return nil, bad
			}
			if field == 1 && kind == protowire.BytesType {
				name, _ = protowire.ConsumeString(entry)
			}
			entry = entry[length:]
		}
		if name == "" {
			return nil, bad
		}
		files[strconv.Itoa(len(files))] = name
	}
	return files, nil
}

func readAnki(ctx context.Context, source, root string) (map[string]ankiEntry, error) {
	z, err := zip.OpenReader(source)
	if err != nil {
		return nil, err
	}
	defer z.Close()
	files := officeZipFiles(z.File)
	modern := files["collection.anki21b"] != nil
	f := files["collection.anki21"]
	if modern {
		f = files["collection.anki21b"]
	}
	if f == nil {
		f = files["collection.anki2"]
	}
	raw, err := ankiPart(f, 128<<20)
	if err == nil && modern {
		raw, err = decompressAnki(raw, 128<<20)
	}
	if err != nil {
		return nil, err
	}
	if files["media"] != nil {
		data, e := ankiPart(files["media"], 8<<20)
		if e != nil {
			return nil, e
		}
		var media map[string]string
		if modern {
			data, e = decompressAnki(data, 8<<20)
			if e == nil {
				media, e = ankiMediaIndex(data)
			}
		} else {
			e = json.Unmarshal(data, &media)
		}
		if e != nil {
			return nil, e
		}
		var total uint64
		for key, name := range media {
			if e = ctx.Err(); e != nil {
				return nil, e
			}
			member := files[key]
			if member == nil || !filepath.IsLocal(name) || strings.ContainsAny(name, `:/\`) || strings.HasPrefix(name, ".") || member.UncompressedSize64 > 256<<20 || strings.EqualFold(filepath.Ext(name), ".md") {
				return nil, errors.New("unsupported Anki media entry")
			}
			total += member.UncompressedSize64
			if total > 2<<30 {
				return nil, errors.New("Anki media exceeds 2 GiB")
			}
			r, e := member.Open()
			if e != nil {
				return nil, e
			}
			if modern {
				decoder, decodeErr := zstd.NewReader(r, zstd.WithDecoderMaxMemory(128<<20), zstd.WithDecoderConcurrency(1))
				if decodeErr != nil {
					r.Close()
					return nil, decodeErr
				}
				target := filepath.Join(root, name)
				e = writeExportFile(target, decoder, min(256<<20, int64(2<<30-total)))
				decoder.Close()
				if e == nil {
					info, statErr := os.Stat(target)
					if statErr != nil {
						r.Close()
						return nil, statErr
					}
					total = total - member.UncompressedSize64 + uint64(info.Size())
				}
			} else {
				e = writeExportFile(filepath.Join(root, name), r, int64(member.UncompressedSize64))
			}
			r.Close()
			if e != nil {
				return nil, e
			}
		}
	}
	cards := map[string]ankiEntry{}
	err = importedSQLite(raw, func(dbctx context.Context, c *sql.Conn) error {
		var created int64
		var data string
		if e := c.QueryRowContext(dbctx, "SELECT crt,coalesce(decks,'') FROM col LIMIT 1").Scan(&created, &data); e != nil {
			return e
		}
		decks := map[string]struct{ Name string }{}
		if data == "" || data == "{}" {
			d, e := c.QueryContext(dbctx, "SELECT id,name FROM decks")
			if e != nil {
				return e
			}
			defer d.Close()
			for d.Next() {
				var id, name string
				if e = d.Scan(&id, &name); e != nil {
					return e
				}
				decks[id] = struct{ Name string }{strings.ReplaceAll(name, "\x1f", "::")}
			}
			if e = d.Err(); e != nil {
				return e
			}
		} else if e := json.Unmarshal([]byte(data), &decks); e != nil {
			return e
		}
		reviews, e := ankiReviews(dbctx, c)
		if e != nil {
			return e
		}
		models, e := ankiModels(dbctx, c)
		if e != nil {
			return e
		}
		mid := "''"
		if len(models) > 0 {
			mid = "n.mid"
		}
		// Older packages omit some scheduling columns. Only use fixed
		// projections, never identifiers taken from the export.
		var hasData, hasType, hasOriginalDeck, hasOriginalDue bool
		if e = c.QueryRowContext(dbctx, `SELECT count(*) FILTER(WHERE name='data'),count(*) FILTER(WHERE name='type'),
			count(*) FILTER(WHERE name='odid'),count(*) FILTER(WHERE name='odue') FROM pragma_table_info('cards')`).Scan(&hasData, &hasType, &hasOriginalDeck, &hasOriginalDue); e != nil {
			return e
		}
		memory, kind, deckID, dueValue := "''", "-1", "c.did", "c.due"
		if hasData {
			memory = "coalesce(c.data,'')"
		}
		if hasType {
			kind = "c.type"
		}
		if hasOriginalDeck && hasOriginalDue {
			deckID = "CASE WHEN c.odid<>0 THEN c.odid ELSE c.did END"
			dueValue = "CASE WHEN c.odid<>0 AND c.odue<>0 THEN c.odue ELSE c.due END"
		}
		rows, e := c.QueryContext(dbctx, `SELECT c.id,`+deckID+`,c.ord,c.queue,`+dueValue+`,c.ivl,c.reps,c.lapses,n.flds,n.tags,`+mid+`,`+memory+`,`+kind+` FROM cards c LEFT JOIN notes n ON n.id=c.nid ORDER BY c.id LIMIT 10001`)
		if e != nil {
			return e
		}
		defer rows.Close()
		engine := util.NewStdLute()
		total := 0
		for rows.Next() {
			if e = ctx.Err(); e != nil {
				return e
			}
			var id, did, due int64
			var ord, queue, interval, reps, lapses, cardType int
			var fields, tags, modelID, cardData string
			if e = rows.Scan(&id, &did, &ord, &queue, &due, &interval, &reps, &lapses, &fields, &tags, &modelID, &cardData, &cardType); e != nil {
				return e
			}
			total += len(fields) + len(tags)
			if len(cards) >= 10000 || total > 128<<20 {
				return errors.New("Anki deck exceeds 10000 cards or 128 MiB")
			}
			parts := strings.Split(fields, "\x1f")
			cloze := strings.Contains(parts[0], "{{c")
			var pausedUntil int64
			if queue >= -3 && queue < 0 {
				pausedUntil = -1
				if queue != -1 {
					now := time.Now()
					pausedUntil = time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, now.Location()).Unix()
				}
				switch cardType {
				case 0, 2:
					queue = cardType
				case 1, 3:
					queue = 1
					if due < 365000 {
						queue = 3
					}
				default:
					return errors.New("paused Anki card is missing its scheduling type")
				}
			}
			if (len(models) == 0 && !cloze && (len(parts) < 2 || ord > 1)) || ord < 0 || queue < 0 || queue > 3 {
				return errors.New("unsupported Anki template or queue")
			}
			deck := decks[strconv.FormatInt(did, 10)].Name
			if deck == "" {
				return errors.New("missing Anki deck name")
			}
			var prompt ankiPrompt
			if len(models) > 0 {
				if models[modelID] == nil {
					return errors.New("missing Anki note type")
				}
				parts, e = models[modelID].render(parts, ord, deck, tags, &prompt)
				if e != nil {
					return fmt.Errorf("Anki card %d: %w", id, e)
				}
			} else if cloze {
				parts, e = ankiClozeFields(parts, ord)
				if e != nil {
					return e
				}
			} else if ord == 1 {
				parts[0], parts[1] = parts[1], parts[0]
			}
			for i, v := range parts {
				md, e := engine.HTML2Markdown(v)
				if e != nil {
					return e
				}
				parts[i] = ankiSound.ReplaceAllString(md, "[Audio](<$1>)")
			}
			if strings.TrimSpace(parts[0]) == "" {
				return errors.New("Anki question is empty")
			}
			md := "# " + strings.ReplaceAll(strings.TrimSpace(parts[0]), "\n", " ") + "\n\n" + strings.Join(parts[1:], "\n\n")
			for _, tag := range strings.Fields(tags) {
				md += "\n\n#" + tag + "#"
			}
			name := fmt.Sprintf("Card %d.md", id)
			if e = writeExportFile(filepath.Join(root, name), strings.NewReader(md), 8<<20); e != nil {
				return e
			}
			schedule := fsrs.NewCard()
			if reps < 0 || lapses < 0 || due < 0 {
				return errors.New("invalid Anki schedule counters")
			}
			if queue == 2 || queue == 3 {
				if interval < 0 || interval > 365000 || due > 365000 || created < 0 || created > 253402214400 {
					return errors.New("unsupported Anki interval")
				}
				schedule.State = fsrs.Review
				if queue == 3 {
					schedule.State = fsrs.Learning
				}
				schedule.Due = time.Unix(created, 0).AddDate(0, 0, int(due))
				if schedule.Due.Year() > 9999 {
					return errors.New("Anki due date out of range")
				}
				schedule.LastReview = schedule.Due.AddDate(0, 0, -interval)
				schedule.ScheduledDays = uint64(interval)
				schedule.Difficulty = 5
				schedule.Stability = float64(max(1, interval))
			} else if queue == 1 {
				if due > 253402214400 {
					return errors.New("Anki learning date out of range")
				}
				schedule.State = fsrs.Learning
				schedule.Due = time.Unix(due, 0)
				schedule.LastReview = schedule.Due.Add(-time.Minute)
				schedule.Stability = 1
				schedule.Difficulty = 5
			}
			if queue != 0 {
				if cardType == 3 && (queue == 1 || queue == 3) {
					schedule.State = fsrs.Relearning
				}
				schedule.Reps, schedule.Lapses = uint64(reps), uint64(lapses)
				if strings.HasPrefix(strings.TrimSpace(cardData), "{") {
					var params struct {
						Stability  *float64 `json:"s"`
						Difficulty *float64 `json:"d"`
					}
					if json.Unmarshal([]byte(cardData), &params) != nil {
						return fmt.Errorf("invalid Anki scheduling data for card %d", id)
					}
					if params.Stability != nil || params.Difficulty != nil {
						if params.Stability == nil || params.Difficulty == nil || *params.Stability <= 0 || *params.Stability > 365000 || *params.Difficulty < 1 || *params.Difficulty > 10 {
							return fmt.Errorf("unsupported Anki memory state for card %d", id)
						}
						schedule.Stability, schedule.Difficulty = *params.Stability, *params.Difficulty
					}
				}
			}
			if queue != 0 && len(reviews[id]) > 0 {
				last := reviews[id][len(reviews[id])-1]
				schedule.LastReview = time.Unix(last.Reviewed, 0)
				schedule.ElapsedDays = last.ElapsedDays
			}
			cards[name] = ankiEntry{deck: deck, schedule: schedule, reviews: reviews[id], pausedUntil: pausedUntil, prompt: prompt}
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	if len(cards) == 0 {
		return nil, errors.New("no Anki cards")
	}
	return cards, nil
}

func installAnki(box string, vault *obsidianVaultContext, receipt *NotebookImportReceipt) error {
	tx := &Transaction{}
	defer func() {
		if tx.study != nil {
			tx.study.abort()
		}
	}()
	if err := tx.beginStudy(); err != nil {
		return err
	}
	s := tx.study
	decks := map[string]*riff.Deck{}
	months := map[string][]*riff.Log{}
	engine := util.NewStdLute()
	for _, doc := range vault.Docs {
		if doc.Synthetic || doc.Source == nil {
			return errors.New("unexpected Anki folder")
		}
		entry, ok := vault.Export.cards[doc.Source.RelPath]
		if !ok {
			return errors.New("Anki source changed")
		}
		deck := decks[entry.deck]
		if deck == nil {
			id := ast.NewNodeID()
			for _, ext := range []string{".deck", ".cards"} {
				if err := s.remember("storage/riff/"+id+ext, true); err != nil {
					return err
				}
			}
			cfg := Conf.Flashcard
			d, err := riff.LoadDeck(getRiffDir(), id, cfg.RequestRetention, cfg.MaximumInterval, cfg.Weights)
			if err != nil {
				return err
			}
			deck = d
			deck.Name = entry.deck
			decks[entry.deck] = deck
			s.decks[id] = deck
			s.dirty[id] = true
		}
		tree, err := filesys.LoadTree(box, doc.TargetPath, engine)
		if err != nil {
			return err
		}
		node := tree.Root.FirstChild
		if node == nil || node.Type != ast.NodeHeading || node.ID == "" {
			return errors.New("Anki card has no question heading")
		}
		old := parse.IAL2Map(node.KramdownIAL)
		node.SetIALAttr(NodeAttrRiffDecks, deck.ID)
		if entry.prompt.Answer != "" || len(entry.prompt.Hints) > 0 {
			raw, err := json.Marshal(entry.prompt)
			if err != nil {
				return err
			}
			node.SetIALAttr(studyPromptAttr, base64.StdEncoding.EncodeToString(raw))
		}
		if err = s.track(tree, node, old); err != nil {
			return err
		}
		id := ast.NewNodeID()
		deck.AddCard(id, node.ID)
		deck.GetCard(id).SetImpl(&entry.schedule)
		deck.GetCard(id).(*riff.FSRSCard).PausedUntil = entry.pausedUntil
		for _, review := range entry.reviews {
			review.ID, review.CardID = ast.NewNodeID(), id
			month := time.Unix(review.Reviewed, 0).Format("200601")
			months[month] = append(months[month], &review)
		}
	}
	for _, logs := range months {
		if err := s.appendMonth(logs); err != nil {
			return err
		}
	}
	if err := s.install(); err != nil {
		return err
	}
	// A restore requires matching card membership. Snapshot the installed
	// generation under the study lock, before any subsequent review can run.
	files, revision, err := readStudyFiles(getRiffDir(), true)
	if err != nil {
		return err
	}
	inventory, err := inspectStudy(StudyRequest{Action: "inventory"}, files, revision)
	if err != nil {
		return err
	}
	backup := &StudyBackup{Version: 1, ID: ast.NewNodeID(), Name: "Anki / " + box, Created: time.Now().UTC(), Revision: revision, Cards: inventory.StoredCards, Reviews: inventory.StoredReviews, Bytes: inventory.Bytes}
	for _, deck := range decks {
		backup.ImportDecks = append(backup.ImportDecks, deck.ID)
	}
	slices.Sort(backup.ImportDecks)
	if util.IsSymlinkPath(studyBackupDir()) {
		return errors.New("invalid study backup location")
	}
	if err = saveStudyGeneration(files, backup); err != nil {
		return err
	}
	receipt.StudyBackup = backup.ID
	if err := s.finalize(); err != nil {
		return err
	}
	tx.study = nil
	s.publish(tx)
	return nil
}
