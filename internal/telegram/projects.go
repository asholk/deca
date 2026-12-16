package telegram

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type projectTopic struct {
	ChatTitle      string                   `json:"chat_title,omitempty"`
	Owner          string                   `json:"owner"`
	Binding        string                   `json:"binding"`
	Chat           int64                    `json:"chat"`
	Thread         int64                    `json:"thread"`
	Name           string                   `json:"name"`
	Manager        string                   `json:"manager"`
	ManagerMachine string                   `json:"manager_machine,omitempty"`
	ManagerTitle   string                   `json:"manager_title,omitempty"`
	ManagerSince   int64                    `json:"manager_since,omitempty"`
	ManagerPrompt  int64                    `json:"manager_prompt,omitempty"`
	Workers        map[string]projectWorker `json:"workers,omitempty"`
	LastIn         int64                    `json:"last_message,omitempty"`
}

type projectWorker struct {
	Since      int64 `json:"since"`
	LastPrompt int64 `json:"last_prompt,omitempty"`
}

type projectDestination struct {
	chat, thread     int64
	binding, session string
	confirmation     chan struct{}
}

const generalProjectThread int64 = 1

func topicKey(chat, thread int64) string { return fmt.Sprintf("%d:%d", chat, thread) }

// Telegram identifies General as topic 1 but sends its messages without a
// forum thread parameter, as in an ordinary supergroup.
func projectSendThread(thread int64) int64 {
	if thread == generalProjectThread {
		return 0
	}
	return thread
}

func (p projectTopic) contains(id string) bool {
	_, worker := p.Workers[id]
	return id == p.Manager || worker
}

func (p projectTopic) target(token, owner, session string, message int64, at time.Time) *PrivateTarget {
	return &PrivateTarget{token: token, chat: owner, messageID: message, at: at,
		project: &projectDestination{chat: p.Chat, thread: p.Thread, binding: p.Binding, session: session}}
}

func (b *Bridge) projectDestinationCurrent(target *PrivateTarget) bool {
	token, chat := b.Host.Bot()
	if token == "" || token != target.token || chat != target.chat || !b.Host.ChatOn() || b.routing() {
		return false
	}
	st := b.Store.Get()
	dest := target.project
	project := st.Projects[topicKey(dest.chat, dest.thread)]
	return project.Binding != "" && project.Binding == dest.binding && project.contains(dest.session) &&
		project.Owner == miniCacheOwner(token, chat, st.PairedAt) && !st.privateAlfredSession(project.Owner, dest.session)
}

func (b *Bridge) projectSession(ctx context.Context, choice string) (Live, bool) {
	if id, err := strconv.Atoi(choice); err == nil && id > 0 {
		b.mu.Lock()
		if id <= len(b.lastList) {
			choice = b.lastList[id-1]
		}
		b.mu.Unlock()
	}
	session, ok := b.Host.Session(ctx, choice)
	return session, ok && session.Owned && session.Alive
}

func (b *Bridge) projectManager(ctx context.Context, choice string) (MiniSession, bool) {
	if session, ok := b.projectSession(ctx, choice); ok {
		return MiniSession{ID: session.ID, Title: session.Title}, true
	}
	if choice == "" {
		return MiniSession{}, false
	}
	var match MiniSession
	ambiguous := false
	consider := func(session MiniSession) {
		if strings.EqualFold(NexusDisplayName(session.Title), NexusDisplayName(choice)) {
			ambiguous = ambiguous || match.ID != ""
			match = session
		}
	}
	local, err := b.Host.Sessions(ctx)
	if err == nil {
		for _, session := range local {
			if session.Owned && session.Alive && session.ID != "" {
				consider(MiniSession{ID: session.ID, Title: session.Title})
			}
		}
	}
	if b.MiniPeers != nil && b.MiniForward != nil {
		for _, session := range b.MiniPeers(ctx) {
			if session.Machine == "" || session.ID == "" {
				continue
			}
			if session.ID == choice {
				return session, true
			}
			consider(session)
		}
	}
	return match, match.ID != "" && !ambiguous
}

func (b *Bridge) handleProjectMessage(ctx context.Context, m *Message) bool {
	if m.Chat.Type != "supergroup" || !m.Chat.IsForum {
		return false
	}
	token, chat := b.Host.Bot()
	if token == "" || chat == "" || m.From == nil || m.From.IsBot || m.SenderChat != nil || m.ViaBot != nil ||
		strconv.FormatInt(m.From.ID, 10) != chat || !b.Host.ChatOn() || b.routing() {
		return true
	}
	st := b.Store.Get()
	if st.ChatID != chat || st.PairedAt == 0 {
		return true
	}
	b.mu.Lock()
	since := b.since
	b.mu.Unlock()
	if m.Date > 0 && time.Unix(m.Date, 0).Before(since.Add(-staleAfter)) {
		return true
	}
	text := strings.TrimSpace(m.Text)
	item := itemOf(m)
	hasMaterial := item.file.FileID != ""
	if text == "" && !hasMaterial {
		return true
	}
	command, args, _ := strings.Cut(text, " ")
	if base, username, mentioned := strings.Cut(command, "@"); strings.HasPrefix(command, "/") && mentioned {
		if !strings.EqualFold(username, st.BotUsername) {
			return true
		}
		command = base
	}
	owner := miniCacheOwner(token, chat, st.PairedAt)
	thread := m.ThreadID
	if thread == 0 {
		thread = generalProjectThread
	}
	key := topicKey(m.Chat.ID, thread)
	project := st.Projects[key]
	if project.Owner != owner {
		project = projectTopic{}
	}
	if title := strings.TrimSpace(m.Chat.Title); title != "" && project.Binding != "" && title != project.ChatTitle {
		if err := b.Store.updateProjects(func(topics map[string]projectTopic) error {
			for id, item := range topics {
				if item.Owner == owner && item.Chat == m.Chat.ID {
					item.ChatTitle = title
					topics[id] = item
				}
			}
			return nil
		}); err != nil {
			b.Log.Warn("telegram: saving group title", "err", err)
		}
	}
	announce := func(thread int64, words string) {
		if current, paired := b.Host.Bot(); current != token || paired != chat || !b.Host.ChatOn() {
			return
		}
		_, err := b.client(token).SendMessage(ctx, Send{ChatID: strconv.FormatInt(m.Chat.ID, 10), ThreadID: projectSendThread(thread), Text: words})
		if err != nil {
			b.Log.Warn("telegram: project notice failed", "err", err)
		}
	}
	switch command {
	case "/history":
		b.postTopicHistory(ctx, token, project)
	case "/project_new", "/project_resume", "/project_rename":
		b.nexusCommand(ctx, m, command, strings.TrimSpace(args), project, announce)
	case "/project", "/project_manager":
		args = strings.TrimSpace(args)
		var manager MiniSession
		var ok bool
		var name string
		if command == "/project_manager" {
			manager, ok = b.projectManager(ctx, args)
		}
		if !ok {
			choice, label, _ := strings.Cut(args, " ")
			name = NexusDisplayName(label)
			manager, ok = b.projectManager(ctx, choice)
		}
		if !ok || (command == "/project" && (name == "" || utf8.RuneCountInString(name) > 128)) {
			announce(m.ThreadID, "Use /project <session ID or name> <topic name>, or /project_manager <session ID or name> inside a topic. Choose a running session started by Caprock here or on a linked computer.")
			return true
		}
		if st.privateAlfredSession(owner, manager.ID) {
			announce(m.ThreadID, b.tr("Use a separate session for this topic."))
			return true
		}
		if command == "/project" {
			if projectSessionUsed(st.Projects, owner, "", manager.ID) {
				announce(m.ThreadID, "That session already belongs to a project topic.")
				return true
			}
			var topic struct {
				Thread int64 `json:"message_thread_id"`
			}
			if err := b.client(token).Call(ctx, "createForumTopic", map[string]any{"chat_id": m.Chat.ID, "name": name}, &topic); err != nil || topic.Thread <= 0 {
				announce(m.ThreadID, "Could not create the topic. Give the bot permission to manage topics in this group.")
				return true
			}
			project = projectTopic{Chat: m.Chat.ID, Thread: topic.Thread, Name: name}
			key = topicKey(project.Chat, project.Thread)
		} else if project.Binding == "" {
			if name == "" {
				name = m.Chat.Title
				if thread == generalProjectThread {
					name = "General"
				}
			}
			project = projectTopic{Chat: m.Chat.ID, Thread: thread, Name: name}
		}
		project.ChatTitle = m.Chat.Title
		previous := st.Projects[key].Binding
		project.Owner, project.Manager, project.Binding = owner, manager.ID, rand.Text()
		project.ManagerMachine, project.ManagerTitle = manager.Machine, manager.Title
		project.ManagerSince, project.ManagerPrompt = b.now().UnixMilli(), 0
		delete(project.Workers, manager.ID)
		if err := b.Store.updateProjects(func(topics map[string]projectTopic) error {
			if topics[key].Binding != previous {
				return errProjectChanged
			}
			if projectSessionUsed(topics, owner, key, manager.ID) {
				return errProjectSessionUsed
			}
			topics[key] = project
			return nil
		}); err != nil {
			announce(project.Thread, "Could not link the project manager. "+projectSaveError(err))
			return true
		}
		label := NexusDisplayName(manager.Title)
		if label == "" {
			label = manager.ID
		}
		announce(project.Thread, "Manager linked · "+label)
		if command == "/project" {
			b.postTopicHistory(ctx, token, project)
		}
	case "/project_worker", "/project_unworker":
		if project.Binding == "" {
			announce(m.ThreadID, "Link a project manager in this topic first with /project_manager.")
			return true
		}
		choice := strings.TrimSpace(args)
		session, active := b.projectSession(ctx, choice)
		if active {
			choice = session.ID
		}
		if choice == "" || choice == project.Manager || (command == "/project_worker" && !active) {
			announce(m.ThreadID, "Choose a worker session by ID or /sessions number. To change the manager, use /project_manager.")
			return true
		}
		if command == "/project_worker" && st.privateAlfredSession(owner, choice) {
			announce(m.ThreadID, b.tr("Use a separate session for this topic."))
			return true
		}
		err := b.Store.updateProjects(func(topics map[string]projectTopic) error {
			current := topics[key]
			if current.Binding != project.Binding {
				return errProjectChanged
			}
			if command == "/project_unworker" {
				delete(current.Workers, choice)
			} else {
				if projectSessionUsed(topics, owner, key, choice) {
					return errProjectSessionUsed
				}
				if current.Workers == nil {
					current.Workers = map[string]projectWorker{}
				}
				if _, present := current.Workers[choice]; !present {
					current.Workers[choice] = projectWorker{Since: b.now().UnixMilli()}
				}
			}
			topics[key] = current
			return nil
		})
		if err != nil {
			announce(m.ThreadID, projectSaveError(err))
		} else if command == "/project_worker" {
			announce(m.ThreadID, "Worker linked: "+projectSessionLabel(session)+". New final replies from this session are visible to everyone in this topic.")
		} else {
			announce(m.ThreadID, "Worker unlinked.")
		}
	case "/project_unlink":
		if project.Binding == "" {
			return true
		}
		if err := b.removeProjectBinding(owner, project.ManagerMachine, NexusUnlink{
			Chat: project.Chat, Thread: project.Thread, Session: project.Manager, Binding: project.Binding,
		}); err != nil {
			announce(m.ThreadID, projectSaveError(err))
		} else {
			announce(m.ThreadID, "Project topic unlinked.")
		}
	default:
		if project.Binding == "" || strings.HasPrefix(text, "/") || m.MessageID <= 0 || st.privateAlfredSession(owner, project.Manager) {
			return true
		}
		target := project.target(token, chat, project.Manager, m.MessageID, b.now())
		materialRecorded := false
		if hasMaterial && b.projectDestinationCurrent(target) {
			if err := b.rememberNexusMaterial(ctx, target, item); err != nil {
				b.Log.Warn("telegram: could not record a Nexus material")
			} else {
				materialRecorded = true
			}
		}
		accepted := false
		err := b.Store.updateProjects(func(topics map[string]projectTopic) error {
			current := topics[key]
			if current.Binding != project.Binding || m.MessageID <= current.LastIn {
				return errProjectChanged
			}
			current.LastIn = m.MessageID
			topics[key] = current
			accepted = true
			return nil
		})
		if !accepted || err != nil {
			return true
		}
		if m.ReplyTo != nil && !hasMaterial {
			if ref, ok := b.Store.projectRef(m.Chat.ID, thread, m.ReplyTo.MessageID); ok && ref.QuestionText {
				b.handleQuestionText(ctx, m, ref, project.target(token, chat, ref.SessionID, m.MessageID, b.now()))
				return true
			}
		}
		if hasMaterial {
			text = item.text
			if text == "" {
				text = "A Telegram attachment was shared."
			}
		}
		prompt := b.projectPrompt(project, m, text)
		if hasMaterial {
			materialNote := "The Telegram attachment could not be recorded. Ask the owner to send it again if needed."
			if materialRecorded {
				materialNote = b.projectMaterialPrompt(ctx, project, target)
			}
			prompt = clipBytes(prompt, forwardTextMax-len(materialNote)-2) + "\n\n" + materialNote
		}
		request := MiniRequest{ID: newHubID(), Session: project.Manager, Text: clipBytes(prompt, forwardTextMax)}
		if err := b.rememberDocumentRoute(ctx, project, m.MessageID, request.ID); err != nil {
			b.Log.Warn("telegram: could not record a document route", "err", err)
		}
		target.project.confirmation = make(chan struct{})
		defer close(target.project.confirmation)
		if project.ManagerMachine == "" {
			target.nexusFirst = newNexusFirstReply(request.ID)
		}
		queued, err := b.sendProjectPrompt(ctx, project, request, target)
		if b.projectDestinationCurrent(target) {
			var markup *Markup
			if err == nil {
				markup = b.sessionMenuButton(Out{Target: target}, Ref{Machine: project.ManagerMachine, SessionID: project.Manager}).Markup
			}
			_, err = b.client(token).SendMessage(ctx, Send{ChatID: strconv.FormatInt(m.Chat.ID, 10), ThreadID: projectSendThread(project.Thread),
				Text: b.topicConfirmation(ctx, queued, err), Markup: markup, ReplyParameters: &ReplyParameters{MessageID: m.MessageID, AllowSendingWithoutReply: true}})
			if err != nil {
				b.Log.Warn("telegram: project confirmation failed", "err", err)
			}
		}
	}
	return true
}

func (b *Bridge) sendProjectPrompt(ctx context.Context, project projectTopic, request MiniRequest, target *PrivateTarget) (int64, error) {
	if project.ManagerMachine == "" {
		if _, err := b.boundLive(ctx, request.Session); err != nil {
			return 0, err
		}
		if !b.projectDestinationCurrent(target) {
			return 0, errProjectChanged
		}
		return b.forwardMini(ctx, request.Session, request.Text, request.ID, target)
	}
	ref := Ref{Machine: project.ManagerMachine, SessionID: project.Manager, SessionTitle: project.ManagerTitle, Kind: miniPromptKind}
	request.Topic, request.NexusFirst = true, true
	return b.sendRemoteMiniPrompt(ctx, request, ref, *target)
}

const nexusDeliveryKind = "nexus_delivery"

func (b *Bridge) topicDeliveryNotice(ctx context.Context, target *PrivateTarget) Out {
	line := ""
	if target.alfredPrivate {
		line = b.alfredThinkingLine(ctx)
	} else {
		line = b.topicConfirmation(ctx, 0, nil)
	}
	return Out{Target: target, Text: line, ReplyTo: target.ReplyTo(),
		AllowMissingReply: true, Expires: target.at.Add(replyOnceFor)}
}

func (b *Bridge) confirmQueuedProject(target *PrivateTarget, request string) {
	if target.project != nil {
		b.Out.Queue(b.topicDeliveryNotice(context.Background(), target))
	} else if b.Route != nil && b.routing() && b.Via() == target.holder {
		b.Route(HubMessage{ID: "delivered-" + request, Text: "Task delivered.", MiniRequest: request,
			MiniHolder: target.holder, NexusDelivered: true}, nil)
	}
}

var (
	errProjectChanged     = errors.New("the project topic changed")
	errProjectSessionUsed = errors.New("that session already belongs to a project topic")
)

func projectSaveError(err error) string {
	if errors.Is(err, errProjectSessionUsed) {
		return "That session already belongs to a project topic."
	}
	return "Could not save this project change. Try again."
}

func projectSessionUsed(topics map[string]projectTopic, owner, here, id string) bool {
	for key, topic := range topics {
		if key != here && topic.Owner == owner && topic.contains(id) {
			return true
		}
	}
	return false
}

func projectSessionLabel(session Live) string {
	if session.Title != "" {
		return session.Title
	}
	return session.ID
}

func (b *Bridge) projectPrompt(project projectTopic, m *Message, text string) string {
	var prompt strings.Builder
	fmt.Fprintf(&prompt, "[Telegram · %s · Manager]\n", strings.Join(strings.Fields(project.Name), " "))
	if len(project.Workers) > 0 {
		fmt.Fprintf(&prompt, "Project sessions: %s\n", strings.Join(slices.Sorted(maps.Keys(project.Workers)), ", "))
	}
	if m.ReplyTo != nil {
		id := b.Store.projectReply(m.Chat.ID, m.ThreadID, m.ReplyTo.MessageID)
		prompt.WriteString("Reply to")
		if id != "" {
			fmt.Fprintf(&prompt, " session %s", id)
		}
		if excerpt := strings.TrimSpace(m.ReplyTo.Text); excerpt != "" {
			fmt.Fprintf(&prompt, ": %q", clipBytes(excerpt, 1000))
		} else if id == "" {
			prompt.WriteString(" an earlier message")
		}
		prompt.WriteByte('\n')
	}
	prompt.WriteString("\n")
	prompt.WriteString(text)
	return prompt.String()
}

// ProjectWorkerTarget finds the one explicitly linked topic for a worker's
// new turn. Private Mini App turns are handled before this fallback.
func (b *Bridge) ProjectWorkerTarget(id string, at time.Time) *PrivateTarget {
	token, chat := b.Host.Bot()
	if token == "" || chat == "" || !b.Host.ChatOn() || b.routing() || b.Muted(id) {
		return nil
	}
	st := b.Store.Get()
	owner := miniCacheOwner(token, chat, st.PairedAt)
	for _, topic := range st.Projects {
		if worker, ok := topic.Workers[id]; ok && topic.Owner == owner && at.UnixMilli() >= worker.Since {
			return topic.target(token, chat, id, 0, time.UnixMilli(worker.Since))
		}
	}
	return nil
}

// ProjectTarget resolves a session's current durable Nexus binding. Before a
// worker sends model content over the computer link, it obtains the binding
// from its holder. The holder checks it again when the message arrives.
func (b *Bridge) ProjectTarget(ctx context.Context, id string, at time.Time) *PrivateTarget {
	if !b.Active() || b.Muted(id) {
		return nil
	}
	if b.routing() {
		if b.NexusLookup != nil {
			topic, ok := b.NexusLookup(ctx, id)
			if ok && topic.Binding != "" && at.UnixMilli() >= topic.Since {
				return &PrivateTarget{holder: b.Via(), nexusBinding: topic.Binding, at: time.UnixMilli(topic.Since)}
			}
		}
		return nil
	}
	token, owner, st, err := b.nexusOwner()
	if err != nil {
		return nil
	}
	for _, topic := range st.Projects {
		if topic.Owner == owner && topic.Manager == id && topic.ManagerMachine == "" && at.UnixMilli() >= topic.ManagerSince {
			return topic.target(token, st.ChatID, id, 0, time.UnixMilli(topic.ManagerSince))
		}
	}
	return b.ProjectWorkerTarget(id, at)
}

// ClaimProjectReply records which local turn the bound topic has heard.
// The holder deduplicates results routed by another computer.
func (b *Bridge) ClaimProjectReply(target *PrivateTarget, prompt int64) bool {
	if target.project == nil {
		return true
	}
	if !b.projectDestinationCurrent(target) {
		return false
	}
	dest := target.project
	key := topicKey(dest.chat, dest.thread)
	return b.Store.updateProjects(func(topics map[string]projectTopic) error {
		project := topics[key]
		if project.Binding != dest.binding {
			return errProjectChanged
		}
		if project.Manager == dest.session && project.ManagerMachine == "" {
			if prompt <= project.ManagerPrompt {
				return errProjectChanged
			}
			project.ManagerPrompt = prompt
		} else {
			worker, ok := project.Workers[dest.session]
			if !ok || prompt <= worker.LastPrompt {
				return errProjectChanged
			}
			worker.LastPrompt = prompt
			project.Workers[dest.session] = worker
		}
		topics[key] = project
		return nil
	}) == nil
}

func (b *Bridge) ClaimProjectWorkerReply(target *PrivateTarget, prompt int64) bool {
	return b.ClaimProjectReply(target, prompt)
}
