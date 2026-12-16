package telegram

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// AlfredStatusRequest is nested so a worker that predates status sees an
// empty home request. In particular it never sees a request to restore.
type AlfredStatusRequest struct {
	Session string `json:"session,omitempty"`
}

type AlfredWorkState string

const (
	AlfredWorkUnknown    AlfredWorkState = ""
	AlfredWorkWorkspace  AlfredWorkState = "workspace_unavailable"
	AlfredWorkStopped    AlfredWorkState = "stopped"
	AlfredWorkActive     AlfredWorkState = "active"
	AlfredWorkIdle       AlfredWorkState = "idle"
	AlfredWorkQuestion   AlfredWorkState = "question"
	AlfredWorkPermission AlfredWorkState = "permission"
)

// AlfredWorkerStatus carries only aggregate facts about the dedicated
// Alfred session and the worker's Telegram relay. Nil counts are unknown.
type AlfredWorkerStatus struct {
	Work                 AlfredWorkState `json:"work,omitempty"`
	Queued               *int            `json:"queued,omitempty"`
	RelayQueued          *int            `json:"relay_queued,omitempty"`
	RelayLastConfirmedMs int64           `json:"relay_last_confirmed_ms,omitempty"`
}

func (b *Bridge) replyAlfredStatus(ctx context.Context, m *Message, target PrivateTarget) {
	st := b.Store.Get()
	owner := miniCacheOwner(target.token, target.chat, st.PairedAt)
	if owner == "" || st.ChatID != target.chat || !b.gate(m) {
		return
	}
	machine := ""
	if b.NexusMachine != nil {
		machine = b.NexusMachine(b.AlfredComputer)
	}
	var home AlfredHome
	var available bool
	if machine != "" && b.AlfredHome != nil {
		req := AlfredStatusRequest{}
		if link := st.AlfredSession; link != nil && link.Owner == owner && link.Machine == machine {
			req.Session = link.Session
		}
		var err error
		home, err = b.AlfredHome(ctx, machine, AlfredRequest{Status: &req})
		available = err == nil
	}
	current := b.Store.Get()
	if current.ChatID != target.chat || current.PairedAt != st.PairedAt || !b.sameMiniPair(target) {
		return
	}
	lines := []string{b.alfredStatusText("Telegram holder is responding.")}
	if !available {
		lines = append(lines, b.alfredStatusText("Alfred's worker is unavailable."))
	} else {
		lines = append(lines, b.alfredStatusText("Alfred's worker is available."))
	}
	if status := home.Status; available && status != nil {
		lines = append(lines, b.alfredWorkLine(status.Work))
		if status.Queued != nil {
			lines = append(lines, fmt.Sprintf(b.alfredStatusText("Alfred tasks queued: %d."), *status.Queued))
		}
		if status.RelayQueued != nil {
			lines = append(lines, fmt.Sprintf(b.alfredStatusText("Worker's Telegram delivery queue: %d."), *status.RelayQueued))
		}
		if status.RelayLastConfirmedMs > 0 {
			lines = append(lines, fmt.Sprintf(b.alfredStatusText("Worker's last confirmed Telegram delivery: %s."), alfredStatusTime(status.RelayLastConfirmedMs)))
		}
	} else {
		lines = append(lines, b.alfredWorkLine(AlfredWorkUnknown))
	}
	if b.alfredStatusAwaitingModel(owner, machine) {
		lines = append(lines, b.alfredStatusText("A task is waiting for you to approve the model."))
	}
	missed := 0
	for _, task := range current.AlfredMissed {
		if task.Owner == owner {
			missed++
		}
	}
	if missed > 0 {
		lines = append(lines, fmt.Sprintf(b.alfredStatusText("Missed tasks to review with /missed: %d."), missed))
	}
	lines = append(lines, fmt.Sprintf(b.alfredStatusText("Holder's Telegram delivery queue: %d."), b.Out.Pending()))
	if at := alfredLastConfirmedSend(current, owner, machine); at > 0 {
		lines = append(lines, fmt.Sprintf(b.alfredStatusText("Last confirmed Alfred message in this chat: %s."), alfredStatusTime(at)))
	}
	b.alfredReply(target, strings.Join(lines, "\n"), nil)
}

func (b *Bridge) alfredWorkLine(state AlfredWorkState) string {
	switch state {
	case AlfredWorkWorkspace:
		return b.alfredStatusText("Alfred's workspace is unavailable.")
	case AlfredWorkStopped:
		return b.alfredStatusText("Alfred's session is not running.")
	case AlfredWorkActive:
		return b.alfredStatusText("Alfred is working.")
	case AlfredWorkIdle:
		return b.alfredStatusText("Alfred's session is idle.")
	case AlfredWorkQuestion:
		return b.alfredStatusText("Alfred is waiting for your answer.")
	case AlfredWorkPermission:
		return b.alfredStatusText("Alfred is waiting for your approval.")
	default:
		return b.alfredStatusText("Alfred's work state is unknown.")
	}
}

func (b *Bridge) alfredStatusAwaitingModel(owner, machine string) bool {
	if !b.alfredInputMu.TryLock() {
		return false
	}
	defer b.alfredInputMu.Unlock()
	draft := b.alfredDraft
	return draft != nil && draft.owner == owner && draft.machine == machine &&
		len(draft.items) > 0 && b.now().Sub(draft.target.at) < confirmFor
}

// The holder records these private delivery receipts only after Telegram
// accepts a remote reply or the worker's queued-task start notice.
func alfredLastConfirmedSend(st State, owner, machine string) int64 {
	link := st.AlfredSession
	if machine == "" || link == nil || link.Owner != owner || link.Machine != machine {
		return 0
	}
	receipts := make(map[string]int64)
	for _, request := range st.AlfredRequests {
		if request.Owner == owner && request.Machine == machine {
			for remote, message := range request.Receipts {
				receipts[remote] = message
			}
		}
	}
	var last int64
	for _, ref := range st.Refs {
		if ref.MessageID <= 0 || ref.GroupChat != 0 || ref.Machine != machine || ref.Remote == "" || ref.At < st.PairedAt {
			continue
		}
		legacy := ref.Kind == miniPromptKind && ref.SessionID == link.Session && ref.SessionTitle == "Alfred"
		if receipts[ref.Remote] == ref.MessageID || legacy {
			last = max(last, ref.At)
		}
	}
	return last
}

func alfredStatusTime(ms int64) string {
	return time.UnixMilli(ms).UTC().Format("2006-01-02 15:04:05 MST")
}

func (b *Bridge) alfredStatusText(text string) string {
	if b.Language == "ru" {
		if translated, ok := alfredStatusRussian[text]; ok {
			return translated
		}
	}
	return text
}

var alfredStatusRussian = map[string]string{
	"Show Alfred's status":                            "\u041f\u043e\u043a\u0430\u0437\u0430\u0442\u044c \u0441\u0442\u0430\u0442\u0443\u0441 \u0410\u043b\u044c\u0444\u0440\u0435\u0434\u0430",
	"Telegram holder is responding.":                  "\u0428\u043b\u044e\u0437 Telegram \u043e\u0442\u0432\u0435\u0447\u0430\u0435\u0442.",
	"Alfred's worker is unavailable.":                 "\u0420\u0430\u0431\u043e\u0447\u0438\u0439 \u043a\u043e\u043c\u043f\u044c\u044e\u0442\u0435\u0440 \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u0435\u043d.",
	"Alfred's worker is available.":                   "\u0420\u0430\u0431\u043e\u0447\u0438\u0439 \u043a\u043e\u043c\u043f\u044c\u044e\u0442\u0435\u0440 \u0434\u043e\u0441\u0442\u0443\u043f\u0435\u043d.",
	"Alfred tasks queued: %d.":                        "\u0417\u0430\u0434\u0430\u0447 \u0410\u043b\u044c\u0444\u0440\u0435\u0434\u0430 \u0432 \u043e\u0447\u0435\u0440\u0435\u0434\u0438: %d.",
	"Worker's Telegram delivery queue: %d.":           "\u041e\u0442\u043f\u0440\u0430\u0432\u043b\u0435\u043d\u0438\u0439 Telegram \u0432 \u043e\u0447\u0435\u0440\u0435\u0434\u0438 \u043d\u0430 \u0440\u0430\u0431\u043e\u0447\u0435\u043c \u043a\u043e\u043c\u043f\u044c\u044e\u0442\u0435\u0440\u0435: %d.",
	"Worker's last confirmed Telegram delivery: %s.":  "\u041f\u043e\u0441\u043b\u0435\u0434\u043d\u044f\u044f \u043f\u043e\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0451\u043d\u043d\u0430\u044f \u0434\u043e\u0441\u0442\u0430\u0432\u043a\u0430 \u0441 \u0440\u0430\u0431\u043e\u0447\u0435\u0433\u043e \u043a\u043e\u043c\u043f\u044c\u044e\u0442\u0435\u0440\u0430: %s.",
	"A task is waiting for you to approve the model.": "\u0417\u0430\u0434\u0430\u0447\u0430 \u0436\u0434\u0451\u0442 \u0432\u0430\u0448\u0435\u0433\u043e \u043f\u043e\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043d\u0438\u044f \u043c\u043e\u0434\u0435\u043b\u0438.",
	"Holder's Telegram delivery queue: %d.":           "\u041e\u0442\u043f\u0440\u0430\u0432\u043b\u0435\u043d\u0438\u0439 \u0432 \u043e\u0447\u0435\u0440\u0435\u0434\u0438 \u0448\u043b\u044e\u0437\u0430 Telegram: %d.",
	"Last confirmed Alfred message in this chat: %s.": "\u041f\u043e\u0441\u043b\u0435\u0434\u043d\u0435\u0435 \u043f\u043e\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0451\u043d\u043d\u043e\u0435 \u0441\u043e\u043e\u0431\u0449\u0435\u043d\u0438\u0435 \u0410\u043b\u044c\u0444\u0440\u0435\u0434\u0430 \u0432 \u044d\u0442\u043e\u043c \u0447\u0430\u0442\u0435: %s.",
	"Missed tasks to review with /missed: %d.":        "\u041f\u0440\u043e\u043f\u0443\u0449\u0435\u043d\u043d\u044b\u0445 \u0437\u0430\u0434\u0430\u0447 \u0434\u043b\u044f \u043f\u0440\u043e\u0441\u043c\u043e\u0442\u0440\u0430 \u0447\u0435\u0440\u0435\u0437 /missed: %d.",
	"Alfred's workspace is unavailable.":              "\u0420\u0430\u0431\u043e\u0447\u0430\u044f \u043f\u0430\u043f\u043a\u0430 \u0410\u043b\u044c\u0444\u0440\u0435\u0434\u0430 \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u043d\u0430.",
	"Alfred's session is not running.":                "\u0421\u0435\u0441\u0441\u0438\u044f \u0410\u043b\u044c\u0444\u0440\u0435\u0434\u0430 \u043d\u0435 \u0437\u0430\u043f\u0443\u0449\u0435\u043d\u0430.",
	"Alfred is working.":                              "\u0410\u043b\u044c\u0444\u0440\u0435\u0434 \u0440\u0430\u0431\u043e\u0442\u0430\u0435\u0442.",
	"Alfred's session is idle.":                       "\u0421\u0435\u0441\u0441\u0438\u044f \u0410\u043b\u044c\u0444\u0440\u0435\u0434\u0430 \u0441\u0432\u043e\u0431\u043e\u0434\u043d\u0430.",
	"Alfred is waiting for your answer.":              "\u0410\u043b\u044c\u0444\u0440\u0435\u0434 \u0436\u0434\u0451\u0442 \u0432\u0430\u0448\u0435\u0433\u043e \u043e\u0442\u0432\u0435\u0442\u0430.",
	"Alfred is waiting for your approval.":            "\u0410\u043b\u044c\u0444\u0440\u0435\u0434 \u0436\u0434\u0451\u0442 \u0432\u0430\u0448\u0435\u0433\u043e \u0440\u0430\u0437\u0440\u0435\u0448\u0435\u043d\u0438\u044f.",
	"Alfred's work state is unknown.":                 "\u0421\u0442\u0430\u0442\u0443\u0441 \u0440\u0430\u0431\u043e\u0442\u044b \u0410\u043b\u044c\u0444\u0440\u0435\u0434\u0430 \u043f\u043e\u043a\u0430 \u043d\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u0435\u043d.",
}
