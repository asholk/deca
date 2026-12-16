package daemon

import (
	"context"
	"errors"
	"time"

	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/telegram"
)

func alfredCancellationKey(request string) string { return "telegram-alfred-canceled:" + request }

func (q *msgQueue) alfredTask(ctx context.Context, holder string, req telegram.AlfredTaskRequest) (telegram.AlfredTaskStatus, error) {
	status := telegram.AlfredTaskStatus{State: telegram.AlfredTaskUnknown}
	id := q.resolve(req.Session)
	unlock := q.lock(id)
	defer unlock()
	turn, found := q.d.tg.AlfredTaskTurn(holder, req.Session, req.Request)
	if !found {
		return status, nil
	}
	s := q.d.store
	canceled, err := s.GetMeta(ctx, alfredCancellationKey(req.Request))
	if err != nil {
		return status, err
	}
	switch {
	case canceled == req.Session:
		status.State = telegram.AlfredTaskCanceled
	case turn.Closed && turn.Interrupted:
		status.State = telegram.AlfredTaskInterrupted
	case turn.Closed:
		status.State = telegram.AlfredTaskDone
	case turn.Prompt != 0 || turn.Entered:
		status.State = telegram.AlfredTaskRunning
	case turn.Typed != 0 || (turn.Dispatching && turn.DispatchQueueID == 0):
		status.State = telegram.AlfredTaskUnconfirmed
	case turn.Accepted && turn.Queued == 0:
		status.State = telegram.AlfredTaskRunning
	}
	if status.State != telegram.AlfredTaskUnknown {
		return status, nil
	}
	// A session alias can follow a cleared conversation. A task card only
	// grants access to the exact session that accepted the task.
	if id != req.Session {
		status.State = telegram.AlfredTaskUnconfirmed
		return status, nil
	}
	msg, err := q.alfredWaiting(ctx, turn)
	if err != nil {
		return status, err
	}
	if turn.Dispatching && msg.ID != turn.DispatchQueueID {
		status.State = telegram.AlfredTaskUnconfirmed
		return status, nil
	}
	if msg.ID == 0 {
		next, err := store.ClearSuccessor(ctx, s.DB(), req.Session)
		if err != nil {
			return status, err
		}
		if turn.Accepted || next != "" {
			status.State = telegram.AlfredTaskUnconfirmed
		}
		return status, nil
	}
	status.State, status.QueueID = telegram.AlfredTaskQueued, msg.ID
	switch req.Action {
	case telegram.AlfredTaskStatusAction:
		return status, nil
	case telegram.AlfredTaskEditAction:
		text, err := telegram.EditedAlfredPrompt(req.Text, msg.Text, turn)
		if err != nil {
			return status, err
		}
		if err := store.UpdateQueued(ctx, s.DB(), id, msg.ID, text, time.Now()); err != nil {
			return status, err
		}
	case telegram.AlfredTaskCancelAction:
		err := s.WithTx(ctx, func(tx store.Querier) error {
			if err := store.DeleteQueued(ctx, tx, id, msg.ID); err != nil {
				return err
			}
			// Commit the idempotency marker and the queue removal together.
			_, err := tx.ExecContext(ctx, `INSERT INTO meta(k, v) VALUES (?, ?)`, alfredCancellationKey(req.Request), id)
			return err
		})
		if err != nil {
			return status, err
		}
		status.State, status.QueueID = telegram.AlfredTaskCanceled, 0
	default:
		return status, errors.New("unknown Alfred task operation")
	}
	if a, owned := q.owned(id); owned {
		_, _ = q.changed(ctx, a)
	}
	return status, nil
}

func (q *msgQueue) alfredWaiting(ctx context.Context, turn telegram.AlfredTurn) (store.QueuedMessage, error) {
	db := q.d.store.DB()
	via := miniViaPrefix + turn.Request
	if turn.Queued != 0 {
		msg, err := store.GetQueued(ctx, db, turn.Session, turn.Queued)
		if errors.Is(err, store.ErrQueuedNotFound) || (err == nil && msg.Via != via) {
			return store.QueuedMessage{}, nil
		}
		return msg, err
	}
	// The daemon can lose power between committing a waiting row and recording
	// its receipt. A durable turn and the exact Via still name that row.
	rows, err := store.ListQueued(ctx, db, turn.Session)
	if err != nil {
		return store.QueuedMessage{}, err
	}
	for _, row := range rows {
		if row.Via == via {
			return row, nil
		}
	}
	return store.QueuedMessage{}, nil
}
