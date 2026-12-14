package model

import (
	"strings"
	"testing"

	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
	"github.com/icha-senpai/note/third_party/forks/lute/parse"
)

func TestTableCaptionBoundary(t *testing.T) {
	for _, caption := range []string{
		`&lt;caption&gt;&lt;img src=x onerror=alert(1)&gt;&lt;/caption&gt;`,
		`&amp;lt;caption&amp;gt;&amp;lt;img src=x onerror=alert(1)&amp;gt;&amp;lt;/caption&amp;gt;`,
		`<caption><script>alert(1)</script></caption>`,
		`"><img src=x onerror=alert(1)>`,
	} {
		engine := util.NewLute()
		tree := parse.Parse("", []byte("| a | b |\n| --- | --- |\n| 1 | 2 |\n"), engine.ParseOptions)
		table := tree.Root.FirstChild
		if table == nil || table.Type != ast.NodeTable {
			t.Fatal("missing table")
		}
		table.KramdownIAL = [][]string{{"id", table.ID}, {"caption", caption}, {"colgroup", `width:1px;" ><img src=x onerror=alert(1)>`}}
		for name, output := range map[string]string{
			"preview": engine.ProtylePreview(tree, engine.RenderOptions, engine.ParseOptions),
			"editor":  engine.Tree2BlockDOM(tree, engine.RenderOptions, engine.ParseOptions),
		} {
			if strings.Contains(output, "<img") || strings.Contains(output, "<script") || strings.Contains(output, `onerror="`) {
				t.Errorf("%s contains executable markup: %s", name, output)
			}
		}
	}
}
