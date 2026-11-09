package util

import (
	"net/http/httptest"
	"testing"
)

func TestLocalBoundary(t *testing.T) {
	tests := []struct {
		name, peer, host, origin, header, value string
		allow                                   bool
	}{
		{"ipv4", "127.0.0.1:1000", "localhost:6806", "", "", "", true},
		{"ipv6", "[::1]:1000", "[::1]:6806", "http://[::1]:6806", "", "", true},
		{"host without port", "127.0.0.1:1000", "localhost", "", "", "", true},
		{"remote", "192.0.2.1:1000", "localhost", "", "", "", false},
		{"foreign host", "127.0.0.1:1000", "evil.example", "", "", "", false},
		{"foreign origin", "127.0.0.1:1000", "localhost:6806", "https://evil.example", "", "", false},
		{"malformed origin", "127.0.0.1:1000", "localhost", "http://localhost/path", "", "", false},
		{"forwarded", "127.0.0.1:1000", "localhost", "", "Forwarded", "for=127.0.0.1", false},
		{"xff", "127.0.0.1:1000", "localhost", "", "X-Forwarded-For", "127.0.0.1", false},
		{"real ip", "127.0.0.1:1000", "localhost", "", "X-Real-IP", "127.0.0.1", false},
		{"forwarded host", "127.0.0.1:1000", "localhost", "", "X-Forwarded-Host", "localhost", false},
		{"forwarded proto", "127.0.0.1:1000", "localhost", "", "X-Forwarded-Proto", "http", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "http://localhost/", nil)
			r.RemoteAddr, r.Host = tt.peer, tt.host
			if tt.origin != "" {
				r.Header.Set("Origin", tt.origin)
			}
			if tt.header != "" {
				r.Header.Set(tt.header, tt.value)
			}
			if got := IsLocalRequest(r); got != tt.allow {
				t.Fatalf("got %v, want %v", got, tt.allow)
			}
		})
	}
}

func TestLocalBoundaryInternalProxy(t *testing.T) {
	r := httptest.NewRequest("GET", "http://localhost:6806/", nil)
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set(LocalProxyHeader, LocalProxyToken)
	r.Header.Set("X-Forwarded-For", "127.0.0.1")
	if !IsLocalRequest(r) {
		t.Fatal("local internal proxy should be allowed")
	}
	r.Header.Set("X-Forwarded-For", "127.0.0.1, 192.0.2.1")
	if IsLocalRequest(r) {
		t.Fatal("spoofed local forwarding chain should be denied")
	}
	r.Header.Set("X-Forwarded-For", "127.0.0.1")
	r.Header["X-Forwarded-Host"] = []string{"localhost", "evil.example"}
	if IsLocalRequest(r) {
		t.Fatal("foreign second forwarded host should be denied")
	}
	r.Header.Set("X-Forwarded-Host", "localhost, evil.example")
	if IsLocalRequest(r) {
		t.Fatal("foreign host in forwarded host list should be denied")
	}
}

func TestLocalBoundaryOrigin(t *testing.T) {
	for _, tt := range []struct {
		origin, host string
		allow        bool
	}{
		{"", "localhost:6806", true},
		{"http://localhost:6806", "localhost:6806", true},
		{"http://localhost:6807", "localhost:6806", false},
		{"https://evil.example", "localhost:6806", false},
		{"http://localhost:6806/path", "localhost:6806", false},
		{"null", "localhost:6806", false},
	} {
		if got := IsSessionOriginAllowed(tt.origin, tt.host); got != tt.allow {
			t.Errorf("origin %q host %q: got %v, want %v", tt.origin, tt.host, got, tt.allow)
		}
	}
}

func TestLocalBoundaryKeepaliveQuery(t *testing.T) {
	for _, tt := range []struct {
		uri   string
		allow bool
	}{
		{"/ws?app=scribli123&id=auth&type=auth", true},
		{"/ws?type=auth&id=auth&app=scribli123", true},
		{"/ws?app=scribli&id=auth&type=auth&id=normal", false},
		{"/ws?app=scribli&id=auth&type=auth&bad=%xx", false},
		{"/ws-extra?app=scribli&id=auth&type=auth", false},
	} {
		r := httptest.NewRequest("GET", tt.uri, nil)
		if got := IsAuthPageKeepaliveRequest(r); got != tt.allow {
			t.Errorf("%s: got %v, want %v", tt.uri, got, tt.allow)
		}
	}
}
