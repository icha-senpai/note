// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/icha-senpai/note/inkwell/util"
)

type trelloArchive struct {
	Name  string
	Lists []struct{ ID string }
	Cards []struct {
		ID, Name    string
		Attachments []struct{ ID, Name, URL string }
	}
}

func stageTrelloBoard(file string) error {
	raw, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	var b trelloArchive
	if json.Unmarshal(raw, &b) != nil || len(b.Lists) == 0 || len(b.Cards) == 0 || b.Cards[0].ID == "" || b.Lists[0].ID == "" {
		return nil
	}
	var info ImportSummary
	rows, err := readTrello(string(raw), &info)
	if err != nil {
		return err
	}
	records := map[string][]string{}
	for _, r := range rows[1:] {
		if r[7] != "" {
			records[r[7]] = r
		}
	}
	var index strings.Builder
	fmt.Fprintf(&index, "[JSON](%s)\n\n", url.PathEscape(filepath.Base(file)))
	for i, card := range b.Cards {
		r := records[card.ID]
		if r == nil {
			continue
		}
		title := strings.Join(strings.Fields(card.Name), " ")
		name := fmt.Sprintf("Card %d.md", i+1)
		fmt.Fprintf(&index, "- [%s](%s.pages/%s)\n", strings.ReplaceAll(title, "]", `\]`), url.PathEscape(filepath.Base(file)), url.PathEscape(name))
		var page strings.Builder
		fmt.Fprintf(&page, "# %s\n\n%s\n\n", title, r[2])
		for _, col := range []int{14, 15} {
			if r[col] != "" {
				fmt.Fprintf(&page, "## %s\n\n%s\n\n", rows[0][col], r[col])
			}
		}
		// Attachment URLs are never fetched.
		for _, a := range card.Attachments {
			label := strings.ReplaceAll(a.Name, "]", `\]`)
			if label == "" {
				label = "Attachment"
			}
			target := a.URL
			if local := archiveAttachment(file, card.ID, a.ID, a.Name); local != "" {
				target = local
			}
			if target != "" {
				fmt.Fprintf(&page, "- [%s](<%s>)\n", label, strings.ReplaceAll(target, ">", "%3E"))
			}
		}
		if err = writeExportFile(filepath.Join(file+".pages", name), strings.NewReader(page.String()), 32<<20); err != nil {
			return err
		}
	}
	return writeExportFile(file+".md", strings.NewReader(index.String()), 32<<20)
}

func archiveAttachment(file, card, id, name string) string {
	for _, part := range []string{card, id, name} {
		if part != "" && (part == "." || !filepath.IsLocal(part) || filepath.Base(part) != part || strings.ContainsAny(part, `:/\`)) {
			return ""
		}
	}
	if name == "" {
		return ""
	}
	candidates := []string{filepath.Join("attachments", name)}
	if id != "" {
		candidates = append([]string{filepath.Join("attachments", id, name), filepath.Join("attachments", id+"_"+name)}, candidates...)
	}
	if card != "" {
		candidates = append([]string{filepath.Join("attachments", card, name)}, candidates...)
	}
	var found string
	for _, rel := range candidates {
		if st, e := os.Lstat(filepath.Join(filepath.Dir(file), rel)); e == nil && st.Mode().IsRegular() {
			if found != "" && found != rel {
				return ""
			}
			found = rel
		}
	}
	if found != "" {
		u := url.URL{Path: "../" + filepath.ToSlash(found)}
		return u.String()
	}
	return ""
}

func (v *obsidianVaultContext) planTrelloBoards() error {
	for _, doc := range v.Docs {
		if doc.Synthetic || !strings.HasSuffix(strings.ToLower(doc.RelPath), ".json") {
			continue
		}
		key := obsidianPathKey(doc.RelPath)
		asset := v.Assets[key]
		if asset == nil || asset.Source.Size > transferSize {
			continue
		}
		raw, err := readStableObsidianFile(asset.Source)
		if err != nil {
			return err
		}
		var b trelloArchive
		if json.Unmarshal(raw, &b) != nil || len(b.Lists) == 0 || len(b.Cards) == 0 {
			continue
		}
		q := &TableImport{Format: "trello", Data: string(raw), AllowDuplicate: true, cardPages: map[string]string{}}
		for i, c := range b.Cards {
			page := v.DocsByRel[fmt.Sprintf("%s.pages/card %d", key, i+1)]
			if page != nil {
				q.cardPages[c.ID] = "scribli://blocks/" + page.ID
			}
		}
		if len(q.cardPages) == 0 {
			continue
		}
		name := util.FilterUploadFileName(b.Name)
		if !validKitTitle(name) || len(name) > 140 {
			name = fmt.Sprintf("Board %d", len(v.Export.boards)+1)
		}
		base := name
		for suffix := 2; v.hasBoardName(name); suffix++ {
			name = fmt.Sprintf("%s (%d)", base, suffix)
		}
		s := &ImportSummary{}
		probe := *q
		if _, _, err = probe.prepare(name, s); err != nil {
			return err
		}
		v.Export.boards = append(v.Export.boards, KitRequest{NewDocument: name, Import: q})
		v.Analysis.Tables = append(v.Analysis.Tables, fmt.Sprintf("%s (%d, %d)", name, s.Rows, s.Duplicates))
	}
	return nil
}

func (v *obsidianVaultContext) hasBoardName(name string) bool {
	if v.properties != nil && strings.EqualFold(name, "Note properties") {
		return true
	}
	for _, b := range v.Export.boards {
		if strings.EqualFold(b.NewDocument, name) {
			return true
		}
	}
	return false
}
