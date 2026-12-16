package telegram

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"
)

const (
	maxAlfredMissedTasks = 100
	alfredMissedPageSize = 6
	alfredMissedPrefix   = "missed:"
)

// Each record is scoped to the paired owner and retains only what the normal
// private input handler needs. An album is one selection with several items.
type alfredMissedTask struct {
	ID          string     `json:"id"`
	Owner       string     `json:"owner"`
	Messages    []*Message `json:"messages"`
	EditRequest string     `json:"edit_request,omitempty"`
	Notified    bool       `json:"notified,omitempty"`
}

func (b *Bridge) staleMessage(m *Message) bool {
	b.mu.Lock()
	since := b.since
	b.mu.Unlock()
	return m.Date > 0 && time.Unix(m.Date, 0).Before(since.Add(-staleAfter))
}

func (b *Bridge) missedAlfredTask(u Update) (alfredMissedTask, bool) {
	m := u.Message
	if !b.historyOnly() || m == nil || !b.staleMessage(m) || !b.Host.ChatOn() || m.MessageID <= 0 ||
		m.WebAppData != nil || m.ViaBot != nil || m.SenderChat != nil {
		return alfredMissedTask{}, false
	}
	target, ok := b.privateTarget(m)
	if !ok {
		return alfredMissedTask{}, false
	}
	st := b.Store.Get()
	owner := miniCacheOwner(target.token, target.chat, st.PairedAt)
	if owner == "" || st.ChatID != target.chat || m.Date < st.PairedAt/1000 {
		return alfredMissedTask{}, false
	}
	b.mu.Lock()
	pairingActive := b.pair != nil && b.now().Sub(b.pair.started) < PairFor
	b.mu.Unlock()
	if _, pairingCode, _ := PairAttempt(u, ""); (pairingActive && pairingCode) ||
		(!forwarded(m) && strings.HasPrefix(strings.TrimSpace(m.Text), "/")) {
		return alfredMissedTask{}, false
	}
	item := itemOf(m)
	if item.text == "" && item.kind == "" {
		return alfredMissedTask{}, false
	}
	entry := alfredMissedTask{ID: newHubID(), Owner: owner}
	saved := missedMessageCopy(m)
	if m.ReplyTo != nil {
		saved.ReplyTo = missedMessageCopy(m.ReplyTo)
		if m.ReplyTo.Chat.ID == m.Chat.ID && m.ReplyTo.MessageID > 0 && m.ReplyTo.MessageID < m.MessageID {
			for id, route := range st.AlfredRequests {
				if route.Owner == owner && route.Card != nil && route.Card.Editing && route.Card.MessageID == m.ReplyTo.MessageID {
					entry.EditRequest = id
					break
				}
			}
		}
	}
	if m.MediaGroupID != "" && entry.EditRequest == "" {
		entry.ID = (alfredAlbumKey{owner: owner, chat: target.chat, id: m.MediaGroupID}).requestID()
		if alfredAlbumClaimed(st, entry.ID) {
			return alfredMissedTask{}, false
		}
	}
	entry.Messages = []*Message{saved}
	return entry, true
}

func missedMessageCopy(m *Message) *Message {
	copy := *m
	copy.ReplyTo, copy.WebAppData = nil, nil
	copy.Text, copy.Caption = clipBytes(m.Text, forwardTextMax), clipBytes(m.Caption, forwardTextMax)
	if len(m.Photo) > 0 {
		copy.Photo = []PhotoSize{m.Photo[len(m.Photo)-1]}
	}
	return &copy
}

// recordAlfredMissed advances the polling cursor only after recording what was
// skipped, so a failed state write leaves the update available to poll again.
func (s *Store) recordAlfredMissed(update int64, entry alfredMissedTask) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	before := s.st
	if update > 0 && update < before.Offset {
		return false, nil
	}
	incoming := entry.Messages[0]
	if before.ChatID != strconv.FormatInt(incoming.Chat.ID, 10) || incoming.Date < before.PairedAt/1000 {
		return false, nil
	}
	tasks := make([]alfredMissedTask, 0, len(before.AlfredMissed)+1)
	album := -1
	for _, task := range before.AlfredMissed {
		if task.Owner != entry.Owner || len(task.Messages) == 0 {
			continue
		}
		for _, message := range task.Messages {
			if message.MessageID == incoming.MessageID {
				return false, nil
			}
		}
		if incoming.MediaGroupID != "" && incoming.MediaGroupID == task.Messages[0].MediaGroupID &&
			task.EditRequest == entry.EditRequest {
			album = len(tasks)
		}
		tasks = append(tasks, task)
	}
	switch {
	case album >= 0 && len(tasks[album].Messages) < miniFileCountMax:
		messages := append([]*Message(nil), tasks[album].Messages...)
		tasks[album].Messages = append(messages, incoming)
	case album < 0 && len(tasks) < maxAlfredMissedTasks:
		tasks = append(tasks, entry)
	default:
		s.st.AlfredMissedOverflow++
	}
	s.st.AlfredMissed = tasks
	if update >= s.st.Offset {
		s.st.Offset = update + 1
	}
	if err := s.writeLocked(); err != nil {
		s.st = before
		return false, err
	}
	return true, nil
}

func (b *Bridge) scheduleAlfredMissedNotice(ctx context.Context) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.alfredMissedNotice != nil {
		b.alfredMissedNotice.Stop()
	}
	b.alfredMissedNotice = time.AfterFunc(b.burstWait(), func() { b.noticeAlfredMissed(ctx) })
}

func (b *Bridge) alfredMissedPair() (PrivateTarget, string) {
	token, chat := b.Host.Bot()
	st := b.Store.Get()
	if !b.historyOnly() || !b.Host.ChatOn() || token == "" || chat == "" ||
		st.ChatID != chat || st.PairedAt == 0 {
		return PrivateTarget{}, ""
	}
	return PrivateTarget{token: token, chat: chat, at: b.now()}, miniCacheOwner(token, chat, st.PairedAt)
}

func (b *Bridge) noticeAlfredMissed(ctx context.Context) {
	target, owner := b.alfredMissedPair()
	if owner == "" || ctx.Err() != nil {
		return
	}
	b.mu.Lock()
	if b.alfredMissedNotifying {
		b.mu.Unlock()
		return
	}
	b.alfredMissedNotifying = true
	b.mu.Unlock()
	done := func() {
		b.mu.Lock()
		b.alfredMissedNotifying = false
		b.mu.Unlock()
	}
	ids := make(map[string]bool)
	count := 0
	st := b.Store.Get()
	for _, task := range st.AlfredMissed {
		if task.Owner == owner && !task.Notified {
			ids[task.ID] = true
			count += len(task.Messages)
		}
	}
	count += max(0, st.AlfredMissedOverflow-st.AlfredMissedOverflowShown)
	if count == 0 {
		done()
		return
	}
	b.Out.Queue(Out{
		Target: &target,
		Text:   fmt.Sprintf(b.tr("I missed %d messages while disconnected. Choose which tasks to resume."), count),
		Markup: &Markup{InlineKeyboard: [][]InlineButton{{{
			Text: b.tr("Review missed tasks"), CallbackData: alfredMissedPrefix + "page:0",
		}}}},
		Sent: func(_ Message, err error) {
			defer done()
			if err != nil {
				return
			}
			_, current := b.alfredMissedPair()
			if current != owner {
				return
			}
			_ = b.Store.Update(func(s *State) {
				entries := append([]alfredMissedTask(nil), s.AlfredMissed...)
				for i, entry := range entries {
					if entry.Owner == owner && ids[entry.ID] {
						entries[i].Notified = true
					}
				}
				s.AlfredMissed = entries
				s.AlfredMissedOverflowShown = max(s.AlfredMissedOverflowShown, st.AlfredMissedOverflow)
			})
			b.scheduleAlfredMissedNotice(ctx)
		},
	})
}

func (b *Bridge) showAlfredMissed(target PrivateTarget, offset int) {
	_, owner := b.alfredMissedPair()
	if owner == "" || !b.sameMiniPair(target) {
		return
	}
	state := b.Store.Get()
	var tasks []alfredMissedTask
	for _, task := range state.AlfredMissed {
		if task.Owner == owner && len(task.Messages) > 0 {
			tasks = append(tasks, task)
		}
	}
	if len(tasks) == 0 {
		text := b.tr("There are no missed Alfred tasks.")
		var markup *Markup
		if state.AlfredMissedOverflow > 0 {
			text = fmt.Sprintf(b.tr("%d more items exceeded the recovery list. Find them in this chat."), state.AlfredMissedOverflow)
			markup = &Markup{InlineKeyboard: [][]InlineButton{{{Text: b.tr("Clear notice"), CallbackData: alfredMissedPrefix + "clear:"}}}}
		}
		b.alfredReply(target, text, markup)
		return
	}
	offset = max(0, min(offset, len(tasks)-1))
	end := min(offset+alfredMissedPageSize, len(tasks))
	var text strings.Builder
	text.WriteString(b.tr("Choose a missed task to resume or dismiss."))
	var rows [][]InlineButton
	for i := offset; i < end; i++ {
		task := tasks[i]
		label := ""
		for _, m := range task.Messages {
			item := itemOf(m)
			if label = item.text; label != "" {
				break
			}
		}
		if label == "" {
			label = b.tr("Attachment")
		}
		fmt.Fprintf(&text, "\n%d. %s", i+1, clipRunes(strings.Join(strings.Fields(label), " "), 96))
		if len(task.Messages) > 1 {
			fmt.Fprintf(&text, " (%d)", len(task.Messages))
		}
		rows = append(rows, []InlineButton{
			{Text: fmt.Sprintf(b.tr("Resume %d"), i+1), CallbackData: alfredMissedPrefix + "run:" + task.ID},
			{Text: fmt.Sprintf(b.tr("Dismiss %d"), i+1), CallbackData: alfredMissedPrefix + "drop:" + task.ID},
		})
	}
	var navigation []InlineButton
	if offset > 0 {
		navigation = append(navigation, InlineButton{Text: b.tr("Previous"), CallbackData: alfredMissedPrefix + "page:" + strconv.Itoa(max(0, offset-alfredMissedPageSize))})
	}
	if end < len(tasks) {
		navigation = append(navigation, InlineButton{Text: b.tr("Next"), CallbackData: alfredMissedPrefix + "page:" + strconv.Itoa(end)})
	}
	if len(navigation) > 0 {
		rows = append(rows, navigation)
	}
	if state.AlfredMissedOverflow > 0 {
		fmt.Fprintf(&text, "\n\n"+b.tr("%d more items exceeded the recovery list. Find them in this chat."), state.AlfredMissedOverflow)
	}
	b.alfredReply(target, text.String(), &Markup{InlineKeyboard: rows})
}

func (b *Bridge) alfredMissedPress(ctx context.Context, q *CallbackQuery, toast func(string)) {
	if q.Message == nil {
		toast("")
		return
	}
	m := *q.Message
	m.From = &q.From
	target, valid := b.privateTarget(&m)
	_, owner := b.alfredMissedPair()
	if !valid || owner == "" {
		toast("")
		return
	}
	action, value, _ := strings.Cut(strings.TrimPrefix(q.Data, alfredMissedPrefix), ":")
	if action == "page" {
		offset, err := strconv.Atoi(value)
		toast("")
		if err == nil {
			b.showAlfredMissed(target, offset)
		}
		return
	}
	if action == "clear" {
		toast("")
		_ = b.Store.Update(func(s *State) { s.AlfredMissedOverflow, s.AlfredMissedOverflowShown = 0, 0 })
		b.showAlfredMissed(target, 0)
		return
	}
	if action != "run" && action != "drop" {
		toast("")
		return
	}
	b.mu.Lock()
	if b.alfredMissedInFlight[value] {
		b.mu.Unlock()
		toast("")
		return
	}
	if b.alfredMissedInFlight == nil {
		b.alfredMissedInFlight = make(map[string]bool)
	}
	b.alfredMissedInFlight[value] = true
	b.mu.Unlock()
	defer func() {
		b.mu.Lock()
		delete(b.alfredMissedInFlight, value)
		b.mu.Unlock()
	}()
	for _, entry := range b.Store.Get().AlfredMissed {
		if entry.ID != value || entry.Owner != owner || len(entry.Messages) == 0 {
			continue
		}
		toast("")
		switch {
		case action == "drop":
			b.alfredInputMu.Lock()
			if draft := b.alfredDraft; draft != nil && draft.owner == owner && draft.recoveryID == entry.ID {
				b.alfredDraft = nil
			}
			b.finishAlfredMissed(owner, entry.ID)
			b.alfredInputMu.Unlock()
			b.showAlfredMissed(target, 0)
		case entry.EditRequest != "":
			if b.resumeAlfredMissedEdit(ctx, target, entry) {
				b.finishAlfredMissed(owner, entry.ID)
			}
		case entry.Messages[0].MediaGroupID != "":
			if b.handleAlfredAlbum(ctx, entry.Messages, entry.ID) {
				b.finishAlfredMissed(owner, entry.ID)
			}
		default:
			if _, accepted := b.handleAlfredInput(ctx, entry.Messages[0], entry.ID); accepted {
				b.finishAlfredMissed(owner, entry.ID)
			}
		}
		return
	}
	toast("That missed task is no longer available.")
}

func (b *Bridge) resumeAlfredMissedEdit(ctx context.Context, target PrivateTarget, entry alfredMissedTask) bool {
	b.alfredInputMu.Lock()
	defer b.alfredInputMu.Unlock()
	state := b.Store.Get()
	route := state.AlfredRequests[entry.EditRequest]
	m := entry.Messages[0]
	if route.Card == nil || !route.Card.Editing || m.ReplyTo == nil || route.Owner != entry.Owner ||
		route.Card.MessageID != m.ReplyTo.MessageID || !b.alfredCardCurrent(state, route, target) {
		b.alfredReply(target, b.tr("This task card is no longer active."), nil)
		return true
	}
	return b.replaceAlfredCardTask(ctx, entry.EditRequest, route, target, m)
}

func (b *Bridge) finishAlfredMissed(owner, id string) {
	if id == "" || owner == "" {
		return
	}
	_ = b.Store.Update(func(s *State) {
		kept := make([]alfredMissedTask, 0, len(s.AlfredMissed))
		for _, task := range s.AlfredMissed {
			if task.ID != id || task.Owner != owner {
				kept = append(kept, task)
			}
		}
		s.AlfredMissed = kept
	})
}
