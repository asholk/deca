package store

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/dspv/caprock/internal/event"
)

func TestSessionRequestsUseTerminalAnswers(t *testing.T) {
	row := func(id int64, source event.Source, kind event.Kind, body string) event.Event {
		return event.Event{ID: id, Source: source, Kind: kind, Payload: json.RawMessage(body), Ts: time.Unix(id, 0)}
	}
	requests := requestTimeline([]event.Event{
		row(1, event.SourceHook, event.KindTurnUser, `{"prompt":"First request"}`),
		row(2, event.SourceTranscript, event.KindTurnUser, `{"text":"First request"}`),
		row(3, event.SourceTranscript, event.KindTurnAssistant, `{"text":"Interim update"}`),
		row(4, event.SourceHook, event.KindPermissionPrompt, `{}`),
		row(5, event.SourceTranscript, event.KindTurnEnd, `{"sidechain":true,"last_assistant_message":"Child finished"}`),
		row(6, event.SourceTranscript, event.KindTurnEnd, `{"last_assistant_message":"Actual answer"}`),
		row(7, event.SourceCodex, event.KindTurnUser, `{"text":"Second request","turn_id":"a"}`),
		row(8, event.SourceCodex, event.KindTurnEnd, `{"interrupted":true,"last_assistant_message":"Aborted output","turn_id":"a"}`),
		row(9, event.SourceCodex, event.KindTurnUser, `{"text":"Third request","turn_id":"b"}`),
	})
	if len(requests) != 3 || requests[0].RequestEvent != 9 || requests[0].State != "in_progress" ||
		requests[1].RequestEvent != 7 || requests[1].State != "waiting" || requests[1].FinalEvent != 0 ||
		requests[2].RequestEvent != 1 || requests[2].State != "done" || requests[2].FinalEvent != 6 ||
		requests[2].Result != "Actual answer" {
		t.Fatalf("unexpected request timeline: %+v", requests)
	}
}
