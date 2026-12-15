// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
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
	deck     string
	schedule fsrs.Card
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
var ankiCloze = regexp.MustCompile(`(?s)\{\{c([0-9]+)::(.*?)\}\}`)

func ankiClozeFields(parts []string, ord int) ([]string, error) {
	matched := false
	render := func(answer bool) string {
		return ankiCloze.ReplaceAllStringFunc(parts[0], func(s string) string {
			m := ankiCloze.FindStringSubmatch(s)
			content, hint, _ := strings.Cut(m[2], "::")
			if m[1] != strconv.Itoa(ord+1) {
				return content
			}
			matched = true
			if answer {
				return "<b>" + content + "</b>"
			}
			if hint == "" {
				hint = "..."
			}
			return "[" + hint + "]"
		})
	}
	front, back := render(false), render(true)
	if !matched || strings.Contains(front, "{{c") || strings.Contains(back, "{{c") {
		return nil, errors.New("unsupported nested or missing cloze")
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
		rows, e := c.QueryContext(dbctx, `SELECT c.id,c.did,c.ord,c.queue,c.due,c.ivl,c.reps,c.lapses,n.flds,n.tags FROM cards c JOIN notes n ON n.id=c.nid ORDER BY c.id LIMIT 10001`)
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
			var ord, queue, interval, reps, lapses int
			var fields, tags string
			if e = rows.Scan(&id, &did, &ord, &queue, &due, &interval, &reps, &lapses, &fields, &tags); e != nil {
				return e
			}
			total += len(fields) + len(tags)
			if len(cards) >= 10000 || total > 128<<20 {
				return errors.New("Anki deck exceeds 10000 cards or 128 MiB")
			}
			parts := strings.Split(fields, "\x1f")
			cloze := strings.Contains(parts[0], "{{c")
			if (!cloze && (len(parts) < 2 || ord > 1)) || ord < 0 || queue < 0 || queue > 2 {
				return errors.New("unsupported Anki template or queue; separate custom, buried and suspended cards first")
			}
			deck := decks[strconv.FormatInt(did, 10)].Name
			if deck == "" {
				return errors.New("missing Anki deck name")
			}
			if cloze {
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
			if queue == 2 {
				if interval < 0 || interval > 365000 || due < 0 || due > 365000 || reps < 0 || lapses < 0 {
					return errors.New("unsupported Anki interval")
				}
				schedule.State = fsrs.Review
				schedule.Due = time.Unix(created, 0).AddDate(0, 0, int(due))
				schedule.LastReview = schedule.Due.AddDate(0, 0, -interval)
				schedule.ScheduledDays = uint64(interval)
				schedule.Difficulty = 5
				schedule.Stability = float64(max(1, interval))
				schedule.Reps = uint64(reps)
				schedule.Lapses = uint64(lapses)
			} else if queue == 1 {
				schedule.State = fsrs.Learning
				schedule.Due = time.Unix(due, 0)
				schedule.LastReview = schedule.Due.Add(-time.Minute)
				schedule.Stability = 1
				schedule.Difficulty = 5
			}
			cards[name] = ankiEntry{deck, schedule}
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

func installAnki(box string, vault *obsidianVaultContext) error {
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
		if err = s.track(tree, node, old); err != nil {
			return err
		}
		id := ast.NewNodeID()
		deck.AddCard(id, node.ID)
		deck.GetCard(id).SetImpl(&entry.schedule)
	}
	if err := s.install(); err != nil {
		return err
	}
	if err := s.finalize(); err != nil {
		return err
	}
	tx.study = nil
	s.publish(tx)
	return nil
}
