package telegram

import (
	"context"
	"time"
)

type menuAction struct {
	label, command, style string
}

var chooseSession = menuAction{"📂 Choose a session", "open", "primary"}
var sessionStatus = menuAction{"📊 Status", "status", ""}

const replyMenuLayout = 5

func (b *Bridge) menuOnly() bool { return b.MenuOnly && b.liveMiniPageURL() != nil }

func (b *Bridge) showMenu(ctx context.Context, m *Message) {
	target, ok := b.privateTarget(m)
	if !ok || !b.gate(m) {
		return
	}
	if b.menuOnly() {
		b.consoleHint(target)
		return
	}
	if b.PersistentMenu {
		b.sendReplyMenu(ctx, target, true)
		return
	}
	b.Out.Queue(Out{
		Text:      b.menuText("<b>Caprock</b>\nChoose what you want to do."),
		ParseMode: "HTML",
		Target:    &target,
		Markup: &Markup{InlineKeyboard: [][]InlineButton{{
			{Text: b.tr(chooseSession.label), CallbackData: "menu:" + chooseSession.command, Style: chooseSession.style},
		}}},
	})
}

func (b *Bridge) consoleHint(target PrivateTarget) {
	b.Out.Queue(Out{Text: b.technicalCard("Open Console beside the message field."),
		ParseMode: "HTML", Target: &target, Silent: true})
}

func (b *Bridge) keyboardCommand(m *Message, text string) string {
	if !b.PersistentMenu || forwarded(m) {
		return ""
	}
	if _, ok := b.privateTarget(m); !ok {
		return ""
	}
	for _, action := range []menuAction{chooseSession, sessionStatus} {
		if text == b.tr(action.label) {
			return "/" + action.command
		}
	}
	return ""
}

func (b *Bridge) restoreIdleMenu(ctx context.Context) {
	if b.menuOnly() {
		token, chat := b.Host.Bot()
		b.retireReplyMenu(ctx, PrivateTarget{token: token, chat: chat})
		return
	}
	if !b.PersistentMenu {
		return
	}
	b.mu.Lock()
	idle := b.mini == nil && b.miniNext == nil && b.miniDraft == nil
	b.mu.Unlock()
	if idle {
		token, chat := b.Host.Bot()
		b.sendReplyMenu(ctx, PrivateTarget{token: token, chat: chat}, false)
	}
}

// Telegram keeps a reply keyboard on clients until a message removes it.
// Retire the existing keyboard once for installations switching to the menu.
func (b *Bridge) retireReplyMenu(ctx context.Context, target PrivateTarget) {
	b.menuMu.Lock()
	state := b.Store.Get()
	if state.ReplyMenu == 0 || state.ChatID != target.chat || b.menuPending {
		b.menuMu.Unlock()
		return
	}
	b.menuPending = true
	b.menuMu.Unlock()
	b.Out.Queue(Out{
		Text: b.technicalCard("Open Console beside the message field."), ParseMode: "HTML",
		Silent: true, RemoveKeyboard: true, Target: &target,
		Sent: func(m Message, err error) {
			b.menuMu.Lock()
			defer b.menuMu.Unlock()
			b.menuPending = false
			if err != nil || m.MessageID == 0 || !b.sameMiniPair(target) {
				return
			}
			if err := b.Store.Update(func(s *State) {
				if s.ChatID == target.chat && s.ReplyMenu == state.ReplyMenu {
					s.ReplyMenu, s.ReplyMenuUntil, s.ReplyMenuLayout = 0, 0, 0
					s.ReplyMenuIcon, s.ReplyMenuSuspended = "", false
				}
			}); err == nil {
				go b.removeMiniCards(ctx, target, state.ReplyMenu)
			}
		},
	})
}

func (b *Bridge) sendReplyMenu(ctx context.Context, target PrivateTarget, force bool) {
	if target.token == "" || target.chat == "" || !b.Host.ChatOn() || !b.sameMiniPair(target) {
		return
	}
	b.menuMu.Lock()
	state := b.Store.Get()
	now := b.now()
	page := b.liveMiniPageURL()
	renew := page != nil && time.Unix(state.ReplyMenuUntil, 0).Before(now.Add(menuRenewBefore))
	if state.ChatID != target.chat || b.menuPending ||
		(!force && state.ReplyMenu != 0 && state.ReplyMenuLayout == replyMenuLayout && state.ReplyMenuIcon == b.ChooseIcon && !state.ReplyMenuSuspended && !renew) {
		b.menuMu.Unlock()
		return
	}
	var until int64
	if page != nil {
		until = state.ReplyMenuUntil
		if renew {
			until = now.Add(menuGrantTTL).Unix()
		}
	}
	b.menuPending = true
	b.menuGrantUntil = until
	b.menuMu.Unlock()

	choose := KeyboardButton{Text: b.tr(chooseSession.label), Style: chooseSession.style}
	if page != nil {
		page.Fragment = "live=" + liveMiniGrant(target, state.PairedAt, until)
		choose.WebApp = &WebAppInfo{URL: page.String()}
		if b.ChooseIcon != "" {
			choose.Text = b.tr("Choose a session")
			choose.Icon = b.ChooseIcon
		}
	}
	b.Out.Queue(Out{
		Text:      b.menuText("<b>Caprock</b>\nChoose a session to send a task."),
		ParseMode: "HTML", Target: &target, Silent: true, Expires: b.now().Add(time.Minute),
		Keyboard: &ReplyKeyboard{
			Keyboard:   [][]KeyboardButton{{choose}},
			Persistent: true, Resize: true, Placeholder: b.tr("Choose a session"),
		},
		Sent: func(m Message, err error) {
			b.menuMu.Lock()
			defer b.menuMu.Unlock()
			b.menuPending = false
			b.menuGrantUntil = 0
			if err != nil || m.MessageID == 0 || !b.sameMiniPair(target) {
				return
			}
			var old int64
			err = b.Store.Update(func(s *State) {
				if s.ChatID != target.chat {
					return
				}
				old = s.ReplyMenu
				s.ReplyMenu, s.ReplyMenuSuspended, s.ReplyMenuUntil = m.MessageID, false, until
				s.ReplyMenuLayout = replyMenuLayout
				s.ReplyMenuIcon = b.ChooseIcon
			})
			if err == nil && old != 0 && old != m.MessageID {
				go b.removeMiniCards(ctx, target, old)
			}
		},
	})
}

func (b *Bridge) menuText(legacy string) string {
	if !b.Alfred {
		return b.tr(legacy)
	}
	return b.technicalCard("Choose a session to send a task.")
}

func (b *Bridge) suspendReplyMenu(target PrivateTarget) {
	if !b.PersistentMenu {
		return
	}
	b.menuMu.Lock()
	defer b.menuMu.Unlock()
	if s := b.Store.Get(); s.ChatID == target.chat && s.ReplyMenu != 0 && !s.ReplyMenuSuspended {
		_ = b.Store.Update(func(s *State) {
			if s.ChatID == target.chat {
				s.ReplyMenuSuspended = true
			}
		})
	}
}

func (b *Bridge) menuPress(ctx context.Context, q *CallbackQuery, toast func(string)) {
	m := *q.Message
	m.From = &q.From
	if _, ok := b.privateTarget(&m); !ok {
		toast("")
		return
	}
	switch q.Data {
	case "menu:open":
		toast("")
		b.openMini(ctx, &m, 0)
	case "menu:sessions":
		toast("")
		if b.gate(&m) {
			b.sessions(ctx)
		}
	case "menu:help":
		toast("")
		b.Out.Queue(Out{Text: b.helpText(), ParseMode: "HTML"})
	case "menu:cancel":
		toast("")
		b.cancelMiniDraft(ctx, &m)
	default:
		toast("")
	}
}
