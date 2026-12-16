package store

import (
	"cmp"
	"context"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/modelclass"
)

// SessionRequest is the daemon's view of a user request, independent of any
// task list an agent keeps for its own work.
type SessionRequest struct {
	RequestEvent int64  `json:"request_event"`
	FinalEvent   int64  `json:"final_event,omitempty"`
	Text         string `json:"text"`
	Result       string `json:"result,omitempty"`
	State        string `json:"state"`
	At           int64  `json:"at"`
}

func SessionRequests(ctx context.Context, q Querier, session string) ([]SessionRequest, error) {
	rows, err := EventsBeforeFiltered(ctx, q, session, 0, 256, EventFilter{MainOnly: true, Kinds: []string{
		string(event.KindTurnUser), string(event.KindTurnEnd), string(event.KindPermissionPrompt), string(event.KindContextClear),
	}})
	if err != nil {
		return nil, err
	}
	slices.SortFunc(rows, func(a, b event.Event) int { return cmp.Or(a.Ts.Compare(b.Ts), cmp.Compare(a.ID, b.ID)) })
	return requestTimeline(rows), nil
}

func requestTimeline(rows []event.Event) []SessionRequest {
	type identity struct {
		Prompt, Text                 string
		PromptID, TurnID, TelegramID string
	}
	read := func(row event.Event) identity {
		var data struct {
			Prompt     string `json:"prompt"`
			Text       string `json:"text"`
			PromptID   string `json:"prompt_id"`
			TurnID     string `json:"turn_id"`
			TelegramID string `json:"telegram_request"`
		}
		_ = json.Unmarshal(row.Payload, &data)
		return identity(data)
	}
	tasks := make([]SessionRequest, 0)
	native := make(map[string][]int)
	var active []int
	var last event.Event
	var previous identity
	var previousText string
	wait := func() {
		for _, i := range active {
			if tasks[i].State != "done" {
				tasks[i].State = "waiting"
			}
		}
	}
	for _, row := range rows {
		if row.Source == event.SourceImport || modelclass.IsInternal(row.Model) || row.Subagent() {
			continue
		}
		data := read(row)
		switch row.Kind {
		case event.KindTurnUser:
			text := strings.TrimSpace(data.Prompt)
			if text == "" {
				text = strings.TrimSpace(data.Text)
			}
			if text == "[Request interrupted by user]" || text == "[Request interrupted by user for tool use]" {
				wait()
				active = nil
				continue
			}
			echo := last.ID != 0 && last.Source == event.SourceHook && row.Source == event.SourceTranscript &&
				row.Ts.Sub(last.Ts) <= 3*time.Second && text != "" && text == previousText
			if echo || data.PromptID != "" && data.PromptID == previous.PromptID ||
				data.TelegramID != "" && data.TelegramID == previous.TelegramID {
				continue
			}
			if data.TurnID == "" || data.TurnID != previous.TurnID {
				wait()
				active = nil
			}
			i := len(tasks)
			tasks = append(tasks, SessionRequest{RequestEvent: row.ID, Text: ClipRunes(text, 300),
				State: "in_progress", At: row.Ts.UnixMilli()})
			active = append(active, i)
			if data.TurnID != "" {
				native[data.TurnID] = append(native[data.TurnID], i)
			}
			last, previous, previousText = row, data, text
		case event.KindPermissionPrompt:
			wait()
		case event.KindContextClear:
			wait()
			active = nil
			clear(native)
		case event.KindTurnEnd:
			target := active
			if data.TurnID != "" {
				if linked, found := native[data.TurnID]; found {
					target = linked
				} else if previous.TurnID != "" {
					continue
				}
				delete(native, data.TurnID)
			}
			answer, complete := row.RequestCompletion()
			for _, i := range target {
				if tasks[i].State == "done" {
					continue
				}
				if complete {
					tasks[i].State, tasks[i].FinalEvent, tasks[i].Result = "done", row.ID, ClipRunes(answer, 600)
				} else {
					tasks[i].State = "waiting"
				}
			}
			if data.TurnID == "" || data.TurnID == previous.TurnID {
				active = nil
			}
		}
	}
	slices.Reverse(tasks)
	return tasks[:min(30, len(tasks))]
}
