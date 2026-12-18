package daemon

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dspv/caprock/internal/agents"
	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/store"
)

// A forward from Telegram (ADR-081) goes through the queue like any
// message: typed now at the prompt, held mid-turn. The held row says it
// came from Telegram, the queue says when it went in, and the prompt event
// it becomes carries `via` for the chat's mark — that prompt only.
func TestQueueCarriesATelegramForward(t *testing.T) {
	q, f, d := newTestQueue(t)
	ctx := context.Background()
	var mu sync.Mutex
	var typed []store.QueuedMessage
	q.onTyped = func(m store.QueuedMessage) {
		mu.Lock()
		typed = append(typed, m)
		mu.Unlock()
	}
	set(f, f.owned, "s9", agents.AgentClaude)
	hook(t, q, d, "s9", event.KindAgentSpawn, map[string]any{"source": "startup"}, false)

	res, err := q.SendVia(ctx, "s9", "> Forwarded from Alice\n> hi", viaTelegram)
	if err != nil || !res.Sent {
		t.Fatalf("at the prompt: %+v %v", res, err)
	}
	prompt := &event.Event{SessionID: "s9", Kind: event.KindTurnUser, Payload: json.RawMessage(`{"prompt":"> Forwarded from Alice\n> hi","n":12345678901234567}`)}
	q.annotate(prompt)
	var p map[string]json.RawMessage
	if err := json.Unmarshal(prompt.Payload, &p); err != nil || string(p["via"]) != `"telegram"` || string(p["n"]) != "12345678901234567" {
		t.Fatalf("payload = %s", prompt.Payload)
	}
	// The next prompt is the owner's own.
	next := &event.Event{SessionID: "s9", Kind: event.KindTurnUser, Payload: json.RawMessage(`{"prompt":"mine"}`)}
	q.annotate(next)
	if string(next.Payload) != `{"prompt":"mine"}` {
		t.Fatalf("a later prompt was marked: %s", next.Payload)
	}
	hook(t, q, d, "s9", event.KindTurnUser, nil, false)

	res, err = q.SendVia(ctx, "s9", "second forward", viaTelegram)
	if err != nil || res.Sent || res.Queued == nil || res.Queued.Via != viaTelegram {
		t.Fatalf("mid-turn: %+v %v", res, err)
	}
	if l := queued(t, d, "s9"); len(l) != 1 || l[0].Via != viaTelegram {
		t.Fatalf("stored row = %+v", l)
	}
	hook(t, q, d, "s9", event.KindAgentStop, nil, false)
	waitQueue(t, "the held forward typed in", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(typed) == 1
	})
	mu.Lock()
	got := typed[0]
	mu.Unlock()
	if got.ID != res.Queued.ID || got.Via != viaTelegram {
		t.Fatalf("onTyped got %+v", got)
	}
	marked := &event.Event{SessionID: "s9", Kind: event.KindTurnUser, Payload: json.RawMessage(`{"prompt":"second forward"}`)}
	q.annotate(marked)
	if !json.Valid(marked.Payload) || string(marked.Payload) == `{"prompt":"second forward"}` {
		t.Fatalf("the held forward's prompt was not marked: %s", marked.Payload)
	}

	// A mark is not left for a prompt that comes long after.
	q.markVia("s2", viaTelegram)
	q.now = func() time.Time { return time.Now().Add(time.Minute) }
	late := &event.Event{SessionID: "s2", Kind: event.KindTurnUser, Payload: json.RawMessage(`{"prompt":"x"}`)}
	q.annotate(late)
	if string(late.Payload) != `{"prompt":"x"}` {
		t.Fatalf("a stale mark was used: %s", late.Payload)
	}
}

func TestQueueRecognizesClaudeWrappedTelegramPaste(t *testing.T) {
	q, _, _ := newTestQueue(t)
	const id = "s1"
	const sent = "[Telegram · Camera · Manager]\n\nSend the video."
	const wrapped = "\n\n<pasted_content id=\"dfff\">\n" + sent + "\n</pasted_content id=\"dfff\">\n"
	const request = "abc123"
	q.via[id] = viaMark{via: miniViaPrefix + request, text: sent, at: q.now()}
	for _, text := range []string{
		"Different local input.",
		strings.Replace(wrapped, "Send the video.", "Send the source.", 1),
		wrapped + "\nAdditional input.",
		strings.Replace(wrapped, "</pasted_content id=\"dfff\">", "</pasted_content id=\"aaaa\">", 1),
		wrapped,
		wrapped,
	} {
		body, err := json.Marshal(map[string]string{"text": text})
		if err != nil {
			t.Fatal(err)
		}
		ev := &event.Event{SessionID: id, Source: event.SourceTranscript, Kind: event.KindTurnUser, Ts: q.now(), Payload: body}
		_, marked := q.via[id]
		q.annotate(ev)
		got := payloadString(ev.Payload, "telegram_request")
		if text == wrapped && marked {
			if got != request {
				t.Fatalf("pasted request was not recorded: %s", ev.Payload)
			}
		} else if got != "" {
			t.Fatalf("unrelated input inherited the Telegram route: %s", ev.Payload)
		}
	}
}

type claudeSteeringSessions struct {
	*fakeSessions
	empty bool
}

func (s claudeSteeringSessions) ClaudeComposerEmpty(string) bool { return s.empty }

func TestQueueSteersOwnerTelegramTextInBusyClaude(t *testing.T) {
	for _, c := range []struct {
		name, text                   string
		empty, permission, immediate bool
	}{
		{"composer", "new instruction", true, false, true},
		{"someone is typing", "new instruction", false, false, false},
		{"permission", "new instruction", true, true, false},
		{"command", "/status", true, false, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			q, f, d := newTestQueue(t)
			q.sess = claudeSteeringSessions{fakeSessions: f, empty: c.empty}
			set(f, f.owned, "s1", agents.AgentClaude)
			set(f, f.prompt, "s1", c.permission)
			set(f, f.paste, "s1", true)
			set(f, f.holds, "s1", true)
			hook(t, q, d, "s1", event.KindTurnUser, nil, false)
			res, err := q.sendVia(context.Background(), "s1", c.text, viaTelegram, true)
			if err != nil || res.Sent != c.immediate {
				t.Fatalf("send result = %+v, %v", res, err)
			}
			writes := f.writesOf("s1")
			if !c.immediate {
				if res.Queued == nil || len(writes) != 0 {
					t.Fatalf("expected queue and no input: %+v, %+v", res, writes)
				}
				return
			}
			if res.Queued != nil || len(writes) != len(submitWrites())+1 || writes[0].data != messageBytes(c.text, true) || !matchesSubmitWrites(writes[1:]) {
				t.Fatalf("expected an immediate Claude submission: %+v, %+v", res, writes)
			}
		})
	}
}
