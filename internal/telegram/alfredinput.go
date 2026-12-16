package telegram

import (
	"context"
	"fmt"
	"strings"
	"time"
	"unicode"
)

const (
	alfredForwardNeedsTask = "Reply to the message you shared and tell me what to do with it."
	alfredModelTaskBlocked = "I haven't queued this task. Finish or cancel the model selection, then submit it again."
	alfredInputTooLarge    = "This task is full or the file is too large. A task allows 16 files, up to 10 MiB each and 20 MiB in total."
	alfredQuoteMax         = 2048
	alfredBoundUnavailable = "I could not reopen the linked Alfred session. Your message was not sent."
)

func (b *Bridge) alfredInputTarget(m *Message) (PrivateTarget, string, bool) {
	if m == nil || m.WebAppData != nil {
		return PrivateTarget{}, "", false
	}
	target, ok := b.privateTarget(m)
	if !ok {
		return PrivateTarget{}, "", false
	}
	state := b.Store.Get()
	owner := miniCacheOwner(target.token, target.chat, state.PairedAt)
	if owner == "" || state.ChatID != target.chat || (m.ViaBot != nil && m.ViaBot.ID == state.BotID) ||
		(m.Date > 0 && m.Date < time.UnixMilli(state.PairedAt).Unix()) {
		return PrivateTarget{}, "", false
	}
	return target, owner, true
}

func (b *Bridge) alfredDraftCurrent(draft *alfredDraft) bool {
	state := b.Store.Get()
	return b.historyOnly() && !state.AlfredPaused && b.Host.ChatOn() && b.sameMiniPair(draft.target) &&
		state.ChatID == draft.target.chat && draft.owner != "" &&
		draft.owner == miniCacheOwner(draft.target.token, draft.target.chat, state.PairedAt) &&
		(draft.machine == "" || b.NexusMachine == nil || draft.machine == b.alfredInputMachine())
}

// handleAlfredInput takes ordinary private input. A recovered message keeps
// its request ID through model approval and worker delivery.
func (b *Bridge) handleAlfredInput(ctx context.Context, m *Message, requestID string) (handled, accepted bool) {
	if !b.historyOnly() {
		return false, false
	}
	target, owner, ok := b.alfredInputTarget(m)
	if !ok {
		return true, false
	}
	if strings.HasPrefix(strings.TrimSpace(m.Text), "/") && !forwarded(m) && !alfredShared(m) {
		return false, false
	}
	item := alfredItemOf(m)
	if m.MediaGroupID == "" && item.text == "" && item.kind == "" && item.alfredContext == "" {
		return true, false
	}
	if !b.gate(m) {
		return true, false
	}
	if m.MediaGroupID != "" {
		if requestID != "" {
			return true, b.handleAlfredAlbum(ctx, []*Message{m}, requestID)
		}
		b.collectAlfredAlbum(ctx, target, owner, m)
		return true, false
	}
	b.alfredInputMu.Lock()
	defer b.alfredInputMu.Unlock()
	return true, b.dispatchAlfredItems(ctx, target, owner, requestID, requestID, b.alfredInputMachine(), []fwdItem{item}, m, false, nil)
}

// dispatchAlfredItems requires alfredInputMu. Reply context can only qualify
// a task whose instructions came from the paired owner.
func (b *Bridge) dispatchAlfredItems(ctx context.Context, target PrivateTarget, owner, requestID, recoveryID, machine string, items []fwdItem, reply *Message, setup bool, project *AlfredProjectRequest) bool {
	if b.Store.Get().AlfredPaused && project == nil {
		b.alfredReply(target, b.tr("Alfred is stopped. Send /start to resume."), nil)
		return false
	}
	draft := &alfredDraft{id: requestID, recoveryID: recoveryID, owner: owner, machine: machine, target: target, items: items}
	if ctx.Err() != nil || !b.alfredDraftCurrent(draft) {
		return false
	}
	if !setup && project == nil {
		words, shared := false, false
		for _, item := range items {
			words = words || item.alfredContext == "" && (item.text != "" || item.kind == "voice")
			shared = shared || item.alfredContext != ""
		}
		if shared && !words {
			b.alfredReply(target, b.tr(alfredForwardNeedsTask), nil)
			return false
		}
		if len(items) != 0 && reply != nil {
			draft.items = append(draft.items, b.alfredReplyItems(target, owner, reply)...)
		}
		if len(draft.items) == 0 {
			return false
		}
		if !miniItemsFit(draft.items) {
			b.alfredReply(target, b.tr(alfredInputTooLarge), nil)
			return false
		}
	}
	if draft.machine == "" || b.AlfredHome == nil || (project == nil && b.MiniForward == nil) {
		b.alfredReply(target, b.alfredOffline(ctx), nil)
		return false
	}
	if project != nil {
		b.replyAlfredProject(ctx, target, draft.machine, project)
		return false
	}
	var request AlfredRequest
	if saved := b.Store.Get().AlfredSession; saved != nil && saved.Owner == owner && saved.Machine == draft.machine {
		request.Session = saved.Session
	}
	home, err := b.AlfredHome(ctx, draft.machine, request)
	if !b.alfredDraftCurrent(draft) {
		return false
	}
	if err != nil {
		if !setup {
			return b.openAlfredCard(ctx, draft, request.Session, false)
		}
		b.alfredReply(target, b.alfredOffline(ctx), nil)
		return false
	}
	if home.Problem == "bound_session" {
		b.alfredReply(target, b.tr(alfredBoundUnavailable), nil)
		return false
	}
	if waiting := b.alfredDraft; home.Session == "" && waiting != nil && waiting.owner == owner && waiting.machine == draft.machine && target.at.Sub(waiting.target.at) < confirmFor {
		if !setup && recoveryID != waiting.recoveryID {
			b.alfredReply(target, b.tr(alfredModelTaskBlocked), nil)
			return false
		}
		if !setup && recoveryID == "" && waiting.recoveryID == "" {
			combined := append(waiting.items, draft.items...)
			if !miniItemsFit(combined) {
				b.alfredReply(target, b.tr(alfredInputTooLarge), nil)
				return false
			}
			waiting.items = combined
		}
		b.alfredReply(target, b.tr("Choose a model to start Alfred and send the pending task."), nil)
		return false
	}
	if draft.id == "" {
		draft.id = newHubID()
	}
	if home.Session != "" {
		return b.sendAlfredTask(ctx, draft, home.Session)
	}
	if len(home.Models) == 0 {
		b.alfredReply(target, b.tr("Alfred could not find his workspace or a ready model on the main computer."), nil)
		return false
	}
	draft.models = home.Models
	b.alfredDraft = draft
	markup := &Markup{}
	for i, option := range draft.models {
		button := InlineButton{Text: clipRunes(b.tr("Start with ")+option.Label, 60), CallbackData: fmt.Sprintf("alfred:%s:%d", draft.id, i)}
		markup.InlineKeyboard = append(markup.InlineKeyboard, []InlineButton{button})
	}
	markup.InlineKeyboard = append(markup.InlineKeyboard, []InlineButton{{Text: b.tr("Cancel selection"), CallbackData: "alfred:" + draft.id + ":cancel"}})
	b.alfredReply(target, b.tr("May I start a dedicated Alfred session on the main computer? Choose a model to approve."), markup)
	return false
}

func (b *Bridge) alfredInputMachine() string {
	if b.NexusMachine == nil {
		return ""
	}
	return b.NexusMachine(b.AlfredComputer)
}

func alfredShared(m *Message) bool {
	return m.ForwardOrigin != nil || m.ViaBot != nil || m.SenderChat != nil
}

func alfredItemOf(m *Message) fwdItem {
	item := itemOf(m)
	if origin := m.ForwardOrigin; origin != nil {
		item.alfredContext = item.origin
		switch origin.Type {
		case "user":
			item.alfredContext += " (Telegram user)"
		case "hidden_user":
			item.alfredContext += " (hidden Telegram account)"
		case "chat":
			item.alfredContext += " (Telegram chat)"
		case "channel":
			item.alfredContext += " (Telegram channel)"
		}
		if origin.MessageID > 0 {
			item.alfredContext += fmt.Sprintf(", source message #%d", origin.MessageID)
		}
		if origin.Date > 0 {
			item.alfredContext += ", " + time.Unix(origin.Date, 0).UTC().Format(time.RFC3339)
		}
	} else if m.SenderChat != nil {
		item.alfredContext = "Shared by a Telegram chat"
		if name := m.SenderChat.Name(); name != "" {
			item.alfredContext += " · " + name
		}
	} else if bot := m.ViaBot; bot != nil {
		item.alfredContext = "Shared via a Telegram bot"
		if bot.Username != "" {
			item.alfredContext += " · @" + bot.Username
		}
	}
	return item
}

func (b *Bridge) alfredReplyItems(target PrivateTarget, owner string, m *Message) []fwdItem {
	prior := m.ReplyTo
	if prior == nil || prior.Chat.ID != m.Chat.ID || prior.Chat.Type != "private" ||
		prior.MessageID <= 0 || prior.MessageID >= m.MessageID {
		return nil
	}
	reference := fmt.Sprintf("Replied-to Telegram message #%d", prior.MessageID)
	if alfredShared(prior) {
		key := alfredAlbumKey{owner: owner, chat: target.chat, id: prior.MediaGroupID}
		if album := b.alfredAlbums[key]; album != nil && !album.finished.IsZero() &&
			target.at.Sub(album.finished) < confirmFor {
			if _, ok := album.parts[prior.MessageID]; ok && len(album.reference) != 0 {
				items := append([]fwdItem(nil), album.reference...)
				items[0].alfredContext = reference + " · " + items[0].alfredContext
				return items
			}
		}
		item := alfredItemOf(prior)
		item.alfredContext = reference + " · " + item.alfredContext
		return []fwdItem{item}
	}
	item := itemOf(prior)
	if item.kind != "" {
		reference += " (" + item.kind + ")"
	}
	return []fwdItem{{text: item.text, alfredContext: reference}}
}

func alfredQuote(text string, limit int) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.Map(func(r rune) rune {
		switch {
		case r == '\r' || r == '\u2028' || r == '\u2029' || r == '\u0085':
			return '\n'
		case r == '\t' || r == '\n' || (!unicode.IsControl(r) && !unicode.Is(unicode.Bidi_Control, r)):
			return r
		default:
			return -1
		}
	}, text)
	text = clipBytes(strings.TrimSpace(text), limit)
	if text == "" {
		return ""
	}
	return clipBytes("> "+strings.ReplaceAll(text, "\n", "\n> "), limit)
}
