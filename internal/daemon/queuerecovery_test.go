package daemon

import (
	"testing"
	"time"

	"github.com/dspv/caprock/internal/agents"
	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/store"
)

func TestQueueRetriesTelegramSteeringOnlyAtCleanComposer(t *testing.T) {
	q, f, d := newTestQueue(t)
	screen := &claudeSteeringSessions{fakeSessions: f}
	q.sess = screen
	const id = "s1"
	set(f, f.owned, id, agents.AgentClaude)
	set(f, f.paste, id, true)
	set(f, f.holds, id, true)
	q.confirm = time.Hour
	hook(t, q, d, id, event.KindTurnUser, nil, false)

	for i, text := range []string{"First Telegram request", "Second Telegram request"} {
		res, err := q.sendVia(t.Context(), id, text, miniViaPrefix+text, true)
		if err != nil || res.Queued == nil || !res.Queued.SteerClaude {
			t.Fatalf("queued request %d: %+v, %v", i, res, err)
		}
	}
	q.recoverQueuedSession(t.Context(), id)
	if len(f.writesOf(id)) != 0 {
		t.Fatal("wrote over a draft")
	}
	screen.empty = true
	set(f, f.prompt, id, true)
	q.recoverQueuedSession(t.Context(), id)
	if len(f.writesOf(id)) != 0 {
		t.Fatal("wrote into permission prompt")
	}
	set(f, f.prompt, id, false)
	q.recoverQueuedSession(t.Context(), id)
	q.recoverQueuedSession(t.Context(), id)
	if writes := f.writesOf(id); len(writes) != len(submitWrites())+1 || writes[0].data != messageBytes("First Telegram request", true) || !matchesSubmitWrites(writes[1:]) {
		t.Fatalf("expected exactly one safe delivery: %+v", writes)
	}
	msgs, err := store.ListQueued(t.Context(), d.store.DB(), id)
	if err != nil || len(msgs) != 1 || msgs[0].Text != "Second Telegram request" || !msgs[0].SteerClaude {
		t.Fatalf("expected second request to remain queued: %+v, %v", msgs, err)
	}
}

func TestQueueRecoveryDoesNotSteerLocalDrafts(t *testing.T) {
	q, f, d := newTestQueue(t)
	q.sess = &claudeSteeringSessions{fakeSessions: f, empty: true}
	const id = "s1"
	set(f, f.owned, id, agents.AgentClaude)
	hook(t, q, d, id, event.KindTurnUser, nil, false)
	res, err := q.Send(t.Context(), id, "Ordinary draft")
	if err != nil || res.Queued == nil || res.Queued.SteerClaude {
		t.Fatalf("enqueue: %+v, %v", res, err)
	}
	q.recoverQueuedSession(t.Context(), id)
	if len(f.writesOf(id)) != 0 {
		t.Fatal("ordinary queued message interrupted Claude")
	}
}
