package daemon

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/dspv/caprock/internal/config"
	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/rollup"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/telegram"
)

func TestNexusFirstReplyMatchesTheSubmittedManagerPrompt(t *testing.T) {
	const session, holder, request = "manager", "holder", "000000000000000000000009"
	ctx := t.Context()
	d, _ := reportDaemon(t, "", config.Config{TelegramVia: holder})
	d.via = newViaState()
	d.tg = telegram.New(alfredDeliveryHost{}, t.TempDir(), d.log)
	d.tg.Now = func() time.Time { return reportNow }
	d.tg.Via = func() string { return holder }
	d.tg.Route = d.viaRoute
	d.tg.ForwardMini = func(context.Context, string, string, string) (int64, error) { return 7, nil }
	req := telegram.MiniRequest{ID: request, Session: session, Text: "Check the release", Topic: true, NexusFirst: true}
	if queued, err := d.tg.HubMiniPrompt(ctx, telegram.Sender{Key: holder}, req); err != nil || queued != 7 {
		t.Fatalf("queue result: %d, %v", queued, err)
	}
	record := func(kind event.Kind, at time.Time, payload string) event.Event {
		row := event.Event{SessionID: session, Source: event.SourceTranscript, Kind: kind, Ts: at, Payload: json.RawMessage(payload)}
		if _, err := d.rec.Record(ctx, &row, rollup.SessionInfo{}); err != nil {
			t.Fatal(err)
		}
		return row
	}
	previous := record(event.KindTurnUser, reportNow, `{"text":"Other request"}`)
	d.tg.ObserveMiniPrompt(session, "unrelated", previous.ID, previous.Ts)
	record(event.KindTurnAssistant, reportNow.Add(time.Second), `{"text":"Other public reply"}`)
	if d.reconcileNexusFirstReplies(ctx) {
		t.Fatal("the queued request attached to an unrelated prompt")
	}
	prompt := record(event.KindTurnUser, reportNow.Add(2*time.Second), `{"text":"Check the release"}`)
	d.tg.ObserveMiniPrompt(session, request, prompt.ID, prompt.Ts)
	record(event.KindTurnAssistant, reportNow.Add(3*time.Second), `{"text":"Other agent","sidechain":true}`)
	record(event.KindTurnAssistant, reportNow.Add(4*time.Second), `{"reasoning":"Private reasoning"}`)
	record(event.KindTurnAssistant, reportNow.Add(5*time.Second), `{"text":"I opened the release notes."}`)
	record(event.KindTurnAssistant, reportNow.Add(6*time.Second), `{"text":"A later public reply."}`)
	d.reconcileNexusFirstReplies(ctx)
	d.reconcileNexusFirstReplies(ctx)
	for _, want := range []struct{ id, text string }{{"delivered-", "Task delivered."}, {"early-nexus-", "I opened the release notes."}} {
		row, ok, err := store.NextTelegramOutbox(ctx, d.store.DB())
		var msg telegram.HubMessage
		if !ok || err != nil || json.Unmarshal(row.Body, &msg) != nil || msg.ID != want.id+request || msg.Text != want.text ||
			msg.MiniRequest != request || msg.AlfredFirstReply {
			t.Fatalf("unexpected grouped reply: %+v, %v", msg, err)
		}
		if err := store.DeleteTelegramOutbox(ctx, d.store.DB(), row.ID); err != nil {
			t.Fatal(err)
		}
	}
	target := d.tg.MiniResult(session, reportNow.Add(7*time.Second), true)
	if target == nil || target.CloseNexusFirstReply("The release checks passed.") || !target.CloseNexusFirstReply("I opened the release notes.") {
		t.Fatal("first reply should suppress only an identical final answer")
	}
	if n, err := store.CountTelegramOutbox(ctx, d.store.DB()); err != nil || n != 0 {
		t.Fatalf("first reply was queued more than once: %d, %v", n, err)
	}
}
