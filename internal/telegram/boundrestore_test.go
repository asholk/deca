package telegram

import (
	"context"
	"testing"
)

type deadManagerTestHost struct {
	nexusPeerTestHost
	running bool
}

func (h *deadManagerTestHost) Session(ctx context.Context, id string) (Live, bool) {
	s, ok := h.nexusPeerTestHost.Session(ctx, id)
	s.Alive = h.running
	return s, ok
}

func TestBoundTopicRestoresOnceBeforeDelivering(t *testing.T) {
	host := &deadManagerTestHost{}
	b := New(host, t.TempDir(), nil)
	b.Via = func() string { return "holder" }
	b.Route = func(HubMessage, func(error)) {}
	var restored, delivered int
	b.RestoreBound = func(_ context.Context, id string) (string, error) {
		if id != "manager" {
			t.Fatalf("restored unexpected session %q", id)
		}
		restored++
		host.running = true
		return id, nil
	}
	b.ForwardMini = func(_ context.Context, id, text, _ string) (int64, error) {
		if id != "manager" || text != "first message" || !host.running {
			t.Fatalf("unexpected delivery: %q %q alive=%t", id, text, host.running)
		}
		delivered++
		return 17, nil
	}
	req := MiniRequest{ID: newHubID(), Session: "manager", Text: "first message"}
	for _, tc := range []struct {
		who     string
		request MiniRequest
	}{
		{"holder", req},
		{"stranger", MiniRequest{ID: newHubID(), Session: "manager", Text: req.Text, Topic: true}},
		{"holder", MiniRequest{ID: newHubID(), Session: "external", Text: req.Text, Topic: true}},
		{"holder", MiniRequest{ID: newHubID(), Session: "manager", Topic: true}},
	} {
		if _, err := b.HubMiniPrompt(t.Context(), Sender{Key: tc.who}, tc.request); err == nil {
			t.Fatal("unauthorized or invalid recovery")
		}
	}
	req.Topic = true
	for range 2 {
		if queued, err := b.HubMiniPrompt(t.Context(), Sender{Key: "holder"}, req); queued != 17 || err != nil {
			t.Fatalf("delivery: %d, %v", queued, err)
		}
	}
	if restored != 1 || delivered != 1 {
		t.Fatalf("restore=%d delivery=%d", restored, delivered)
	}
}
