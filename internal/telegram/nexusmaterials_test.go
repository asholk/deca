package telegram

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/dspv/caprock/internal/store"
)

type materialTestHost struct {
	projectTestHost
	cwd     string
	remote  bool
	stopped bool
}

func (h materialTestHost) Bot() (string, string) {
	if h.remote {
		return "", ""
	}
	return h.projectTestHost.Bot()
}

func (h materialTestHost) Session(ctx context.Context, id string) (Live, bool) {
	live, found := h.projectTestHost.Session(ctx, id)
	live.Cwd, live.Alive = h.cwd, !h.stopped && live.Alive
	return live, found
}

func materialTestLink(bridge *Bridge, key string) HubClient {
	return HubClient{Do: func(r *http.Request) (*http.Response, error) {
		w := httptest.NewRecorder()
		ServeHub(bridge, Sender{Key: key}, w, r)
		return w.Result(), nil
	}}
}

func TestNexusMaterialsSaveAndRestoreThroughTheBoundComputerWithStoppedSession(t *testing.T) {
	t.Run("cloud", func(t *testing.T) { testBoundMaterial(t, false) })
	t.Run("local", func(t *testing.T) { testBoundMaterial(t, true) })
}

func testBoundMaterial(t *testing.T, localAPI bool) {
	ctx := t.Context()
	profile := t.TempDir()
	workspace := t.TempDir()
	const group int64 = -100800
	const thread int64 = 7
	payload := "project material"
	var botFiles, botFile string
	if localAPI {
		payload = strings.Repeat("a", 33<<20)
		botFiles = t.TempDir()
		botFile = filepath.Join(botFiles, "recorded.bin")
		if err := os.WriteFile(botFile, []byte(payload), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	var retries atomic.Int32
	var fileReady atomic.Bool
	fileReady.Store(true)
	bot := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/getChat"):
			_, _ = fmt.Fprint(w, `{"ok":true,"result":{"id":-100800,"title":"Materials"}}`)
		case strings.HasSuffix(r.URL.Path, "/getFile"):
			retries.Add(1)
			if !fileReady.Load() {
				http.Error(w, "not available", http.StatusServiceUnavailable)
				return
			}
			if localAPI {
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": map[string]any{
					"file_path": botFile, "file_size": len(payload),
				}})
			} else {
				_, _ = fmt.Fprint(w, `{"ok":true,"result":{"file_path":"material"}}`)
			}
		case strings.HasPrefix(r.URL.Path, "/file/"):
			_, _ = fmt.Fprint(w, payload)
		case strings.HasSuffix(r.URL.Path, "/sendMessage"):
			_, _ = fmt.Fprint(w, `{"ok":true,"result":{"message_id":59}}`)
		default:
			t.Errorf("unexpected Telegram route %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(bot.Close)

	holder := New(projectTestHost{}, profile, nil)
	holder.Base = bot.URL
	holder.LocalFilesRoot = botFiles
	if err := holder.Store.Update(func(s *State) { s.ChatID, s.PairedAt = "42", 1 }); err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(ctx, filepath.Join(profile, "caprock.db"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := holder.Store.OpenNexus(ctx, db.DB()); err != nil {
		t.Fatal(err)
	}
	key := topicKey(group, thread)
	if err := holder.Store.updateProjects(func(topics map[string]projectTopic) error {
		token, chat := holder.Host.Bot()
		topics[key] = projectTopic{Name: "Design", Owner: miniCacheOwner(token, chat, 1), Binding: "current", Chat: group,
			Thread: thread, Manager: "manager", ManagerMachine: "worker"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	worker := New(materialTestHost{cwd: workspace, remote: true, stopped: true}, t.TempDir(), nil)
	worker.Via = func() string { return "holder" }
	worker.Route = func(HubMessage, func(error)) {}
	toworker := materialTestLink(worker, "holder")
	fromworker := materialTestLink(holder, "worker")
	worker.NexusMaterialOpen = fromworker.OpenNexusMaterial
	worker.NexusLookup = func(ctx context.Context, id string) (NexusTopic, bool) {
		topics, err := fromworker.NexusTopics(ctx)
		if err != nil || len(topics) != 1 || topics[0].Session != id {
			return NexusTopic{}, false
		}
		return topics[0], true
	}
	holder.NexusMaterialForward = func(ctx context.Context, receiver string, req NexusMaterialSave) (string, error) {
		if receiver != "worker" {
			t.Fatalf("material went to %q", receiver)
		}
		if req.Transfer != "" {
			if stream, err := materialTestLink(holder, "stranger").OpenNexusMaterial(ctx, req.Transfer); err == nil {
				stream.Close()
				t.Fatal("an unrelated peer opened a material stream")
			}
		}
		return toworker.SaveNexusMaterial(ctx, req)
	}
	var prompts []string
	holder.MiniForward = func(_ context.Context, machine string, req MiniRequest) (int64, error) {
		if machine != "worker" || req.Session != "manager" || !req.Topic || len(req.Files) != 0 {
			t.Fatalf("incorrect material prompt route: %+v", req)
		}
		prompts = append(prompts, req.Text)
		return 0, nil
	}
	send := func(author, id int64, caption string) {
		holder.handleProjectMessage(ctx, &Message{Chat: Chat{ID: group, Type: "supergroup", IsForum: true},
			ThreadID: thread, From: &User{ID: author}, MessageID: id, Caption: caption,
			Document: &FileRef{FileID: "recorded", FileName: `..\CON:budget.txt`, FileSize: int64(len(payload))}})
	}
	send(99, 9, "Unauthorized")
	send(42, 10, "")
	send(42, 10, "") // Duplicate update must not download or send a second prompt.
	fileReady.Store(false)
	send(42, 11, "/caption is not a bot command")
	if retries.Load() != 2 || len(prompts) != 2 || !strings.Contains(prompts[0], "A Telegram attachment was shared.") ||
		!strings.Contains(prompts[1], "/caption is not a bot command") || !strings.Contains(prompts[1], "material #11 is recorded") {
		t.Fatalf("material prompts: %v, downloads: %d", prompts, retries.Load())
	}
	if _, err := materialTestLink(holder, "stranger").NexusMaterials(ctx, "manager", 0); err == nil {
		t.Fatal("an unrelated paired computer read the material index")
	}
	page, err := fromworker.NexusMaterials(ctx, "manager", 0)
	if err != nil || len(page.Materials) != 2 || page.Materials[0].MessageID != 11 || page.Materials[0].Path != "" {
		t.Fatalf("material index: %+v, %v", page, err)
	}
	material := page.Materials[1]
	if material.MessageID != 10 || material.Name != "CON_budget.txt" || material.Path == "" || !strings.Contains(prompts[0], material.Path) {
		t.Fatalf("saved material: %+v", material)
	}
	local := filepath.Join(workspace, filepath.FromSlash(material.Path))
	if data, err := os.ReadFile(local); err != nil || string(data) != payload {
		t.Fatalf("worker's file: length=%d, %v", len(data), err)
	}
	fileReady.Store(true)
	if err := os.Remove(local); err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{10, 11, 10} {
		entry, err := fromworker.RestoreNexusMaterial(ctx, NexusMaterialRequest{Session: "manager", MessageID: id})
		if err != nil || entry.Path == "" {
			t.Fatalf("recovering material %d: %+v, %v", id, entry, err)
		}
	}
	if err := os.WriteFile(local, []byte("user edited"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := fromworker.RestoreNexusMaterial(ctx, NexusMaterialRequest{Session: "manager", MessageID: 10}); err == nil {
		t.Fatal("a retry overwrote the owner's modified content")
	}
	if data, err := os.ReadFile(local); err != nil || string(data) != "user edited" {
		t.Fatalf("owner's file was affected: %q, %v", data, err)
	}
	if err := holder.Store.updateProjects(func(topics map[string]projectTopic) error {
		p := topics[key]
		p.Binding = "new-binding"
		topics[key] = p
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	page, err = fromworker.NexusMaterials(ctx, "manager", 0)
	if err != nil || len(page.Materials) != 0 {
		t.Fatalf("rebound topic exposed old material: %+v, %v", page, err)
	}
	_, err = fromworker.RestoreNexusMaterial(ctx, NexusMaterialRequest{Session: "manager", MessageID: 10})
	var hub *HubError
	if !errors.As(err, &hub) || hub.Status != http.StatusNotFound {
		t.Fatalf("rebound topic recovered old material: %v", err)
	}
}

func TestNexusMaterialCannotWriteOutsideWorkspace(t *testing.T) {
	workspace, outside := t.TempDir(), t.TempDir()
	b := New(materialTestHost{cwd: workspace}, t.TempDir(), nil)
	save := NexusMaterialSave{NexusMaterialRequest: NexusMaterialRequest{Session: "manager", MessageID: 1}, Binding: "binding", Data: []byte("content")}
	save.Name = `..\outside.txt`
	if _, err := b.saveNexusMaterial(t.Context(), save); !errors.Is(err, ErrNexusMaterialInput) {
		t.Fatalf("unvalidated peer name: %v", err)
	}
	save.Name = "outside.txt"
	if err := os.Symlink(outside, filepath.Join(workspace, "telegram-materials")); err != nil {
		t.Skipf("symlink creation unavailable: %v", err)
	}
	if _, err := b.saveNexusMaterial(t.Context(), save); err == nil {
		t.Fatal("symlink escaped the project workspace")
	}
	if files, err := os.ReadDir(outside); err != nil || len(files) != 0 {
		t.Fatalf("outside workspace: %v, %v", files, err)
	}
}
