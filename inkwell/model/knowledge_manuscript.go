package model

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode"

	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
	"github.com/icha-senpai/note/third_party/forks/lute/render"
)

type Manuscript struct {
	EditorialNotes []EditorialNote     `json:"editorialNotes,omitempty"`
	EmptyFolders   []ManuscriptFolder  `json:"emptyFolders,omitempty"`
	Sources        []ResearchSource    `json:"sources,omitempty"`
	Layout         PublicationLayout   `json:"layout"`
	ID             string              `json:"id"`
	Title          string              `json:"title"`
	Goal           int                 `json:"goal"`
	Archived       bool                `json:"archived"`
	Sections       []ManuscriptSection `json:"sections"`
}

// Empty folders have no section on which to store their label. Their position
// is the number of sections preceding them, independent of publication layout.
type ManuscriptFolder struct {
	Name  string `json:"name"`
	Index int    `json:"index"`
}

type ManuscriptSection struct {
	EditorialNotes []EditorialNote    `json:"editorialNotes,omitempty"`
	Citations      []ResearchCitation `json:"citations,omitempty"`
	Threads        []EditorialThread  `json:"threads,omitempty"`
	ID             string             `json:"id"`
	Object         string             `json:"object"`
	Heading        string             `json:"heading"`
	Folder         string             `json:"folder,omitempty"`
	Scene          bool               `json:"scene,omitempty"`
	Stage          string             `json:"stage"`
	Goal           int                `json:"goal"`
	Notes          string             `json:"notes"`
	Citation       string             `json:"citation"`
	Exclude        bool               `json:"exclude"`
	Pinned         bool               `json:"pinned"`
	Hash           string             `json:"hash"`
	LiveHash       string             `json:"liveHash,omitempty"`
	LiveMarkdown   string             `json:"liveMarkdown,omitempty"`
	Words          int                `json:"words"`
	Markdown       string             `json:"markdown,omitempty"`
	Changed        bool               `json:"changed,omitempty"`
	Missing        bool               `json:"missing,omitempty"`
}

type EditorialNote struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Text     string `json:"text"`
	Category string `json:"category"`
	Priority string `json:"priority"`
	Done     bool   `json:"done"`
	Quote    string `json:"quote,omitempty"`
	Start    int    `json:"start,omitempty"`
}

func normalizeEditorialNotes(notes, previous []EditorialNote, seen map[string]bool, chapter bool) ([]EditorialNote, error) {
	if notes == nil {
		notes = previous
	}
	notes = slices.Clone(notes)
	for i := range notes {
		n := &notes[i]
		n.Title = strings.TrimSpace(n.Title)
		if n.ID == "" {
			n.ID = ast.NewNodeID()
		}
		if n.Priority == "" {
			n.Priority = "normal"
		}
		if seen[n.ID] || len(seen) >= 5000 || len(n.ID) > 64 || n.Title == "" || len(n.Title) > 512 ||
			strings.ContainsAny(n.Title+n.ID+n.Category, "\r\n") || len(n.Text) > 65536 || len(n.Category) > 256 ||
			!slices.Contains([]string{"low", "normal", "high"}, n.Priority) || len(n.Quote) > 65536 || n.Start < 0 ||
			(!chapter && n.Quote != "") || (n.Quote == "" && n.Start != 0) {
			return nil, errors.New("invalid or duplicate editorial note")
		}
		seen[n.ID] = true
	}
	return notes, nil
}

type ManuscriptDraft struct {
	images         map[string]map[string]string
	imageBytes     int
	ImagesIncluded int `json:"imagesIncluded,omitempty"`
	ImagesOmitted  int `json:"imagesOmitted,omitempty"`
	Manuscript
	HTML     string               `json:"html,omitempty"`
	Warnings []PublicationWarning `json:"warnings,omitempty"`
	Words    int                  `json:"words"`
	Complete bool                 `json:"complete"`
	Markdown string               `json:"markdown,omitempty"`
}

func manuscriptWords(text string) int {
	count := 0
	word := false
	for _, r := range text {
		switch {
		case unicode.Is(unicode.Han, r) || unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r):
			count++
			word = false
		case unicode.IsLetter(r) || unicode.IsNumber(r):
			if !word {
				count++
			}
			word = true
		case r != '\'' && r != '\u2019' && !unicode.IsMark(r):
			word = false
		}
	}
	return count
}

func (s *knowledgeState) sectionSource(box, id string) (md string, words int, err error) {
	return s.sectionContent(box, id, nil)
}

func (s *knowledgeState) sectionContent(box, id string, images map[string]bool) (md string, words int, err error) {
	if c := s.captures[id]; c != nil {
		return c.Text, manuscriptWords(c.Text), nil
	}
	if !ast.IsNodeIDPattern(id) {
		return "", 0, ErrInvalidID
	}
	bt := treenode.GetBlockTreeInBox(id, box)
	if bt == nil || bt.BoxID != box {
		return "", 0, ErrBlockNotFound
	}
	raw, err := readCurrentDocVersionDataLocked(bt)
	if err != nil {
		return "", 0, err
	}
	tree, err := parseDocVersionTree(raw, bt.RootID)
	if err != nil {
		return "", 0, err
	}
	if bt.ID == bt.RootID {
		expandReusableEmbeds(tree, box)
	}
	return renderSectionTree(tree, bt, id, box, images)
}

func renderSectionTree(tree *parse.Tree, bt *treenode.BlockTree, id, box string, images map[string]bool) (md string, words int, err error) {
	if bt.ID != bt.RootID {
		node := treenode.GetNodeInTree(tree, id)
		if node == nil {
			return "", 0, ErrBlockNotFound
		}
		// Only detach from this private parse, never the editor's cached tree.
		node.Unlink()
		tree = &parse.Tree{Root: &ast.Node{Type: ast.NodeDocument}}
		tree.Root.AppendChild(node)
	}
	if images != nil {
		ast.Walk(tree.Root, func(n *ast.Node, enter bool) ast.WalkStatus {
			if enter && n.Type == ast.NodeImage {
				if dest := n.ChildByType(ast.NodeLinkDest); dest != nil {
					if key := publicationAsset(box, string(dest.Tokens)); key != "" {
						images[key] = true
					}
				}
			}
			return ast.WalkContinue
		})
	}
	words = manuscriptWords(tree.Root.Content())
	engine := NewLute()
	engine.SetUnorderedListMarker("-")
	md = strings.TrimSpace(string(render.NewProtyleExportMdRenderer(tree, engine.RenderOptions, engine.ParseOptions).Render()))
	return md, words, nil
}

func (s *knowledgeState) manuscriptChange(req KnowledgeRequest) (*Manuscript, error) {
	if req.Manuscript == nil {
		return nil, errors.New("manuscript required")
	}
	m := *req.Manuscript
	if req.RestoreRevision != "" {
		return &m, nil
	}
	m.Sections = slices.Clone(m.Sections)
	if !m.Layout.valid() {
		return nil, errors.New("invalid publication layout")
	}
	m.Title = strings.TrimSpace(m.Title)
	if m.Title == "" || len(m.Title) > 512 || strings.ContainsAny(m.Title, "\r\n") || m.Goal < 0 || len(m.Sections) > 1000 {
		return nil, errors.New("invalid manuscript title, goal or section count")
	}
	previous := map[string]ManuscriptSection{}
	var priorNotes []EditorialNote
	if m.ID == "" {
		m.ID = ast.NewNodeID()
	} else {
		old, ok := s.manuscripts[m.ID]
		if !ok {
			return nil, errors.New("unknown manuscript")
		}
		if m.Sources == nil {
			m.Sources = old.Sources
		}
		priorNotes = old.EditorialNotes
		if m.EmptyFolders == nil {
			m.EmptyFolders = old.EmptyFolders
		}
		for _, section := range old.Sections {
			previous[section.ID] = section
		}
	}
	seen := map[string]bool{}
	var noteErr error
	m.EditorialNotes, noteErr = normalizeEditorialNotes(m.EditorialNotes, priorNotes, seen, false)
	if noteErr != nil {
		return nil, noteErr
	}
	if len(m.EmptyFolders) > 1000 {
		return nil, errors.New("too many empty folders")
	}
	m.EmptyFolders = slices.Clone(m.EmptyFolders)
	for i := range m.EmptyFolders {
		f := &m.EmptyFolders[i]
		f.Name = strings.TrimSpace(f.Name)
		if f.Name == "" || len(f.Name) > 512 || strings.ContainsAny(f.Name, "\r\n") || f.Index < 0 {
			return nil, errors.New("invalid empty folder")
		}
		f.Index = min(f.Index, len(m.Sections))
	}
	if err := m.validateSources(); err != nil {
		return nil, err
	}
	for i := range m.Sections {
		part := &m.Sections[i]
		if len(part.Folder) > 512 || strings.ContainsAny(part.Folder, "\r\n") {
			return nil, errors.New("invalid manuscript folder")
		}
		if part.Goal < 0 || len(part.Heading) > 512 || strings.ContainsAny(part.Heading, "\r\n") || len(part.Notes) > 65536 || len(part.Citation) > 4096 {
			return nil, errors.New("invalid section metadata")
		}
		if part.Stage == "" {
			part.Stage = "draft"
		}
		if !slices.Contains([]string{"draft", "review", "revised", "final"}, part.Stage) {
			return nil, errors.New("invalid editorial stage")
		}
		old, exists := previous[part.ID]
		if part.ID == "" {
			part.ID = ast.NewNodeID()
		} else if !exists || old.Object != part.Object {
			return nil, errors.New("unknown, repeated or reassigned section ID")
		}
		delete(previous, part.ID)
		part.EditorialNotes, noteErr = normalizeEditorialNotes(part.EditorialNotes, old.EditorialNotes, seen, true)
		if noteErr != nil {
			return nil, noteErr
		}
		if part.Citations == nil {
			part.Citations = old.Citations
		}
		if err := m.validateCitations(part.Citations); err != nil {
			return nil, fmt.Errorf("section %d: %w", i+1, err)
		}
		part.Threads = old.Threads
		part.Markdown, part.Words, part.Changed, part.Missing = "", 0, false, false
		part.LiveHash, part.LiveMarkdown = "", ""
		if exists && old.Pinned && part.Pinned && part.Hash == old.Hash {
			part.Markdown, part.Words = old.Markdown, old.Words
			continue
		}
		md, words, err := s.sectionSource(req.Notebook, part.Object)
		if err != nil {
			if exists && !part.Pinned && !old.Pinned && part.Hash == old.Hash {
				part.Words = old.Words
				continue
			}
			return nil, fmt.Errorf("section %d: source unavailable", i+1)
		}
		hash := resourceHash([]byte(md))
		if (exists || part.Hash != "") && part.Hash != hash {
			return nil, fmt.Errorf("section %d changed; review its source before saving", i+1)
		}
		part.Hash, part.Words = hash, words
		if part.Pinned {
			part.Markdown = md
		}
	}
	return &m, nil
}

func (s *knowledgeState) draft(box, id string) (*ManuscriptDraft, error) {
	return s.publicationDraft(box, id, false)
}

func (s *knowledgeState) publicationDraft(box, id string, includeImages bool) (*ManuscriptDraft, error) {
	m, ok := s.manuscripts[id]
	if !ok {
		return nil, errors.New("unknown manuscript")
	}
	m.Sections = slices.Clone(m.Sections)
	d := &ManuscriptDraft{Manuscript: m, Complete: true}
	if includeImages {
		d.images = map[string]map[string]string{}
	}
	media := publicationImages{box: box, cache: map[string]string{}}
	var out strings.Builder
	bib := m.bibliography()
	out.WriteString("# " + m.Title + "\n")
	if m.Layout.Byline != "" {
		out.WriteString("\n" + m.Layout.Byline + "\n")
	}
	for i := range d.Sections {
		p := &d.Sections[i]
		var sources map[string]bool
		if includeImages && !p.Exclude {
			sources = map[string]bool{}
		}
		md, words, err := s.sectionContent(box, p.Object, sources)
		p.Missing = err != nil
		if err == nil {
			hash := resourceHash([]byte(md))
			p.Changed = p.Hash != hash
			if p.Pinned && p.Changed {
				p.LiveHash, p.LiveMarkdown = hash, md
			}
			if !p.Pinned {
				p.Markdown, p.Words, p.Hash = md, words, hash
			}
		}
		p.Threads = slices.Clone(p.Threads)
		for j, t := range p.Threads {
			p.Threads[j].Stale = t.State == "open" && (t.Hash != p.Hash || p.Missing && !p.Pinned)
		}
		if p.Exclude {
			continue
		}
		warn := func(reason string) {
			d.Warnings = append(d.Warnings, PublicationWarning{Section: p.ID, Reason: reason})
		}
		if p.Missing {
			warn("missing")
		} else if p.Changed {
			warn("changed")
		}
		if p.Stage != "final" {
			warn("unfinished")
		}
		if slices.ContainsFunc(p.Threads, func(t EditorialThread) bool { return t.State == "open" }) {
			warn("discussion")
		}
		if includeImages {
			d.images[p.ID] = media.resolve(p.Markdown, sources)
		} else if strings.Contains(p.Markdown, "![") || strings.Contains(p.Markdown, "<img") {
			warn("media")
		}
		if p.Missing && !p.Pinned {
			d.Complete = false
			continue
		}
		d.Words += p.Words
		if p.Heading != "" {
			out.WriteString("\n## " + p.Heading + "\n")
		}
		out.WriteString("\n" + p.Markdown + "\n")
		if p.Citation != "" {
			out.WriteString("\n> " + strings.ReplaceAll(p.Citation, "\n", "\n> ") + "\n")
		}
		for _, cite := range p.Citations {
			n := bib.number(cite.Source)
			fmt.Fprintf(&out, "\n> [%d]%s\n", n, referenceMarkdown(cite.suffix()))
		}
	}
	if d.Complete {
		if len(bib.refs) > 0 {
			out.WriteString("\n## References\n")
			for i, ref := range bib.refs {
				fmt.Fprintf(&out, "\n%d. %s\n", i+1, referenceMarkdown(ref))
			}
		}
		d.Markdown = out.String()
		d.HTML = d.PublicationHTML()
	}
	return d, nil
}

// List counts reflect the saved outline, without reading every live source or
// adding derived fields to the persisted journal.
type ManuscriptSummary struct {
	Manuscript
	SavedWords int `json:"savedWords"`
}

func (s *knowledgeState) manuscriptResult(req KnowledgeRequest, result *KnowledgeResult) error {
	result.Manuscripts = []ManuscriptSummary{}
	for _, m := range s.manuscripts {
		words := 0
		for _, section := range m.Sections {
			if !section.Exclude {
				words += section.Words
			}
		}
		m.Sections = nil
		m.EmptyFolders = nil
		m.EditorialNotes = nil
		m.Sources = nil
		result.Manuscripts = append(result.Manuscripts, ManuscriptSummary{Manuscript: m, SavedWords: words})
	}
	slices.SortFunc(result.Manuscripts, func(a, b ManuscriptSummary) int { return strings.Compare(a.Title+a.ID, b.Title+b.ID) })
	if req.ManuscriptID != "" {
		d, err := s.publicationDraft(req.Notebook, req.ManuscriptID, req.Action == "manuscripts" && req.IncludeImages)
		if err != nil {
			return err
		}
		result.Draft = d
	}
	return nil
}
