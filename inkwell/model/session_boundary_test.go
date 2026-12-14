package model

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-contrib/sessions"
	"github.com/gin-contrib/sessions/cookie"
	"github.com/gin-gonic/gin"
	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/util"
)

func TestSessionBoundary(t *testing.T) {
	oldConf, oldBypass, oldWorkspaceName := Conf, util.ScribliAccessAuthCodeBypass, util.WorkspaceName
	Conf = NewAppConf()
	Conf.Api = conf.NewAPI()
	Conf.AccessAuthCode = "password"
	Conf.Api.Token = "api-token"
	util.ScribliAccessAuthCodeBypass = false
	util.WorkspaceName = "workspace"
	t.Cleanup(func() {
		Conf, util.ScribliAccessAuthCodeBypass, util.WorkspaceName = oldConf, oldBypass, oldWorkspaceName
	})

	router := gin.New()
	router.Use(sessions.Sessions("scribli", cookie.NewStore([]byte("01234567890123456789012345678901"))))
	router.GET("/login-test", func(c *gin.Context) {
		session := util.GetSession(c)
		util.GetWorkspaceSession(session).AccessAuthCode = "password"
		if err := session.Save(c); err != nil {
			t.Error(err)
		}
	})
	router.GET("/api/test", CheckAuth, func(c *gin.Context) { c.Status(http.StatusNoContent) })
	for _, path := range []string{"/assets/test", "/export/test", "/api/system/exit", "/api/system/getNetwork", "/api/system/getWorkspaceInfo"} {
		router.GET(path, CheckAuth, func(c *gin.Context) { c.Status(http.StatusNoContent) })
	}

	login := httptest.NewRecorder()
	router.ServeHTTP(login, httptest.NewRequest("GET", "http://localhost:6806/login-test", nil))
	cookies := login.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("expected session cookie, got %d", len(cookies))
	}
	for _, tt := range []struct {
		name, path, peer, origin, forwarded, authorization string
		cookie                                             bool
		want                                               int
	}{
		{"local asset", "/assets/test", "127.0.0.1:1234", "", "", "", false, 204},
		{"spoofed asset", "/assets/test", "127.0.0.1:1234", "", "127.0.0.1", "", false, 401},
		{"remote password required", "/api/test", "192.0.2.1:1234", "", "", "", false, 401},
		{"valid session", "/api/test", "192.0.2.1:1234", "http://localhost:6806", "", "", true, 204},
		{"valid session without origin", "/api/test", "192.0.2.1:1234", "", "", "", true, 204},
		{"mismatched origin cookie", "/api/test", "192.0.2.1:1234", "http://localhost:6807", "", "", true, 401},
		{"cross origin cookie", "/api/test", "192.0.2.1:1234", "https://evil.example", "", "", true, 401},
		{"token without origin", "/api/test", "192.0.2.1:1234", "", "", "Token api-token", false, 204},
		{"token cross origin", "/api/test", "192.0.2.1:1234", "https://evil.example", "", "Token api-token", false, 204},
		{"invalid token", "/api/test", "192.0.2.1:1234", "", "", "Token wrong", false, 401},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "http://localhost:6806"+tt.path, nil)
			r.RemoteAddr = tt.peer
			r.RequestURI = r.URL.RequestURI()
			if tt.origin != "" {
				r.Header.Set("Origin", tt.origin)
			}
			if tt.forwarded != "" {
				r.Header.Set("X-Forwarded-For", tt.forwarded)
			}
			if tt.authorization != "" {
				r.Header.Set("Authorization", tt.authorization)
			}
			if tt.cookie {
				r.AddCookie(cookies[0])
			}
			w := httptest.NewRecorder()
			router.ServeHTTP(w, r)
			if w.Code != tt.want {
				t.Fatalf("got %d, want %d: %s", w.Code, tt.want, w.Body.String())
			}
		})
	}
	for _, path := range []string{"/assets/test", "/export/test", "/api/system/exit", "/api/system/getNetwork", "/api/system/getWorkspaceInfo"} {
		for _, header := range []string{"Forwarded", "X-Forwarded-For", "X-Real-IP", "X-Forwarded-Host", "X-Forwarded-Proto"} {
			t.Run("exemption "+path+" "+header, func(t *testing.T) {
				r := httptest.NewRequest("GET", path, nil)
				r.Host, r.RemoteAddr = "localhost:6806", "127.0.0.1:1234"
				r.Header.Set(header, "127.0.0.1")
				w := httptest.NewRecorder()
				router.ServeHTTP(w, r)
				if w.Code != http.StatusUnauthorized {
					t.Fatalf("forged %s granted exemption: %d", header, w.Code)
				}
			})
		}
	}
	invalidCookie := httptest.NewRequest("GET", "/api/test", nil)
	invalidCookie.Host, invalidCookie.RemoteAddr = "localhost:6806", "192.0.2.1:1234"
	invalidCookie.AddCookie(&http.Cookie{Name: cookies[0].Name, Value: "invalid"})
	invalidCookieResponse := httptest.NewRecorder()
	router.ServeHTTP(invalidCookieResponse, invalidCookie)
	if invalidCookieResponse.Code != http.StatusUnauthorized {
		t.Fatalf("invalid cookie got %d", invalidCookieResponse.Code)
	}
	basic := httptest.NewRequest("GET", "http://localhost:6806/api/test", nil)
	basic.RemoteAddr = "192.0.2.1:1234"
	basic.SetBasicAuth("workspace", "password")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, basic)
	if w.Code != http.StatusNoContent {
		t.Fatalf("valid Basic authentication got %d", w.Code)
	}
	basic.SetBasicAuth("workspace", "wrong")
	w = httptest.NewRecorder()
	router.ServeHTTP(w, basic)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("invalid Basic authentication got %d", w.Code)
	}
	Conf.AccessAuthCode = ""
	for _, tt := range []struct {
		name, peer, host, origin string
		headers                  http.Header
		want                     int
	}{
		{"IPv4", "127.0.0.1:1234", "localhost:6806", "", nil, 204},
		{"IPv6", "[::1]:1234", "[::1]:6806", "http://[::1]:6806", nil, 204},
		{"no port", "127.0.0.1:1234", "localhost", "", nil, 204},
		{"remote", "192.0.2.1:1234", "localhost", "", nil, 401},
		{"forwarded", "127.0.0.1:1234", "localhost", "", http.Header{"Forwarded": {"for=127.0.0.1"}}, 401},
		{"xff", "127.0.0.1:1234", "localhost", "", http.Header{"X-Forwarded-For": {"127.0.0.1"}}, 401},
		{"real IP", "127.0.0.1:1234", "localhost", "", http.Header{"X-Real-Ip": {"127.0.0.1"}}, 401},
		{"forwarded host", "127.0.0.1:1234", "localhost", "", http.Header{"X-Forwarded-Host": {"localhost"}}, 401},
		{"forwarded proto", "127.0.0.1:1234", "localhost", "", http.Header{"X-Forwarded-Proto": {"http"}}, 401},
		{"proxy local", "127.0.0.1:1234", "localhost", "", http.Header{util.LocalProxyHeader: {util.LocalProxyToken}, "X-Forwarded-For": {"127.0.0.1", "::1"}, "X-Forwarded-Host": {"localhost"}}, 204},
		{"proxy remote second header", "127.0.0.1:1234", "localhost", "", http.Header{util.LocalProxyHeader: {util.LocalProxyToken}, "X-Forwarded-For": {"127.0.0.1", "192.0.2.1"}}, 401},
		{"proxy remote second hop", "127.0.0.1:1234", "localhost", "", http.Header{util.LocalProxyHeader: {util.LocalProxyToken}, "X-Forwarded-For": {"127.0.0.1, 192.0.2.1"}}, 401},
		{"proxy bad forwarded host second header", "127.0.0.1:1234", "localhost", "", http.Header{util.LocalProxyHeader: {util.LocalProxyToken}, "X-Forwarded-For": {"127.0.0.1"}, "X-Forwarded-Host": {"localhost", "evil.example"}}, 401},
		{"malformed host", "127.0.0.1:1234", "localhost:", "", nil, 401},
		{"foreign host", "127.0.0.1:1234", "evil.example", "", nil, 401},
		{"malformed origin", "127.0.0.1:1234", "localhost", "http://localhost/path", nil, 401},
		{"foreign origin", "127.0.0.1:1234", "localhost", "http://evil.example", nil, 401},
		{"origin host mismatch", "127.0.0.1:1234", "localhost:6806", "http://localhost:6807", nil, 401},
	} {
		t.Run("empty password "+tt.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "/api/test", nil)
			r.Host, r.RemoteAddr = tt.host, tt.peer
			r.Header = tt.headers.Clone()
			if r.Header == nil {
				r.Header = http.Header{}
			}
			if tt.origin != "" {
				r.Header.Set("Origin", tt.origin)
			}
			w := httptest.NewRecorder()
			router.ServeHTTP(w, r)
			if w.Code != tt.want {
				t.Fatalf("got %d, want %d", w.Code, tt.want)
			}
		})
	}
	r := httptest.NewRequest("GET", "http://localhost:6806/api/test", nil)
	r.RemoteAddr = "192.0.2.1:1234"
	w = httptest.NewRecorder()
	router.ServeHTTP(w, r)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("remote without password got %d", w.Code)
	}
	util.ScribliAccessAuthCodeBypass = true
	w = httptest.NewRecorder()
	router.ServeHTTP(w, r)
	if w.Code != http.StatusNoContent {
		t.Fatalf("explicit bypass got %d", w.Code)
	}
}
