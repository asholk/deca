package telegram

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestMiniShareKeepsTechnicalPathsOutAndRequiresItsSignedText(t *testing.T) {
	b := New(mediaTestHost{}, t.TempDir(), nil)
	now := time.Now().Truncate(time.Second)
	b.Now = func() time.Time { return now }
	b.LiveMini, b.PersistentMenu = true, true
	b.MiniURL = "https://mini.example/telegram-sessions/#caprock="
	until := now.Add(menuGrantTTL).Unix()
	if err := b.Store.Update(func(s *State) {
		s.ChatID, s.PairedAt, s.ReplyMenuUntil = "42", now.UnixMilli(), until
	}); err != nil {
		t.Fatal(err)
	}
	token, chat := b.Host.Bot()
	target := PrivateTarget{token: token, chat: chat}
	grant := liveMiniGrant(target, now.UnixMilli(), until)
	ref := miniTicket{Grant: grant, Machine: "peer", Session: "session", Title: "Project", Computer: "PC"}
	message := MiniHistoryMessage{
		Text:  "Here is an [ordinary note]. See [C:\\Private\\photo.png].\n\nAttachment: \"/secret/voice.ogg\"",
		Media: []MiniHistoryMedia{{Name: "photo.png"}},
	}
	b.formatMiniMessage(target, ref, &message)
	if len(message.Technical) != 2 || !strings.Contains(message.Text, "[ordinary note]") ||
		strings.Contains(message.Share.Text, "Private") || strings.Contains(message.Share.Text, "/secret") ||
		!strings.HasPrefix(message.Share.Text, "Project · PC\n\n") {
		t.Fatalf("unexpected readable message: %+v", message)
	}
	botCalls := make(chan map[string]any, 1)
	bot := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]any
		if r.URL.Path != "/bot"+token+"/savePreparedInlineMessage" || json.NewDecoder(r.Body).Decode(&payload) != nil {
			t.Error("unexpected Telegram request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		botCalls <- payload
		_, _ = w.Write([]byte("{\"ok\":true,\"result\":{\"id\":\"prepared\"}}"))
	}))
	defer bot.Close()
	b.Base = bot.URL
	request := func(words, share string) *httptest.ResponseRecorder {
		data, _ := json.Marshal(map[string]string{"grant": grant, "text": words, "share": share})
		r := httptest.NewRequest(http.MethodPost, "https://mini.example"+MiniLaunchPath, strings.NewReader(string(data)))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		b.ServeMiniLaunch(w, r)
		return w
	}
	if w := request(message.Share.Text+" changed", message.Share.Ticket); w.Code != http.StatusUnauthorized {
		t.Fatalf("altered share: %d", w.Code)
	}
	if w := request(message.Share.Text, sealMiniTicket(target, ref)); w.Code != http.StatusUnauthorized {
		t.Fatalf("history ticket used to share: %d", w.Code)
	}
	if len(botCalls) != 0 {
		t.Fatal("an unauthenticated share reached Telegram")
	}
	if w := request(message.Share.Text, message.Share.Ticket); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "prepared") {
		t.Fatalf("authorized share: %d %s", w.Code, w.Body)
	}
	payload := <-botCalls
	result := payload["result"].(map[string]any)
	content := result["input_message_content"].(map[string]any)
	if payload["user_id"] != float64(42) || payload["allow_bot_chats"] != true ||
		payload["allow_group_chats"] != true || content["message_text"] != message.Share.Text {
		t.Fatalf("prepared message was not scoped to the paired user: %+v", payload)
	}
}
