package telegram

import (
	"context"
	"strings"
	"sync"
)

// Its sort order places the excerpt after a queued delivery notice and before
// a distinct final answer when all three enter the relay in one millisecond.
const nexusFirstReplyPrefix = "early-nexus-"

type nexusFirstReply struct {
	mu      sync.Mutex
	request string
	ready   chan struct{}
	text    string
	closed  bool
}

func newNexusFirstReply(request string) *nexusFirstReply {
	return &nexusFirstReply{request: request, ready: make(chan struct{})}
}

func (t *PrivateTarget) nexusDeliveryReady() {
	if t.nexusFirst != nil {
		close(t.nexusFirst.ready)
	}
}

type NexusFirstReplyWork struct {
	Session string
	Target  *PrivateTarget
}

func (t *PrivateTarget) NexusPromptID() int64 {
	if t.nexusFirst == nil {
		return 0
	}
	return t.nexusPrompt
}

func (t *PrivateTarget) WaitNexusConfirmation(ctx context.Context) bool {
	if t.nexusFirst != nil {
		select {
		case <-t.nexusFirst.ready:
		case <-ctx.Done():
			return false
		}
	}
	if t.project == nil || t.project.confirmation == nil {
		return true
	}
	select {
	case <-t.project.confirmation:
		return true
	case <-ctx.Done():
		return false
	}
}

// PendingNexusFirstReplies returns only the exact prompts submitted by a
// linked group topic. A typed or private turn has no such watch.
func (b *Bridge) PendingNexusFirstReplies() []NexusFirstReplyWork {
	token, chat := b.Host.Bot()
	b.mu.Lock()
	defer b.mu.Unlock()
	var work []NexusFirstReplyWork
	for session := range b.miniTurns {
		for _, turn := range b.pendingMiniTurns(session, token, chat) {
			if turn.prompt != 0 && turn.target.NeedsNexusFirstReply() {
				target := *turn.target
				target.at, target.nexusPrompt = turn.started, turn.prompt
				work = append(work, NexusFirstReplyWork{Session: session, Target: &target})
			}
		}
	}
	return work
}

func (t *PrivateTarget) NeedsNexusFirstReply() bool {
	if t.nexusFirst == nil {
		return false
	}
	w := t.nexusFirst
	w.mu.Lock()
	defer w.mu.Unlock()
	return !w.closed && w.text == ""
}

func (b *Bridge) PublishNexusFirstReply(ctx context.Context, target *PrivateTarget, session, text, final string) {
	text = strings.TrimSpace(text)
	if target.nexusFirst == nil || text == "" || text == strings.TrimSpace(final) || !target.WaitNexusConfirmation(ctx) {
		return
	}
	w := target.nexusFirst
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed || w.text != "" {
		return
	}
	w.text = clipRunes(text, MaxText/2-64)
	out := Out{Target: target, ReplyTo: target.ReplyTo(), Text: w.text, DeliveryKey: nexusFirstReplyPrefix + w.request}
	b.DeliverMiniResult(out, target.ReplyRef(session, ""), nil)
}

// CloseNexusFirstReply reports whether the full final already appeared as
// the excerpt. A clipped first reply can never consume a longer final.
func (t *PrivateTarget) CloseNexusFirstReply(final string) bool {
	if t.nexusFirst == nil {
		return false
	}
	w := t.nexusFirst
	w.mu.Lock()
	defer w.mu.Unlock()
	w.closed = true
	return w.text != "" && w.text == strings.TrimSpace(final)
}
