package daemon

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/dspv/caprock/internal/agents"
	"github.com/dspv/caprock/internal/projects"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/telegram"
)

func (d *Daemon) NexusChatPhotoAccess(ctx context.Context, chatID int64) (telegram.NexusPhotoAccess, error) {
	if holder := d.config().TelegramVia; holder != "" {
		return d.hubClient(holder).NexusChatPhotoAccess(ctx, chatID)
	}
	return d.tg.NexusChatPhotoAccess(ctx, "", chatID)
}

func (d *Daemon) SetNexusChatPhoto(ctx context.Context, chatID int64, photo []byte) error {
	if holder := d.config().TelegramVia; holder != "" {
		return d.hubClient(holder).SetNexusChatPhoto(ctx, chatID, photo)
	}
	return d.tg.SetNexusChatPhoto(ctx, "", chatID, photo)
}

func (d *Daemon) TelegramBotCapabilities(ctx context.Context) (telegram.BotCapabilities, error) {
	if holder := d.config().TelegramVia; holder != "" {
		return d.hubClient(holder).BotCapabilities(ctx)
	}
	return d.tg.BotCapabilities(ctx)
}

func (d *Daemon) alfredHome(ctx context.Context, machine string, req telegram.AlfredRequest) (telegram.AlfredHome, error) {
	if req.Task != nil && (req.Agent != "" || req.Model != "" || req.Session != "" || req.Project != nil || req.Status != nil) {
		return telegram.AlfredHome{}, errors.New("task does not accept a session action")
	}
	if req.Status != nil && (req.Agent != "" || req.Model != "" || req.Session != "" || req.Project != nil) {
		return telegram.AlfredHome{}, errors.New("status does not accept a session action")
	}
	if machine != "" {
		wait := 8 * time.Second
		if req.Agent != "" || req.Session != "" || req.Project != nil {
			wait = 50 * time.Second
		}
		ctx, cancel := context.WithTimeout(ctx, wait)
		defer cancel()
		return d.hubClient(machine).Alfred(ctx, req)
	}
	if req.Task != nil {
		holder := telegram.AlfredTaskHolder(ctx)
		if holder == "" || d.queue == nil || d.tg == nil {
			return telegram.AlfredHome{}, errors.New("Alfred task service is unavailable")
		}
		task, err := d.queue.alfredTask(ctx, holder, *req.Task)
		return telegram.AlfredHome{Task: &task}, err
	}
	if req.Status != nil {
		status := d.alfredStatus(ctx, *req.Status)
		return telegram.AlfredHome{Status: &status}, nil
	}
	if req.Project != nil {
		return d.alfredProject(ctx, *req.Project)
	}
	if d.api == nil || d.mgr == nil {
		return telegram.AlfredHome{Problem: "workspace"}, nil
	}
	folder := d.alfredWorkspace()
	if folder == "" {
		return telegram.AlfredHome{Problem: "workspace"}, nil
	}
	d.alfredMu.Lock()
	defer d.alfredMu.Unlock()
	normal := store.NormalizeDir(folder)
	if req.Session != "" {
		s, err := store.GetSession(ctx, d.store.DB(), req.Session)
		if err == nil && isAlfredSession(s, normal) {
			id, err := d.api.RestoreBoundTelegram(ctx, s.SessionID)
			if err != nil {
				return telegram.AlfredHome{}, err
			}
			if id == s.SessionID {
				return telegram.AlfredHome{Session: id}, nil
			}
		}
		// An existing binding must not silently deliver to a different
		// Alfred session found in the same folder.
		return telegram.AlfredHome{Problem: "bound_session"}, nil
	}
	all, err := store.ListSessionsInDir(ctx, d.store.DB(), normal, 20)
	if err != nil {
		return telegram.AlfredHome{}, err
	}
	for _, session := range all {
		if _, running := d.mgr.Get(session.SessionID); isAlfredSession(session, normal) && running {
			return telegram.AlfredHome{Session: session.SessionID}, nil
		}
	}
	var options []telegram.AlfredModel
	for _, agent := range (&catalogAdapter{d: d}).Catalog().Agents {
		if !agent.Ready || (agent.ID != agents.AgentClaude && agent.ID != agents.AgentCodex) {
			continue
		}
		if agent.ID == agents.AgentClaude {
			var names []string
			for model := range agent.ModelEfforts {
				names = append(names, model)
			}
			slices.Sort(names)
			for _, model := range names {
				options = append(options, telegram.AlfredModel{Agent: agent.ID, Model: model, Label: model})
			}
			if len(names) == 0 {
				options = append(options, telegram.AlfredModel{Agent: agent.ID, Label: agent.Label + " default"})
			}
		} else {
			for _, model := range agent.Models {
				if !model.Refused {
					options = append(options, telegram.AlfredModel{Agent: agent.ID, Model: model.ID, Label: model.Label})
				}
			}
		}
	}
	if req.Agent == "" {
		return telegram.AlfredHome{Models: options}, nil
	}
	for _, option := range options {
		if option.Agent != req.Agent || option.Model != req.Model {
			continue
		}
		id, err := d.api.StartSession(ctx, map[string]any{"cwd": folder, "name": "Alfred", "agent": option.Agent, "model": option.Model, "permission_mode": "default"})
		if err != nil {
			d.log.Warn("telegram: Alfred could not start", "err", err)
			return telegram.AlfredHome{Problem: "start"}, nil
		}
		return telegram.AlfredHome{Session: id}, nil
	}
	return telegram.AlfredHome{Problem: "model"}, nil
}

func (d *Daemon) alfredWorkspace() string {
	folder := strings.TrimSpace(d.config().TelegramAlfredWorkspace)
	if !filepath.IsAbs(folder) {
		return ""
	}
	info, err := os.Stat(folder)
	if err != nil || !info.IsDir() {
		return ""
	}
	return folder
}

func isAlfredSession(session store.Session, normalizedWorkspace string) bool {
	return session.Owned && session.Name == "Alfred" && store.NormalizeDir(session.Cwd) == normalizedWorkspace
}

func (d *Daemon) alfredProject(ctx context.Context, req telegram.AlfredProjectRequest) (telegram.AlfredHome, error) {
	out := telegram.AlfredHome{}
	if d.projs == nil || d.store == nil {
		return out, errors.New("project service is unavailable")
	}
	switch req.Action {
	case "list":
		rows, err := store.ListProjects(ctx, d.store.DB(), false)
		if err != nil {
			return out, err
		}
		for _, row := range rows {
			out.Projects = append(out.Projects, telegram.AlfredProject{ID: row.ID, Name: row.Name})
		}
		return out, nil
	case "create", "rename":
		var project projects.View
		var err error
		name := strings.TrimSpace(req.Name)
		if name == "" {
			return out, errors.New("a project name is required")
		}
		ctx = context.WithoutCancel(ctx)
		if req.Action == "create" {
			if !filepath.IsAbs(req.Parent) {
				return out, errors.New("an absolute parent folder is required")
			}
			project, err = d.projs.Create(ctx, filepath.Clean(req.Parent), name, false)
		} else {
			if req.ID < 1 {
				return out, errors.New("a registered project ID is required")
			}
			project, err = d.projs.Update(ctx, req.ID, projects.Patch{Name: &name})
		}
		if err != nil {
			return out, err
		}
		out.Projects = []telegram.AlfredProject{{ID: project.ID, Name: project.Name}}
		return out, nil
	default:
		return out, errors.New("unknown project operation")
	}
}
