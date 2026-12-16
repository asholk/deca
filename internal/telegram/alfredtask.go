package telegram

import (
	"context"
	"encoding/hex"
	"errors"
	"strings"
)

const (
	AlfredTaskStatusAction = "status"
	AlfredTaskEditAction   = "edit"
	AlfredTaskCancelAction = "cancel"

	AlfredTaskUnknown     = "unknown"
	AlfredTaskUnconfirmed = "unconfirmed"
	AlfredTaskQueued      = "queued"
	AlfredTaskRunning     = "running"
	AlfredTaskDone        = "done"
	AlfredTaskCanceled    = "canceled"
)

var ErrAlfredTaskCanceled = errors.New("the Alfred task was canceled")
var ErrAlfredSessionReplaced = errors.New("the Alfred task's session has been replaced")

type AlfredTaskRequest struct {
	Request string `json:"request"`
	Session string `json:"session"`
	Action  string `json:"action"`
	Text    string `json:"text,omitempty"`
}

type AlfredTaskStatus struct {
	State   string `json:"state"`
	Text    string `json:"text,omitempty"`
	QueueID int64  `json:"-"` // The worker can recover a lost internal submission receipt.
}

type alfredTaskHolderKey struct{}

// AlfredTaskHolder identifies the authenticated holder making a worker call.
func AlfredTaskHolder(ctx context.Context) string {
	holder, _ := ctx.Value(alfredTaskHolderKey{}).(string)
	return holder
}

func validMiniRequestID(id string) bool {
	if len(id) != 24 {
		return false
	}
	_, err := hex.DecodeString(id)
	return err == nil
}

func (b *Bridge) hubAlfred(ctx context.Context, sender Sender, req AlfredRequest) (AlfredHome, error) {
	if req.Task != nil {
		task := req.Task
		if !validMiniRequestID(task.Request) || task.Session == "" ||
			req.Session != "" || req.Agent != "" || req.Model != "" || req.Project != nil || req.Status != nil {
			return AlfredHome{}, errHubBad("invalid Alfred task")
		}
		switch task.Action {
		case AlfredTaskStatusAction, AlfredTaskCancelAction:
			if task.Text != "" {
				return AlfredHome{}, errHubBad("invalid Alfred task")
			}
		case AlfredTaskEditAction:
			if strings.TrimSpace(task.Text) == "" || len(task.Text) > forwardTextMax {
				return AlfredHome{}, errHubBad("invalid Alfred task text")
			}
		default:
			return AlfredHome{}, errHubBad("unknown Alfred task operation")
		}
		// A receipt and its worker state are committed during this same lock
		// on initial submission. The session queue separately locks delivery.
		b.miniSubmitMu.Lock()
		defer b.miniSubmitMu.Unlock()
		ctx = context.WithValue(ctx, alfredTaskHolderKey{}, sender.Key)
	}
	return b.AlfredHome(ctx, "", req)
}

// AlfredTaskTurn finds a durable worker receipt by exact holder and session.
func (b *Bridge) AlfredTaskTurn(holder, session, request string) (AlfredTurn, bool) {
	if !b.acceptsMini(Sender{Key: holder}) {
		return AlfredTurn{}, false
	}
	turn, found := b.alfredTaskReceipt(request)
	return turn, found && turn.Request == request && turn.Holder == holder && turn.Session == session
}

func (b *Bridge) alfredTaskReceipt(request string) (AlfredTurn, bool) {
	b.Store.mu.Lock()
	defer b.Store.mu.Unlock()
	turn, found := b.Store.st.AlfredTurns[request]
	return turn, found
}

// EditedAlfredPrompt replaces the request and preserves its original context
// and the attachment paths written by this worker.
func EditedAlfredPrompt(text, queued string, turn AlfredTurn) (string, error) {
	if !turn.Editable || turn.EditSuffixBytes < 0 || turn.EditSuffixBytes > len(queued) {
		return "", errHubBad("the original Alfred prompt cannot be edited safely")
	}
	var suffix string
	if size := turn.EditSuffixBytes; size != 0 {
		suffix = queued[len(queued)-size:]
		if AlfredPromptDigest(suffix) != turn.EditSuffixDigest {
			return "", errHubBad("the original Alfred prompt cannot be edited safely")
		}
		suffix = "\n\n" + suffix
	}
	text = strings.TrimSpace(text)
	if text == "" || len(text)+len(suffix) > forwardTextMax {
		return "", errHubBad("the Alfred edit is too long for the original attachments and context")
	}
	return text + suffix, nil
}
