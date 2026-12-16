package telegram

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/dspv/caprock/internal/store"
)

func pairedAlfred(t *testing.T) *Bridge {
	t.Helper()
	b := New(mediaTestHost{}, t.TempDir(), nil)
	b.AlfredComputer = "the main computer"
	if err := b.Store.Update(func(s *State) { s.ChatID = "42"; s.PairedAt = time.Now().Add(-time.Minute).UnixMilli() }); err != nil {
		t.Fatal(err)
	}
	return b
}

func TestAlfredPrivateRequiresModelApprovalAndReusesSession(t *testing.T) {
	b := pairedAlfred(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"ok":true,"result":true}`))
	}))
	defer server.Close()
	b.Base = server.URL
	b.NexusMachine = func(string) string { return "test-host" }
	var starts int
	b.AlfredHome = func(_ context.Context, machine string, req AlfredRequest) (AlfredHome, error) {
		if machine != "test-host" {
			t.Fatalf("unexpected machine %s", machine)
		}
		if req.Agent != "" {
			starts++
			if req.Agent != "codex" || req.Model != "example" {
				t.Fatalf("unexpected model: %+v", req)
			}
			return AlfredHome{Session: "alfred"}, nil
		}
		if req.Session == "alfred" {
			return AlfredHome{Session: "alfred"}, nil
		}
		return AlfredHome{Models: []AlfredModel{{Agent: "codex", Model: "example", Label: "Example"}}}, nil
	}
	var received []string
	b.MiniForward = func(_ context.Context, _ string, req MiniRequest) (int64, error) {
		if req.Session != "alfred" {
			t.Fatalf("unexpected target: %+v", req)
		}
		received = append(received, req.Text)
		return 0, nil
	}
	m := &Message{Chat: Chat{ID: 42, Type: "private"}, From: &User{ID: 42}, MessageID: 19, Text: "Check the DECA session."}
	b.handle(t.Context(), Update{Message: m})
	if starts != 0 || len(received) != 0 || b.alfredDraft == nil {
		t.Fatal("the task was sent before approval")
	}
	command := "alfred:" + b.alfredDraft.id + ":0"
	b.alfredPress(t.Context(), &CallbackQuery{From: User{ID: 99}, Message: m, Data: command}, func() {})
	if starts != 0 {
		t.Fatal("another account approved the launch")
	}
	b.alfredPress(t.Context(), &CallbackQuery{From: User{ID: 42}, Message: m, Data: command}, func() {})
	b.alfredPress(t.Context(), &CallbackQuery{From: User{ID: 42}, Message: m, Data: command}, func() {})
	m = &Message{Chat: m.Chat, From: m.From, MessageID: 20, Text: "Check the GameEngine session."}
	b.handle(t.Context(), Update{Message: m})
	if starts != 1 || len(received) != 2 || received[0] != "Check the DECA session." || received[1] != m.Text {
		t.Fatalf("starts = %d, received = %q", starts, received)
	}
}

func TestAlfredPrivateProjectCommandsDoNotReachAnAgent(t *testing.T) {
	b := pairedAlfred(t)
	b.NexusMachine = func(string) string { return "test-host" }
	var requests []AlfredProjectRequest
	b.AlfredHome = func(_ context.Context, machine string, req AlfredRequest) (AlfredHome, error) {
		if machine != "test-host" || req.Project == nil || req.Session != "" || req.Agent != "" {
			t.Fatalf("unexpected project request: %s %+v", machine, req)
		}
		requests = append(requests, *req.Project)
		return AlfredHome{Projects: []AlfredProject{{ID: 7, Name: "Project"}}}, nil
	}
	message := func(from int64, text string) {
		b.handle(t.Context(), Update{Message: &Message{Chat: Chat{ID: from, Type: "private"}, From: &User{ID: from}, Text: text}})
	}
	message(99, "/projects")
	message(42, "/projects@another_bot")
	message(42, "/project_create with no separator")
	message(42, "/projects")
	message(42, "/project_create /workspace | Project")
	message(42, "/project_rename 7 | Renamed Project")
	want := []AlfredProjectRequest{{Action: "list"}, {Action: "create", Parent: "/workspace", Name: "Project"}, {Action: "rename", ID: 7, Name: "Renamed Project"}}
	if !slices.Equal(requests, want) {
		t.Fatalf("project operations: %+v", requests)
	}
}

func TestAlfredPrivateKeepsOneAcknowledgementThroughTheReply(t *testing.T) {
	for _, mode := range []string{"early reply", "final is first", "same early and final reply"} {
		t.Run(mode, func(t *testing.T) { testAlfredPrivateAcceptance(t, mode) })
	}
}

func testAlfredPrivateAcceptance(t *testing.T, mode string) {
	t.Helper()
	b := pairedAlfred(t)
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "caprock.db"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := b.EnableAlfred(t.Context(), db.DB()); err != nil {
		t.Fatal(err)
	}
	for _, language := range []string{"en", "ru"} {
		var count int
		err := db.DB().QueryRowContext(t.Context(), `SELECT count(DISTINCT body) FROM telegram_alfred_copy WHERE event = ? AND language = ?`,
			alfredThinkingEvent, language).Scan(&count)
		if err != nil || count != 50 {
			t.Fatalf("%s acknowledgement variants: %d, %v", language, count, err)
		}
	}
	type call struct {
		Method    string
		MessageID int64 `json:"message_id"`
		Rich      struct {
			HTML string `json:"html"`
		} `json:"rich_message"`
		Send
	}
	posted := make(chan call, 8)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		message := call{Method: path.Base(r.URL.Path)}
		if err := json.NewDecoder(r.Body).Decode(&message); err != nil {
			t.Error(err)
		}
		posted <- message
		if message.Method == "sendRichMessage" {
			_, _ = w.Write([]byte(`{"ok":true,"result":{"message_id":18}}`))
		} else {
			_, _ = w.Write([]byte(`{"ok":true,"result":{"message_id":17}}`))
		}
	}))
	defer srv.Close()
	b.Base, b.Language = srv.URL, "ru"
	b.NexusMachine = func(string) string { return "test-host" }
	b.AlfredHome = func(context.Context, string, AlfredRequest) (AlfredHome, error) {
		return AlfredHome{Session: "alfred"}, nil
	}
	var forwarded MiniRequest
	b.MiniForward = func(_ context.Context, _ string, req MiniRequest) (int64, error) {
		forwarded = req
		return 7, nil
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	done := make(chan struct{})
	b.Out.Gap = time.Millisecond
	m := &Message{Chat: Chat{ID: 42, Type: "private"}, From: &User{ID: 42}, MessageID: 19, Text: "Check the queue."}
	b.handle(ctx, Update{Message: m})
	recorded := make(chan struct{})
	b.Out.mu.Lock()
	first := &b.Out.queue[0]
	remember := first.Sent
	first.Sent = func(m Message, err error) { remember(m, err); close(recorded) }
	b.Out.mu.Unlock()
	go func() { defer close(done); b.Out.Run(ctx) }()
	defer func() { cancel(); <-done }()
	readCall := func() call {
		t.Helper()
		select {
		case msg := <-posted:
			return msg
		case <-ctx.Done():
			t.Fatal(ctx.Err())
			return call{}
		}
	}
	msg := readCall()
	ack := b.Store.Get().AlfredRequests[forwarded.ID].Card.Thinking
	if msg.Method != "sendMessage" || msg.Text == "" || msg.Text != ack || msg.ChatID != "42" ||
		msg.ReplyParameters == nil || msg.ReplyParameters.MessageID != m.MessageID {
		t.Fatalf("unexpected queued task card: %+v", msg)
	}
	if !forwarded.Topic || forwarded.Session != "alfred" || forwarded.ID == "" {
		t.Fatalf("delivery receipt not requested: %+v", forwarded)
	}
	select {
	case <-recorded:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	notice := HubMessage{ID: "delivered-" + forwarded.ID, Text: "Task delivered.", MiniRequest: forwarded.ID, NexusDelivered: true}
	sender := Sender{ID: "test-host-device", Key: "test-host"}
	for range 2 {
		if id, err := b.HubPost(ctx, sender, notice); err != nil || id != 17 {
			t.Fatalf("start receipt = %d, %v", id, err)
		}
	}
	msg = readCall()
	if msg.Method != "editMessageText" || msg.Text != ack || msg.MessageID != 17 {
		t.Fatalf("start replaced the private acknowledgement: %+v", msg)
	}
	if mode == "early reply" {
		const handover = 7
		relay := HubMessage{ID: AlfredHandoverReplyID(forwarded.ID, handover), MiniRequest: forwarded.ID,
			AlfredHandoverID: handover, AlfredHandoverSession: "Beta", Text: "I opened the release notes."}
		if _, err := b.HubPost(ctx, Sender{ID: "other-device", Key: "other"}, relay); err == nil {
			t.Fatal("an unrelated worker supplied the hand-over reply")
		}
		for range 2 {
			if id, err := b.HubPost(ctx, sender, relay); err != nil || id != 18 {
				t.Fatalf("hand-over reply receipt = %d, %v", id, err)
			}
		}
		msg = readCall()
		if msg.Method != "sendRichMessage" || msg.ChatID != "42" || msg.ReplyParameters == nil || msg.ReplyParameters.MessageID != m.MessageID ||
			!strings.Contains(msg.Rich.HTML, relay.Text) || !strings.Contains(msg.Rich.HTML, relay.AlfredHandoverSession) ||
			b.Store.Get().AlfredRequests[forwarded.ID].Card.State != AlfredTaskRunning {
			t.Fatalf("hand-over reply lost its private origin or completed its card: %+v", msg)
		}
	}
	firstReply := HubMessage{ID: AlfredAcceptancePrefix + forwarded.ID, Text: "I am checking the queue.", MiniRequest: forwarded.ID, AlfredFirstReply: true}
	final := HubMessage{ID: AlfredFinalPrefix + forwarded.ID + "-0", Text: "Work completed.", MiniRequest: forwarded.ID}
	if mode == "same early and final reply" {
		firstReply.Text = final.Text
	}
	if mode != "final is first" {
		if _, err := b.HubPost(ctx, Sender{ID: "other-device", Key: "other"}, firstReply); err == nil {
			t.Fatal("an unrelated worker supplied the reply")
		}
		for range 2 {
			if id, err := b.HubPost(ctx, sender, firstReply); err != nil || id != 17 {
				t.Fatalf("first reply receipt = %d, %v", id, err)
			}
		}
		msg = readCall()
		confirmation, reply, _ := strings.Cut(msg.Text, "\n\n")
		if msg.Method != "editMessageText" || confirmation != ack || reply != firstReply.Text || msg.MessageID != 17 {
			t.Fatalf("first reply did not complete the existing acceptance: %+v", msg)
		}
	}
	wantID := int64(18)
	if mode == "same early and final reply" {
		wantID = 17
	}
	for range 2 {
		if id, err := b.HubPost(ctx, sender, final); err != nil || id != wantID {
			t.Fatalf("final receipt = %d, %v", id, err)
		}
	}
	if wantID == 18 {
		msg = readCall()
		if msg.Method != "sendRichMessage" || msg.ReplyParameters == nil || msg.ReplyParameters.MessageID != m.MessageID {
			t.Fatalf("final lost the original reply destination: %+v", msg)
		}
		if msg.Rich.HTML != miniRichReply("", final.Text) {
			t.Fatalf("final should contain the answer directly: %+v", msg)
		}
	}
	if mode == "final is first" {
		saved := b.Store.Get().AlfredRequests[forwarded.ID].Card
		if saved.FirstReply != "" {
			t.Fatal("final text was also stored on the task card")
		}
	}
	if b.Store.Get().AlfredRequests[forwarded.ID].Card.State != AlfredTaskDone {
		t.Fatal("final did not complete the existing card")
	}
	select {
	case duplicate := <-posted:
		t.Fatalf("duplicate notification: %+v", duplicate)
	default:
	}
}

func TestNexusHistoryLaunchIsReadOnlyAndBoundToPairedUser(t *testing.T) {
	b := pairedAlfred(t)
	b.LiveMini, b.MenuOnly, b.MiniURL = true, true, "https://example.test/telegram-sessions/#caprock="
	token, chat := b.Host.Bot()
	owner := miniCacheOwner(token, chat, b.Store.Get().PairedAt)
	if err := b.Store.updateProjects(func(topics map[string]projectTopic) error {
		topics["-100800:4"] = projectTopic{Owner: owner, Binding: "binding", Chat: -100800, Thread: 4, Name: "DECA", Manager: "deca", ManagerMachine: "test-host"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	b.MiniHistory = func(_ context.Context, machine, session string, _ int64) (MiniHistoryPage, error) {
		if machine != "test-host" || session != "deca" {
			t.Fatalf("wrong history destination: %s %s", machine, session)
		}
		return MiniHistoryPage{Messages: []MiniHistoryMessage{{Text: "one answer"}}}, nil
	}
	posted := func(body any) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(body)
		r := httptest.NewRequest(http.MethodPost, "https://example.test"+MiniLaunchPath, strings.NewReader(string(raw)))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		b.ServeMiniLaunch(w, r)
		return w
	}
	signed := func(user string) string {
		// Telegram signs the raw URL-decoded values in key order.
		auth := strconv.FormatInt(time.Now().Unix(), 10)
		values := url.Values{"auth_date": {auth}, "start_param": {"nexus_100800_4"}, "user": {user}}
		first := hmac.New(sha256.New, []byte("WebAppData"))
		_, _ = first.Write([]byte(token))
		mac := hmac.New(sha256.New, first.Sum(nil))
		_, _ = mac.Write([]byte("auth_date=" + auth + "\nstart_param=nexus_100800_4\nuser=" + user))
		values.Set("hash", hex.EncodeToString(mac.Sum(nil)))
		return values.Encode()
	}
	ownerInit := signed(`{"id":42}`)
	if w := posted(map[string]any{"init_data": signed(`{"id":99}`)}); w.Code != http.StatusUnauthorized {
		t.Fatalf("other user: %d", w.Code)
	}
	w := posted(map[string]any{"init_data": ownerInit})
	var launch struct {
		Grant    string      `json:"grant"`
		Session  miniSession `json:"session"`
		ReadOnly bool        `json:"read_only"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &launch); err != nil || w.Code != http.StatusOK || !launch.ReadOnly || launch.Session.Title != "DECA" {
		t.Fatalf("launch = %d %s", w.Code, w.Body)
	}
	if w := posted(map[string]any{"grant": launch.Grant, "history": launch.Session.History}); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "one answer") {
		t.Fatalf("history = %d %s", w.Code, w.Body)
	}
	if w := posted(map[string]any{"grant": launch.Grant, "prepare": launch.Session.History}); w.Code != http.StatusForbidden {
		t.Fatalf("prepare = %d", w.Code)
	}
	if w := posted(map[string]any{"init_data": ownerInit, "submit": map[string]int{"choice": 0}}); w.Code != http.StatusForbidden {
		t.Fatalf("submit = %d", w.Code)
	}
	if err := b.Store.updateProjects(func(topics map[string]projectTopic) error { delete(topics, "-100800:4"); return nil }); err != nil {
		t.Fatal(err)
	}
	if w := posted(map[string]any{"grant": launch.Grant, "history": launch.Session.History}); w.Code != http.StatusUnauthorized {
		t.Fatalf("stale grant = %d", w.Code)
	}
}
