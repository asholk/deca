package telegram

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"
)

func missedAlfredFixture(t *testing.T) (*Bridge, time.Time) {
	t.Helper()
	b := pairedAlfred(t)
	at := time.Now().Truncate(time.Second)
	b.Now = func() time.Time { return at }
	b.since = at
	if err := b.Store.Update(func(s *State) { s.PairedAt = at.Add(-time.Hour).UnixMilli() }); err != nil {
		t.Fatal(err)
	}
	return b, at
}

func missedAlfredMessage(at time.Time, id int64, text string) *Message {
	return &Message{Chat: Chat{ID: 42, Type: "private"}, From: &User{ID: 42},
		MessageID: id, Date: at.Add(-10 * time.Minute).Unix(), Text: text}
}

func TestAlfredMissedTasksRemainUntilTheOwnerChooses(t *testing.T) {
	b, now := missedAlfredFixture(t)
	first, second := missedAlfredMessage(now, 81, "Check the queue"), missedAlfredMessage(now, 82, "Inspect delivery")
	for i, m := range []*Message{first, second} {
		u := Update{UpdateID: int64(i + 100), Message: m}
		entry, ok := b.missedAlfredTask(u)
		if !ok {
			t.Fatal("paired offline message was ignored")
		}
		if changed, err := b.Store.recordAlfredMissed(u.UpdateID, entry); err != nil || !changed {
			t.Fatalf("record: changed=%v err=%v", changed, err)
		}
		if changed, err := b.Store.recordAlfredMissed(u.UpdateID, entry); err != nil || changed {
			t.Fatalf("repeat: changed=%v err=%v", changed, err)
		}
	}
	// Reopen the holder's durable state before the owner confirms the retry.
	b.Store = OpenStore(filepath.Dir(b.Store.path))
	state := b.Store.Get()
	if state.Offset != 102 || len(state.AlfredMissed) != 2 {
		t.Fatalf("missed state count=%d offset=%d", len(state.AlfredMissed), state.Offset)
	}
	b.NexusMachine = func(string) string { return "test-host" }
	b.AlfredHome = func(_ context.Context, _ string, request AlfredRequest) (AlfredHome, error) {
		if request.Task != nil {
			return AlfredHome{Task: &AlfredTaskStatus{State: AlfredTaskUnknown}}, nil
		}
		return AlfredHome{Session: "alfred"}, nil
	}
	var sent []MiniRequest
	b.MiniForward = func(_ context.Context, _ string, request MiniRequest) (int64, error) {
		sent = append(sent, request)
		if len(sent) == 1 {
			return 0, errors.New("worker unavailable")
		}
		return 17, nil
	}
	task := state.AlfredMissed[1]
	q := &CallbackQuery{From: User{ID: 99}, Message: first, Data: alfredMissedPrefix + "run:" + task.ID}
	b.alfredMissedPress(t.Context(), q, func(string) {})
	if len(sent) != 0 {
		t.Fatal("another user resumed a missed task")
	}
	q.From.ID = 42
	b.alfredMissedPress(t.Context(), q, func(string) {})
	if len(b.Store.Get().AlfredMissed) != 2 {
		t.Fatal("a refused request was removed")
	}
	b.alfredMissedPress(t.Context(), q, func(string) {})
	b.alfredMissedPress(t.Context(), q, func(string) {})
	if len(sent) != 2 || sent[0].ID != task.ID || sent[1].ID != task.ID || sent[1].Text != second.Text {
		t.Fatalf("sent requests = %d, want one retried selection", len(sent))
	}
	if remaining := b.Store.Get().AlfredMissed; len(remaining) != 1 || remaining[0].Messages[0].MessageID != first.MessageID {
		t.Fatal("the unselected task was changed")
	}
}

func TestAlfredMissedEditCannotBecomeANewTask(t *testing.T) {
	b, now := missedAlfredFixture(t)
	b.NexusMachine = func(string) string { return "test-host" }
	target, owner := b.alfredMissedPair()
	request := newHubID()
	route := alfredPrivateRoute{
		alfredSession: alfredSession{Owner: owner, Machine: "test-host", Session: "alfred"},
		At:            now.Add(-15 * time.Minute).UnixMilli(), MessageID: 40,
		Card: &alfredTaskCard{MessageID: 41, State: AlfredTaskQueued, Editing: true},
	}
	if _, created, err := b.Store.createAlfredCard(request, route, target, ""); err != nil || !created {
		t.Fatalf("creating task card: %v", err)
	}
	m := missedAlfredMessage(now, 42, "Use the latest logs.")
	m.ReplyTo = &Message{Chat: m.Chat, MessageID: 41}
	entry, ok := b.missedAlfredTask(Update{Message: m})
	if !ok || entry.EditRequest != request {
		t.Fatalf("did not record exact edit intent: %+v", entry)
	}
	if _, err := b.Store.recordAlfredMissed(100, entry); err != nil {
		t.Fatal(err)
	}
	// The task can start and the edit button can disappear before recovery.
	if _, err := b.Store.changeAlfredCard(request, route, target, func(_ *alfredPrivateRoute, c *alfredTaskCard) {
		c.State, c.Editing = AlfredTaskRunning, false
	}); err != nil {
		t.Fatal(err)
	}
	b.Store = OpenStore(filepath.Dir(b.Store.path))
	b.AlfredHome = func(context.Context, string, AlfredRequest) (AlfredHome, error) {
		t.Fatal("an expired edit reached the worker")
		return AlfredHome{}, nil
	}
	b.MiniForward = func(context.Context, string, MiniRequest) (int64, error) {
		t.Fatal("a missed edit became a second task")
		return 0, nil
	}
	q := &CallbackQuery{From: User{ID: 42}, Message: m, Data: alfredMissedPrefix + "run:" + entry.ID}
	b.alfredMissedPress(t.Context(), q, func(string) {})
	if len(b.Store.Get().AlfredMissed) != 0 {
		t.Fatal("the terminal edit is still in the missed queue")
	}
}

func TestAlfredMissedTasksKeepMediaGroupsAndIgnoreCommands(t *testing.T) {
	b, now := missedAlfredFixture(t)
	b.pair = &pairing{started: now}
	for _, m := range []*Message{
		missedAlfredMessage(now, 3, "/project_create /tmp | Project"),
		missedAlfredMessage(now, 4, "123456"),
		{Chat: Chat{ID: -1, Type: "supergroup"}, From: &User{ID: 42}, MessageID: 5, Date: now.Add(-time.Hour).Unix(), Text: "Not private"},
	} {
		if _, ok := b.missedAlfredTask(Update{Message: m}); ok {
			t.Fatalf("captured a stale command, pairing code, or group message: %d", m.MessageID)
		}
	}
	for i := int64(6); i <= 7; i++ {
		m := missedAlfredMessage(now, i, "")
		m.MediaGroupID = "album"
		m.Photo = []PhotoSize{{FileID: "full"}}
		if i == 7 {
			m.Caption = "Compare both"
		}
		entry, ok := b.missedAlfredTask(Update{Message: m})
		if !ok {
			t.Fatal("missed photo was ignored")
		}
		if _, err := b.Store.recordAlfredMissed(i, entry); err != nil {
			t.Fatal(err)
		}
	}
	tasks := b.Store.Get().AlfredMissed
	if len(tasks) != 1 || len(tasks[0].Messages) != 2 || tasks[0].Messages[1].Caption != "Compare both" {
		t.Fatal("Telegram album was not retained as one choice")
	}
}

func TestAlfredMissedTaskIsNotAcknowledgedWhenStorageFails(t *testing.T) {
	b, now := missedAlfredFixture(t)
	b.Store.path = filepath.Join(t.TempDir(), "missing-parent", "telegram.json")
	// A directory blocks the atomic file rename on every supported OS.
	if err := b.Store.Update(func(s *State) { s.Offset = 81 }); err != nil {
		t.Fatal(err)
	}
	b.Store.path = filepath.Dir(b.Store.path)
	entry, ok := b.missedAlfredTask(Update{Message: missedAlfredMessage(now, 81, "Keep this task")})
	if !ok {
		t.Fatal("message was not classified as missed")
	}
	if _, err := b.Store.recordAlfredMissed(81, entry); err == nil {
		t.Fatal("a failed state write was accepted")
	}
	if got := b.Store.Get(); got.Offset != 81 || len(got.AlfredMissed) != 0 {
		t.Fatal("failed write advanced the durable cursor or retained its transient work")
	}
}

func TestAlfredDismissingMissedTaskClosesItsModelPicker(t *testing.T) {
	b, now := missedAlfredFixture(t)
	m := missedAlfredMessage(now, 83, "Check delivery")
	entry, ok := b.missedAlfredTask(Update{Message: m})
	if !ok {
		t.Fatal("paired offline message was ignored")
	}
	if _, err := b.Store.recordAlfredMissed(83, entry); err != nil {
		t.Fatal(err)
	}
	b.NexusMachine = func(string) string { return "test-host" }
	var starts int
	b.AlfredHome = func(_ context.Context, _ string, request AlfredRequest) (AlfredHome, error) {
		if request.Agent != "" {
			starts++
		}
		return AlfredHome{Models: []AlfredModel{{Agent: "codex", Model: "example", Label: "Example"}}}, nil
	}
	b.MiniForward = func(context.Context, string, MiniRequest) (int64, error) {
		t.Fatal("sent a dismissed task")
		return 0, nil
	}
	q := &CallbackQuery{From: User{ID: 42}, Message: m, Data: alfredMissedPrefix + "run:" + entry.ID}
	b.alfredMissedPress(t.Context(), q, func(string) {})
	if b.alfredDraft == nil || b.alfredDraft.recoveryID != entry.ID {
		t.Fatal("the model picker does not retain the recovery ID")
	}
	q.Data = alfredMissedPrefix + "drop:" + entry.ID
	b.alfredMissedPress(t.Context(), q, func(string) {})
	q.Data = "alfred:" + entry.ID + ":0"
	b.alfredPress(t.Context(), q, func() {})
	if starts != 0 || b.alfredDraft != nil || len(b.Store.Get().AlfredMissed) != 0 {
		t.Fatal("discarded work is still selectable")
	}
}
