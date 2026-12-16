package telegram

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"
)

const (
	alfredCardPrefix = "alfred-card:"
	alfredCardKeep   = 7 * 24 * time.Hour
	alfredRetryMax   = 100
	alfredCardBatch  = 10
)

type alfredTaskCard struct {
	MessageID  int64            `json:"message_id,omitempty"`
	State      string           `json:"state"`
	Thinking   string           `json:"thinking,omitempty"`
	FirstReply string           `json:"first_reply,omitempty"`
	RetryAt    int64            `json:"retry_at,omitempty"`
	Items      []alfredCardItem `json:"retry_items,omitempty"`
	Editing    bool             `json:"editing,omitempty"`
	Rejected   bool             `json:"send_rejected,omitempty"`
	Dirty      bool             `json:"dirty,omitempty"`
}

func (c *alfredTaskCard) accepted() bool {
	return c != nil && (c.State == AlfredTaskQueued || c.State == AlfredTaskRunning ||
		c.State == AlfredTaskDone || c.State == AlfredTaskInterrupted)
}

// Only the Telegram download references are saved. Files are fetched again
// after the worker confirms there is no existing submission to recover.
type alfredCardItem struct {
	Text    string  `json:"text,omitempty"`
	Context string  `json:"context,omitempty"`
	Kind    string  `json:"kind,omitempty"`
	File    FileRef `json:"file,omitempty"`
}

func alfredCardItems(items []fwdItem) []alfredCardItem {
	out := make([]alfredCardItem, 0, len(items))
	for _, item := range items {
		out = append(out, alfredCardItem{Text: item.text, Context: item.alfredContext, Kind: item.kind, File: item.file})
	}
	return out
}

func (c alfredTaskCard) draftItems() []fwdItem {
	out := make([]fwdItem, 0, len(c.Items))
	for _, item := range c.Items {
		out = append(out, fwdItem{text: item.Text, alfredContext: item.Context, kind: item.Kind, file: item.File})
	}
	return out
}

func (r alfredPrivateRoute) cardRetryAt() int64 {
	if r.Card.RetryAt != 0 {
		return r.Card.RetryAt
	}
	return r.At
}

func (s *Store) createAlfredCard(id string, route alfredPrivateRoute, target PrivateTarget, recoverySession string) (alfredPrivateRoute, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if target.chat != s.st.ChatID || route.Owner != miniCacheOwner(target.token, target.chat, s.st.PairedAt) {
		return alfredPrivateRoute{}, false, ErrNotHolder
	}
	if saved, found := s.st.AlfredRequests[id]; found {
		if recoverySession == "" || saved.Card != nil || saved.Owner != route.Owner || saved.Machine != route.Machine ||
			saved.Session != recoverySession || saved.MessageID != route.MessageID || saved.At < s.st.PairedAt {
			return saved, false, nil
		}
		// The prior holder already attempted this request. Preserve its
		// route and any delivery receipts while enabling explicit retry.
		card := *route.Card
		card.RetryAt = route.At
		route = saved
		route.Card = &card
	}
	old := s.st.AlfredRequests
	next := maps.Clone(old)
	if next == nil {
		next = make(map[string]alfredPrivateRoute)
	}
	var pending []string
	for key, saved := range next {
		if saved.Card != nil && len(saved.Card.Items) != 0 {
			pending = append(pending, key)
		}
	}
	slices.SortFunc(pending, func(a, b string) int {
		return cmp.Compare(next[a].cardRetryAt(), next[b].cardRetryAt())
	})
	for i, key := range pending {
		saved := next[key]
		if i <= len(pending)-alfredRetryMax || route.cardRetryAt()-saved.cardRetryAt() >= alfredCardKeep.Milliseconds() {
			card := *saved.Card
			card.Items = nil
			saved.Card = &card
			next[key] = saved
		}
	}
	next[id] = route
	s.st.AlfredRequests = next
	if err := s.writeLocked(); err != nil {
		s.st.AlfredRequests = old
		return alfredPrivateRoute{}, false, err
	}
	return route, true, nil
}

func (s *Store) changeAlfredCard(id string, route alfredPrivateRoute, target PrivateTarget, change func(*alfredPrivateRoute, *alfredTaskCard)) (alfredPrivateRoute, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	old, ok := s.st.AlfredRequests[id]
	if !ok || old.Card == nil || old.alfredSession != route.alfredSession || old.At != route.At ||
		target.chat != s.st.ChatID || old.Owner != miniCacheOwner(target.token, target.chat, s.st.PairedAt) {
		return alfredPrivateRoute{}, errHubUnknown
	}
	next, card := old, *old.Card
	change(&next, &card)
	next.Card = &card
	oldLink := s.st.AlfredSession
	if old.Session == "" && next.Session != "" {
		s.st.AlfredSession = &next.alfredSession
	}
	s.st.AlfredRequests[id] = next
	if err := s.writeLocked(); err != nil {
		if old.Card.MessageID == 0 && card.MessageID != 0 {
			// Telegram already accepted the send. Keep its known ID in
			// memory and let the next sweep persist the receipt.
			card.Dirty = true
			return next, err
		}
		s.st.AlfredRequests[id] = old
		s.st.AlfredSession = oldLink
		return alfredPrivateRoute{}, err
	}
	return next, nil
}

func (b *Bridge) alfredCardCurrent(state State, route alfredPrivateRoute, target PrivateTarget) bool {
	return b.historyOnly() && b.Host.ChatOn() && b.sameMiniPair(target) && state.ChatID == target.chat &&
		route.Owner != "" && route.Owner == miniCacheOwner(target.token, target.chat, state.PairedAt) &&
		route.At >= state.PairedAt && route.Machine != "" &&
		(b.NexusMachine == nil || route.Machine == b.alfredInputMachine())
}

func (b *Bridge) openAlfredCard(ctx context.Context, draft *alfredDraft, session string, submit bool) bool {
	if draft.id == "" {
		draft.id = newHubID()
	}
	c := &alfredTaskCard{State: AlfredTaskUnknown, Thinking: b.alfredThinkingLine(ctx), Items: alfredCardItems(draft.items)}
	route := alfredPrivateRoute{
		alfredSession: alfredSession{Owner: draft.owner, Machine: draft.machine},
		MessageID:     draft.target.messageID, At: draft.target.at.UnixMilli(), Card: c,
	}
	var recoverySession string
	if draft.recoveryID != "" {
		recoverySession = session
	}
	saved, created, err := b.Store.createAlfredCard(draft.id, route, draft.target, recoverySession)
	if err != nil {
		b.alfredReply(draft.target, b.tr("Alfred could not save the task."), nil)
		return false
	}
	if !created {
		state := b.Store.Get()
		saved = state.AlfredRequests[draft.id]
		if !b.alfredCardCurrent(state, saved, draft.target) || saved.MessageID != route.MessageID || saved.Card == nil {
			return false
		}
		if submit && draft.recoveryID != "" && saved.Card.State == AlfredTaskUnknown {
			feedback := b.retryAlfredCard(ctx, draft.id, saved, draft.target)
			saved = b.Store.Get().AlfredRequests[draft.id]
			if !saved.Card.accepted() {
				b.alfredReply(draft.target, b.tr(feedback), nil)
			}
		}
		return saved.Card.accepted()
	}
	if submit {
		if saved.Session != "" {
			b.retryAlfredCard(ctx, draft.id, saved, draft.target)
		} else {
			_ = b.submitAlfredCard(ctx, draft.id, saved, draft.target, session)
		}
	}
	b.alfredCardMu.Lock()
	defer b.alfredCardMu.Unlock()
	state := b.Store.Get()
	route = state.AlfredRequests[draft.id]
	if !b.alfredCardCurrent(state, route, draft.target) || route.Card == nil {
		return false
	}
	b.queueAlfredCard(ctx, draft.id, draft.target, route)
	return route.Card.accepted()
}

// queueAlfredCard requires alfredCardMu.
func (b *Bridge) queueAlfredCard(ctx context.Context, id string, target PrivateTarget, route alfredPrivateRoute) {
	if route.Card.MessageID != 0 || route.Card.Rejected || b.alfredCardsSending[id] {
		return
	}
	if b.alfredCardsSending == nil {
		b.alfredCardsSending = make(map[string]bool)
	}
	b.alfredCardsSending[id] = true
	out := b.renderAlfredCard(id, route)
	if route.Card.State == AlfredTaskQueued || route.Card.State == AlfredTaskRunning {
		out = b.sessionMenuButton(Out{Text: out.Text, Markup: out.Markup, ParseMode: out.ParseMode, Target: &target}, Ref{Machine: route.Machine, SessionID: route.Session})
	}
	out.Target, out.ReplyTo, out.AllowMissingReply = &target, target.ReplyTo(), true
	out.Sent = func(m Message, err error) {
		b.alfredCardSent(ctx, id, target, route, m.MessageID, err)
	}
	b.Out.Queue(out)
}

func (b *Bridge) replayAlfredCards(ctx context.Context) {
	if !b.historyOnly() || !b.Host.ChatOn() {
		return
	}
	token, chat := b.Host.Bot()
	state := b.Store.Get()
	var count int
	for id, route := range state.AlfredRequests {
		if route.Card == nil || route.Card.Rejected || (route.Card.MessageID != 0 && !route.Card.Dirty) ||
			b.now().UnixMilli()-route.cardRetryAt() >= alfredCardKeep.Milliseconds() {
			continue
		}
		target := PrivateTarget{token: token, chat: chat, messageID: route.MessageID, at: time.UnixMilli(route.At)}
		if b.alfredCardCurrent(state, route, target) {
			b.refreshAlfredCard(ctx, id, target)
			count++
			if count == alfredCardBatch {
				break
			}
		}
	}
}

func (b *Bridge) refreshAlfredCard(ctx context.Context, id string, target PrivateTarget) {
	b.alfredCardMu.Lock()
	defer b.alfredCardMu.Unlock()
	state := b.Store.Get()
	route := state.AlfredRequests[id]
	if route.Card == nil || !b.alfredCardCurrent(state, route, target) {
		return
	}
	if route.Card.MessageID == 0 {
		b.queueAlfredCard(ctx, id, target, route)
		return
	}
	if err := b.editAlfredCard(ctx, id, target, route); err != nil {
		b.Log.Warn("telegram: could not refresh the Alfred task card", "err", err)
	}
}

func (b *Bridge) alfredCardSent(ctx context.Context, id string, target PrivateTarget, displayed alfredPrivateRoute, message int64, sendError error) {
	b.alfredCardMu.Lock()
	defer b.alfredCardMu.Unlock()
	delete(b.alfredCardsSending, id)
	var api *APIError
	rejected := errors.As(sendError, &api) && api.Code == http.StatusBadRequest
	if message == 0 && !rejected {
		return
	}
	state := b.Store.Get()
	route := state.AlfredRequests[id]
	if !b.alfredCardCurrent(state, route, target) || route.Card == nil {
		return
	}
	route, err := b.Store.changeAlfredCard(id, route, target, func(_ *alfredPrivateRoute, card *alfredTaskCard) {
		card.MessageID = message
		card.Rejected = rejected
		card.Dirty = displayed.Card.State != card.State || displayed.Card.FirstReply != card.FirstReply
	})
	if err == nil && route.Card.Dirty {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 8*time.Second)
		defer cancel()
		err = b.editAlfredCard(ctx, id, target, route)
	}
	if err != nil {
		b.Log.Warn("telegram: could not record the Alfred task card", "err", err)
	}
}

func (b *Bridge) renderAlfredCard(id string, route alfredPrivateRoute) Out {
	card := route.Card
	var status string
	var buttons []InlineButton
	switch card.State {
	case AlfredTaskQueued:
		status = b.alfredCardThinking(card)
		buttons = []InlineButton{{Text: b.tr("Edit task"), CallbackData: alfredCardPrefix + id + ":edit"},
			{Text: b.tr("Remove task"), CallbackData: alfredCardPrefix + id + ":cancel"}}
	case AlfredTaskRunning, AlfredTaskDone:
		status = b.alfredCardThinking(card)
	case AlfredTaskInterrupted:
		status = b.tr("Task stopped before it finished.")
	case AlfredTaskCanceled:
		status = b.tr("Task removed from the queue.")
	case AlfredTaskUnconfirmed:
		status = b.tr("The task may have started. Check Console for its status.")
	default:
		if len(card.Items) != 0 && b.now().UnixMilli()-route.cardRetryAt() < alfredCardKeep.Milliseconds() {
			status = b.tr("Task delivery is unconfirmed. Tap Retry to check and send it if needed.")
			buttons = []InlineButton{{Text: b.tr("Retry"), CallbackData: alfredCardPrefix + id + ":retry"}}
		} else {
			status = b.tr("The time to retry this task has expired.")
		}
	}
	if card.FirstReply != "" {
		status += "\n\n" + card.FirstReply
	}
	out := Out{Text: status}
	if len(buttons) != 0 {
		out.Markup = &Markup{InlineKeyboard: [][]InlineButton{buttons}}
	}
	return out
}

func (b *Bridge) alfredCardThinking(card *alfredTaskCard) string {
	if card.Thinking != "" {
		return card.Thinking
	}
	return b.tr("One moment, sir.")
}

func (b *Bridge) acceptAlfredFirstReply(ctx context.Context, id, machine, text string) (int64, error) {
	b.alfredCardMu.Lock()
	defer b.alfredCardMu.Unlock()
	token, chat := b.Host.Bot()
	target := PrivateTarget{token: token, chat: chat}
	state := b.Store.Get()
	route := state.AlfredRequests[id]
	if route.Machine != machine || !b.alfredCardCurrent(state, route, target) {
		return 0, errHubUnknown
	}
	if route.Card == nil {
		return 0, nil
	}
	if route.Card.FirstReply == "" && (route.Card.State == AlfredTaskRunning || alfredCardTransition(route.Card.State, AlfredTaskRunning)) {
		var err error
		route, err = b.Store.changeAlfredCard(id, route, target, func(_ *alfredPrivateRoute, card *alfredTaskCard) {
			card.State, card.Items = AlfredTaskRunning, nil
			card.FirstReply, card.Dirty = clipRunes(strings.TrimSpace(text), AlfredFirstReplyMax), true
		})
		if err != nil {
			return 0, err
		}
	}
	// The saved card independently retries its edit if Telegram is unavailable.
	if err := b.editAlfredCard(ctx, id, target, route); err != nil {
		b.Log.Warn("telegram: will retry the Alfred first reply edit", "err", err)
	}
	return route.Card.MessageID, nil
}

func (b *Bridge) editAlfredCard(ctx context.Context, id string, target PrivateTarget, route alfredPrivateRoute) error {
	if route.Card.MessageID == 0 || !route.Card.Dirty {
		return nil
	}
	out := b.renderAlfredCard(id, route)
	if route.Card.State == AlfredTaskQueued || route.Card.State == AlfredTaskRunning {
		out = b.sessionMenuButton(Out{Text: out.Text, Markup: out.Markup, ParseMode: out.ParseMode, Target: &target}, Ref{Machine: route.Machine, SessionID: route.Session})
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	err := b.client(target.token).EditText(ctx, target.chat, route.Card.MessageID, out.Text, out.ParseMode, out.Markup)
	var api *APIError
	if notModified(err) || errors.As(err, &api) && api.Code == http.StatusBadRequest &&
		strings.Contains(strings.ToLower(api.Description), "message to edit not found") {
		err = nil
	}
	if err == nil {
		_, err = b.Store.changeAlfredCard(id, route, target, func(_ *alfredPrivateRoute, card *alfredTaskCard) {
			card.Dirty = false
		})
	}
	return err
}

func alfredCardTransition(current, next string) bool {
	switch current {
	case AlfredTaskDone, AlfredTaskCanceled, AlfredTaskInterrupted:
		return false
	case AlfredTaskRunning:
		return next == AlfredTaskDone || next == AlfredTaskInterrupted
	case AlfredTaskQueued:
		return next == AlfredTaskRunning || next == AlfredTaskDone || next == AlfredTaskCanceled ||
			next == AlfredTaskUnconfirmed || next == AlfredTaskInterrupted
	default:
		return next == AlfredTaskQueued || next == AlfredTaskRunning || next == AlfredTaskDone ||
			next == AlfredTaskCanceled || next == AlfredTaskUnconfirmed || next == AlfredTaskInterrupted
	}
}

// A negative ID denotes an older request without a card. Zero denotes a
// managed card without a Telegram message ID.
func (b *Bridge) updateAlfredCard(ctx context.Context, request, machine, state string) (int64, error) {
	token, chat := b.Host.Bot()
	route, err := b.setAlfredCardState(ctx, request, machine, state, PrivateTarget{token: token, chat: chat})
	if err != nil && (route.Card == nil || errors.Is(err, errHubUnknown)) {
		return 0, err
	}
	if err != nil {
		b.Log.Warn("telegram: will retry the Alfred task card edit", "err", err)
	}
	if route.Card == nil {
		return -1, nil
	}
	return route.Card.MessageID, nil
}

func (b *Bridge) setAlfredCardState(ctx context.Context, id, machine, next string, target PrivateTarget) (alfredPrivateRoute, error) {
	b.alfredCardMu.Lock()
	defer b.alfredCardMu.Unlock()
	state := b.Store.Get()
	route := state.AlfredRequests[id]
	if route.Card == nil {
		return route, nil
	}
	if route.Machine != machine || !b.alfredCardCurrent(state, route, target) {
		return route, errHubUnknown
	}
	if route.Card.State != next && alfredCardTransition(route.Card.State, next) {
		var err error
		route, err = b.Store.changeAlfredCard(id, route, target, func(_ *alfredPrivateRoute, card *alfredTaskCard) {
			// Cards with the acknowledgement draw the same text when done.
			card.Dirty = card.Dirty || card.Thinking == "" || card.State != AlfredTaskRunning || next != AlfredTaskDone
			card.State, card.Items = next, nil
		})
		if err != nil {
			return route, err
		}
	} else if route.Card.State != next {
		return route, nil
	}
	return route, b.editAlfredCard(ctx, id, target, route)
}

func (b *Bridge) submitAlfredCard(ctx context.Context, id string, route alfredPrivateRoute, target PrivateTarget, session string) error {
	if session == "" || b.MiniForward == nil ||
		!b.alfredCardCurrent(b.Store.Get(), route, target) {
		return errHubUnknown
	}
	ref := Ref{Machine: route.Machine, SessionID: session, SessionTitle: "Alfred", Kind: miniPromptKind}
	req, err := b.prepareMiniDraft(ctx, &miniDraft{id: id, target: target, ref: ref, items: route.Card.draftItems()})
	if err != nil {
		return err
	}
	if !b.alfredCardCurrent(b.Store.Get(), route, target) {
		return errHubUnknown
	}
	if route, err = b.bindAlfredCardSession(id, route, target, session); err != nil {
		return err
	}
	req.Topic, req.AlfredPrivate, req.FirstReply = true, true, true
	req.FollowHandover = true
	queued, err := b.MiniForward(ctx, route.Machine, *req)
	if err != nil {
		return err
	}
	state := AlfredTaskRunning
	if queued != 0 {
		state = AlfredTaskQueued
	}
	_, err = b.setAlfredCardState(ctx, id, route.Machine, state, target)
	return err
}

func (b *Bridge) bindAlfredCardSession(id string, route alfredPrivateRoute, target PrivateTarget, session string) (alfredPrivateRoute, error) {
	if route.Session != "" {
		if route.Session == session {
			return route, nil
		}
		return route, errHubUnknown
	}
	return b.Store.changeAlfredCard(id, route, target, func(saved *alfredPrivateRoute, _ *alfredTaskCard) {
		saved.Session = session
	})
}

func (b *Bridge) alfredCardOperation(ctx context.Context, id string, route alfredPrivateRoute, action, text string) (*AlfredTaskStatus, error) {
	if b.AlfredHome == nil {
		return nil, errHubUnknown
	}
	home, err := b.AlfredHome(ctx, route.Machine, AlfredRequest{Task: &AlfredTaskRequest{
		Request: id, Session: route.Session, Action: action, Text: text,
	}})
	if err != nil {
		return nil, err
	}
	if home.Task == nil {
		return nil, fmt.Errorf("Alfred task status is missing")
	}
	return home.Task, nil
}
