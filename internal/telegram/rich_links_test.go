package telegram

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNamedLinksInRichAndFallbackReplies(t *testing.T) {
	const text = "[Telegram docs](https://core.telegram.org/bots/webapps#initializing-mini-apps)\n" +
		"[Example & guide](https://example.com/guide_(latest)?a=1&b=2)\n" +
		"[Local](http://127.0.0.1:8766/) [Unsafe](javascript:alert(1))\n" +
		"~~~\n[Code sample](https://example.com/)\n~~~"
	const link = "<a href=\"https://core.telegram.org/bots/webapps#initializing-mini-apps\">Telegram docs</a>"
	rich := miniRichReply("", text)
	fallback, mode := linkFallback(text, "")
	for _, rendered := range []string{rich, fallback} {
		if !strings.Contains(rendered, link) ||
			!strings.Contains(rendered, "<a href=\"https://example.com/guide_(latest)?a=1&amp;b=2\">Example &amp; guide</a>") ||
			strings.Count(rendered, "<a href=") != 2 {
			t.Fatalf("unexpected delivery text: %q", rendered)
		}
	}
	if mode != "HTML" {
		t.Fatalf("fallback mode: %q", mode)
	}
	if body, mode := linkFallback("[Local](http://127.0.0.1:8766/)", ""); strings.Contains(body, "<a ") || mode != "" {
		t.Fatalf("local reference was converted: %q", body)
	}
}

func TestNamedLinkSurvivesRichSendRejection(t *testing.T) {
	const text = "[Docs](https://core.telegram.org/bots/webapps)"
	const link = "<a href=\"https://core.telegram.org/bots/webapps\">Docs</a>"
	calls := make(chan string, 2)
	bot := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Text   string         `json:"text"`
			Mode   string         `json:"parse_mode"`
			NoCard bool           `json:"disable_web_page_preview"`
			Rich   map[string]any `json:"rich_message"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
		}
		calls <- r.URL.Path
		switch {
		case strings.HasSuffix(r.URL.Path, "/sendRichMessage"):
			if html, _ := payload.Rich["html"].(string); !strings.Contains(html, link) || payload.Rich["skip_entity_detection"] != true {
				t.Errorf("unexpected rich payload: %+v", payload.Rich)
			}
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte("{\"ok\":false,\"error_code\":400,\"description\":\"rich unavailable\"}"))
		case strings.HasSuffix(r.URL.Path, "/sendMessage"):
			if payload.Text != link || payload.Mode != "HTML" || !payload.NoCard {
				t.Errorf("unexpected fallback payload: %+v", payload)
			}
			_, _ = w.Write([]byte("{\"ok\":true,\"result\":{\"message_id\":9}}"))
		default:
			t.Errorf("unexpected route: %s", r.URL.Path)
		}
	}))
	defer bot.Close()
	out := NewOutbox(func() (*Client, string) { return &Client{Token: "fixture", Base: bot.URL}, "42" })
	message, err := out.deliver(t.Context(), Out{Text: text, RichHTML: miniRichReply("", text)})
	if err != nil || message.MessageID != 9 || len(calls) != 2 {
		t.Fatalf("send result: id=%d calls=%d err=%v", message.MessageID, len(calls), err)
	}
}
