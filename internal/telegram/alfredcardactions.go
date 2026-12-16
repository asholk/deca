package telegram

import (
	"context"
	"strings"
)

func (b *Bridge) alfredCardPress(ctx context.Context, q *CallbackQuery, toast func(string)) {
	if q.Message == nil {
		toast("")
		return
	}
	m := *q.Message
	m.From = &q.From
	target, _, valid := b.alfredInputTarget(&m)
	id, action, found := strings.Cut(strings.TrimPrefix(q.Data, alfredCardPrefix), ":")
	if !valid || !found {
		toast("")
		return
	}
	b.alfredInputMu.Lock()
	defer b.alfredInputMu.Unlock()
	state := b.Store.Get()
	route := state.AlfredRequests[id]
	if route.Card == nil || route.Card.MessageID != m.MessageID || !b.alfredCardCurrent(state, route, target) {
		toast("This task card is no longer active.")
		return
	}
	if action == "retry" {
		toast(b.retryAlfredCard(ctx, id, route, target))
		return
	}
	if action != "edit" && action != "cancel" {
		toast("")
		return
	}
	if route.Card.State != AlfredTaskQueued {
		toast(alfredCardFeedback(route.Card.State))
		return
	}
	op := AlfredTaskStatusAction
	if action == "cancel" {
		op = AlfredTaskCancelAction
	}
	status, err := b.alfredCardOperation(ctx, id, route, op, "")
	if err != nil {
		toast("I could not reach the main computer. Try again.")
		return
	}
	route, err = b.setAlfredCardState(ctx, id, route.Machine, status.State, target)
	if err != nil {
		toast("I could not refresh the task card.")
		return
	}
	if action == "edit" && status.State == AlfredTaskQueued && route.Card.State == AlfredTaskQueued {
		_, err = b.Store.changeAlfredCard(id, route, target, func(_ *alfredPrivateRoute, c *alfredTaskCard) { c.Editing = true })
		if err != nil {
			toast("I could not save the edit request.")
			return
		}
		toast("Reply to this card with the new task text.")
		return
	}
	if status.State == AlfredTaskUnknown {
		toast(alfredCardFeedback(status.State))
		return
	}
	toast(alfredCardFeedback(route.Card.State))
}

func (b *Bridge) retryAlfredCard(ctx context.Context, id string, route alfredPrivateRoute, target PrivateTarget) string {
	if route.Card.State != AlfredTaskUnknown {
		return alfredCardFeedback(route.Card.State)
	}
	if len(route.Card.Items) == 0 || b.now().UnixMilli()-route.cardRetryAt() >= alfredCardKeep.Milliseconds() {
		return "The time to retry this task has expired."
	}
	probe := route
	if probe.Session == "" {
		if b.AlfredHome == nil {
			return "I could not reach the main computer. Try again."
		}
		var request AlfredRequest
		if link := b.Store.Get().AlfredSession; link != nil && link.Owner == route.Owner && link.Machine == route.Machine {
			request.Session = link.Session
		}
		home, err := b.AlfredHome(ctx, route.Machine, request)
		if err != nil {
			return "I could not reach the main computer. Try again."
		}
		if home.Session == "" {
			return "Start Alfred with /alfred, then retry this task."
		}
		probe.Session = home.Session
	}
	if !b.alfredCardCurrent(b.Store.Get(), route, target) {
		return "This task card is no longer active."
	}
	status, err := b.alfredCardOperation(ctx, id, probe, AlfredTaskStatusAction, "")
	if err != nil {
		return "I could not reach the main computer. Try again."
	}
	if status.State == AlfredTaskUnknown {
		// A lifecycle event may have arrived while polling worker status.
		state := b.Store.Get()
		route = state.AlfredRequests[id]
		if route.Card == nil || route.Card.State != AlfredTaskUnknown || !b.alfredCardCurrent(state, route, target) {
			return "This task card is no longer active."
		}
		if err := b.submitAlfredCard(ctx, id, route, target, probe.Session); err != nil {
			return "I could not confirm task delivery. Try again."
		}
		route = b.Store.Get().AlfredRequests[id]
	} else {
		if route, err = b.bindAlfredCardSession(id, route, target, probe.Session); err != nil {
			return "I could not save the task."
		}
		route, err = b.setAlfredCardState(ctx, id, route.Machine, status.State, target)
		if err != nil {
			return "I could not refresh the task card."
		}
	}
	if route.Card.accepted() {
		b.finishAlfredMissed(route.Owner, id)
	}
	return alfredCardFeedback(route.Card.State)
}

func (b *Bridge) handleAlfredCardEdit(ctx context.Context, m *Message) bool {
	if !b.historyOnly() || m == nil || m.ReplyTo == nil || m.ReplyTo.Chat.ID != m.Chat.ID ||
		m.ReplyTo.MessageID <= 0 || m.ReplyTo.MessageID >= m.MessageID {
		return false
	}
	target, _, valid := b.alfredInputTarget(m)
	if !valid {
		return false
	}
	b.alfredInputMu.Lock()
	defer b.alfredInputMu.Unlock()
	state := b.Store.Get()
	for id, route := range state.AlfredRequests {
		if route.Card == nil || route.Card.MessageID != m.ReplyTo.MessageID || !route.Card.Editing ||
			!b.alfredCardCurrent(state, route, target) {
			continue
		}
		b.replaceAlfredCardTask(ctx, id, route, target, m)
		return true
	}
	return false
}

func (b *Bridge) replaceAlfredCardTask(ctx context.Context, id string, route alfredPrivateRoute, target PrivateTarget, m *Message) bool {
	if route.Card.State != AlfredTaskQueued {
		_, _ = b.Store.changeAlfredCard(id, route, target, func(_ *alfredPrivateRoute, card *alfredTaskCard) { card.Editing = false })
		b.alfredReply(target, b.tr(alfredCardFeedback(route.Card.State)), nil)
		return true
	}
	text := strings.TrimSpace(m.Text)
	if text == "" || alfredShared(m) || itemOf(m).kind != "" {
		b.alfredReply(target, b.tr("Reply to this card with the new task text."), nil)
		return true
	}
	status, err := b.alfredCardOperation(ctx, id, route, AlfredTaskEditAction, clipBytes(text, forwardTextMax))
	if err != nil {
		b.alfredReply(target, b.tr("I could not update the queued task. Reply to the card to try again."), nil)
		return false
	}
	route, err = b.setAlfredCardState(ctx, id, route.Machine, status.State, target)
	if err != nil {
		b.alfredReply(target, b.tr("I could not refresh the task card."), nil)
		return false
	}
	_, _ = b.Store.changeAlfredCard(id, route, target, func(_ *alfredPrivateRoute, card *alfredTaskCard) { card.Editing = false })
	if status.State != AlfredTaskQueued || route.Card.State != AlfredTaskQueued {
		if status.State == AlfredTaskUnknown {
			b.alfredReply(target, b.tr(alfredCardFeedback(status.State)), nil)
			return true
		}
		b.alfredReply(target, b.tr(alfredCardFeedback(route.Card.State)), nil)
	} else {
		b.alfredReply(target, b.tr("I updated the task."), nil)
	}
	return true
}

func alfredCardFeedback(state string) string {
	switch state {
	case AlfredTaskQueued:
		return "The task is queued."
	case AlfredTaskRunning, AlfredTaskDone:
		return "The task has already started."
	case AlfredTaskInterrupted:
		return "Task stopped before it finished."
	case AlfredTaskCanceled:
		return "Task removed from the queue."
	case AlfredTaskUnconfirmed:
		return "The task may have started. Check Console for its status."
	default:
		return "The task status is unavailable."
	}
}
