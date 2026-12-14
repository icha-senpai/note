package api

import (
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestLocalBranchApproval(t *testing.T) {
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest("POST", "https://127.0.0.1:12345/api/history/approveBranch", nil)
	ctx.Request.RemoteAddr = "127.0.0.1:45329"
	h := ctx.Request.Header
	if localBranchApproval(ctx, "") {
		t.Fatal("accepted non-browser request")
	}
	h.Set("Origin", "https://127.0.0.1:12345")
	h.Set("Sec-Fetch-Site", "same-origin")
	if localBranchApproval(ctx, "") || localBranchApproval(ctx, "desktop") {
		t.Fatal("browser approval must be refused even on standalone inkwells")
	}
	h.Set("X-Scribli-Branch-Approval", "desktop")
	if !localBranchApproval(ctx, "desktop") || localBranchApproval(ctx, "other") {
		t.Fatal("desktop approval not bound to inkwell")
	}
	h.Set("Authorization", "Token test")
	if localBranchApproval(ctx, "desktop") || localBranchApproval(ctx, "") {
		t.Fatal("API credentials cannot approve")
	}
}
