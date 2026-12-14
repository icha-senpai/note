package server

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-contrib/sessions"
	"github.com/gin-contrib/sessions/cookie"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/util"
)

func TestWebSocketBoundary(t *testing.T) {
	oldConf, oldStore, oldBypass, oldWS := model.Conf, sessionStore, util.ScribliAccessAuthCodeBypass, util.WebSocketServer
	model.Conf = model.NewAppConf()
	model.Conf.AccessAuthCode = ""
	util.ScribliAccessAuthCodeBypass = false
	sessionStore = cookie.NewStore([]byte("01234567890123456789012345678901"))

	router := gin.New()
	router.Use(func(c *gin.Context) {
		if peer := c.GetHeader("X-Test-Peer"); peer != "" {
			c.Request.RemoteAddr = peer
			c.Request.Header.Del("X-Test-Peer")
		}
		c.Next()
	})
	router.Use(sessions.Sessions("scribli", sessionStore))
	router.GET("/cookie", func(c *gin.Context) {
		session := util.GetSession(c)
		util.GetWorkspaceSession(session).AccessAuthCode = c.Query("password")
		if err := session.Save(c); err != nil {
			c.AbortWithStatus(http.StatusInternalServerError)
		}
	})
	serveWebSocket(router)
	wsServer := util.WebSocketServer
	server := httptest.NewServer(router)
	baseline := util.CountSessions()
	wait := func(check func() bool) bool {
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			if check() {
				return true
			}
			time.Sleep(5 * time.Millisecond)
		}
		return check()
	}
	t.Cleanup(func() {
		if !wait(func() bool { return util.CountSessions() == baseline && wsServer.Len() == 0 }) {
			t.Errorf("sessions remained at cleanup: pools=%d, sockets=%d", util.CountSessions(), wsServer.Len())
			_ = wsServer.Close()
			wait(func() bool { return util.CountSessions() == baseline })
		} else {
			_ = wsServer.Close()
		}
		server.Close()
		model.Conf, sessionStore, util.ScribliAccessAuthCodeBypass, util.WebSocketServer = oldConf, oldStore, oldBypass, oldWS
	})
	waitEmpty := func(t *testing.T) {
		t.Helper()
		if !wait(func() bool { return util.CountSessions() == baseline && wsServer.Len() == 0 }) {
			t.Fatalf("sessions did not close: pools=%d, sockets=%d", util.CountSessions(), wsServer.Len())
		}
	}
	base := "ws" + strings.TrimPrefix(server.URL, "http") + "/ws"
	dial := func(t *testing.T, query string, headers http.Header) *websocket.Conn {
		t.Helper()
		conn, response, err := websocket.DefaultDialer.Dial(base+"?"+query, headers)
		if err != nil {
			t.Fatalf("websocket dial: %v, response: %v", err, response)
		}
		t.Cleanup(func() { conn.Close() })
		return conn
	}
	isMain := func(app, id string) bool {
		for _, session := range util.SessionsByType("main") {
			gotApp, _ := session.Get("app")
			gotID, _ := session.Get("id")
			if gotApp == app && gotID == id {
				return true
			}
		}
		return false
	}
	acceptMain := func(t *testing.T, app, id string, headers http.Header) {
		t.Helper()
		conn := dial(t, "app="+app+"&id="+id+"&type=main", headers)
		if !wait(func() bool { return isMain(app, id) }) {
			t.Fatal("main session was not registered")
		}
		util.BroadcastByTypeAndApp("main", app, "boundary-test", 0, "", nil)
		_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		_, msg, err := conn.ReadMessage()
		if err != nil || !strings.Contains(string(msg), `"cmd":"boundary-test"`) {
			t.Fatalf("main session did not receive broadcast: %s, %v", msg, err)
		}
		conn.Close()
		waitEmpty(t)
	}
	reject := func(t *testing.T, query string, headers http.Header) {
		t.Helper()
		conn := dial(t, query, headers)
		_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		_, _, err := conn.ReadMessage()
		var netErr net.Error
		if err == nil || (errors.As(err, &netErr) && netErr.Timeout()) {
			t.Fatalf("request was not closed by authentication: %v", err)
		}
		conn.Close()
		waitEmpty(t)
	}

	for i, tt := range []struct {
		name    string
		headers http.Header
		allow   bool
	}{
		{"local", nil, true},
		{"nonlocal", http.Header{"X-Test-Peer": {"192.0.2.1:1234"}}, false},
		{"forged forwarded", http.Header{"X-Forwarded-For": {"127.0.0.1"}}, false},
		{"internal proxy local", http.Header{util.LocalProxyHeader: {util.LocalProxyToken}, "X-Forwarded-For": {"127.0.0.1", "::1"}}, true},
		{"internal proxy remote", http.Header{util.LocalProxyHeader: {util.LocalProxyToken}, "X-Forwarded-For": {"127.0.0.1", "192.0.2.1"}}, false},
	} {
		t.Run("no password "+tt.name, func(t *testing.T) {
			app, id := fmt.Sprintf("scribli-ws-local-%d", i), fmt.Sprintf("id-%d", i)
			if tt.allow {
				acceptMain(t, app, id, tt.headers)
			} else {
				reject(t, "app="+app+"&id="+id+"&type=main", tt.headers)
			}
		})
	}

	util.ScribliAccessAuthCodeBypass = true
	acceptMain(t, "scribli-ws-bypass", "bypass", http.Header{"X-Test-Peer": {"192.0.2.1:1234"}})
	util.ScribliAccessAuthCodeBypass = false

	conn, response, err := websocket.DefaultDialer.Dial(base+"?app=scribli-cross&id=cross&type=main", http.Header{"Origin": {"https://evil.example"}})
	if conn != nil {
		conn.Close()
	}
	if err == nil || response == nil || response.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin websocket: response %v, error %v", response, err)
	}

	getCookie := func(password string) *http.Cookie {
		t.Helper()
		resp, err := http.Get(server.URL + "/cookie?password=" + password)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		cookies := resp.Cookies()
		if resp.StatusCode != http.StatusOK || len(cookies) != 1 {
			t.Fatalf("cookie setup: status %d, cookies %d", resp.StatusCode, len(cookies))
		}
		return cookies[0]
	}
	goodCookie, badCookie := getCookie("password"), getCookie("wrong")
	model.Conf.AccessAuthCode = "password"
	acceptMain(t, "scribli-ws-cookie", "cookie", http.Header{"Cookie": {goodCookie.String()}})
	conn, response, err = websocket.DefaultDialer.Dial(base+"?app=scribli-cross-cookie&id=cross&type=main", http.Header{
		"Origin": {"https://evil.example"}, "Cookie": {goodCookie.String()},
	})
	if conn != nil {
		conn.Close()
	}
	if err == nil || response == nil || response.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin cookie websocket: response %v, error %v", response, err)
	}
	reject(t, "app=scribli-ws-missing&id=missing&type=main", nil)
	reject(t, "app=scribli-ws-wrong&id=wrong&type=main", http.Header{"Cookie": {badCookie.String()}})
	token, err := model.CreatePluginJWT("boundary-test")
	if err != nil {
		t.Fatal(err)
	}
	acceptMain(t, "scribli-ws-jwt", "jwt", http.Header{model.XAuthTokenKey: {token}})
	reject(t, "app=scribli-ws-bad-jwt&id=bad-jwt&type=main", http.Header{model.XAuthTokenKey: {"invalid"}})

	for i, query := range []string{
		"app=scribli-ws-auth-a&id=auth&type=auth",
		"type=auth&id=auth&app=scribli-ws-auth-b",
	} {
		t.Run(fmt.Sprintf("auth quarantine %d", i), func(t *testing.T) {
			mainApp := fmt.Sprintf("scribli-ws-receiver-%d", i)
			main := dial(t, "app="+mainApp+"&id=main&type=main", http.Header{"Cookie": {goodCookie.String()}})
			if !wait(func() bool { return isMain(mainApp, "main") }) {
				t.Fatal("main session not registered")
			}
			auth := dial(t, query, nil)
			if !wait(func() bool { return util.CountSessions() == baseline+2 }) {
				t.Fatal("auth keepalive was not registered")
			}
			all, err := wsServer.Sessions()
			if err != nil {
				t.Fatal(err)
			}
			foundAuth := false
			for _, session := range all {
				id, _ := session.Get("id")
				typ, _ := session.Get("type")
				if id == "auth" && typ == "auth" && util.IsAuthSession(session) {
					foundAuth = true
				}
			}
			if !foundAuth {
				t.Fatal("registered auth keepalive not found")
			}
			for _, typ := range []string{"main", "auth"} {
				for _, session := range util.SessionsByType(typ) {
					if util.IsAuthSession(session) {
						t.Fatalf("auth session present in normal %s pool", typ)
					}
				}
			}
			util.Broadcast([]byte(`{"cmd":"normal-broadcast"}`))
			_ = main.SetReadDeadline(time.Now().Add(2 * time.Second))
			_, msg, err := main.ReadMessage()
			if err != nil || !strings.Contains(string(msg), "normal-broadcast") {
				t.Fatalf("main missed normal broadcast: %s, %v", msg, err)
			}
			command := []byte(`{"cmd":"boundary-nonexistent","reqId":1,"param":{}}`)
			if err := main.WriteMessage(websocket.TextMessage, command); err != nil {
				t.Fatal(err)
			}
			_, msg, err = main.ReadMessage()
			if err != nil || !strings.Contains(string(msg), "boundary-nonexistent") {
				t.Fatalf("main command was not dispatched: %s, %v", msg, err)
			}
			if err := auth.WriteMessage(websocket.TextMessage, command); err != nil {
				t.Fatal(err)
			}
			_ = auth.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
			_, msg, err = auth.ReadMessage()
			var netErr net.Error
			if err == nil || !errors.As(err, &netErr) || !netErr.Timeout() {
				t.Fatalf("auth keepalive received broadcast or command response: %s, %v", msg, err)
			}
			auth.Close()
			main.Close()
			waitEmpty(t)
		})
	}
	for i, query := range []string{
		"app=scribli-ws-dupe&id=auth&type=auth&id=main",
		"type=auth&id=auth&app=scribli-ws-dupe&type=main",
		"app=scribli-ws-dupe&app=scribli-ws-other&id=auth&type=auth",
		"app=scribli-ws-malformed&id=auth&type=auth&bad=%xx",
	} {
		t.Run(fmt.Sprintf("invalid query %d", i), func(t *testing.T) {
			reject(t, query, nil)
			reject(t, query, http.Header{"Cookie": {goodCookie.String()}})
		})
	}
}
