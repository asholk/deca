package daemon

import (
	"context"
	"database/sql"
	"errors"

	"github.com/dspv/caprock/internal/agents"
	"github.com/dspv/caprock/internal/api"
	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/telegram"
)

func (d *Daemon) alfredStatus(ctx context.Context, req telegram.AlfredStatusRequest) telegram.AlfredWorkerStatus {
	var out telegram.AlfredWorkerStatus
	if d.store == nil {
		return out
	}
	db := d.store.DB()
	if n, err := store.CountTelegramOutbox(ctx, db); err == nil {
		out.RelayQueued = &n
	}
	if d.via != nil {
		d.via.mu.Lock()
		out.RelayLastConfirmedMs = d.via.lastSent
		d.via.mu.Unlock()
	}
	folder := d.alfredWorkspace()
	if folder == "" {
		out.Work = telegram.AlfredWorkWorkspace
		return out
	}
	if d.mgr == nil {
		return out
	}
	workspace := store.NormalizeDir(folder)
	live, err := d.alfredLiveSession(ctx, req.Session, workspace)
	if err != nil {
		return out
	}
	if live == nil {
		out.Work = telegram.AlfredWorkStopped
		return out
	}
	id := live.Current()
	if queued, err := store.ListQueued(ctx, db, id); err == nil {
		n := len(queued)
		out.Queued = &n
	}
	out.Work = d.alfredWorkState(ctx, live)
	return out
}

// Keep the same workspace and ownership criteria as task routing. A status
// read never restores a saved session, even when it is Caprock-owned.
func (d *Daemon) alfredLiveSession(ctx context.Context, saved, workspace string) (*agents.Agent, error) {
	db := d.store.DB()
	if saved != "" {
		session, err := store.GetSession(ctx, db, saved)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if err == nil && isAlfredSession(session, workspace) {
			if live, running := d.mgr.Get(saved); running && live.Kind != agents.KindShell {
				if current := live.Current(); current != saved {
					session, err = store.GetSession(ctx, db, current)
					if err != nil {
						return nil, err
					}
				}
				if isAlfredSession(session, workspace) {
					return live, nil
				}
			}
		}
	}
	rows, err := store.ListSessionsInDir(ctx, db, workspace, 20)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		if isAlfredSession(row, workspace) {
			if live, running := d.mgr.Get(row.SessionID); running && live.Kind != agents.KindShell && live.Current() == row.SessionID {
				return live, nil
			}
		}
	}
	return nil, nil
}

func (d *Daemon) alfredWorkState(ctx context.Context, live *agents.Agent) telegram.AlfredWorkState {
	id := live.Current()
	if prompt, ok := d.mgr.PendingPermission(id); ok {
		if prompt.Tool == "AskUserQuestion" {
			return telegram.AlfredWorkQuestion
		}
		return telegram.AlfredWorkPermission
	}
	if d.queue == nil {
		return telegram.AlfredWorkUnknown
	}
	waiting, err := d.queue.waiting(ctx, live)
	if err != nil {
		return telegram.AlfredWorkUnknown
	}
	switch waiting {
	case api.WaitingPermission:
		return telegram.AlfredWorkPermission
	case api.WaitingQuestion:
		return telegram.AlfredWorkQuestion
	case api.WaitingTurn:
		return telegram.AlfredWorkActive
	}
	if live.Kind == agents.AgentCodex {
		events, err := store.LastEventsFiltered(ctx, d.store.DB(), id, 8, store.EventFilter{
			MainOnly: true, Kinds: []string{string(event.KindTurnUser), string(event.KindTurnEnd)},
		})
		if err == nil {
			switch codexPickerState(events, live.StartedAt) {
			case "working":
				return telegram.AlfredWorkActive
			case "ready", "interrupted":
				return telegram.AlfredWorkIdle
			}
		}
	} else if live.Kind == "" || live.Kind == agents.AgentClaude {
		events, err := store.LastEventsFiltered(ctx, d.store.DB(), id, queueTurnScan, store.EventFilter{MainOnly: true, Kinds: turnKinds})
		if waiting, hooked := turnWaiting(events); err == nil && hooked && waiting == "" {
			return telegram.AlfredWorkIdle
		}
	}
	return telegram.AlfredWorkUnknown
}
