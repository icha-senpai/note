package render

import (
	"strings"
	"testing"
)

func TestTableCaptionSanitization(t *testing.T) {
	for _, tt := range []struct {
		caption  string
		editable bool
		want     string
	}{
		{`&lt;caption contenteditable=&quot;false&quot; style=&quot;caption-side: bottom;&quot;&gt;A &amp;amp; B&lt;/caption&gt;`, true, `<caption contenteditable="false" style="caption-side: bottom;">A &amp; B</caption>`},
		{`&lt;caption&gt;before&lt;img src=x onerror=alert(1)&gt;after&lt;/caption&gt;`, false, `<caption>beforeafter</caption>`},
		{`&lt;caption onmouseover=&quot;alert(1)&quot;&gt;&lt;script&gt;x&lt;/script&gt;&lt;/caption&gt;`, false, `<caption>x</caption>`},
		{`&amp;lt;img src=x onerror=alert(1)&amp;gt;`, false, `<caption>&lt;img src=x onerror=alert(1)&gt;</caption>`},
		{`A &amp;amp; "B"`, false, `<caption>A &amp; "B"</caption>`},
	} {
		if got := renderTableCaption(tt.caption, tt.editable); got != tt.want {
			t.Errorf("caption %q: got %q, want %q", tt.caption, got, tt.want)
		}
	}
}

func TestTableIALSanitization(t *testing.T) {
	attrs := safeIALAttrs([][]string{
		nil, {"short"}, {"onmouseover", "alert(1)"}, {"bad name", "x"},
		{"custom-ok", `A & B "yes"`}, {"style", `width:1px;" ><img src=x>`},
	})
	if len(attrs) != 2 {
		t.Fatalf("got %v", attrs)
	}
	if attrs[0][0] != "custom-ok" || attrs[0][1] != `A & B &quot;yes&quot;` {
		t.Fatalf("custom attribute lost: %v", attrs[0])
	}
	if strings.Contains(attrs[1][1], `"`) || strings.Contains(attrs[1][1], "<img") {
		t.Fatalf("unsafe style: %v", attrs[1])
	}
}
