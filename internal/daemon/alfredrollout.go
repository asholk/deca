package daemon

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/dspv/caprock/internal/codex"
	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/subs"
)

type alfredRolloutEvent struct {
	turn       string
	at         int64
	firstReply string
}

func (d *Daemon) alfredCodexFirstReply(ctx context.Context, prompt event.Event) string {
	if d.via == nil || prompt.Key == "" {
		return ""
	}
	d.via.alfredRolloutMu.Lock()
	defer d.via.alfredRolloutMu.Unlock()
	rollout := d.via.alfredRollouts[prompt.SessionID]
	if rollout.changed() {
		rollout = d.readAlfredRollout(ctx, prompt.SessionID)
		if rollout.events != nil {
			if d.via.alfredRollouts == nil {
				d.via.alfredRollouts = map[string]alfredRollout{}
			}
			d.via.alfredRollouts[prompt.SessionID] = rollout
		}
	}
	if entry, found := rollout.events[prompt.Key]; found && entry.at == prompt.Ts.UnixMilli() {
		return entry.firstReply
	}
	return ""
}

type alfredRollout struct {
	path     string
	size     int64
	modified time.Time
	events   map[string]alfredRolloutEvent
}

// alfredCodexTurn uses the stored identity first. Older normalized rows are
// matched by event key and timestamp against their native thread's rollout.
func (d *Daemon) alfredCodexTurn(ctx context.Context) func(event.Event) string {
	return func(row event.Event) string {
		if id := payloadString(row.Payload, "turn_id"); id != "" || row.Source != event.SourceCodex || row.Key == "" || d.via == nil {
			return id
		}
		d.via.alfredRolloutMu.Lock()
		defer d.via.alfredRolloutMu.Unlock()
		rollout := d.via.alfredRollouts[row.SessionID]
		entry, found := rollout.events[row.Key]
		if !found && rollout.changed() {
			rollout = d.readAlfredRollout(ctx, row.SessionID)
			if rollout.events != nil {
				if d.via.alfredRollouts == nil {
					d.via.alfredRollouts = map[string]alfredRollout{}
				}
				d.via.alfredRollouts[row.SessionID] = rollout
			}
			entry, found = rollout.events[row.Key]
		}
		if found && entry.at == row.Ts.UnixMilli() {
			return entry.turn
		}
		return ""
	}
}

func (r alfredRollout) changed() bool {
	if r.path == "" {
		return true
	}
	info, err := os.Stat(r.path)
	return err != nil || info.Size() != r.size || !info.ModTime().Equal(r.modified)
}

func (d *Daemon) readAlfredRollout(ctx context.Context, id string) alfredRollout {
	session, err := store.GetSession(ctx, d.store.DB(), id)
	if err != nil || session.Agent != codex.Agent {
		return alfredRollout{}
	}
	native := cmp.Or(session.NativeID, session.SessionID)
	dirs := codex.Dirs()
	if d.opt.CodexDir == "off" {
		dirs = nil
	} else if d.opt.CodexDir != "" {
		dirs = []string{d.opt.CodexDir}
	}
	if session.Subscription != "" {
		profile := subs.Dir(d.opt.DataDir, session.Subscription)
		dirs = append([]string{filepath.Join(profile, "sessions"), filepath.Join(profile, "archived_sessions")}, dirs...)
	}
	files, err := codex.ListAll(dirs)
	if err != nil {
		return alfredRollout{}
	}
	for _, file := range files {
		name := strings.TrimSuffix(strings.TrimSuffix(filepath.Base(file.Path), ".zst"), ".jsonl")
		if ctx.Err() != nil || !strings.HasSuffix(name, "-"+native) {
			continue
		}
		parsed, err := codex.ParseFileWithCommentary(file.Path)
		if err != nil || parsed.ID != native || parsed.Subagent || parsed.Imported {
			continue
		}
		entries := make(map[string]alfredRolloutEvent, len(parsed.Prompts)+len(parsed.Boundaries))
		var spoken int
		for i, prompt := range parsed.Prompts {
			for spoken < len(parsed.Commentary) && parsed.Commentary[spoken].Line <= prompt.Line {
				spoken++
			}
			entry := alfredRolloutEvent{turn: prompt.TurnID, at: prompt.At.UnixMilli()}
			if spoken < len(parsed.Commentary) {
				reply := parsed.Commentary[spoken]
				if reply.TurnID == prompt.TurnID && (i+1 == len(parsed.Prompts) || reply.Line < parsed.Prompts[i+1].Line) {
					entry.firstReply = reply.Text
				}
			}
			entries[prompt.Key] = entry
		}
		for _, end := range parsed.Boundaries {
			entries[end.Key] = alfredRolloutEvent{turn: end.TurnID, at: end.At.UnixMilli()}
		}
		return alfredRollout{path: file.Path, size: file.Size, modified: file.Modified, events: entries}
	}
	return alfredRollout{}
}

func (d *Daemon) recheckAlfredClosures(ctx context.Context) {
	turnID := d.alfredCodexTurn(ctx)
	q := d.store.DB()
	for _, work := range d.tg.ClosedAlfredPrompts() {
		boundary, err := store.AlfredRecordedPrompt(ctx, q, work.Session, work.Boundary)
		if errors.Is(err, sql.ErrNoRows) || err == nil && boundary.Source != event.SourceCodex {
			_ = d.tg.RecheckAlfredClosure(work, false)
			continue
		}
		if err != nil {
			continue
		}
		prompt, err := store.AlfredRecordedPrompt(ctx, q, work.Session, work.Prompt)
		if err != nil || prompt.Source != event.SourceCodex {
			continue
		}
		original, steering := turnID(prompt), turnID(boundary)
		if original != "" && steering != "" {
			if err := d.tg.RecheckAlfredClosure(work, original == steering); err != nil {
				d.log.Warn("telegram: could not revise an Alfred turn boundary", "session_id", work.Session, "err", err)
			}
		}
	}
}
