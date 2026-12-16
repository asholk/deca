package telegram

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type alfredWorkerTestHost struct{ mediaTestHost }

func (alfredWorkerTestHost) Bot() (string, string) { return "", "" }

func (alfredWorkerTestHost) Session(context.Context, string) (Live, bool) {
	return Live{Owned: true, Alive: true}, true
}

func TestAlfredPrivateRouteSurvivesBridgeRestart(t *testing.T) {
	now := time.Now().Truncate(time.Millisecond)
	dir := t.TempDir()
	holderDir, workerDir := filepath.Join(dir, "holder"), filepath.Join(dir, "worker")
	holderKey, workerKey := "holder", "worker"
	workerSender := Sender{ID: "worker-device", Key: workerKey}
	newHolder := func() *Bridge {
		b := New(mediaTestHost{}, holderDir, nil)
		b.AlfredComputer = "the main computer"
		b.Now = func() time.Time { return now }
		return b
	}
	var routed HubMessage
	newWorker := func() *Bridge {
		b := New(alfredWorkerTestHost{}, workerDir, nil)
		b.Now = func() time.Time { return now }
		b.Via = func() string { return holderKey }
		b.Route = func(m HubMessage, _ func(error)) { routed = m }
		b.ForwardMini = func(context.Context, string, string, string) (int64, error) { return 0, nil }
		return b
	}
	holder, worker := newHolder(), newWorker()
	token, chat := holder.Host.Bot()
	pairedAt := now.Add(-time.Hour).UnixMilli()
	owner := miniCacheOwner(token, chat, pairedAt)
	if err := holder.Store.Update(func(s *State) {
		s.ChatID, s.PairedAt = chat, pairedAt
	}); err != nil {
		t.Fatal(err)
	}
	sender := Sender{ID: "holder-device", Key: holderKey}
	var forwarded MiniRequest
	holder.MiniForward = func(ctx context.Context, machine string, req MiniRequest) (int64, error) {
		if machine != workerKey {
			t.Fatalf("unexpected worker: %q", machine)
		}
		forwarded = req
		return worker.HubMiniPrompt(ctx, sender, req)
	}
	draft := &alfredDraft{
		id: newHubID(), owner: owner, machine: workerKey,
		target: PrivateTarget{token: token, chat: chat, messageID: 19, at: now},
		items:  []fwdItem{{text: "Check the queue."}},
	}
	holder.sendAlfredTask(t.Context(), draft, "alfred")
	if !forwarded.AlfredPrivate || forwarded.ID != draft.id || forwarded.Session != "alfred" {
		t.Fatalf("unexpected private task: %+v", forwarded)
	}
	started := now.Add(time.Second)
	worker.ObserveMiniPrompt("alfred", forwarded.ID, 10, started)

	// Reopen both bridge state files with no in-memory Mini App requests.
	now = now.Add(14 * 24 * time.Hour)
	holder, worker = newHolder(), newWorker()
	if worker.RecoverAlfredResult("alfred", 11) != nil {
		t.Fatal("an unrelated prompt took the reply route")
	}
	holderKey = "other-holder"
	if worker.RecoverAlfredResult("alfred", 10) != nil {
		t.Fatal("a replacement holder inherited the reply route")
	}
	holderKey = sender.Key
	target := worker.RecoverAlfredResult("alfred", 10)
	if target == nil || !target.PromptAt().Equal(started) {
		t.Fatalf("did not recover the original prompt: %+v", target)
	}
	if retry := newWorker().RecoverAlfredResult("alfred", 10); retry == nil || retry.request != target.request {
		t.Fatal("the worker lost the route before the reply could enter the outbox")
	}
	worker.DeliverMiniResult(Out{Target: target, Text: "The queue is empty.", DeliveryKey: "final-alfred-test"}, target.ReplyRef("alfred", ""), nil)
	if routed.MiniRequest != forwarded.ID || routed.MiniHolder != sender.Key || routed.Text != "The queue is empty." {
		t.Fatalf("wrong routed result: %+v", routed)
	}
	if _, err := holder.HubPost(t.Context(), Sender{Key: "other-worker"}, routed); !errors.Is(err, errHubUnknown) {
		t.Fatalf("unrelated worker should be rejected, got %v", err)
	}
	pending, ok := holder.restoreAlfredRequest(forwarded.ID)
	if !ok || !holder.alfredPrivateTargetCurrent(pending) || pending.target.ReplyTo() != draft.target.messageID {
		t.Fatalf("did not restore the holder's original private message: %+v", pending)
	}
	type telegramPost struct {
		Send
		Rich struct {
			HTML string `json:"html"`
		} `json:"rich_message"`
	}
	posted := make(chan telegramPost, 2)
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var message telegramPost
		if err := json.NewDecoder(r.Body).Decode(&message); err != nil {
			t.Error(err)
		}
		posted <- message
		_, _ = w.Write([]byte(`{"ok":true,"result":{"message_id":21}}`))
	}))
	defer api.Close()
	holder.Base = api.URL
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	stopped := make(chan struct{})
	go func() { defer close(stopped); holder.Out.Run(ctx) }()
	defer func() { cancel(); <-stopped }()
	if id, err := holder.HubPost(ctx, workerSender, routed); err != nil || id != 21 {
		t.Fatalf("could not post the recovered reply: %d, %v", id, err)
	}
	// The private receipt remains authoritative even if the bounded reply
	// references aged out before the computer could retry.
	if err := holder.Store.Update(func(s *State) { s.Refs = nil }); err != nil {
		t.Fatal(err)
	}
	restarted := newHolder()
	restarted.Base = api.URL
	restartedStopped := make(chan struct{})
	go func() { defer close(restartedStopped); restarted.Out.Run(ctx) }()
	defer func() { cancel(); <-restartedStopped }()
	if id, err := restarted.HubPost(ctx, workerSender, routed); err != nil || id != 21 {
		t.Fatalf("could not recover the delivery receipt: %d, %v", id, err)
	}
	select {
	case message := <-posted:
		if message.ChatID != chat || message.ReplyParameters == nil || message.ReplyParameters.MessageID != draft.target.messageID ||
			!strings.Contains(message.Text+message.Rich.HTML, routed.Text) {
			t.Fatalf("wrong reply to the owner: %+v", message)
		}
	default:
		t.Fatal("the recovered reply was never posted")
	}
	select {
	case duplicate := <-posted:
		t.Fatalf("the recovered reply was posted twice: %+v", duplicate)
	default:
	}
	if err := holder.Store.Update(func(s *State) { s.PairedAt = now.UnixMilli() }); err != nil {
		t.Fatal(err)
	}
	if _, err := holder.HubPost(t.Context(), workerSender, routed); !errors.Is(err, errHubUnknown) {
		t.Fatalf("new pairing should be rejected, got %v", err)
	}
}

func TestAlfredQueuedPrivateRequestsSurviveWorkerRestart(t *testing.T) {
	dir := t.TempDir()
	now := time.Now().Truncate(time.Millisecond)
	sender := Sender{ID: "holder-device", Key: "holder"}
	newWorker := func() *Bridge {
		b := New(alfredWorkerTestHost{}, dir, nil)
		b.Now = func() time.Time { return now }
		b.Via = func() string { return sender.Key }
		b.Route = func(HubMessage, func(error)) {}
		b.ForwardMini = func(context.Context, string, string, string) (int64, error) { return 7, nil }
		return b
	}
	worker := newWorker()
	first, second := newHubID(), newHubID()
	for _, id := range []string{first, second} {
		req := MiniRequest{ID: id, Session: "alfred", Text: "Check the queue.", AlfredPrivate: true}
		if queued, err := worker.HubMiniPrompt(t.Context(), sender, req); queued == 0 || err != nil {
			t.Fatalf("private request was not queued: %d, %v", queued, err)
		}
	}
	now = now.Add(21 * 24 * time.Hour)
	worker = newWorker()
	worker.ObserveMiniPrompt("other-session", first, 9, now)
	worker.ObserveMiniPrompt("alfred", newHubID(), 10, now)
	if worker.RecoverAlfredResult("other-session", 9) != nil || worker.RecoverAlfredResult("alfred", 10) != nil {
		t.Fatal("an unrelated prompt inherited a queued reply route")
	}
	worker.ObserveMiniPrompt("alfred", first, 11, now)
	worker.ObserveMiniPrompt("alfred", second, 12, now.Add(time.Millisecond))
	worker = newWorker()
	target1 := worker.RecoverAlfredResult("alfred", 11)
	target2 := worker.RecoverAlfredResult("alfred", 12)
	if target1 == nil || target1.request != first || target2 == nil || target2.request != second {
		t.Fatalf("queued replies were not tied to their own prompts: %+v, %+v", target1, target2)
	}
	now = now.Add(30 * 24 * time.Hour)
	if worker.RecoverAlfredResult("alfred", 11) == nil {
		t.Fatal("a long-running private request lost its reply route")
	}
	worker.ForwardMini = func(context.Context, string, string, string) (int64, error) {
		t.Fatal("an accepted request was typed twice")
		return 0, nil
	}
	retry := MiniRequest{ID: first, Session: "alfred", Text: "Check the queue.", AlfredPrivate: true}
	if queued, err := worker.HubMiniPrompt(t.Context(), sender, retry); queued != 7 || err != nil {
		t.Fatalf("queued receipt did not survive restart: %d, %v", queued, err)
	}
}

func TestAlfredDoesNotConfirmAnUnsubmittedTerminalPaste(t *testing.T) {
	dir := t.TempDir()
	sender := Sender{Key: "holder"}
	newWorker := func() *Bridge {
		b := New(alfredWorkerTestHost{}, dir, nil)
		b.Via = func() string { return sender.Key }
		b.Route = func(HubMessage, func(error)) {}
		return b
	}
	const session = "alfred"
	req := MiniRequest{ID: newHubID(), Session: session, Text: "Check the queue.", AlfredPrivate: true}
	worker := newWorker()
	worker.ForwardMini = func(_ context.Context, id, text, request string) (int64, error) {
		if err := worker.RecordAlfredTyping(id, request, text, worker.now()); err != nil {
			t.Fatal(err)
		}
		return 0, errors.New("terminal disappeared before Enter")
	}
	if _, err := worker.HubMiniPrompt(t.Context(), sender, req); err == nil {
		t.Fatal("an unsent request was falsely confirmed")
	}
	worker = newWorker()
	worker.ForwardMini = func(context.Context, string, string, string) (int64, error) {
		t.Fatal("the uncertain request was automatically typed again")
		return 0, nil
	}
	if _, err := worker.HubMiniPrompt(t.Context(), sender, req); err == nil {
		t.Fatal("an ambiguous terminal handoff was falsely confirmed after restart")
	}
	worker.ObserveMiniPrompt(session, req.ID, 10, worker.now())
	if _, err := worker.HubMiniPrompt(t.Context(), sender, req); err != nil {
		t.Fatalf("the confirmed prompt did not resolve acceptance: %v", err)
	}
}

func TestAlfredPrivateTurnDoesNotConsumeAnotherMiniRoute(t *testing.T) {
	now := time.Now()
	worker := New(alfredWorkerTestHost{}, t.TempDir(), nil)
	worker.Now = func() time.Time { return now }
	worker.Via = func() string { return "holder" }
	worker.Route = func(HubMessage, func(error)) {}
	worker.ForwardMini = func(context.Context, string, string, string) (int64, error) { return 0, nil }
	sender := Sender{Key: "holder"}
	const session = "alfred"
	private, ordinary := newHubID(), newHubID()
	for i, req := range []MiniRequest{
		{ID: private, Session: session, Text: "Private task", Topic: true, AlfredPrivate: true},
		{ID: ordinary, Session: session, Text: "Independent conversation"},
	} {
		if _, err := worker.HubMiniPrompt(t.Context(), sender, req); err != nil {
			t.Fatal(err)
		}
		now = now.Add(time.Second)
		worker.ObserveMiniPrompt(session, req.ID, int64(i+1), now)
	}
	target := worker.MiniResult(session, now, true)
	if target == nil || target.request != ordinary {
		t.Fatalf("the independent Mini route did not get its result: %+v", target)
	}
	if target := worker.RecoverAlfredResult(session, 1); target == nil || target.request != private {
		t.Fatalf("the private request lost its persisted route: %+v", target)
	}
}
