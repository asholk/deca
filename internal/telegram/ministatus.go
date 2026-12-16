package telegram

import "context"

func (b *Bridge) lastMiniSession() (Ref, bool) {
	state := b.Store.Get()
	if state.LastMiniSession != nil && state.LastMiniSession.SessionID != "" {
		return *state.LastMiniSession, true
	}
	// Older holders recorded the choice on the selection or result card.
	for i := len(state.Refs) - 1; i >= 0; i-- {
		if ref := state.Refs[i]; ref.GroupChat == 0 && ref.Kind == miniPromptKind && ref.SessionID != "" {
			return ref, true
		}
	}
	return Ref{}, false
}

func (b *Bridge) sendMiniStatus(ctx context.Context, m *Message) {
	target, ok := b.privateTarget(m)
	if !ok || !b.gate(m) {
		return
	}
	ref, ok := b.lastMiniSession()
	if !ok {
		b.say(m, "Choose a session on the keyboard first.")
		return
	}
	req := MiniRequest{ID: newHubID(), Session: ref.SessionID, Text: b.tr("Briefly report the current status of the work.")}
	var queued int64
	var err error
	if ref.Machine == "" {
		queued, err = b.sendLocalMiniDraft(ctx, req, target)
	} else {
		queued, err = b.sendRemoteMiniPrompt(ctx, req, ref, target)
	}
	if err != nil {
		b.say(m, "Could not request status. Choose a running session and try again.")
		b.Log.Info("telegram: status request failed", "err", err)
		return
	}
	b.reactMiniAccepted(ctx, target, queued)
}
