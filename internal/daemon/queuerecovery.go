package daemon

import (
	"context"
	"time"

	"github.com/dspv/caprock/internal/agents"
	"github.com/dspv/caprock/internal/api"
	"github.com/dspv/caprock/internal/store"
)

const queueRecoveryInterval = 3 * time.Second

// Recheck only sessions with persisted waiting messages.
func (q *msgQueue) recoverQueued(ctx context.Context) {
	ticker := time.NewTicker(queueRecoveryInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		ids, err := store.QueuedSessions(ctx, q.d.store.DB())
		if err != nil {
			continue
		}
		for _, id := range ids {
			if ctx.Err() != nil {
				return
			}
			q.recoverQueuedSession(ctx, id)
		}
	}
}

// Use the same session lock as hook-triggered deliveries and manual sends.
func (q *msgQueue) recoverQueuedSession(ctx context.Context, id string) {
	unlock := q.lock(id)
	defer unlock()
	a, ok := q.owned(id)
	if !ok || a.Kind != agents.AgentClaude {
		return
	}
	msgs, err := store.ListQueued(ctx, q.d.store.DB(), id)
	if err != nil || len(msgs) == 0 {
		return
	}
	waiting, err := q.waiting(ctx, a)
	if err != nil {
		return
	}
	m := msgs[0]
	key := "\r"
	switch waiting {
	case "":
	case api.WaitingTurn:
		if !m.SteerClaude || !canSteerClaudeText(m.Text) {
			return
		}
		key = claudeSendImmediately
	default:
		return
	}
	if !q.canSteerClaude(id) {
		return
	}
	typed, err := q.typeQueuedWithKeyLocked(ctx, m, key)
	if err != nil {
		q.d.log.Warn("queue: could not submit a waiting message", "component", "queue", "session_id", id, "err", err)
		return
	}
	if typed {
		q.markInflight(id, m.Text)
		q.typedQueued(m)
		q.d.log.Info("queue: delivered a waiting message after checking the Claude composer", "component", "queue", "session_id", id)
	}
	_, _ = q.changed(ctx, a)
}
