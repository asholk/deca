package telegram

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestAlfredPrivateStatusReadsPairedWorkerWithoutSendingPrompt(t *testing.T) {
	b := pairedAlfred(t)
	now := time.Now().Truncate(time.Second)
	b.Now = func() time.Time { return now }
	token, chat := b.Host.Bot()
	delivered := now.Add(-time.Second)
	if err := b.Store.Update(func(s *State) {
		s.PairedAt = now.Add(-time.Minute).UnixMilli()
		owner := miniCacheOwner(token, chat, s.PairedAt)
		s.AlfredSession = &alfredSession{Owner: owner, Machine: "worker", Session: "alfred-session"}
		s.AlfredRequests = map[string]alfredPrivateRoute{
			"request": {alfredSession: *s.AlfredSession, Receipts: map[string]int64{"final": 5}},
		}
		s.AlfredMissed = []alfredMissedTask{{Owner: owner}, {Owner: "other-pairing"}}
		s.Refs = []Ref{
			{Machine: "worker", GroupChat: -100, MessageID: 8, Kind: miniPromptKind, Remote: "other-topic", At: now.UnixMilli()},
			{Machine: "worker", SessionID: "different-session", MessageID: 7, Kind: miniPromptKind, Remote: "other-session", At: now.UnixMilli()},
			{Machine: "worker", MessageID: 5, Kind: miniPromptKind, Remote: "final", At: delivered.UnixMilli()},
			{Machine: "worker", Kind: miniPromptKind, Remote: "awaiting", At: now.UnixMilli()},
		}
	}); err != nil {
		t.Fatal(err)
	}
	b.NexusMachine = func(string) string { return "worker" }
	var calls int
	b.AlfredHome = func(_ context.Context, machine string, req AlfredRequest) (AlfredHome, error) {
		calls++
		if machine != "worker" || req.Status == nil || req.Status.Session != "alfred-session" ||
			req.Session != "" || req.Project != nil || req.Agent != "" || req.Model != "" {
			t.Fatalf("unexpected status request: %s %+v", machine, req)
		}
		queued, relay := 2, 0
		return AlfredHome{Status: &AlfredWorkerStatus{
			Work: AlfredWorkQuestion, Queued: &queued, RelayQueued: &relay, RelayLastConfirmedMs: delivered.UnixMilli(),
		}}, nil
	}
	b.MiniForward = func(context.Context, string, MiniRequest) (int64, error) {
		t.Fatal("/status forwarded an agent prompt")
		return 0, nil
	}
	b.Out.Queue(Out{Text: "Already queued"})
	status := func(sender int64, body string) {
		b.handle(t.Context(), Update{Message: &Message{
			MessageID: 13, Chat: Chat{ID: 42, Type: "private"}, From: &User{ID: sender}, Text: body,
		}})
	}
	status(99, "/status")
	status(42, "/status@another_bot")
	if calls != 0 || b.Out.Pending() != 1 {
		t.Fatal("status disclosed to an unpaired account or responded for another bot")
	}
	status(42, "/status")
	if calls != 1 || b.Out.Pending() != 2 {
		t.Fatalf("status called %d times, with %d queued replies", calls, b.Out.Pending())
	}
	reply := b.Out.queue[1]
	if reply.Target == nil || reply.ReplyTo != 13 {
		t.Fatalf("status reply lost its private target: %+v", reply)
	}
	text := reply.Text
	for _, line := range []string{
		"Telegram holder is responding.", "Alfred's worker is available.", "Alfred is waiting for your answer.",
		"Alfred tasks queued: 2.", "Worker's Telegram delivery queue: 0.", "Holder's Telegram delivery queue: 1.", "Missed tasks to review with /missed: 1.",
		"Worker's last confirmed Telegram delivery: " + alfredStatusTime(delivered.UnixMilli()),
		"Last confirmed Alfred message in this chat: " + alfredStatusTime(delivered.UnixMilli()),
	} {
		if !strings.Contains(text, line) {
			t.Errorf("missing %q from %q", line, text)
		}
	}
	if strings.Contains(text, "alfred-session") || strings.Contains(text, token) {
		t.Fatalf("status includes routing credentials or IDs: %q", text)
	}
}

func TestAlfredPrivateStatusFallsBackToKnownFacts(t *testing.T) {
	for _, tc := range []struct {
		name        string
		workerError error
		workerLine  string
	}{
		{"older worker", nil, "Alfred's worker is available."},
		{"failed link", errors.New("internal secret in relay failure"), "Alfred's worker is unavailable."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := pairedAlfred(t)
			b.NexusMachine = func(string) string { return "worker" }
			b.AlfredHome = func(context.Context, string, AlfredRequest) (AlfredHome, error) {
				return AlfredHome{Session: "from-legacy-home", Problem: "internal secret in legacy response"}, tc.workerError
			}
			b.handle(t.Context(), Update{Message: &Message{
				Chat: Chat{ID: 42, Type: "private"}, From: &User{ID: 42}, Text: "/status",
			}})
			if b.Out.Pending() != 1 {
				t.Fatal("status did not return a private reply")
			}
			text := b.Out.queue[0].Text
			if !strings.Contains(text, tc.workerLine) || !strings.Contains(text, "Alfred's work state is unknown.") ||
				strings.Contains(text, "secret") || strings.Contains(text, "legacy-home") {
				t.Fatalf("unexpected fallback: %q", text)
			}
		})
	}
}

func TestAlfredStatusUsesExistingHolderAuthorization(t *testing.T) {
	b := New(alfredWorkerTestHost{}, t.TempDir(), nil)
	b.Via = func() string { return "paired-holder" }
	b.Route = func(HubMessage, func(error)) {}
	b.AlfredHome = func(_ context.Context, machine string, req AlfredRequest) (AlfredHome, error) {
		if machine != "" || req.Status == nil || req.Status.Session != "saved" {
			t.Fatalf("invalid worker request: %s %+v", machine, req)
		}
		return AlfredHome{Status: &AlfredWorkerStatus{Work: AlfredWorkActive}}, nil
	}
	for _, key := range []string{"", "some-other-peer", "paired-holder"} {
		rec := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, HubAlfredPath, strings.NewReader(`{"status":{"session":"saved"}}`))
		ServeHub(b, Sender{Key: key}, rec, r)
		if key != "paired-holder" {
			if rec.Code != http.StatusForbidden {
				t.Fatalf("unpaired peer received status %d: %s", rec.Code, rec.Body.String())
			}
			continue
		}
		var got AlfredHome
		if err := json.Unmarshal(rec.Body.Bytes(), &got); rec.Code != http.StatusOK || err != nil ||
			got.Status == nil || got.Status.Work != AlfredWorkActive {
			t.Fatalf("status code %d, response %s, error %v", rec.Code, rec.Body.String(), err)
		}
	}
}
