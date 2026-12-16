package codex

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// OnTurnDone hears each request Codex completed once, in the incremental read
// and in the full one alike: not while a request runs, not again for a file
// that did not move, and not for a request that was aborted.
func TestOnTurnDoneHearsEachCompletedRequestOnce(t *testing.T) {
	t.Parallel()
	for _, replay := range []bool{false, true} {
		h := newHarness(t)
		h.in.replay = replay
		var told []string
		h.in.OnTurnDone = func(id string, at time.Time) {
			if at.IsZero() {
				t.Errorf("told a turn end with no time")
			}
			told = append(told, id)
		}
		p := filepath.Join(h.dir, "2026", "10", "18", "rollout-2026-10-18T10-00-00-01f3f3f3-0000-7000-8000-000000000001.jsonl")
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		appendFile(t, p, []byte(growthMeta+"\n"))
		for i := 0; i < 7; i++ { // the first request, all but its task_complete
			appendFile(t, p, growthRecord(i))
		}
		h.poll()
		if len(told) != 0 {
			t.Fatalf("replay=%v: told %v while the request ran", replay, told)
		}
		appendFile(t, p, growthRecord(7)) // task_complete
		h.poll()
		if len(told) != 1 || told[0] != "01f3f3f3-0000-7000-8000-000000000001" {
			t.Fatalf("replay=%v: told %v after task_complete, want the session once", replay, told)
		}
		if got := count(t, h.out, `SELECT COUNT(*) FROM events WHERE kind='turn.end' AND source='codex'`); got != 1 {
			t.Fatalf("replay=%v: stored %d turn ends, want one completed turn", replay, got)
		}
		h.poll()
		appendFile(t, p, growthRecord(8)) // the next request starts
		h.poll()
		if len(told) != 1 {
			t.Fatalf("replay=%v: told %v again without a new task_complete", replay, told)
		}
		aborted, _ := json.Marshal(map[string]any{"timestamp": "2026-10-18T10:00:01Z", "type": "event_msg",
			"payload": map[string]any{"type": "turn_aborted", "turn_id": "turn-1"}})
		appendFile(t, p, append(aborted, '\n'))
		h.poll()
		if len(told) != 1 {
			t.Fatalf("replay=%v: an aborted request was told as done: %v", replay, told)
		}
		for i := 16; i < 24; i++ { // a whole request that completes
			record := growthRecord(i)
			record = bytes.ReplaceAll(record, []byte(`"task_started"`), []byte(`"turn_started"`))
			record = bytes.ReplaceAll(record, []byte(`"task_complete"`), []byte(`"turn_complete"`))
			appendFile(t, p, record)
		}
		h.poll()
		if len(told) != 2 {
			t.Fatalf("replay=%v: told %v, want a second turn end", replay, told)
		}
		h.poll()
		if got := count(t, h.out, `SELECT COUNT(*) FROM events WHERE kind='turn.end' AND source='codex'`); got != 3 {
			t.Fatalf("replay=%v: stored %d turn ends, want two completions and an interruption", replay, got)
		}
	}
}

func TestTurnEndStoresCanonicalFinalAnswer(t *testing.T) {
	t.Parallel()
	h := newHarness(t)
	p := filepath.Join(h.dir, "2026", "10", "18", "rollout-final-answer.jsonl")
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	appendFile(t, p, []byte(growthMeta+"\n"))
	at := time.Date(2026, 10, 18, 10, 0, 0, 0, time.UTC)
	appendRecord := func(kind, payload string) {
		at = at.Add(time.Second)
		line := fmt.Sprintf(`{"timestamp":%q,"type":%q,"payload":%s}`+"\n", at.Format(time.RFC3339), kind, payload)
		appendFile(t, p, []byte(line))
	}
	const (
		commentary = `{"type":"message","role":"assistant","phase":"commentary","content":[{"type":"output_text","text":"Still working"}]}`
		legacy     = `{"type":"message","role":"assistant","content":[{"type":"output_text","text":"No phase recorded"}]}`
		final      = `{"type":"message","role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"First line\n"},{"type":"image","text":"Ignore this block"},{"type":"text","text":"  Second line"}]}`
		user       = `{"type":"message","role":"user","phase":"final_answer","content":[{"type":"output_text","text":"Ignore the user message"}]}`
	)
	tests := []struct {
		name            string
		response        []string
		marker          string
		want            string
		interrupted     bool
		failure         bool
		priorUnfinished bool
		recordUsage     bool
	}{
		{name: "marker only", marker: `,"last_agent_message":"  Marker only\n\n"`, want: "  Marker only\n\n"},
		{name: "marker takes precedence", response: []string{commentary, final}, marker: `,"last_agent_message":"Exact **answer**"`, want: "Exact **answer**"},
		{name: "missing marker", response: []string{final, commentary, user, legacy}, want: "First line\n\n  Second line", recordUsage: true},
		{name: "null marker", response: []string{final}, marker: `,"last_agent_message":null`, want: "First line\n\n  Second line"},
		{name: "empty marker and commentary", response: []string{commentary}, marker: `,"last_agent_message":""`},
		{name: "abort", response: []string{commentary, final}, marker: `,"last_agent_message":"Discard this"`, interrupted: true},
		{name: "following legacy turn", response: []string{legacy}},
		{name: "final item followed by failure", response: []string{final}, failure: true},
		{name: "new start before prior completion", priorUnfinished: true},
	}
	for i, tt := range tests {
		if tt.priorUnfinished {
			appendRecord("event_msg", `{"type":"task_started","turn_id":"unfinished"}`)
			appendRecord("response_item", final)
		}
		turnID := fmt.Sprintf("turn-%d", i)
		appendRecord("event_msg", fmt.Sprintf(`{"type":"task_started","turn_id":%q}`, turnID))
		for _, item := range tt.response {
			appendRecord("response_item", item)
		}
		if tt.failure {
			appendRecord("event_msg", `{"type":"error","message":"Failed"}`)
		}
		if tt.recordUsage {
			appendRecord("event_msg", `{"type":"token_count","info":{"total_token_usage":{"input_tokens":100,"output_tokens":10,"total_tokens":110}}}`)
		}
		h.poll()
		if got := count(t, h.out, `SELECT COUNT(*) FROM events WHERE kind='turn.end' AND source='codex'`); got != i {
			t.Fatalf("%s: %d boundaries before completion, want %d", tt.name, got, i)
		}
		end := "task_complete"
		if tt.interrupted {
			end = "turn_aborted"
		}
		appendRecord("event_msg", fmt.Sprintf(`{"type":%q,"turn_id":%q%s}`, end, turnID, tt.marker))
		h.poll()
		var payload []byte
		if err := h.out.QueryRow(`SELECT payload FROM events WHERE kind='turn.end' AND source='codex' ORDER BY ts DESC LIMIT 1`).Scan(&payload); err != nil {
			t.Fatalf("%s: %v", tt.name, err)
		}
		var got struct {
			LastAssistantMessage string `json:"last_assistant_message"`
			FinalAnswerKnown     bool   `json:"final_answer_known"`
			Interrupted          bool   `json:"interrupted"`
		}
		if err := json.Unmarshal(payload, &got); err != nil {
			t.Fatalf("%s: %v", tt.name, err)
		}
		if got.LastAssistantMessage != tt.want || got.FinalAnswerKnown != (tt.want == "") || got.Interrupted != tt.interrupted {
			t.Errorf("%s: payload %s, want answer %q, empty %v, interrupted %v", tt.name, payload, tt.want, tt.want == "", tt.interrupted)
		}
	}
	var prose string
	if err := h.out.QueryRow(`SELECT json_extract(payload, '$.text') FROM events WHERE kind='turn.assistant' AND source='codex'`).Scan(&prose); err != nil {
		t.Fatal(err)
	}
	if want := "First line\nSecond line\nStill working\nNo phase recorded"; prose != want {
		t.Errorf("session prose %q, want %q", prose, want)
	}
}
