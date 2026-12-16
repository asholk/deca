package api

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRetiredTelegramWebAppDoesNotReachDashboard(t *testing.T) {
	server := &Server{}
	for _, path := range []string{"/telegram-sessions", "/telegram-sessions/launch", "/telegram-sessions/media", "/telegram-sessions/mini.js"} {
		for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodHead} {
			w := httptest.NewRecorder()
			server.ServeHTTP(w, httptest.NewRequest(method, path, nil))
			if w.Code != http.StatusNotFound {
				t.Fatalf("%s %s: got %d, want 404", method, path, w.Code)
			}
		}
	}
}
