package telegram

import (
	"context"
	"crypto/rand"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

var nexusCode = regexp.MustCompile(`^\[(?:TEAM:[A-Z][A-Z0-9-]{0,15}|NEXUS)\]\s*`)

// NexusDisplayName removes the machine-only prefixes from public labels.
func NexusDisplayName(title string) string {
	title = strings.TrimSpace(title)
	for span := nexusCode.FindStringIndex(title); span != nil; span = nexusCode.FindStringIndex(title) {
		title = title[span[1]:]
	}
	return title
}

func NexusSessionName(team, title string) string {
	name := "[NEXUS] " + NexusDisplayName(title)
	if team != "" {
		name = "[TEAM:" + team + "]" + name
	}
	return name
}

type NexusTopic struct {
	ChatTitle string   `json:"chat_title,omitempty"`
	Workers   []string `json:"workers,omitempty"`
	Chat      string   `json:"chat"`
	Thread    int64    `json:"thread"`
	Name      string   `json:"name"`
	Session   string   `json:"session"`
	Binding   string   `json:"binding,omitempty"`
	Since     int64    `json:"since,omitempty"`
}

type NexusBinding struct {
	Chat    int64  `json:"chat,string"`
	Thread  int64  `json:"thread,omitempty"`
	Name    string `json:"name,omitempty"`
	Session string `json:"session"`
}

type NexusUnlink struct {
	Chat    int64  `json:"chat,string"`
	Thread  int64  `json:"thread"`
	Session string `json:"session"`
	Binding string `json:"binding,omitempty"`
}

type NexusAgentRequest struct {
	Project string `json:"project,omitempty"`
	Title   string `json:"title,omitempty"`
	Resume  string `json:"resume,omitempty"`
}

type NexusMessage struct {
	Session string `json:"session"`
	Text    string `json:"text,omitempty"`
}

func (b *Bridge) PostNexus(ctx context.Context, machine string, req NexusMessage) (int64, error) {
	text := strings.TrimSpace(req.Text)
	if req.Session == "" || text == "" || len(text) > MaxText {
		return 0, errHubBad("send a short message from a linked manager")
	}
	token, owner, st, err := b.nexusOwner()
	if err != nil {
		return 0, err
	}
	for _, topic := range st.Projects {
		if topic.Owner != owner || topic.Manager != req.Session || topic.ManagerMachine != machine || st.privateAlfredSession(owner, req.Session) {
			continue
		}
		target := topic.target(token, st.ChatID, req.Session, 0, b.now())
		message, err := b.Out.Send(ctx, Out{Target: target, Text: text})
		if err != nil {
			return 0, err
		}
		b.Store.Remember(Ref{GroupChat: topic.Chat, ThreadID: topic.Thread, SessionID: req.Session, MessageID: message.MessageID})
		return message.MessageID, nil
	}
	return 0, errHubUnknown
}

func (b *Bridge) nexusOwner() (string, string, State, error) {
	token, chat := b.Host.Bot()
	st := b.Store.Get()
	if token == "" || chat == "" || st.ChatID != chat || st.PairedAt == 0 || !b.Host.ChatOn() || b.routing() {
		return "", "", State{}, ErrNotHolder
	}
	return token, miniCacheOwner(token, chat, st.PairedAt), st, nil
}

// DesktopTopics refreshes only groups already authorized for this peer.
// A failed Telegram lookup leaves the last recorded name usable.
func (b *Bridge) DesktopTopics(ctx context.Context, machine string) ([]NexusTopic, error) {
	topics, err := b.NexusTopics(machine)
	if err != nil || len(topics) == 0 {
		return topics, err
	}
	token, owner, st, err := b.nexusOwner()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	titles := make(map[string]string)
	for _, item := range st.Projects {
		if item.Owner != owner || item.ManagerMachine != machine || item.Binding == "" || item.Chat >= 0 || ctx.Err() != nil {
			continue
		}
		chat := fmt.Sprint(item.Chat)
		key := owner + ":" + chat
		b.mu.Lock()
		if b.titleRefresh == nil {
			b.titleRefresh = make(map[string]time.Time)
		}
		due := !b.now().Before(b.titleRefresh[key])
		if due {
			b.titleRefresh[key] = b.now().Add(time.Minute)
		}
		b.mu.Unlock()
		if !due {
			continue
		}
		var result Chat
		if err := b.client(token).Call(ctx, "getChat", map[string]int64{"chat_id": item.Chat}, &result); err == nil && result.ID == item.Chat && strings.TrimSpace(result.Title) != "" && result.Title != item.ChatTitle {
			titles[chat] = result.Title
		}
	}
	if len(titles) != 0 {
		if err := b.Store.updateProjects(func(rows map[string]projectTopic) error {
			for id, row := range rows {
				if title := titles[fmt.Sprint(row.Chat)]; row.Owner == owner && title != "" {
					row.ChatTitle = title
					rows[id] = row
				}
			}
			return nil
		}); err == nil {
			return b.NexusTopics(machine)
		}
		for i := range topics {
			if title := titles[topics[i].Chat]; title != "" {
				topics[i].ChatTitle = title
			}
		}
	}
	return topics, nil
}

func (b *Bridge) NexusTopics(machine string) ([]NexusTopic, error) {
	_, owner, st, err := b.nexusOwner()
	if err != nil {
		return nil, err
	}
	list := []NexusTopic{}
	for _, topic := range st.Projects {
		if topic.Owner == owner && topic.ManagerMachine == machine {
			entry := NexusTopic{Chat: fmt.Sprint(topic.Chat), Thread: topic.Thread, Name: topic.Name, Session: topic.Manager}
			entry.ChatTitle = topic.ChatTitle
			// Project workers belong to the bot host, never to a paired peer.
			if machine == "" {
				for id := range topic.Workers {
					if id != topic.Manager && !st.privateAlfredSession(owner, id) {
						entry.Workers = append(entry.Workers, id)
					}
				}
				slices.Sort(entry.Workers)
			}
			if machine != "" {
				entry.Binding, entry.Since = topic.Binding, topic.ManagerSince
			}
			list = append(list, entry)
		}
	}
	slices.SortFunc(list, func(a, z NexusTopic) int { return strings.Compare(a.Name, z.Name) })
	return list, nil
}

// UnlinkNexus removes one existing routing record, leaving the Telegram topic
// and its sessions intact. The machine and pairing must still own the link.
func (b *Bridge) UnlinkNexus(machine string, req NexusUnlink) error {
	if req.Chat >= 0 || req.Thread <= 0 || req.Session == "" {
		return errHubBad("choose the exact topic and its currently linked session")
	}
	b.projectChange.Lock()
	defer b.projectChange.Unlock()
	_, owner, _, err := b.nexusOwner()
	if err != nil {
		return err
	}
	return b.removeProjectBinding(owner, machine, req)
}

func (b *Bridge) removeProjectBinding(owner, machine string, req NexusUnlink) error {
	key := topicKey(req.Chat, req.Thread)
	return b.Store.updateProjects(func(topics map[string]projectTopic) error {
		topic := topics[key]
		if topic.Owner != owner || topic.ManagerMachine != machine || topic.Binding == "" {
			return errMiniPeer
		}
		if topic.Manager != req.Session || (req.Binding != "" && topic.Binding != req.Binding) {
			return errHubBad("topic binding changed; check the current session")
		}
		delete(topics, key)
		return nil
	})
}

func (b *Bridge) BindNexus(ctx context.Context, machine string, req NexusBinding) (NexusTopic, error) {
	var manager MiniSession
	if machine == "" {
		if session, ok := b.projectSession(ctx, req.Session); ok && session.ID == req.Session {
			manager = MiniSession{ID: session.ID, Title: session.Title}
		}
	} else if b.MiniPeers != nil {
		for _, session := range b.MiniPeers(ctx) {
			if session.ID == req.Session && session.Machine == machine {
				manager = session
				break
			}
		}
	}
	if manager.ID == "" {
		return NexusTopic{}, errHubBad("choose a running session started by Caprock on this computer")
	}
	return b.saveNexusManager(ctx, machine, req, manager.Title, false)
}

func (b *Bridge) saveNexusManager(ctx context.Context, machine string, req NexusBinding, title string, fromOwner bool) (NexusTopic, error) {
	b.projectChange.Lock()
	defer b.projectChange.Unlock()
	token, owner, st, err := b.nexusOwner()
	if err != nil {
		return NexusTopic{}, err
	}
	if st.privateAlfredSession(owner, req.Session) {
		return NexusTopic{}, errHubBad("use a separate session for this topic")
	}
	key := topicKey(req.Chat, req.Thread)
	project := st.Projects[key]
	knownGroup := func() bool {
		for _, candidate := range st.Projects {
			if candidate.Owner == owner && candidate.Chat == req.Chat && candidate.ManagerMachine == machine {
				return true
			}
		}
		return false
	}
	if req.Thread != 0 && (project.Owner != owner || project.ManagerMachine != machine) {
		if req.Thread != generalProjectThread || project.Binding != "" || !knownGroup() {
			return NexusTopic{}, errMiniPeer
		}
		project = projectTopic{Chat: req.Chat, Thread: req.Thread, Name: "General"}
	}
	if projectSessionUsed(st.Projects, owner, key, req.Session) {
		return NexusTopic{}, errHubBad(errProjectSessionUsed.Error())
	}
	if project.Manager == req.Session && project.Binding != "" {
		return NexusTopic{Chat: fmt.Sprint(project.Chat), Thread: project.Thread, Name: project.Name, Session: project.Manager}, nil
	}
	if req.Thread == 0 {
		name := NexusDisplayName(req.Name)
		if !(fromOwner || knownGroup()) || req.Chat >= 0 || name == "" || utf8.RuneCountInString(name) > 128 {
			return NexusTopic{}, errHubBad("choose a known Nexus group and a topic name of up to 128 characters")
		}
		var info struct {
			Thread int64 `json:"message_thread_id"`
		}
		if err := b.client(token).Call(ctx, "createForumTopic", map[string]any{"chat_id": req.Chat, "name": name}, &info); err != nil {
			return NexusTopic{}, err
		}
		if info.Thread <= 0 {
			return NexusTopic{}, errHubBad("Telegram did not return a topic")
		}
		project = projectTopic{Chat: req.Chat, Thread: info.Thread, Name: name}
		key = topicKey(req.Chat, info.Thread)
	}
	previous := project.Binding
	project.Owner, project.Manager, project.ManagerMachine = owner, req.Session, machine
	project.ManagerTitle, project.Binding = title, rand.Text()
	project.ManagerSince, project.ManagerPrompt = b.now().UnixMilli(), 0
	delete(project.Workers, req.Session)
	if err := b.Store.updateProjects(func(topics map[string]projectTopic) error {
		if topics[key].Binding != previous || projectSessionUsed(topics, owner, key, req.Session) {
			return errProjectChanged
		}
		topics[key] = project
		return nil
	}); err != nil {
		return NexusTopic{}, err
	}
	if req.Thread == 0 {
		b.postTopicHistory(ctx, token, project)
	}
	return NexusTopic{Chat: fmt.Sprint(project.Chat), Thread: project.Thread, Name: project.Name, Session: project.Manager}, nil
}

func (b *Bridge) nexusCommand(ctx context.Context, m *Message, command, args string, current projectTopic, announce func(int64, string)) {
	if command == "/project_rename" {
		name := NexusDisplayName(args)
		if current.Binding == "" || name == "" || utf8.RuneCountInString(name) > 128 {
			announce(m.ThreadID, "Use /project_rename <name> inside a linked topic.")
			return
		}
		token, _, _, err := b.nexusOwner()
		if err == nil {
			method := "editForumTopic"
			params := map[string]any{"chat_id": current.Chat, "name": name}
			if current.Thread == generalProjectThread {
				method = "editGeneralForumTopic"
			} else {
				params["message_thread_id"] = current.Thread
			}
			err = b.client(token).Call(ctx, method, params, nil)
			if notModified(err) {
				err = nil
			}
		}
		if err == nil {
			err = b.Store.updateProjects(func(topics map[string]projectTopic) error {
				key := topicKey(current.Chat, current.Thread)
				latest := topics[key]
				if latest.Binding != current.Binding {
					return errProjectChanged
				}
				latest.Name = name
				topics[key] = latest
				return nil
			})
		}
		if err != nil {
			announce(m.ThreadID, "Could not rename this topic.")
		}
		return
	}
	if b.NexusAgent == nil {
		announce(m.ThreadID, "Starting a manager is unavailable.")
		return
	}
	machine := current.ManagerMachine
	req := NexusAgentRequest{Project: args, Title: current.Name}
	if command == "/project_resume" {
		if current.Binding == "" {
			announce(m.ThreadID, "Use /project_resume inside a linked topic.")
			return
		}
		req.Project, req.Resume = "", current.Manager
	} else {
		if computer, project, found := strings.Cut(args, "|"); found && current.Binding == "" && b.NexusMachine != nil {
			machine = b.NexusMachine(strings.TrimSpace(computer))
			if machine == "" {
				announce(m.ThreadID, "That computer could not be reached.")
				return
			}
			req.Project = strings.TrimSpace(project)
		}
		if req.Project == "" {
			announce(m.ThreadID, "Use /project_new <project> or /project_new <computer> | <project>.")
			return
		}
	}
	id, err := b.NexusAgent(ctx, machine, req)
	if err != nil || id == "" {
		announce(m.ThreadID, "Could not start the manager. Check the computer and project in DECA.")
		return
	}
	topic, err := b.saveNexusManager(ctx, machine, NexusBinding{Chat: m.Chat.ID, Thread: current.Thread, Name: req.Project, Session: id}, req.Title, true)
	if err != nil {
		announce(m.ThreadID, "Session started. Link it with /project_manager "+id+".")
		return
	}
	announce(topic.Thread, "Manager ready · "+topic.Name)
}
