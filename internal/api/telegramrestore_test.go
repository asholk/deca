package api

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/dspv/caprock/internal/agents"
	"github.com/dspv/caprock/internal/store"
)

type restoreBoundAgents struct {
	fakeAgents
	exits map[string]agents.ExitReport
	empty []agents.SpawnRequest
}

func (f *restoreBoundAgents) Exit(id string) (agents.ExitReport, bool) {
	r, ok := f.exits[id]
	return r, ok
}

func (f *restoreBoundAgents) Spawn(ctx context.Context, req any) (string, string, error) {
	if typed, ok := req.(agents.SpawnRequest); ok {
		f.empty = append(f.empty, typed)
		f.held[typed.EmptySlotID] = true
		return typed.EmptySlotID, typed.Cwd, nil
	}
	return f.fakeAgents.Spawn(ctx, req)
}

func TestBootUnusedClaudeSlot(t *testing.T) {
	e := newEnv(t)
	f := &restoreBoundAgents{fakeAgents: fakeAgents{avail: true, held: map[string]bool{}}, exits: map[string]agents.ExitReport{}}
	s := New(Deps{Store: e.st, Version: "test", Token: "token", Agents: f})
	ctx, db, cwd := t.Context(), e.st.DB(), t.TempDir()
	for _, id := range []string{"unused", "worked", "stopped"} {
		if err := store.UpsertSession(ctx, db, id, store.SessionPatch{Cwd: cwd, Agent: agents.AgentClaude}); err != nil {
			t.Fatal(err)
		}
		if err := store.MarkOwned(ctx, db, id, "", "claude", 0); err != nil {
			t.Fatal(err)
		}
		if err := store.SetExit(ctx, db, id, 1); err != nil {
			t.Fatal(err)
		}
		f.exits[id] = agents.ExitReport{Unexpected: true, Stopped: id == "stopped"}
	}
	if _, err := db.ExecContext(ctx, "UPDATE sessions SET worked_at=1 WHERE session_id='worked'"); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"worked", "stopped", "unused", "unused"} {
		if got, err := s.RestoreOwnedAtBoot(ctx, id); err != nil || (got == id) != (id == "unused") {
			t.Fatalf("boot %s: %q, %v", id, got, err)
		}
	}
	if len(f.empty) != 1 || f.empty[0].Agent != agents.AgentClaude || f.empty[0].EmptySlotID != "unused" || f.empty[0].Resume != "" {
		t.Fatal("expected a single new Claude terminal under the original ID")
	}
}

func TestRestoreBoundTelegramKeepsUnusedCodexSlot(t *testing.T) {
	e := newEnv(t)
	f := &restoreBoundAgents{fakeAgents: fakeAgents{avail: true, held: map[string]bool{}}, exits: map[string]agents.ExitReport{}}
	s := New(Deps{Store: e.st, Version: "test", Token: "token", Agents: f})
	ctx, db, cwd := t.Context(), e.st.DB(), t.TempDir()
	for _, id := range []string{"empty", "manual", "used", "queued", "unknown", "missing"} {
		dir := cwd
		if id == "missing" {
			dir = filepath.Join(cwd, "not-present")
		}
		if err := store.UpsertSession(ctx, db, id, store.SessionPatch{Cwd: dir, Agent: agents.AgentCodex}); err != nil {
			t.Fatal(err)
		}
		if err := store.MarkOwned(ctx, db, id, "", "codex", 0); err != nil {
			t.Fatal(err)
		}
		if err := store.SetExit(ctx, db, id, 1); err != nil {
			t.Fatal(err)
		}
		if id != "unknown" {
			f.exits[id] = agents.ExitReport{Unexpected: true, Stopped: id == "manual"}
		}
	}
	if _, err := db.ExecContext(ctx, `UPDATE sessions SET worked_at=1 WHERE session_id='used'`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO queued_messages(session_id,text,created_at,updated_at) VALUES('queued','pending',1,1)`); err != nil {
		t.Fatal(err)
	}
	if got, err := s.RestoreOwned(ctx, "empty"); got != "" || err != nil {
		t.Fatalf("generic restore unexpectedly accepted empty slot: %q, %v", got, err)
	}
	for _, id := range []string{"missing", "manual", "used", "queued", "unknown", "empty", "empty"} {
		want := ""
		if id == "empty" {
			want = id
		}
		if got, err := s.RestoreBoundTelegram(ctx, id); got != want || err != nil {
			t.Fatalf("%s: got %q, %v; want %q", id, got, err, want)
		}
	}
	if len(f.empty) != 1 {
		t.Fatalf("launch count: %d", len(f.empty))
	}
	got := f.empty[0]
	if got.EmptySlotID != "empty" || got.Cwd != cwd || got.Agent != agents.AgentCodex ||
		got.PermissionMode != "default" || got.Prompt != "" || got.Command != "" || got.Resume != "" {
		t.Fatalf("bad empty-slot launch: %+v", got)
	}
}

func TestRestoreBoundTelegramContinuesCleanExitOnOwnerRequest(t *testing.T) {
	e := newEnv(t)
	f := &restoreBoundAgents{fakeAgents: fakeAgents{avail: true, held: map[string]bool{}}, exits: map[string]agents.ExitReport{}}
	s := New(Deps{Store: e.st, Version: "test", Token: "token", Agents: f})
	ctx, db, cwd := t.Context(), e.st.DB(), t.TempDir()
	for _, id := range []string{"clean", "stopped", "archived", "unowned"} {
		if err := store.UpsertSession(ctx, db, id, store.SessionPatch{Cwd: cwd, Agent: agents.AgentCodex, Model: "gpt-6.2-sol"}); err != nil {
			t.Fatal(err)
		}
		if id != "unowned" {
			if err := store.MarkOwned(ctx, db, id, "", "codex", 0); err != nil {
				t.Fatal(err)
			}
		}
		if err := store.SetExit(ctx, db, id, 0); err != nil {
			t.Fatal(err)
		}
		if _, err := store.SetNativeID(ctx, db, id, "native-"+id); err != nil {
			t.Fatal(err)
		}
		f.exits[id] = agents.ExitReport{Code: 0, Stopped: id == "stopped"}
	}
	if _, err := db.ExecContext(ctx, `UPDATE sessions SET archived_at = 1 WHERE session_id = 'archived'`); err != nil {
		t.Fatal(err)
	}
	for _, restore := range []func(context.Context, string) (string, error){s.RestoreOwned, s.RestoreOwnedAtBoot} {
		if id, err := restore(ctx, "clean"); id != "" || err != nil {
			t.Fatalf("automatic or desktop recovery touched clean exit: %q, %v", id, err)
		}
	}
	for _, id := range []string{"stopped", "archived", "unowned"} {
		if restored, err := s.RestoreBoundTelegram(ctx, id); restored != "" || err != nil {
			t.Fatalf("Telegram restored %s: %q, %v", id, restored, err)
		}
	}
	if _, err := s.RestoreBoundTelegram(ctx, "clean"); err != nil {
		t.Fatal(err)
	}
	if len(f.spawns) != 1 || f.spawns[0]["resume"] != "clean" ||
		f.spawns[0]["fork"] != false || f.spawns[0]["model"] != "gpt-6.2-sol" {
		t.Fatalf("unexpected continuation requests: %+v", f.spawns)
	}
}
