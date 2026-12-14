package proxy

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/icha-senpai/note/inkwell/util"
)

func TestFixedPortBoundary(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !util.IsLocalProxyRequest(r) {
			t.Error("proxy did not overwrite caller marker")
		}
		if got := r.Header.Get("X-Forwarded-For"); !strings.HasSuffix(got, "127.0.0.1") {
			t.Errorf("missing actual peer in forwarded chain: %q", got)
		}
		if util.IsLocalRequest(r) {
			t.Error("remote forwarded source was admitted")
		}
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	p := newFixedPortReverseProxy(target)
	r := httptest.NewRequest("GET", "http://localhost:6806/", nil)
	r.RemoteAddr = "127.0.0.1:12345"
	r.Header.Set(util.LocalProxyHeader, "forged")
	r.Header.Set("X-Forwarded-For", "192.0.2.1")
	w := httptest.NewRecorder()
	p.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("proxy status: %d", w.Code)
	}
}
