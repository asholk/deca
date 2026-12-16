package telegram

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestMiniTerminalRequiresOwnerAndCurrentTopic(t *testing.T) {
	b := New(projectTestHost{}, t.TempDir(), nil)
	b.LiveMini, b.PersistentMenu = true, true
	b.MiniURL = "https://example.test/telegram-sessions/"
	now := time.Now()
	projectQuestionTestBinding(t, b, -100800, 4, "worker")
	if err := b.Store.Update(func(s *State) { s.BotUsername = "ExampleBot" }); err != nil {
		t.Fatal(err)
	}
	token, chat := b.Host.Bot()
	topic := b.Store.Get().Projects[topicKey(-100800, 4)]
	link, err := url.Parse(b.terminalLink(topic.target(token, chat, "manager", 17, now), Ref{Machine: "worker", SessionID: "manager"}))
	if err != nil || link.Host != "t.me" || link.Query().Get("startapp") == "" {
		t.Fatalf("bad terminal link: %s (%v)", link, err)
	}
	id := link.Query().Get("startapp")
	var calls int
	b.TerminalView = func(_ context.Context, machine string, input TerminalInput) (TerminalView, error) {
		calls++
		if machine != "worker" || input.Session != "manager" || input.Key != "enter" || input.Frame != "view-1" {
			t.Errorf("unexpected terminal target or input: %q %+v", machine, input)
		}
		return TerminalView{Screen: "next frame", Frame: "view-2"}, nil
	}
	post := func(user, signedStart string) int {
		auth := strconv.FormatInt(now.Unix(), 10)
		values := url.Values{"auth_date": {auth}, "start_param": {signedStart}, "user": {user}}
		first := hmac.New(sha256.New, []byte("WebAppData"))
		_, _ = first.Write([]byte(token))
		mac := hmac.New(sha256.New, first.Sum(nil))
		_, _ = mac.Write([]byte("auth_date=" + auth + "\nstart_param=" + signedStart + "\nuser=" + user))
		values.Set("hash", hex.EncodeToString(mac.Sum(nil)))
		body := `{"interaction":"` + id + `","init_data":"` + values.Encode() + `","terminal":{"session":"other","frame":"view-1","key":"enter"}}`
		r := httptest.NewRequest(http.MethodPost, "https://example.test"+MiniLaunchPath, strings.NewReader(body))
		r.Header.Set("Origin", "https://example.test")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		b.ServeMiniLaunch(w, r)
		return w.Code
	}
	if code := post(`{"id":99}`, id); code != http.StatusForbidden {
		t.Fatalf("observer had access: %d", code)
	}
	if code := post(`{"id":42}`, terminalStart+"other"); code != http.StatusForbidden {
		t.Fatalf("changed start parameter had access: %d", code)
	}
	if code := post(`{"id":42}`, id); code != http.StatusOK || calls != 1 {
		t.Fatalf("owner did not deliver exact terminal key: %d, calls=%d", code, calls)
	}
	if code := post(`{"id":42}`, id); code != http.StatusConflict || calls != 1 {
		t.Fatalf("duplicate frame delivered again: %d, calls=%d", code, calls)
	}
	if err := b.Store.updateProjects(func(topics map[string]projectTopic) error {
		delete(topics, topicKey(-100800, 4))
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if code := post(`{"id":42}`, id); code != http.StatusGone || calls != 1 {
		t.Fatalf("removed topic still controls the terminal: %d, calls=%d", code, calls)
	}
}
