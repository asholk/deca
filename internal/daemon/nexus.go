package daemon

import (
	"context"
	"errors"
	"strings"

	"github.com/dspv/caprock/internal/peers"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/telegram"
)

func (d *Daemon) NexusTopics(ctx context.Context) ([]telegram.NexusTopic, error) {
	if holder := d.config().TelegramVia; holder != "" {
		return d.hubClient(holder).NexusTopics(ctx)
	}
	return d.tg.DesktopTopics(ctx, "")
}

func (d *Daemon) UnlinkNexus(ctx context.Context, req telegram.NexusUnlink) error {
	if holder := d.config().TelegramVia; holder != "" {
		return d.hubClient(holder).UnlinkNexus(ctx, req)
	}
	return d.tg.UnlinkNexus("", req)
}

func (d *Daemon) BindNexus(ctx context.Context, req telegram.NexusBinding) (telegram.NexusTopic, error) {
	if holder := d.config().TelegramVia; holder != "" {
		return d.hubClient(holder).BindNexus(ctx, req)
	}
	return d.tg.BindNexus(ctx, "", req)
}

func (d *Daemon) PostNexus(ctx context.Context, req telegram.NexusMessage) (int64, error) {
	if holder := d.config().TelegramVia; holder != "" {
		return d.hubClient(holder).PostNexus(ctx, req)
	}
	return d.tg.PostNexus(ctx, "", req)
}

func (d *Daemon) NexusBacklog(ctx context.Context, filter telegram.NexusBacklogFilter) (telegram.NexusBacklogPage, error) {
	if holder := d.config().TelegramVia; holder != "" {
		return d.hubClient(holder).NexusBacklog(ctx, filter)
	}
	return d.tg.NexusBacklog(ctx, filter)
}

func (d *Daemon) AddNexusBacklog(ctx context.Context, input telegram.NexusBacklogInput) (telegram.NexusBacklogAdd, error) {
	if holder := d.config().TelegramVia; holder != "" {
		return d.hubClient(holder).AddNexusBacklog(ctx, input)
	}
	return d.tg.AddNexusBacklog(ctx, input)
}

func (d *Daemon) NexusMaterials(ctx context.Context, session string, before int64) (telegram.NexusMaterialsPage, error) {
	if holder := d.config().TelegramVia; holder != "" {
		return d.hubClient(holder).NexusMaterials(ctx, session, before)
	}
	return d.tg.NexusMaterials(ctx, "", session, before)
}

func (d *Daemon) RestoreNexusMaterial(ctx context.Context, req telegram.NexusMaterialRequest) (telegram.NexusMaterial, error) {
	if holder := d.config().TelegramVia; holder != "" {
		return d.hubClient(holder).RestoreNexusMaterial(ctx, req)
	}
	return d.tg.RestoreNexusMaterial(ctx, "", req)
}

func (d *Daemon) nexusMachine(name string) string {
	if name == "" || d.machines == nil || d.machines.mgr() == nil {
		return ""
	}
	var match string
	for _, machine := range d.machines.List() {
		if machine.Status == peers.StatusPending || machine.Status == peers.StatusRevoked {
			continue
		}
		if machine.ID == name {
			return machine.ID
		}
		if strings.EqualFold(machine.Name, name) {
			if match != "" {
				return ""
			}
			match = machine.ID
		}
	}
	return match
}

func (d *Daemon) startNexusAgent(ctx context.Context, machine string, req telegram.NexusAgentRequest) (string, error) {
	if machine != "" {
		return d.hubClient(machine).StartNexus(ctx, req)
	}
	if d.api == nil {
		return "", errors.New("the agent controller is unavailable")
	}
	if req.Resume != "" {
		return d.api.RestoreBoundTelegram(ctx, req.Resume)
	}
	projects, err := store.ListProjects(ctx, d.store.DB(), false)
	if err != nil {
		return "", err
	}
	var selected store.Project
	for _, project := range projects {
		if strings.EqualFold(project.Name, req.Project) {
			if selected.ID != 0 {
				return "", errors.New("more than one project has that name")
			}
			selected = project
		}
	}
	if selected.ID == 0 {
		return "", errors.New("no listed project has that name")
	}
	title := req.Title
	if title == "" {
		title = selected.Name
	}
	return d.api.StartSession(ctx, map[string]any{"cwd": selected.Root, "name": telegram.NexusSessionName(selected.TeamCode, title)})
}
