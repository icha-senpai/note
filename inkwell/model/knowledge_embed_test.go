// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/base64"
	"strings"
	"testing"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

func TestCapturedPassagesAreInert(t *testing.T) {
	oldConf, oldLangs := Conf, util.Langs
	t.Cleanup(func() { Conf, util.Langs = oldConf, oldLangs })
	Conf = NewAppConf()
	util.Langs = map[string]map[int]string{"en": {350: "Not captured", 351: "Unreadable"}}
	tree := &parse.Tree{Root: &ast.Node{Type: ast.NodeDocument}}
	add := func(script, pin string) *ast.Node {
		n := &ast.Node{ID: ast.NewNodeID(), Type: ast.NodeBlockQueryEmbed}
		n.SetIALAttr("id", n.ID)
		n.SetIALAttr(embedSourceAttr, ast.NewNodeID())
		if pin != "" {
			n.SetIALAttr(embedPinAttr, pin)
		}
		n.AppendChild(&ast.Node{Type: ast.NodeBlockQueryEmbedScript, Tokens: []byte(script)})
		tree.Root.AppendChild(n)
		return n
	}
	text := "**Saved** <b>literal</b> {{nested}}"
	pin := add(reusableScript, base64.RawURLEncoding.EncodeToString([]byte(text)))
	id := pin.ID
	live := add(reusableScript, "")
	bad := add(reusableScript, "!!!")
	other := add("SELECT * FROM blocks WHERE 0", "")
	prepareDocDiffTree(tree)
	for node, want := range map[*ast.Node]string{pin: text, live: "Not captured", bad: "Unreadable"} {
		if node.Type != ast.NodeParagraph || node.FirstChild.Type != ast.NodeText || node.FirstChild.TokensStr() != want || node.FirstChild.Next != nil || node.IALAttr(embedPinAttr) != "" {
			t.Fatalf("unexpected captured passage %q", node.FirstChild.TokensStr())
		}
	}
	if pin.ID != id || pin.IALAttr("id") != id || other.Type != ast.NodeBlockQueryEmbed {
		t.Fatal("changed placement identity or unrelated query")
	}
}

func TestPinnedVersionSurvivesOnlyMatchingPassage(t *testing.T) {
	version := PassageVersion{ID: resourceHash([]byte("history entry")), Created: "1700000000"}
	attr := version.attribute("source", "saved text")
	for _, tc := range []struct{ source, text, attr string }{
		{"source", "saved text", ""},
		{"other", "saved text", attr},
		{"source", "changed text", attr},
		{"source", "saved text", strings.Replace(attr, ":1700000000:", ":1800000000:", 1)},
		{"source", "saved text", "damaged"},
	} {
		pin := ReusableEmbed{Source: tc.source, Markdown: tc.text}
		pin.readVersionAttr(tc.attr)
		if pin.PinnedVersion != nil || pin.Markdown != tc.text {
			t.Fatal("stale metadata attributed or changed a passage")
		}
	}
}
