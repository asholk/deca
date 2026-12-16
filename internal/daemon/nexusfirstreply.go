package daemon

import (
	"context"
	"strings"

	"github.com/dspv/caprock/internal/telegram"
)

func (d *Daemon) reconcileNexusFirstReplies(ctx context.Context) bool {
	if d.tg == nil {
		return false
	}
	work := d.tg.PendingNexusFirstReplies()
	for _, reply := range work {
		d.publishNexusFirstReply(ctx, reply.Session, reply.Target, "")
	}
	return len(work) != 0
}

func (d *Daemon) publishNexusFirstReply(ctx context.Context, session string, target *telegram.PrivateTarget, final string) {
	if target.NexusPromptID() == 0 || !target.NeedsNexusFirstReply() {
		return
	}
	watch := telegram.AlfredTurn{Session: session, Prompt: target.NexusPromptID(), Started: target.PromptAt().UnixMilli()}
	prompt, canonical, boundary, err := findAlfredReply(ctx, d.store.DB(), watch, d.alfredCodexTurn(ctx))
	if err != nil || prompt.ID == 0 {
		return
	}
	first, err := d.alfredFirstReply(ctx, prompt, boundary)
	if err == nil {
		if strings.TrimSpace(canonical) == "" {
			canonical = final
		}
		d.tg.PublishNexusFirstReply(ctx, target, session, first, canonical)
	}
}
