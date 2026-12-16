package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/dspv/caprock/internal/codex"
	"github.com/dspv/caprock/internal/config"
	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/rollup"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/telegram"
)

type alfredDeliveryHost struct{ telegram.Host }

func (alfredDeliveryHost) Bot() (string, string) { return "", "" }
func (alfredDeliveryHost) ChatOn() bool          { return true }
func (alfredDeliveryHost) Session(context.Context, string) (telegram.Live, bool) {
	return telegram.Live{Owned: true, Alive: true}, true
}

func TestAlfredFirstReplyOnlyUsesOutwardTextFromThePrivatePrompt(t *testing.T) {
	for _, source := range []event.Source{event.SourceCodex, event.SourceTranscript} {
		t.Run(string(source), func(t *testing.T) {
			const sid, holder, request = "alfred", "holder", "000000000000000000000006"
			ctx := t.Context()
			d, _ := reportDaemon(t, "", config.Config{TelegramVia: holder})
			d.via = newViaState()
			d.tg = telegram.New(alfredDeliveryHost{}, t.TempDir(), d.log)
			d.tg.Via = func() string { return holder }
			prompt := event.Event{SessionID: sid, Kind: event.KindTurnUser, Source: source, Ts: reportNow,
				Key: codex.LegacyKey(4, "user"), Payload: json.RawMessage(`{"prompt":"Private work","telegram_request":"` + request + `"}`)}
			info := rollup.SessionInfo{}
			if source == event.SourceCodex {
				info.Agent = codex.Agent
			}
			if _, err := d.rec.Record(ctx, &prompt, info); err != nil {
				t.Fatal(err)
			}
			if err := d.tg.Store.Update(func(s *telegram.State) {
				s.AlfredTurns = map[string]telegram.AlfredTurn{request: {
					Holder: holder, Request: request, Session: sid, Requested: reportNow.Add(-time.Second).UnixMilli(),
					Prompt: prompt.ID, Started: reportNow.UnixMilli(), Durable: true, FirstReply: true,
				}}
			}); err != nil {
				t.Fatal(err)
			}
			const reply = "I have opened the queue."
			if source == event.SourceCodex {
				d.opt.CodexDir = t.TempDir()
				var rollout strings.Builder
				for i, line := range []string{
					`"type":"session_meta","payload":{"id":"alfred"}`,
					`"type":"event_msg","payload":{"type":"task_started","turn_id":"owner-turn"}`,
					`"type":"response_item","payload":{"type":"message","role":"assistant","phase":"commentary","content":[{"type":"output_text","text":"Older reply"}]}`,
					`"type":"event_msg","payload":{"type":"user_message","message":"Private work"}`,
					`"type":"response_item","payload":{"type":"reasoning","content":[{"type":"output_text","text":"Hidden prose"}]}`,
					`"type":"response_item","payload":{"type":"message","role":"assistant","phase":"commentary","content":[{"type":"output_text","text":"` + reply + `"}]}`,
					`"type":"response_item","payload":{"type":"message","role":"assistant","phase":"commentary","content":[{"type":"output_text","text":"Second reply"}]}`,
				} {
					fmt.Fprintf(&rollout, `{"timestamp":%q,%s}`+"\n", reportNow.Add(time.Duration(i-3)*time.Second).Format(time.RFC3339Nano), line)
				}
				if err := os.WriteFile(filepath.Join(d.opt.CodexDir, "rollout-alfred.jsonl"), []byte(rollout.String()), 0o600); err != nil {
					t.Fatal(err)
				}
			} else {
				for i, payload := range []string{`{"text":"Other agent","sidechain":true}`, `{"reasoning":"Hidden prose"}`, `{"text":"` + reply + `"}`, `{"text":"Second reply"}`} {
					ev := event.Event{SessionID: sid, Kind: event.KindTurnAssistant, Source: source,
						Ts: reportNow.Add(time.Duration(i+1) * time.Second), Payload: json.RawMessage(payload)}
					if _, err := d.rec.Record(ctx, &ev, info); err != nil {
						t.Fatal(err)
					}
				}
			}
			d.reconcileAlfredReplies(ctx)
			row, ok, err := store.NextTelegramOutbox(ctx, d.store.DB())
			var msg telegram.HubMessage
			if !ok || err != nil || json.Unmarshal(row.Body, &msg) != nil || !msg.AlfredFirstReply || msg.Text != reply ||
				msg.MiniRequest != request || msg.MiniHolder != holder || msg.ID != telegram.AlfredAcceptancePrefix+request {
				t.Fatalf("incorrect acceptance reply: %+v, %v", msg, err)
			}
			if err := store.DeleteTelegramOutbox(ctx, d.store.DB(), row.ID); err != nil {
				t.Fatal(err)
			}
			d.reconcileAlfredReplies(ctx)
			if n, err := store.CountTelegramOutbox(ctx, d.store.DB()); err != nil || n != 0 {
				t.Fatalf("reconciliation recreated the first reply: %d, %v", n, err)
			}
		})
	}
}

func TestAlfredReplaysQueuedStartAfterWorkerRestart(t *testing.T) {
	const session, holder, request = "alfred", "holder", "000000000000000000000001"
	ctx := t.Context()
	d, _ := reportDaemon(t, "", config.Config{TelegramVia: holder})
	d.via = newViaState()
	dir := t.TempDir()
	newBridge := func() *telegram.Bridge {
		b := telegram.New(alfredDeliveryHost{}, dir, d.log)
		b.Via = func() string { return holder }
		b.Route = d.viaRoute
		b.Now = func() time.Time { return reportNow }
		b.ForwardMini = func(context.Context, string, string, string) (int64, error) { return 7, nil }
		return b
	}
	d.tg = newBridge()
	req := telegram.MiniRequest{ID: request, Session: session, Text: "Private request", Topic: true, AlfredPrivate: true}
	if _, err := d.tg.HubMiniPrompt(ctx, telegram.Sender{Key: holder}, req); err != nil {
		t.Fatal(err)
	}
	d.tg = newBridge()
	d.reconcileAlfredReplies(ctx)
	db := d.store.DB()
	if n, err := store.CountTelegramOutbox(ctx, db); err != nil || n != 0 {
		t.Fatalf("unbound task published a start notice: %d, %v", n, err)
	}
	if err := d.tg.RecordAlfredTyping(session, request, req.Text, reportNow); err != nil {
		t.Fatal(err)
	}
	prompt := event.Event{SessionID: session, Kind: event.KindTurnUser, Source: event.SourceCodex, Ts: reportNow.Add(time.Second),
		Payload: json.RawMessage(`{"prompt":"Private request","turn_id":"private"}`)}
	if _, err := d.rec.Record(ctx, &prompt, rollup.SessionInfo{}); err != nil {
		t.Fatal(err)
	}
	d.reconcileAlfredReplies(ctx)
	row, ok, err := store.NextTelegramOutbox(ctx, db)
	var message telegram.HubMessage
	if err != nil || !ok || row.ID != "delivered-"+request ||
		json.Unmarshal(row.Body, &message) != nil || !message.NexusDelivered ||
		message.MiniRequest != request || message.MiniHolder != holder {
		t.Fatalf("wrong start notice: %+v, %+v, %v", row, message, err)
	}
	if err := store.DeleteTelegramOutbox(ctx, db, row.ID); err != nil {
		t.Fatal(err)
	}
	d.tg = newBridge()
	d.reconcileAlfredReplies(ctx)
	if n, err := store.CountTelegramOutbox(ctx, db); err != nil || n != 0 {
		t.Fatalf("relay acknowledgement did not settle the start notice: %d, %v", n, err)
	}
	// A live start notice can also have been waiting.
	if err := store.PutAlfredFinalPart(ctx, db, row.ID, reportNow.Add(-time.Millisecond).UnixMilli(), row.Body); err != nil {
		t.Fatal(err)
	}
	end := event.Event{SessionID: session, Kind: event.KindTurnEnd, Source: event.SourceCodex, Ts: prompt.Ts.Add(time.Second),
		Payload: json.RawMessage(`{"turn_id":"private","last_assistant_message":"Finished."}`)}
	if _, err := d.rec.Record(ctx, &end, rollup.SessionInfo{}); err != nil {
		t.Fatal(err)
	}
	d.reconcileAlfredReplies(ctx)
	// The production relay may encounter the pending start before the final.
	var backoff time.Duration
	if !d.viaSendOne(ctx, &backoff) {
		t.Fatal("relay did not advance past the superseded notice")
	}
	row, ok, err = store.NextTelegramOutbox(ctx, db)
	if err != nil || !ok || row.ID != telegram.AlfredFinalPrefix+request+"-00000000" {
		t.Fatalf("superseded notice obstructed the final: %+v, %v", row, err)
	}
}

func TestAlfredReconcilesUnseenCanonicalReplyAfterRestart(t *testing.T) {
	const session, holder, request = "alfred", "holder", "000000000000000000000001"
	ctx := t.Context()
	d, _ := reportDaemon(t, "", config.Config{TelegramVia: holder})
	d.via = newViaState()
	dir := t.TempDir()
	accepted := reportNow.AddDate(0, -2, 0)
	now := accepted
	bridge := func() *telegram.Bridge {
		b := telegram.New(alfredDeliveryHost{}, dir, d.log)
		b.Via = func() string { return holder }
		b.Route = d.viaRoute
		b.Now = func() time.Time { return now }
		b.ForwardMini = func(context.Context, string, string, string) (int64, error) { return 9, nil }
		return b
	}
	d.tg = bridge()
	req := telegram.MiniRequest{ID: request, Session: session, Text: "Check the queue.", AlfredPrivate: true}
	if _, err := d.tg.HubMiniPrompt(ctx, telegram.Sender{Key: holder}, req); err != nil {
		t.Fatal(err)
	}
	at := accepted
	record := func(kind event.Kind, data string) event.Event {
		t.Helper()
		at = at.Add(time.Second)
		ev := event.Event{SessionID: session, Kind: kind, Source: event.SourceCodex, Ts: at, Payload: json.RawMessage(data)}
		if _, err := d.rec.Record(ctx, &ev, rollup.SessionInfo{}); err != nil {
			t.Fatal(err)
		}
		return ev
	}
	// Coincidentally identical words on an earlier turn cannot bind a queued
	// request. No live event subscriber was present at any point in this test.
	record(event.KindTurnUser, `{"prompt":"Check the queue.","turn_id":"desktop"}`)
	record(event.KindTurnEnd, `{"turn_id":"desktop","last_assistant_message":"Unrelated reply"}`)
	now = reportNow
	d.tg = bridge()
	d.reconcileAlfredReplies(ctx)
	if n, err := store.CountTelegramOutbox(ctx, d.store.DB()); err != nil || n != 0 {
		t.Fatalf("an unrelated answer entered the relay: %d, %v", n, err)
	}
	at = now.Add(-time.Hour)
	if err := d.tg.RecordAlfredTyping(session, request, req.Text, at); err != nil {
		t.Fatal(err)
	}
	record(event.KindTurnUser, `{"prompt":"Check the queue.","turn_id":"requested"}`)
	record(event.KindTurnAssistant, `{"text":"Only progress"}`)
	record(event.KindTurnUser, `{"prompt":"Also check the logs.","turn_id":"requested"}`)
	answer := "The queue is empty. " + strings.Repeat("x", telegram.MaxText) + " The logs are clean."
	body, err := json.Marshal(map[string]string{"turn_id": "requested", "last_assistant_message": answer})
	if err != nil {
		t.Fatal(err)
	}
	privateEnd := record(event.KindTurnEnd, string(body))
	record(event.KindTurnUser, `{"prompt":"Later unrelated work","turn_id":"later"}`)
	otherEnd := record(event.KindTurnEnd, `{"turn_id":"later","last_assistant_message":"Another unrelated reply"}`)

	d.tg = bridge()
	if !d.alfredOwnsBoundary(ctx, privateEnd) || d.alfredOwnsBoundary(ctx, otherEnd) {
		t.Fatal("an open private request interfered with a later turn's route")
	}
	d.reconcileAlfredReplies(ctx)
	if !d.alfredOwnsBoundary(ctx, privateEnd) || d.alfredOwnsBoundary(ctx, otherEnd) {
		t.Fatal("the persisted private decision took over a later turn's route")
	}
	if work := d.tg.PendingAlfredTurns(); len(work) != 0 {
		t.Fatalf("completed request still pending: %+v", work)
	}
	// Even an ordinary trim far in the future keeps all original answer parts.
	if _, err := store.TrimTelegramOutbox(ctx, d.store.DB(), now.AddDate(0, 1, 0).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	d.tg = bridge()
	d.reconcileAlfredReplies(ctx)
	var got strings.Builder
	for part := range 3 {
		row, ok, err := store.NextTelegramOutbox(ctx, d.store.DB())
		if err != nil || !ok {
			t.Fatalf("part %d missing: %v", part, err)
		}
		var m telegram.HubMessage
		if err := json.Unmarshal(row.Body, &m); err != nil {
			t.Fatal(err)
		}
		wantID := telegram.AlfredFinalPrefix + request + "-0000000" + string(rune('0'+part))
		if m.ID != wantID || m.MiniHolder != holder || m.MiniRequest != request {
			t.Fatalf("unexpected part %d route: %+v", part, m)
		}
		got.WriteString(m.Text)
		if err := store.DeleteTelegramOutbox(ctx, d.store.DB(), row.ID); err != nil {
			t.Fatal(err)
		}
	}
	if got.String() != answer {
		t.Fatal("the relay did not preserve the whole canonical answer")
	}
	d.tg = bridge()
	d.reconcileAlfredReplies(ctx)
	if n, err := store.CountTelegramOutbox(ctx, d.store.DB()); err != nil || n != 0 {
		t.Fatalf("delivered parts were recreated after restart: %d, %v", n, err)
	}
}

func TestAlfredQueuesCardCompletionWithoutAnAnswer(t *testing.T) {
	const session, holder, request = "alfred", "holder", "000000000000000000000021"
	ctx := t.Context()
	d, _ := reportDaemon(t, "", config.Config{TelegramVia: holder})
	d.tg = telegram.New(alfredDeliveryHost{}, t.TempDir(), d.log)
	d.tg.Via = func() string { return holder }
	d.tg.Route = func(telegram.HubMessage, func(error)) {}
	d.tg.Now = func() time.Time { return reportNow }
	d.tg.ForwardMini = func(context.Context, string, string, string) (int64, error) { return 9, nil }
	req := telegram.MiniRequest{ID: request, Session: session, Text: "Check the queue.", AlfredPrivate: true}
	if _, err := d.tg.HubMiniPrompt(ctx, telegram.Sender{Key: holder}, req); err != nil {
		t.Fatal(err)
	}
	if err := d.tg.RecordAlfredTyping(session, request, req.Text, reportNow); err != nil {
		t.Fatal(err)
	}
	for i, ev := range []event.Event{
		{Kind: event.KindTurnUser, Payload: json.RawMessage(`{"prompt":"Check the queue.","turn_id":"task"}`)},
		{Kind: event.KindTurnEnd, Payload: json.RawMessage(`{"final_answer_known":true,"turn_id":"task"}`)},
	} {
		ev.SessionID, ev.Source, ev.Ts = session, event.SourceCodex, reportNow.Add(time.Duration(i+1)*time.Second)
		if _, err := d.rec.Record(ctx, &ev, rollup.SessionInfo{}); err != nil {
			t.Fatal(err)
		}
	}
	d.reconcileAlfredReplies(ctx)
	d.reconcileAlfredReplies(ctx)
	row, ok, err := store.NextTelegramOutbox(ctx, d.store.DB())
	if err != nil || !ok {
		t.Fatalf("completion was not saved: %v", err)
	}
	var m telegram.HubMessage
	if err := json.Unmarshal(row.Body, &m); err != nil {
		t.Fatal(err)
	}
	if !m.AlfredCompleted || m.ID != telegram.AlfredFinalPrefix+request+"-closed" || m.MiniRequest != request || m.MiniHolder != holder {
		t.Fatalf("wrong card completion: %+v", m)
	}
	if n, err := store.CountTelegramOutbox(ctx, d.store.DB()); err != nil || n != 1 {
		t.Fatalf("want one card completion, got %d: %v", n, err)
	}
}

func TestAlfredStopsAtCancelledOrReplacedTurn(t *testing.T) {
	for _, tc := range []struct {
		name string
		kind event.Kind
		data string
	}{
		{"cancelled", event.KindTurnEnd, `{"turn_id":"private","interrupted":true,"last_assistant_message":"Cancelled draft"}`},
		{"replaced", event.KindTurnUser, `{"prompt":"Owner's new turn","turn_id":"later"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d, _ := reportDaemon(t, "", config.Config{})
			const request, session = "000000000000000000000002", "alfred"
			at := reportNow.Add(-time.Hour)
			record := func(kind event.Kind, payload string) *event.Event {
				t.Helper()
				at = at.Add(time.Second)
				ev := &event.Event{SessionID: session, Kind: kind, Source: event.SourceCodex, Ts: at, Payload: json.RawMessage(payload)}
				if _, err := d.rec.Record(t.Context(), ev, rollup.SessionInfo{}); err != nil {
					t.Fatal(err)
				}
				return ev
			}
			start := record(event.KindTurnUser, `{"prompt":"Private work","turn_id":"private","telegram_request":"`+request+`"}`)
			record(tc.kind, tc.data)
			record(event.KindTurnEnd, `{"turn_id":"later","last_assistant_message":"Unrelated reply"}`)
			work := telegram.AlfredTurn{Request: request, Session: session, Prompt: start.ID, Started: start.Ts.UnixMilli()}
			prompt, text, boundary, err := findAlfredReply(t.Context(), d.store.DB(), work)
			if err != nil || boundary.ID == 0 || text != "" || prompt.ID != start.ID {
				t.Fatalf("wrong reconciliation: %d, %q, %d, %v", prompt.ID, text, boundary.ID, err)
			}
		})
	}
}

func TestLegacyAlfredReconciliationRetainsOnlyAlreadyQueuedHistoricalParts(t *testing.T) {
	const session, holder, request = "alfred", "holder", "000000000000000000000003"
	ctx := t.Context()
	d, _ := reportDaemon(t, "", config.Config{TelegramVia: holder})
	d.tg = telegram.New(alfredDeliveryHost{}, t.TempDir(), d.log)
	d.tg.Via = func() string { return holder }
	at := reportNow.Add(-time.Hour)
	prompt := event.Event{SessionID: session, Kind: event.KindTurnUser, Source: event.SourceCodex, Ts: at,
		Payload: json.RawMessage(`{"prompt":"Private work"}`)}
	if _, err := d.rec.Record(ctx, &prompt, rollup.SessionInfo{}); err != nil {
		t.Fatal(err)
	}
	answer := strings.Repeat("q", telegram.MaxText)
	payload, err := json.Marshal(map[string]string{"last_assistant_message": answer})
	if err != nil {
		t.Fatal(err)
	}
	boundary := event.Event{SessionID: session, Kind: event.KindTurnEnd, Source: event.SourceCodex, Ts: at.Add(time.Second), Payload: payload}
	if _, err := d.rec.Record(ctx, &boundary, rollup.SessionInfo{}); err != nil {
		t.Fatal(err)
	}
	if err := d.tg.Store.Update(func(s *telegram.State) {
		s.AlfredTurns = map[string]telegram.AlfredTurn{request: {
			Holder: holder, Request: request, Session: session, Requested: at.Add(-time.Second).UnixMilli(),
			Prompt: prompt.ID, Started: at.UnixMilli(),
		}}
	}); err != nil {
		t.Fatal(err)
	}
	legacyID := finalDeliveryKey(session, prompt.ID, 1)
	legacy, err := json.Marshal(telegram.HubMessage{ID: legacyID, MiniRequest: request, MiniHolder: holder, Text: "Already queued part"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutTelegramOutbox(ctx, d.store.DB(), legacyID, at.UnixMilli(), legacy); err != nil {
		t.Fatal(err)
	}
	d.reconcileAlfredReplies(ctx)
	if n, err := store.CountTelegramOutbox(ctx, d.store.DB()); err != nil || n != 1 {
		t.Fatalf("historical reply was reconstructed or lost: %d, %v", n, err)
	}
	row, ok, err := store.NextTelegramOutbox(ctx, d.store.DB())
	if err != nil || !ok || row.ID != telegram.AlfredFinalPrefix+request+"-00000001" || string(row.Body) != string(legacy) {
		t.Fatalf("historical part did not retain its original wire ID: %+v, %v", row, err)
	}
	if !d.tg.AlfredRelayReady(request) {
		t.Fatal("existing part was not released to the relay")
	}
}

func TestAlfredReopensOnlyAProvenLegacyCodexSteer(t *testing.T) {
	for _, tc := range []struct {
		name, transition string
		want             bool
		newerDelivered   bool
	}{
		{name: "same turn", want: true},
		{name: "new turn", transition: `{"type":"task_started","turn_id":"new"}`},
		{name: "same turn already delivered by a newer request", want: true, newerDelivered: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const sid, native, holder, request = "alfred", "native", "holder", "000000000000000000000004"
			ctx := t.Context()
			d, _ := reportDaemon(t, "", config.Config{TelegramVia: holder})
			d.via = newViaState()
			d.opt.CodexDir = t.TempDir()
			d.tg = telegram.New(alfredDeliveryHost{}, t.TempDir(), d.log)
			d.tg.Via = func() string { return holder }
			at := reportNow.Add(-time.Hour)
			var rollout strings.Builder
			line := int64(0)
			appendRecord := func(kind, data string) time.Time {
				line++
				at = at.Add(time.Second)
				fmt.Fprintf(&rollout, `{"timestamp":%q,"type":%q,"payload":%s}`+"\n", at.Format(time.RFC3339Nano), kind, data)
				return at
			}
			appendRecord("session_meta", `{"id":"native","originator":"codex-tui"}`)
			appendRecord("event_msg", `{"type":"task_started","turn_id":"original"}`)
			prompt := func(body string) event.Event {
				t.Helper()
				ts := appendRecord("event_msg", fmt.Sprintf(`{"type":"user_message","message":%q}`, body))
				ev := event.Event{SessionID: sid, Kind: event.KindTurnUser, Source: event.SourceCodex, Ts: ts,
					Key: codex.LegacyKey(line, "user"), Payload: json.RawMessage(fmt.Sprintf(`{"prompt":%q}`, body))}
				if _, err := d.rec.Record(ctx, &ev, rollup.SessionInfo{Agent: codex.Agent}); err != nil {
					t.Fatal(err)
				}
				return ev
			}
			original := prompt("The owner's private request")
			if tc.transition != "" {
				appendRecord("event_msg", tc.transition)
			}
			steer := prompt("A later recorded prompt")
			if err := os.WriteFile(filepath.Join(d.opt.CodexDir, "rollout-native.jsonl"), []byte(rollout.String()), 0o600); err != nil {
				t.Fatal(err)
			}
			if ok, err := store.SetNativeID(ctx, d.store.DB(), sid, native); err != nil || !ok {
				t.Fatalf("could not link native session: %v", err)
			}
			if err := d.tg.Store.Update(func(s *telegram.State) {
				s.AlfredTurns = map[string]telegram.AlfredTurn{request: {
					Holder: holder, Request: request, Session: sid, Requested: original.Ts.Add(-time.Second).UnixMilli(),
					Prompt: original.ID, Started: original.Ts.UnixMilli(), Closed: true, Boundary: steer.ID,
				}}
			}); err != nil {
				t.Fatal(err)
			}
			d.reconcileAlfredReplies(ctx)
			if work := d.tg.PendingAlfredTurns(); (len(work) == 1) != tc.want {
				t.Fatalf("unexpected pending routes %+v", work)
			}
			if n, err := store.CountTelegramOutbox(ctx, d.store.DB()); err != nil || n != 0 {
				t.Fatalf("a result was created before canonical completion: %d, %v", n, err)
			}
			if !tc.want {
				return
			}
			unknown := event.Event{SessionID: sid, Kind: event.KindTurnEnd, Source: event.SourceCodex,
				Ts: reportNow, Payload: json.RawMessage(`{"last_assistant_message":"Unproven final"}`)}
			if _, err := d.rec.Record(ctx, &unknown, rollup.SessionInfo{Agent: codex.Agent}); err != nil {
				t.Fatal(err)
			}
			d.reconcileAlfredReplies(ctx)
			if n, err := store.CountTelegramOutbox(ctx, d.store.DB()); err != nil || n != 0 {
				t.Fatalf("an unidentified final was queued: %d, %v", n, err)
			}
			end := event.Event{SessionID: sid, Kind: event.KindTurnEnd, Source: event.SourceCodex,
				Ts: reportNow.Add(time.Second), Payload: json.RawMessage(`{"turn_id":"original","last_assistant_message":"The verified final"}`)}
			if _, err := d.rec.Record(ctx, &end, rollup.SessionInfo{Agent: codex.Agent}); err != nil {
				t.Fatal(err)
			}
			want := 1
			if tc.newerDelivered {
				const newer = "000000000000000000000005"
				want = 0
				if err := d.tg.Store.Update(func(s *telegram.State) {
					s.AlfredTurns[newer] = telegram.AlfredTurn{
						Holder: holder, Request: newer, Session: sid, Requested: steer.Ts.UnixMilli(),
						Prompt: steer.ID, Started: steer.Ts.UnixMilli(), Durable: true, Closed: true, Boundary: end.ID,
					}
				}); err != nil {
					t.Fatal(err)
				}
			}
			d.reconcileAlfredReplies(ctx)
			if n, err := store.CountTelegramOutbox(ctx, d.store.DB()); err != nil || n != want {
				t.Fatalf("verified final queued %d times, want %d: %v", n, want, err)
			}
		})
	}
}
