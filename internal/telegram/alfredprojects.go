package telegram

import (
	"context"
	"fmt"
	"strconv"
	"strings"
)

// AlfredProjectRequest is the paired owner's deterministic project operation.
type AlfredProjectRequest struct {
	Action string `json:"action"`
	Parent string `json:"parent,omitempty"`
	Name   string `json:"name,omitempty"`
	ID     int64  `json:"id,omitempty"`
}

type AlfredProject struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

func parseAlfredProject(command, args string) (AlfredProjectRequest, string) {
	left, right, found := strings.Cut(args, "|")
	left, right = strings.TrimSpace(left), strings.TrimSpace(right)
	switch command {
	case "/projects":
		return AlfredProjectRequest{Action: "list"}, ""
	case "/project_create":
		if !found || left == "" || right == "" {
			return AlfredProjectRequest{}, "Use /project_create <absolute parent folder> | <name>."
		}
		return AlfredProjectRequest{Action: "create", Parent: left, Name: right}, ""
	default:
		id, err := strconv.ParseInt(left, 10, 64)
		if !found || err != nil || id < 1 || right == "" {
			return AlfredProjectRequest{}, "Use /projects for the ID, then /project_rename <ID> | <name>."
		}
		return AlfredProjectRequest{Action: "rename", ID: id, Name: right}, ""
	}
}

func (b *Bridge) replyAlfredProject(ctx context.Context, target PrivateTarget, machine string, req *AlfredProjectRequest) {
	home, err := b.AlfredHome(ctx, machine, AlfredRequest{Project: req})
	if err != nil || home.Problem != "" {
		b.alfredReply(target, b.tr("The project operation failed. Check the ID, folder, and name."), nil)
		return
	}
	if len(home.Projects) == 0 {
		b.alfredReply(target, b.tr("No registered projects."), nil)
		return
	}
	lines := make([]string, 0, len(home.Projects))
	for _, project := range home.Projects {
		lines = append(lines, fmt.Sprintf("%d · %s", project.ID, strings.Join(strings.Fields(project.Name), " ")))
	}
	prefix := ""
	switch req.Action {
	case "create":
		prefix = b.tr("Project created.") + "\n"
	case "rename":
		prefix = b.tr("Project renamed.") + "\n"
	}
	b.alfredReply(target, clipRunes(prefix+strings.Join(lines, "\n"), 3900), nil)
}
