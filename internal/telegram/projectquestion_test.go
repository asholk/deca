package telegram

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path"
	"testing"
	"time"
)

func TestProjectQuestionRequiresOwnerAndCurrentDialog(t *testing.T) {
	b := New(projectTestHost{}, t.TempDir(), nil)
	b.Base = telegramQuestionTestServer(t, nil)
	const group, thread, message = -100800, 4, 17
	projectQuestionTestBinding(t, b, group, thread, "")

	answered := 0
	b.MiniAnswer = func(id, prompt string, option int) error {
		if id != "manager" || prompt != "prompt" || option != 1 {
			t.Fatalf("unexpected answer: %q, %q, %d", id, prompt, option)
		}
		answered++
		return nil
	}
	update := Update{CallbackQuery: &CallbackQuery{
		ID: "press", From: User{ID: 99}, Data: "q:1",
		Message: &Message{Chat: Chat{ID: group, Type: "supergroup", IsForum: true}, ThreadID: thread, MessageID: message},
	}}
	b.Store.Remember(Ref{GroupChat: group, ThreadID: thread, MessageID: message, SessionID: "manager", PromptID: "prompt", ProjectBinding: "previous"})
	b.handle(t.Context(), update)
	update.CallbackQuery.From.ID = 42
	b.handle(t.Context(), update)
	b.Store.Remember(Ref{GroupChat: group, ThreadID: thread, MessageID: message, SessionID: "manager", PromptID: "prompt", ProjectBinding: "current"})
	update.CallbackQuery.From.ID = 99
	b.handle(t.Context(), update)
	if answered != 0 {
		t.Fatal("foreign owner or expired binding was actionable")
	}
	update.CallbackQuery.From.ID = 42
	b.handle(t.Context(), update)
	b.handle(t.Context(), update)
	if answered != 1 {
		t.Fatalf("accepted answer count = %d, want one", answered)
	}
}

func TestProjectQuestionTextDoesNotTurnAStaleReplyIntoANewTask(t *testing.T) {
	b := New(projectTestHost{}, t.TempDir(), nil)
	b.Base = telegramQuestionTestServer(t, nil)
	const group, thread, message = -100800, 4, 17
	projectQuestionTestBinding(t, b, group, thread, "")
	answered := 0
	b.MiniTextAnswer = func(id, prompt, words string) error {
		if id != "manager" || prompt != "prompt" || words != "Lime green" {
			t.Fatalf("unexpected answer: %q, %q, %q", id, prompt, words)
		}
		answered++
		return nil
	}
	forwarded := 0
	b.ForwardMini = func(context.Context, string, string, string) (int64, error) {
		forwarded++
		return 0, nil
	}
	b.Store.Remember(Ref{GroupChat: group, ThreadID: thread, MessageID: message, SessionID: "manager", PromptID: "prompt",
		ProjectBinding: "current", QuestionText: true})
	reply := &Message{
		Chat: Chat{ID: group, Type: "supergroup", IsForum: true}, From: &User{ID: 42},
		ThreadID: thread, MessageID: 18, ReplyTo: &Message{MessageID: message}, Text: "Lime green",
	}
	b.handle(t.Context(), Update{Message: reply})
	reply.MessageID++
	b.handle(t.Context(), Update{Message: reply})
	if answered != 1 || forwarded != 0 {
		t.Fatalf("answers %d, new tasks %d; expected one answer and no new task", answered, forwarded)
	}
}

func TestRemoteNexusQuestionUsesBindingAndFinishesInItsTopic(t *testing.T) {
	b := New(projectTestHost{}, t.TempDir(), nil)
	sent := make(chan Send, 3)
	b.Base = telegramQuestionTestServer(t, func(send Send) { sent <- send })
	const group, thread = -100801, 5
	projectQuestionTestBinding(t, b, group, thread, "worker-key")

	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	b.Out.Gap = time.Millisecond
	go func() { defer close(done); b.Out.Run(ctx) }()
	defer func() { cancel(); <-done }()

	sender := Sender{ID: "worker-device", Key: "worker-key", Name: "Worker"}
	question := HubMessage{
		ID: "question", NexusSession: "manager", NexusBinding: "old", Text: "What color?",
		Buttons: [][]HubButton{{{Text: "Blue", Action: "q:0"}, {Text: "Approve", Action: ActApprove}}},
	}
	if _, err := b.HubPost(ctx, sender, question); err == nil {
		t.Fatal("remote holder accepted a stale binding")
	}
	question.NexusBinding = "current"
	message, err := b.HubPost(ctx, sender, question)
	if err != nil {
		t.Fatal(err)
	}
	if len(sent) != 1 {
		t.Fatalf("question sent %d times", len(sent))
	}
	send := <-sent
	buttons, err := json.Marshal(send.ReplyMarkup)
	var markup Markup
	if err != nil || json.Unmarshal(buttons, &markup) != nil || send.ChatID != "-100801" || send.ThreadID != thread ||
		len(markup.InlineKeyboard) != 1 || len(markup.InlineKeyboard[0]) != 1 ||
		markup.InlineKeyboard[0][0].CallbackData != "h:0" {
		t.Fatalf("question routed incorrectly: %+v, buttons %s", send, buttons)
	}
	update := Update{CallbackQuery: &CallbackQuery{
		ID: "press", From: User{ID: 42}, Data: "h:0",
		Message: &Message{Chat: Chat{ID: group, Type: "supergroup", IsForum: true}, ThreadID: thread, MessageID: message},
	}}
	b.handle(ctx, update)
	presses := b.HubPresses(ctx, sender, 0)
	if len(presses) != 1 || presses[0].Action != "q:0" || presses[0].ID != question.ID {
		t.Fatalf("wrong remote press: %+v", presses)
	}
	if err := b.HubResult(ctx, sender, HubResult{ID: question.ID, Label: "Answered"}); err != nil {
		t.Fatal(err)
	}
	b.handle(ctx, update)
	if presses := b.HubPresses(ctx, sender, 0); len(presses) != 0 {
		t.Fatalf("a consumed button queued another press: %+v", presses)
	}
	final := HubMessage{ID: "final-1", NexusSession: "manager", NexusBinding: "current", Text: "Work complete"}
	posted, err := b.HubPost(ctx, sender, final)
	if err != nil {
		t.Fatal(err)
	}
	if repeated, err := b.HubPost(ctx, sender, final); err != nil || repeated != posted || len(sent) != 1 {
		t.Fatalf("final was sent again: id %d, error %v, sends %d", repeated, err, len(sent))
	}
}

func TestRemoteFinalIsSentOnceAfterCallerCancels(t *testing.T) {
	b := New(projectTestHost{}, t.TempDir(), nil)
	sent := make(chan Send, 4)
	b.Base = telegramQuestionTestServer(t, func(send Send) { sent <- send })
	projectQuestionTestBinding(t, b, -100801, 5, "worker-key")
	sender := Sender{ID: "worker-device", Key: "worker-key"}
	final := HubMessage{ID: "final-retry", NexusSession: "manager", NexusBinding: "current", Text: "Completed"}
	type result struct {
		id  int64
		err error
	}
	first, second := make(chan result, 1), make(chan result, 1)
	requestCtx, cancelReq := context.WithCancel(t.Context())
	defer cancelReq()
	go func() {
		id, err := b.HubPost(requestCtx, sender, final)
		first <- result{id, err}
	}()
	deadline := time.Now().Add(2 * time.Second)
	for b.Out.Pending() == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if b.Out.Pending() != 1 {
		t.Fatal("original request never queued its answer")
	}
	cancelReq()
	go func() {
		id, err := b.HubPost(t.Context(), sender, final)
		second <- result{id, err}
	}()
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	b.Out.Gap = time.Millisecond
	go func() { defer close(done); b.Out.Run(ctx) }()
	defer func() { cancel(); <-done }()
	for _, result := range []chan result{first, second} {
		select {
		case got := <-result:
			if got.id != 50 || got.err != nil {
				t.Fatalf("wrong receipt: %+v", got)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("no receipt for final answer")
		}
	}
	if len(sent) != 1 {
		t.Fatalf("sent %d messages for one final answer", len(sent))
	}
}

func projectQuestionTestBinding(t *testing.T, b *Bridge, group, thread int64, machine string) {
	t.Helper()
	token, chat := b.Host.Bot()
	if err := b.Store.Update(func(s *State) { s.ChatID, s.PairedAt = chat, 1 }); err != nil {
		t.Fatal(err)
	}
	if err := b.Store.updateProjects(func(topics map[string]projectTopic) error {
		topics[topicKey(group, thread)] = projectTopic{
			Owner: miniCacheOwner(token, chat, 1), Binding: "current", Chat: group, Thread: thread,
			Manager: "manager", ManagerMachine: machine,
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func telegramQuestionTestServer(t *testing.T, onSend func(Send)) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch path.Base(r.URL.Path) {
		case "sendMessage", "sendRichMessage":
			var send Send
			if err := json.NewDecoder(r.Body).Decode(&send); err != nil {
				t.Error(err)
			}
			if onSend != nil {
				onSend(send)
			}
			_, _ = w.Write([]byte(`{"ok":true,"result":{"message_id":50}}`))
		case "editMessageReplyMarkup", "answerCallbackQuery":
			_, _ = w.Write([]byte(`{"ok":true,"result":true}`))
		default:
			t.Errorf("unexpected Telegram request: %s", r.URL.Path)
		}
	}))
	t.Cleanup(server.Close)
	return server.URL
}
