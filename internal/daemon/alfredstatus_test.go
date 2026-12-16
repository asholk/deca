package daemon

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/dspv/caprock/internal/agents"
	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/telegram"
)

func TestAlfredStatusReadsDeliveryAndLeavesStoppedSessionAlone(t *testing.T) {
	_, _, d := newTestQueue(t)
	ctx := t.Context()
	db := d.store.DB()
	folder := t.TempDir()
	d.opt.Config.TelegramAlfredWorkspace = folder
	d.mgr = &agents.Manager{}
	d.via = newViaState()
	now := time.Now()
	d.via.lastSent = now.UnixMilli()
	const id = "stopped-alfred"
	if err := store.UpsertSession(ctx, db, id, store.SessionPatch{Cwd: folder}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.SetName(ctx, db, id, "Alfred"); err != nil {
		t.Fatal(err)
	}
	if err := store.MarkOwned(ctx, db, id, "", "", 0); err != nil {
		t.Fatal(err)
	}
	if err := store.SetSessionStatus(ctx, db, id, store.StatusEnded); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddQueued(ctx, db, id, "original prompt", now); err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutTelegramOutbox(ctx, db, "reply", now.UnixMilli(), []byte(`{}`)); err != nil {
		t.Fatal(err)
	}
	req := telegram.AlfredRequest{Status: &telegram.AlfredStatusRequest{Session: id}}
	home, err := d.alfredHome(ctx, "", req)
	if err != nil || home.Status == nil || home.Session != "" || len(home.Models) != 0 {
		t.Fatalf("unexpected status response: %+v, %v", home, err)
	}
	if s := home.Status; s.Work != telegram.AlfredWorkStopped || s.RelayQueued == nil || *s.RelayQueued != 1 ||
		s.RelayLastConfirmedMs != now.UnixMilli() {
		t.Fatalf("unexpected stopped-worker facts: %+v", s)
	}
	if msgs, err := store.ListQueued(ctx, db, id); err != nil || len(msgs) != 1 || msgs[0].Text != "original prompt" {
		t.Fatalf("status changed the stored task: %+v, %v", msgs, err)
	}
	req.Agent = agents.AgentCodex
	if _, err := d.alfredHome(ctx, "", req); err == nil {
		t.Fatal("status accepted a start action")
	}
	d.opt.Config.TelegramAlfredWorkspace = filepath.Join(folder, "missing")
	if got := d.alfredStatus(ctx, telegram.AlfredStatusRequest{}); got.Work != telegram.AlfredWorkWorkspace ||
		got.RelayQueued == nil || *got.RelayQueued != 1 {
		t.Fatalf("status swallowed delivery details with a missing workspace: %+v", got)
	}
}

func TestAlfredStatusUsesRecordedCodexTurnBoundaries(t *testing.T) {
	q, _, d := newTestQueue(t)
	d.queue, d.mgr = q, &agents.Manager{}
	now := time.Now()
	live := &agents.Agent{SessionID: "codex-alfred", Kind: agents.AgentCodex, StartedAt: now}
	check := func(want telegram.AlfredWorkState) {
		t.Helper()
		if got := d.alfredWorkState(t.Context(), live); got != want {
			t.Fatalf("work state = %q, want %q", got, want)
		}
	}
	record := func(kind event.Kind, ts time.Time) {
		t.Helper()
		if _, err := store.InsertEvent(t.Context(), d.store.DB(), &event.Event{
			Source: event.SourceCodex, SessionID: live.SessionID, Kind: kind, Ts: ts,
		}); err != nil {
			t.Fatal(err)
		}
	}
	record(event.KindTurnUser, now.Add(-time.Second))
	check(telegram.AlfredWorkUnknown)
	record(event.KindTurnUser, now.Add(time.Second))
	check(telegram.AlfredWorkActive)
	record(event.KindTurnEnd, now.Add(2*time.Second))
	check(telegram.AlfredWorkIdle)
}
