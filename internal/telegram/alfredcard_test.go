package telegram

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newAlfredCardTest(t *testing.T) *alfredInputFixture {
	t.Helper()
	f := alfredInputTest(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch path.Base(r.URL.Path) {
		case "getFile":
			f.downloads.Add(1)
			_, _ = fmt.Fprint(w, `{"ok":true,"result":{"file_path":"retry.dat"}}`)
		case "editMessageText":
			_, _ = fmt.Fprint(w, `{"ok":true,"result":true}`)
		case "retry.dat":
			_, _ = fmt.Fprint(w, "attachment")
		default:
			t.Errorf("unexpected Telegram request: %s", path.Base(r.URL.Path))
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	t.Cleanup(server.Close)
	f.bridge.Base = server.URL
	return f
}

func TestAlfredCardResumesLegacyRequestWithItsOriginalRoute(t *testing.T) {
	f := newAlfredCardTest(t)
	b := f.bridge
	m := alfredInputMessage(60, "Finish the missed task.")
	target, owner, ok := b.alfredInputTarget(m)
	if !ok {
		t.Fatal("paired owner was not recognized")
	}
	const request = "0123456789abcdef01234567"
	legacy := alfredPrivateRoute{
		alfredSession: alfredSession{Owner: owner, Machine: "test-host", Session: "alfred"},
		MessageID:     target.ReplyTo(),
		At:            target.at.Add(-time.Second).UnixMilli(),
		Receipts:      map[string]int64{"legacy-result": 55},
	}
	if err := b.Store.Update(func(s *State) {
		s.AlfredRequests = map[string]alfredPrivateRoute{request: legacy}
	}); err != nil {
		t.Fatal(err)
	}
	var checked bool
	b.AlfredHome = func(_ context.Context, machine string, req AlfredRequest) (AlfredHome, error) {
		if req.Task == nil {
			return AlfredHome{Session: "alfred"}, nil
		}
		if machine != legacy.Machine || req.Task.Request != request || req.Task.Session != legacy.Session ||
			req.Task.Action != AlfredTaskStatusAction || len(f.requests) != 0 {
			t.Fatalf("resume did not check the original route before resending: %+v", req.Task)
		}
		checked = true
		return AlfredHome{Task: &AlfredTaskStatus{State: AlfredTaskUnknown}}, nil
	}
	if _, accepted := b.handleAlfredInput(t.Context(), m, request); !accepted {
		t.Fatal("legacy request did not resume")
	}
	got := b.Store.Get().AlfredRequests[request]
	if !checked || len(f.requests) != 1 || f.requests[0].ID != request || f.requests[0].Text != m.Text ||
		got.alfredSession != legacy.alfredSession || got.MessageID != legacy.MessageID || got.At != legacy.At ||
		got.Receipts["legacy-result"] != 55 || !got.Card.accepted() {
		t.Fatalf("resume lost the original request or delivery receipts: %+v", got)
	}
}

func saveTestAlfredCard(t *testing.T, f *alfredInputFixture, message int64) (string, *Message) {
	t.Helper()
	out := f.lastReply(t)
	if out.Sent == nil || out.Markup == nil || len(out.Markup.InlineKeyboard) == 0 {
		t.Fatalf("no task card: %+v", out)
	}
	out.Sent(Message{MessageID: message}, nil)
	id, _, ok := strings.Cut(strings.TrimPrefix(out.Markup.InlineKeyboard[0][0].CallbackData, alfredCardPrefix), ":")
	if !ok {
		t.Fatalf("invalid task button: %+v", out.Markup)
	}
	return id, &Message{Chat: Chat{ID: 42, Type: "private"}, MessageID: message}
}

func pressTestAlfredCard(t *testing.T, b *Bridge, m *Message, id, action string, from int64) string {
	t.Helper()
	var answer string
	b.alfredCardPress(t.Context(), &CallbackQuery{
		Data: alfredCardPrefix + id + ":" + action, From: User{ID: from}, Message: m,
	}, func(text string) { answer = text })
	return answer
}

func TestAlfredCardRetryPersistsReferencesAndChecksWorker(t *testing.T) {
	for _, workerState := range []string{AlfredTaskUnknown, AlfredTaskUnconfirmed} {
		t.Run(workerState, func(t *testing.T) {
			f := newAlfredCardTest(t)
			b := f.bridge
			b.AlfredHome = func(context.Context, string, AlfredRequest) (AlfredHome, error) {
				return AlfredHome{}, errors.New("offline")
			}
			m := &Message{
				Chat: Chat{ID: 42, Type: "private"}, From: &User{ID: 42},
				MessageID: 25, Caption: "Review this.", Document: &FileRef{FileID: "original-file", FileName: "report.txt"},
			}
			f.handle(t, m)
			id, card := saveTestAlfredCard(t, f, 26)
			b.Store = OpenStore(filepath.Dir(b.Store.path))
			saved := b.Store.Get().AlfredRequests[id]
			if saved.Card.Items[0].File.FileID != "original-file" || f.downloads.Load() != 0 ||
				len(f.requests) != 0 || saved.MessageID != m.MessageID {
				t.Fatalf("offline task did not preserve the original source: %+v", saved)
			}
			var statusChecks int
			b.AlfredHome = func(_ context.Context, machine string, req AlfredRequest) (AlfredHome, error) {
				if machine != "test-host" {
					t.Fatalf("wrong worker %q", machine)
				}
				if req.Task == nil {
					return AlfredHome{Session: "alfred"}, nil
				}
				statusChecks++
				if req.Task.Action != AlfredTaskStatusAction || req.Task.Request != id || req.Task.Session != "alfred" {
					t.Fatalf("retry checked a different task: %+v", req.Task)
				}
				if len(f.requests) != 0 || f.downloads.Load() != 0 {
					t.Fatal("retry touched the attachment before checking status")
				}
				return AlfredHome{Task: &AlfredTaskStatus{State: workerState}}, nil
			}
			pressTestAlfredCard(t, b, card, id, "retry", 99)
			wrong := *card
			wrong.MessageID--
			pressTestAlfredCard(t, b, &wrong, id, "retry", 42)
			if statusChecks != 0 {
				t.Fatal("an unrelated account or message reached the worker")
			}
			pressTestAlfredCard(t, b, card, id, "retry", 42)
			pressTestAlfredCard(t, b, card, id, "retry", 42)
			if statusChecks != 1 {
				t.Fatalf("status checks = %d, want 1", statusChecks)
			}
			if workerState == AlfredTaskUnconfirmed {
				if len(f.requests) != 0 || f.downloads.Load() != 0 {
					t.Fatal("resubmitted a request that may already have reached the terminal")
				}
				return
			}
			if len(f.requests) != 1 {
				t.Fatalf("retry submissions = %d, want 1", len(f.requests))
			}
			got := f.requests[0]
			if got.ID != id || got.Text != m.Caption || got.File == nil || got.File.Name != "report.txt" ||
				string(got.File.Data) != "attachment" {
				t.Fatalf("retry changed the original submission: %+v", got)
			}
		})
	}
}

func TestAlfredCardEditDoesNotCaptureNewTasksOrStopRunningWork(t *testing.T) {
	f := newAlfredCardTest(t)
	b := f.bridge
	b.MiniForward = func(_ context.Context, _ string, req MiniRequest) (int64, error) {
		f.requests = append(f.requests, req)
		return 9, nil
	}
	f.handle(t, alfredInputMessage(30, "Original task."))
	id, card := saveTestAlfredCard(t, f, 31)
	var edits int
	b.AlfredHome = func(_ context.Context, _ string, req AlfredRequest) (AlfredHome, error) {
		if req.Task == nil {
			return AlfredHome{Session: "alfred"}, nil
		}
		if req.Task.Request != id || req.Task.Session != "alfred" {
			t.Fatalf("wrong edited task: %+v", req.Task)
		}
		switch req.Task.Action {
		case AlfredTaskStatusAction:
		case AlfredTaskEditAction:
			edits++
			if req.Task.Text != "Updated task." {
				t.Fatalf("wrong text: %q", req.Task.Text)
			}
		default:
			t.Fatalf("unexpected worker action: %s", req.Task.Action)
		}
		return AlfredHome{Task: &AlfredTaskStatus{State: AlfredTaskQueued}}, nil
	}
	pressTestAlfredCard(t, b, card, id, "edit", 42)
	f.handle(t, alfredInputMessage(32, "Another ordinary task."))
	reply := alfredInputMessage(33, "Updated task.")
	reply.ReplyTo = card
	f.handle(t, reply)
	if len(f.requests) != 2 || edits != 1 || f.lastReply(t).Text != "I updated the task." || b.Store.Get().AlfredRequests[id].Card.Editing {
		t.Fatalf("ordinary requests = %d, queued edits = %d", len(f.requests), edits)
	}
	pressTestAlfredCard(t, b, card, id, "edit", 42)
	if _, err := b.updateAlfredCard(t.Context(), id, "test-host", AlfredTaskRunning); err != nil {
		t.Fatal(err)
	}
	if got := pressTestAlfredCard(t, b, card, id, "cancel", 42); got != "The task has already started." {
		t.Fatalf("remove feedback = %q", got)
	}
	reply = alfredInputMessage(34, "Too late to edit.")
	reply.ReplyTo = card
	f.handle(t, reply)
	if len(f.requests) != 2 || edits != 1 || f.lastReply(t).Text != "The task has already started." {
		t.Fatal("a late edit became a new task or reached the running task")
	}
}
