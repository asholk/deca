package telegram

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func TestAlfredStartStopUsesTheSamePrivateSession(t *testing.T) {
	b := pairedAlfred(t)
	token, chat := b.Host.Bot()
	b.NexusMachine = func(string) string { return "test-host" }
	if err := b.Store.Update(func(s *State) {
		s.AlfredSession = &alfredSession{Owner: miniCacheOwner(token, chat, s.PairedAt), Machine: "test-host", Session: "alfred-1"}
	}); err != nil {
		t.Fatal(err)
	}
	var ended, reopened []string
	b.MiniStop = func(_ context.Context, machine, session string) error {
		ended = append(ended, machine+"/"+session)
		return nil
	}
	b.AlfredHome = func(_ context.Context, machine string, req AlfredRequest) (AlfredHome, error) {
		reopened = append(reopened, machine+"/"+req.Session)
		return AlfredHome{Session: req.Session}, nil
	}
	send := func(id int64, cmd string) {
		m := &Message{Chat: Chat{ID: 42, Type: "private"}, From: &User{ID: id}, Text: cmd, MessageID: 123}
		b.handle(t.Context(), Update{Message: m})
	}
	send(99, "/stop")
	if len(ended) != 0 {
		t.Fatal("another user stopped Alfred")
	}
	send(42, "/stop")
	if !slices.Equal(ended, []string{"test-host/alfred-1"}) || !b.Store.Get().AlfredPaused {
		t.Fatalf("stop did not persist the pause for the bound session: %v", ended)
	}
	send(42, "This message should not reopen Alfred.")
	send(42, "/open")
	if len(reopened) != 0 {
		t.Fatalf("paused Alfred reopened without /start: %v", reopened)
	}
	send(42, "/start")
	if !slices.Equal(reopened, []string{"test-host/alfred-1"}) || b.Store.Get().AlfredPaused {
		t.Fatalf("start did not restore the exact session: %v", reopened)
	}
}

func TestAlfredCommandMenuOnlyOffersStartAndStop(t *testing.T) {
	b := pairedAlfred(t)
	var commandMenus [][]string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/setMyCommands") {
			var payload struct{ Commands []Command }
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Error(err)
			}
			names := make([]string, len(payload.Commands))
			for i, command := range payload.Commands {
				names[i] = command.Command
			}
			commandMenus = append(commandMenus, names)
		}
		_, _ = w.Write([]byte(`{"ok":true,"result":true}`))
	}))
	defer server.Close()
	b.Base = server.URL
	token, chat := b.Host.Bot()
	if err := b.registerMenu(t.Context(), token, chat); err != nil {
		t.Fatal(err)
	}
	if len(commandMenus) != 2 || !slices.Equal(commandMenus[0], []string{"start", "stop"}) || !slices.Equal(commandMenus[1], []string{"start", "stop"}) {
		t.Fatalf("unexpected Alfred commands: %v", commandMenus)
	}
}
