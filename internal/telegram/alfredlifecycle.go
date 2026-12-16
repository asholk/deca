package telegram

import "context"

func (b *Bridge) alfredLifecycle(ctx context.Context, target PrivateTarget, owner string, start bool) {
	b.alfredInputMu.Lock()
	defer b.alfredInputMu.Unlock()
	machine := b.alfredInputMachine()
	var session string
	if link := b.Store.Get().AlfredSession; link != nil && link.Owner == owner && link.Machine == machine {
		session = link.Session
	}
	save := func(paused bool) bool {
		var current bool
		err := b.Store.Update(func(s *State) {
			if b.sameMiniPair(target) && s.ChatID == target.chat && owner == miniCacheOwner(target.token, target.chat, s.PairedAt) {
				current = true
				s.AlfredPaused = paused
				if session != "" {
					s.AlfredSession = &alfredSession{Owner: owner, Machine: machine, Session: session}
				}
			}
		})
		if err != nil {
			b.alfredReply(target, b.tr("Alfred could not save the session link."), nil)
		}
		return current && err == nil
	}
	if start {
		if machine == "" || b.AlfredHome == nil {
			b.alfredReply(target, b.alfredOffline(ctx), nil)
			return
		}
		home, err := b.AlfredHome(ctx, machine, AlfredRequest{Session: session})
		if err == nil && session == "" && home.Session == "" {
			var preferred string
			for _, model := range home.Models {
				if model.Agent == "codex" && (preferred == "" || model.Model == "gpt-6.2-sol") {
					preferred = model.Model
					if model.Model == "gpt-6.2-sol" {
						break
					}
				}
			}
			if preferred != "" {
				home, err = b.AlfredHome(ctx, machine, AlfredRequest{Agent: "codex", Model: preferred})
			}
		}
		if err != nil || home.Session == "" || (session != "" && home.Session != session) {
			b.alfredReply(target, b.tr("I could not start the Alfred session. Try /start again."), nil)
			return
		}
		session = home.Session
		if save(false) {
			b.alfredDraft = nil
			b.alfredReply(target, b.tr("Alfred is ready. Send your task here."), nil)
		}
		return
	}
	if !save(true) {
		return
	}
	b.alfredDraft = nil
	b.cancelAlfredAlbums(owner)
	if machine == "" || b.AlfredHome == nil {
		b.alfredReply(target, b.tr("Alfred is paused in Telegram, but I could not confirm the session stopped."), nil)
		return
	}
	if session == "" {
		// Looking up the current home without a session or model cannot start an agent.
		home, err := b.AlfredHome(ctx, machine, AlfredRequest{})
		if err != nil {
			b.alfredReply(target, b.tr("Alfred is paused in Telegram, but I could not confirm the session stopped."), nil)
			return
		}
		session = home.Session
		if session != "" && !save(true) {
			return
		}
	}
	if session != "" && (b.MiniStop == nil || b.MiniStop(ctx, machine, session) != nil) {
		status, err := b.AlfredHome(ctx, machine, AlfredRequest{Status: &AlfredStatusRequest{Session: session}})
		if err != nil || status.Status == nil || status.Status.Work != AlfredWorkStopped {
			b.alfredReply(target, b.tr("Alfred is paused in Telegram, but I could not confirm the session stopped."), nil)
			return
		}
	}
	b.alfredReply(target, b.tr("Alfred is stopped. Send /start to resume."), nil)
}
