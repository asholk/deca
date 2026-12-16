package telegram

import (
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestTelegramRedirectCannotCarryMessageToAnotherOrigin(t *testing.T) {
	var calls atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer other.Close()
	configured := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
	}))
	defer configured.Close()
	c := Client{Token: "test-token", Base: configured.URL}
	if err := c.Call(t.Context(), "sendMessage", map[string]string{"text": "synthetic message"}, nil); err == nil {
		t.Fatal("a redirect out of the Bot API was accepted")
	}
	if got := calls.Load(); got != 0 {
		t.Fatalf("the other origin received %d Bot API requests", got)
	}
}
