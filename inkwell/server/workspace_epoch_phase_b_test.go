package server

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-contrib/sessions/cookie"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/icha-senpai/note/inkwell/cmd"
	"github.com/icha-senpai/note/inkwell/model"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/olahol/melody"
)

type phaseBEpochCommand struct{ ran chan struct{} }

func (c *phaseBEpochCommand) Name() string { return "epoch-test" }
func (c *phaseBEpochCommand) Id() float64  { return 1 }
func (c *phaseBEpochCommand) IsRead() bool { return true }
func (c *phaseBEpochCommand) Exec()        { c.ran <- struct{}{} }

func TestPhaseBWebSocketEpochAdmission(t *testing.T) {
	oldConf, oldStore, oldBypass, oldWS, oldFactory := model.Conf, sessionStore, util.ScribliAccessAuthCodeBypass, util.WebSocketServer, newWorkspaceCommand
	model.Conf = model.NewAppConf()
	sessionStore = cookie.NewStore([]byte("01234567890123456789012345678901"))
	util.ScribliAccessAuthCodeBypass = true
	ran := make(chan struct{}, 2)
	newWorkspaceCommand = func(name string, id float64, param map[string]any, session *melody.Session) cmd.Cmd {
		if name == "epoch-test" {
			return &phaseBEpochCommand{ran: ran}
		}
		return oldFactory(name, id, param, session)
	}
	router := gin.New()
	serveWebSocket(router)
	wsServer := util.WebSocketServer
	server := httptest.NewServer(router)
	defer func() {
		_ = wsServer.Close()
		server.Close()
		model.Conf, sessionStore, util.ScribliAccessAuthCodeBypass, util.WebSocketServer, newWorkspaceCommand = oldConf, oldStore, oldBypass, oldWS, oldFactory
	}()
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/ws?app=scribli-epoch&id=test&type=editor", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	oldEpoch := util.WorkspaceEpoch()
	run, err := util.BeginWorkspaceRestore(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err = run.LockWrites(context.Background()); err != nil {
		t.Fatal(err)
	}
	run.MarkChanged()
	run.Finish(false)
	send := func(epoch any) {
		t.Helper()
		if err := conn.WriteJSON(map[string]any{"cmd": "epoch-test", "reqId": 1, "param": map[string]any{}, "workspaceEpoch": epoch}); err != nil {
			t.Fatal(err)
		}
	}
	send(oldEpoch)
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, raw, err := conn.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	var response struct {
		Code int            `json:"code"`
		Data map[string]any `json:"data"`
	}
	if err = json.Unmarshal(raw, &response); err != nil || response.Code != -1 || response.Data["workspaceEpochMismatch"] != true {
		t.Fatalf("stale WS response %s (%v)", raw, err)
	}
	select {
	case <-ran:
		t.Fatal("stale command executed")
	default:
	}
	send(util.WorkspaceEpoch())
	select {
	case <-ran:
	case <-time.After(2 * time.Second):
		t.Fatal("current command not executed")
	}
	send(17)
	_, raw, err = conn.ReadMessage()
	if err != nil || !strings.Contains(string(raw), "Bad Request") {
		t.Fatalf("invalid epoch type accepted: %s %v", raw, err)
	}
}
