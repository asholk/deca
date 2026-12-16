package telegram

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dspv/caprock/internal/store"
)

type projectTestHost struct{ mediaTestHost }

type nexusPeerTestHost struct{ projectTestHost }

func (nexusPeerTestHost) Bot() (string, string) { return "", "" }

func (projectTestHost) Session(_ context.Context, id string) (Live, bool) {
	return Live{ID: id, Title: id, Owned: id != "external", Alive: true}, id == "manager" || id == "worker" || id == "external"
}

func (projectTestHost) Sessions(context.Context) ([]Live, error) {
	return []Live{{ID: "manager", Title: "manager", Owned: true, Alive: true}}, nil
}

func TestNexusMigratesTopicBindingsOnce(t *testing.T) {
	dir := t.TempDir()
	legacy := OpenStore(dir)
	key := topicKey(-100800, 4)
	if err := legacy.updateProjects(func(topics map[string]projectTopic) error {
		topics[key] = projectTopic{Name: "DECA", Chat: -100800, Thread: 4, Manager: "manager"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(t.Context(), filepath.Join(dir, "caprock.db"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := legacy.OpenNexus(t.Context(), db.DB()); err != nil {
		t.Fatal(err)
	}
	if got := legacy.Get().Projects[key].Name; got != "DECA" {
		t.Fatalf("legacy topic = %q", got)
	}
	if err := legacy.updateProjects(func(topics map[string]projectTopic) error { delete(topics, key); return nil }); err != nil {
		t.Fatal(err)
	}
	reopened := OpenStore(dir)
	if err := reopened.OpenNexus(t.Context(), db.DB()); err != nil {
		t.Fatal(err)
	}
	if len(reopened.Get().Projects) != 0 {
		t.Fatal("an unlinked topic was imported again")
	}
}

func TestNexusPeerAcknowledgesQueuedTaskOnlyWhenItStarts(t *testing.T) {
	b := New(nexusPeerTestHost{}, t.TempDir(), nil)
	b.Via = func() string { return "holder" }
	b.ForwardMini = func(context.Context, string, string, string) (int64, error) { return 7, nil }
	var notices []HubMessage
	b.Route = func(message HubMessage, _ func(error)) { notices = append(notices, message) }
	req := MiniRequest{ID: newHubID(), Session: "manager", Text: "Run the checks", Topic: true}
	if queued, err := b.HubMiniPrompt(t.Context(), Sender{Key: "holder"}, req); err != nil || queued != 7 {
		t.Fatalf("queue result: %d, %v", queued, err)
	}
	if len(notices) != 0 {
		t.Fatalf("queued task was already acknowledged as delivered: %+v", notices)
	}
	b.ObserveMiniRequest("manager", req.ID, b.now())
	b.ObserveMiniRequest("manager", req.ID, b.now())
	if len(notices) != 1 || !notices[0].NexusDelivered || notices[0].MiniRequest != req.ID || notices[0].MiniHolder != "holder" {
		t.Fatalf("delivery acknowledgement: %+v", notices)
	}
}

func TestNexusRejectsPrivateAlfredBindingAndDelivery(t *testing.T) {
	b := pairedAlfred(t)
	b.Host = projectTestHost{}
	token, chat := b.Host.Bot()
	owner := miniCacheOwner(token, chat, b.Store.Get().PairedAt)
	if err := b.Store.Update(func(s *State) {
		s.AlfredSession = &alfredSession{Owner: owner, Session: "manager"}
		s.AlfredRequests = map[string]alfredPrivateRoute{"earlier": {alfredSession: alfredSession{Owner: owner, Session: "worker"}}}
	}); err != nil {
		t.Fatal(err)
	}
	for _, session := range []string{"manager", "worker"} {
		if _, err := b.BindNexus(t.Context(), "", NexusBinding{Chat: -100800, Name: "New", Session: session}); err == nil {
			t.Fatalf("private session %s was allowed into a topic", session)
		}
	}
	project := projectTopic{Owner: owner, Binding: "old-binding", Chat: -100800, Thread: 4, Name: "Old", Manager: "manager"}
	if err := b.Store.updateProjects(func(topics map[string]projectTopic) error {
		topics[topicKey(project.Chat, project.Thread)] = project
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	b.ForwardMini = func(context.Context, string, string, string) (int64, error) {
		t.Fatal("forum input reached the private session")
		return 0, nil
	}
	b.handleProjectMessage(t.Context(), &Message{Chat: Chat{ID: project.Chat, Type: "supergroup", IsForum: true},
		ThreadID: project.Thread, From: &User{ID: 42}, MessageID: 12, Text: "Group assignment"})
	if b.projectDestinationCurrent(project.target(token, chat, "manager", 12, b.now())) {
		t.Fatal("private result could be sent through the old binding")
	}
	if _, ok := b.historyTopic(b.Store.Get(), owner, topicSelector(project.Chat, project.Thread)); ok {
		t.Fatal("the old binding exposed private session history")
	}
}

func TestProjectTopicUsesOnlyTheManagerForOwnerTextAndReplies(t *testing.T) {
	var mu sync.Mutex
	var posted []Send
	var richReplies []string
	var created int
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/createForumTopic") {
			created++
			_, _ = fmt.Fprintf(w, `{"ok":true,"result":{"message_thread_id":%d}}`, 70+created)
			return
		}
		if strings.HasSuffix(r.URL.Path, "/sendRichMessage") {
			var reply struct {
				Send
				Rich struct{ HTML string } `json:"rich_message"`
			}
			if err := json.NewDecoder(r.Body).Decode(&reply); err != nil {
				t.Error(err)
			}
			posted = append(posted, reply.Send)
			richReplies = append(richReplies, reply.Rich.HTML)
			_, _ = w.Write([]byte(`{"ok":true,"result":{"message_id":60}}`))
			return
		}
		if !strings.HasSuffix(r.URL.Path, "/sendMessage") {
			t.Errorf("unexpected Telegram method: %s", r.URL.Path)
		}
		var message Send
		if err := json.NewDecoder(r.Body).Decode(&message); err != nil {
			t.Error(err)
		}
		posted = append(posted, message)
		_, _ = w.Write([]byte(`{"ok":true,"result":{"message_id":59}}`))
	}))
	defer fake.Close()
	snapshot := func() (int, Send) {
		mu.Lock()
		defer mu.Unlock()
		if len(posted) == 0 {
			return created, Send{}
		}
		return created, posted[len(posted)-1]
	}
	dir := t.TempDir()
	b := New(projectTestHost{}, dir, nil)
	b.Base = fake.URL
	if err := b.Store.Update(func(s *State) { s.ChatID, s.PairedAt = "42", 1 }); err != nil {
		t.Fatal(err)
	}
	var delivered []string
	b.ForwardMini = func(_ context.Context, session, text, request string) (int64, error) {
		delivered = append(delivered, session+"|"+text)
		b.ObserveMiniRequest(session, request, b.now())
		return 0, nil
	}
	send := func(chat, thread, author, message int64, text string, reply *Message) {
		b.handle(t.Context(), Update{Message: &Message{
			Chat: Chat{ID: chat, Type: "supergroup", IsForum: true, Title: "Workspace"}, ThreadID: thread,
			From: &User{ID: author}, MessageID: message, Text: text, ReplyTo: reply,
		}})
	}
	const group = int64(-100800)
	send(group, 0, 99, 1, "/project manager Unapproved", nil)
	send(group, 0, 42, 2, "/project external Unowned", nil)
	send(group, 0, 42, 3, "/project manager Design", nil)
	if count, last := snapshot(); count != 1 || last.ThreadID != 71 {
		t.Fatalf("topic creation: %d, %+v", count, last)
	}
	send(group, 71, 42, 4, "/project_worker worker", nil)
	local, listErr := b.NexusTopics("")
	if listErr != nil || len(local) != 1 || local[0].ChatTitle != "Workspace" || len(local[0].Workers) != 1 || local[0].Workers[0] != "worker" {
		t.Fatalf("local sidebar topics: %+v, %v", local, listErr)
	}
	send(group, 71, 99, 5, "ignore a group member", nil)
	send(group-1, 71, 42, 6, "ignore another group", nil)
	send(group, 72, 42, 7, "ignore another topic", nil)
	b.Store.Remember(Ref{GroupChat: group, ThreadID: 71, MessageID: 55, SessionID: "worker"})
	if _, exists := b.Store.Lookup(55); exists {
		t.Fatal("group reference leaked into private lookup")
	}
	send(group, 71, 42, 8, "Please review", &Message{MessageID: 55, Text: "Draft complete"})
	if _, last := snapshot(); last.Text != "Sir, task passed on." || last.ThreadID != 71 || last.ReplyParameters == nil || last.ReplyParameters.MessageID != 8 {
		t.Fatalf("topic task confirmation: %+v", last)
	}
	send(group, 71, 42, 8, "Please review", nil)
	if len(delivered) != 1 || !strings.HasPrefix(delivered[0], "manager|") || !strings.Contains(delivered[0], "Reply to session worker") || !strings.Contains(delivered[0], "Please review") {
		t.Fatalf("manager delivery: %v", delivered)
	}
	target := b.MiniResult("manager", b.now(), true)
	if target == nil || target.ReplyTo() != 8 {
		t.Fatalf("manager reply lost its destination: %+v", target)
	}
	if _, err := b.Out.deliver(t.Context(), Out{Target: target, Text: "Manager response", ReplyTo: target.ReplyTo(), AllowMissingReply: true}); err != nil {
		t.Fatal(err)
	}
	_, result := snapshot()
	if result.ChatID != "-100800" || result.ThreadID != 71 || result.ReplyParameters == nil || result.ReplyParameters.MessageID != 8 {
		t.Fatalf("result escaped its project topic: %+v", result)
	}
	b.Store = OpenStore(dir)
	worker := b.ProjectWorkerTarget("worker", time.Now())
	if worker == nil || !b.ClaimProjectWorkerReply(worker, 22) || b.ClaimProjectWorkerReply(worker, 22) {
		t.Fatal("worker was not restored or its turn was duplicated")
	}
	if _, err := b.Out.deliver(t.Context(), Out{Target: worker, Text: "Worker response"}); err != nil {
		t.Fatal(err)
	}
	if _, last := snapshot(); last.ChatID != "-100800" || last.ThreadID != 71 || last.Text != "Worker response" {
		t.Fatalf("worker's answer went to the wrong destination: %+v", last)
	}
	send(group, 71, 42, 9, "/project_unlink", nil)
	if _, err := b.Out.deliver(t.Context(), Out{Target: worker, Text: "Late worker response"}); err == nil {
		t.Fatal("a queued worker response was allowed after unlinking")
	}

	b.MiniPeers = func(context.Context) []MiniSession {
		return []MiniSession{{ID: "remote-manager", Machine: "test-host", MachineLabel: "the main computer", Title: "CameraManager"}}
	}
	var forwarded MiniRequest
	b.MiniForward = func(_ context.Context, machine string, req MiniRequest) (int64, error) {
		if machine != "test-host" {
			t.Fatalf("manager request went to %s", machine)
		}
		forwarded = req
		return 1, nil
	}
	send(group, 0, 42, 10, "/project CameraManager Cameras", nil)
	if count, last := snapshot(); count != 2 || last.ThreadID != 72 {
		t.Fatalf("remote manager topic creation: %d, %+v", count, last)
	}
	send(group, 72, 42, 11, "Please report status", nil)
	if _, last := snapshot(); last.Text != "Sir, task queued." || last.ThreadID != 72 || last.ReplyParameters == nil || last.ReplyParameters.MessageID != 11 {
		t.Fatalf("queued topic task confirmation: %+v", last)
	}
	if forwarded.Session != "remote-manager" || !forwarded.NexusFirst || len(forwarded.ID) != 24 || !strings.Contains(forwarded.Text, "Please report status") {
		t.Fatalf("remote manager request: %+v", forwarded)
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	b.Out.Gap = time.Millisecond
	go func() { defer close(done); b.Out.Run(ctx) }()
	defer func() { cancel(); <-done }()
	delivery := HubMessage{ID: "delivered-" + forwarded.ID, MiniRequest: forwarded.ID, Text: "Task delivered.", NexusDelivered: true}
	sender := Sender{ID: "test-host-device", Key: "test-host", Name: "the main computer"}
	if _, err := b.HubPost(ctx, sender, delivery); err != nil {
		t.Fatal(err)
	}
	if _, last := snapshot(); last.Text != "Sir, task passed on." || last.ThreadID != 72 || last.ReplyParameters == nil || last.ReplyParameters.MessageID != 11 {
		t.Fatalf("delivered queued task confirmation: %+v", last)
	}
	early := HubMessage{ID: nexusFirstReplyPrefix + forwarded.ID, MiniRequest: forwarded.ID, Text: "I opened the project."}
	if _, err := b.HubPost(ctx, Sender{ID: "unrelated", Key: "unrelated"}, early); err == nil {
		t.Fatal("an unrelated computer published the first reply")
	}
	for range 2 {
		if id, err := b.HubPost(ctx, sender, early); err != nil || id != 60 {
			t.Fatalf("first reply receipt = %d, %v", id, err)
		}
	}
	mu.Lock()
	count, last := len(richReplies), posted[len(posted)-1]
	var html string
	if count > 0 {
		html = richReplies[count-1]
	}
	mu.Unlock()
	if count != 1 || !strings.Contains(html, early.Text) || last.ChatID != "-100800" || last.ThreadID != 72 ||
		last.ReplyParameters == nil || last.ReplyParameters.MessageID != 11 {
		t.Fatalf("first reply was duplicated or lost its origin: %+v, %q, %d", last, html, count)
	}
	answer := HubMessage{ID: "manager-result", MiniRequest: forwarded.ID, Text: "Camera work is complete.", ParseMode: "HTML"}
	if _, err := b.HubPost(ctx, Sender{ID: "unrelated", Key: "unrelated"}, answer); err == nil {
		t.Fatal("an unrelated computer published a remote manager reply")
	}
	id, err := b.HubPost(ctx, sender, answer)
	if err != nil {
		t.Fatal(err)
	}
	if _, last := snapshot(); last.ThreadID != 72 || last.ChatID != "-100800" || last.ReplyParameters == nil || last.ReplyParameters.MessageID != 11 || last.Text != answer.Text {
		t.Fatalf("remote manager's reply went to the wrong destination: %+v", last)
	}
	if got := b.Store.projectReply(group, 72, id); got != "remote-manager" {
		t.Fatalf("remote manager attribution = %q", got)
	}
	if _, ok := b.lastMiniSession(); ok {
		t.Fatal("remote project result set the private status destination")
	}
	b.NexusMachine = func(name string) string {
		if name == "the main computer" {
			return "test-host"
		}
		return ""
	}
	b.NexusAgent = func(_ context.Context, machine string, req NexusAgentRequest) (string, error) {
		if machine != "test-host" {
			t.Fatalf("started a Nexus agent on %q", machine)
		}
		switch {
		case req.Resume == "remote-manager":
			return "resumed-manager", nil
		case req.Project == "Build":
			return "build-manager", nil
		default:
			t.Fatalf("unexpected start request: %+v", req)
			return "", nil
		}
	}
	send(group, 72, 42, 12, "/project_resume", nil)
	send(group, 0, 42, 13, "/project_new the main computer | Build", nil)
	list, err := b.NexusTopics("test-host")
	if err != nil || len(list) != 2 || list[0].Session != "build-manager" || list[0].Thread != 73 ||
		list[1].Session != "resumed-manager" || list[1].Thread != 72 {
		t.Fatalf("Nexus manager bindings: %+v, %v", list, err)
	}
	if foreign, err := b.NexusTopics("unrelated"); err != nil || len(foreign) != 0 {
		t.Fatalf("foreign bindings: %+v, %v", foreign, err)
	}
}

func TestNexusBindsExistingGeneralWithoutCreatingATopic(t *testing.T) {
	b := New(projectTestHost{}, t.TempDir(), nil)
	const chat = int64(-100800)
	token, ownerChat := b.Host.Bot()
	if err := b.Store.Update(func(s *State) { s.ChatID, s.PairedAt = ownerChat, 1 }); err != nil {
		t.Fatal(err)
	}
	owner := miniCacheOwner(token, ownerChat, 1)
	if err := b.Store.updateProjects(func(topics map[string]projectTopic) error {
		topics[topicKey(chat, 7)] = projectTopic{Owner: owner, Binding: "existing", Chat: chat, Thread: 7, Manager: "worker"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	topic, err := b.BindNexus(t.Context(), "", NexusBinding{Chat: chat, Thread: generalProjectThread, Session: "manager"})
	if err != nil || topic.Thread != 1 || topic.Name != "General" {
		t.Fatalf("General binding = %+v, %v", topic, err)
	}
	if _, err := b.BindNexus(t.Context(), "", NexusBinding{Chat: chat - 1, Thread: generalProjectThread, Session: "manager"}); err == nil {
		t.Fatal("bound a group with no existing owner link")
	}
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/sendMessage") {
			t.Errorf("unexpected Telegram request: %s", r.URL.Path)
		}
		var send Send
		if err := json.NewDecoder(r.Body).Decode(&send); err != nil || send.ThreadID != 0 {
			t.Errorf("General reply used a forum thread: %+v, %v", send, err)
		}
		_, _ = w.Write([]byte(`{"ok":true,"result":{"message_id":50}}`))
	}))
	defer fake.Close()
	b.Base = fake.URL
	var delivered string
	b.ForwardMini = func(_ context.Context, session, text, request string) (int64, error) {
		delivered = session
		b.ObserveMiniRequest(session, request, b.now())
		return 0, nil
	}
	b.handle(t.Context(), Update{Message: &Message{
		Chat: Chat{ID: chat, Type: "supergroup", IsForum: true},
		From: &User{ID: 42}, MessageID: 45, Text: "General task",
	}})
	if delivered != "manager" {
		t.Fatalf("General task went to %q", delivered)
	}
	target := b.MiniResult("manager", b.now(), true)
	if target == nil {
		t.Fatal("no reply destination for General")
	}
	if _, err := b.Out.deliver(t.Context(), Out{Target: target, Text: "Reply in General"}); err != nil {
		t.Fatal(err)
	}
}

func TestNexusGeneralRoutesSameMessageIDInTwoGroupsIndependently(t *testing.T) {
	b := pairedAlfred(t)
	b.Host = projectTestHost{}
	b.MiniPeers = func(context.Context) []MiniSession {
		return []MiniSession{{ID: "second", Machine: "test-host", Title: "General Support"}}
	}
	var forwarded MiniRequest
	b.MiniForward = func(_ context.Context, machine string, req MiniRequest) (int64, error) {
		if machine != "test-host" {
			t.Fatalf("remote manager machine: %s", machine)
		}
		forwarded = req
		return 0, nil
	}
	var mu sync.Mutex
	var sent []Send
	bot := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/sendMessage") {
			t.Errorf("unexpected Telegram method: %s", r.URL.Path)
		}
		var message Send
		if err := json.NewDecoder(r.Body).Decode(&message); err != nil {
			t.Error(err)
		}
		mu.Lock()
		defer mu.Unlock()
		sent = append(sent, message)
		_, _ = fmt.Fprintf(w, `{"ok":true,"result":{"message_id":%d}}`, len(sent))
	}))
	defer bot.Close()
	b.Base = bot.URL
	const first, second = int64(-100800), int64(-100801)
	token, chat := b.Host.Bot()
	owner := miniCacheOwner(token, chat, b.Store.Get().PairedAt)
	if err := b.Store.updateProjects(func(topics map[string]projectTopic) error {
		topics[topicKey(first, 1)] = projectTopic{Chat: first, Thread: 1, Owner: owner, Binding: "first", Manager: "manager"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var local string
	b.ForwardMini = func(_ context.Context, session, _ string, request string) (int64, error) {
		local = session
		b.ObserveMiniRequest(session, request, b.now())
		return 0, nil
	}
	message := func(chat, thread, id int64, text string) {
		b.handle(t.Context(), Update{Message: &Message{
			Chat: Chat{ID: chat, Type: "supergroup", IsForum: true}, From: &User{ID: 42},
			MessageID: id, ThreadID: thread, Text: text,
		}})
	}
	message(second, 0, 29, "/project_manager [NEXUS] General Support")
	message(first, 0, 30, "First group task")
	message(second, 1, 30, "Second group task")
	if local != "manager" || forwarded.Session != "second" || !strings.Contains(forwarded.Text, "Second group task") {
		t.Fatalf("group routing: local %q, remote %+v", local, forwarded)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(sent) != 3 || sent[1].ChatID != "-100800" || sent[2].ChatID != "-100801" || sent[1].ThreadID != 0 || sent[2].ThreadID != 0 {
		t.Fatalf("General confirmations: %+v", sent)
	}
}
