package telegram

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/dspv/caprock/internal/store"
)

func TestSessionDocumentFollowsOriginalTelegramRequest(t *testing.T) {
	ctx := t.Context()
	profile := t.TempDir()
	const group, thread, original = -100800, 7, 51
	const name, content = "file.txt", "original bytes"
	type delivery struct {
		chat, thread string
		reply        int64
	}
	sent := make(chan delivery, 4)
	bot := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		file, meta, err := r.FormFile("document")
		if err != nil {
			t.Error(err)
			return
		}
		defer file.Close()
		if meta.Filename == "large.bin" {
			n, err := io.Copy(io.Discard, file)
			if err != nil || n != MaxDocumentBytes+1 || r.ContentLength <= n {
				t.Errorf("invalid large upload: %d bytes, %v", n, err)
			}
		} else {
			data, err := io.ReadAll(file)
			if err != nil || string(data) != content || meta.Filename != name {
				t.Errorf("unexpected upload: %q, %q, %v", data, meta.Filename, err)
			}
		}
		var reply ReplyParameters
		if err := json.Unmarshal([]byte(r.FormValue("reply_parameters")), &reply); err != nil || reply.AllowSendingWithoutReply {
			t.Errorf("invalid reply parameters: %+v %v", reply, err)
		}
		sent <- delivery{r.FormValue("chat_id"), r.FormValue("message_thread_id"), reply.MessageID}
		_, _ = io.WriteString(w, `{"ok":true,"result":{"message_id":61}}`)
	}))
	t.Cleanup(bot.Close)
	holder := New(projectTestHost{}, profile, nil)
	holder.Base, holder.LiveMini = bot.URL, true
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
	token, chat := holder.Host.Bot()
	project := projectTopic{Owner: miniCacheOwner(token, chat, 1), Binding: "test-binding", Chat: group,
		Thread: thread, Manager: "manager", ManagerMachine: "worker"}
	key := topicKey(group, thread)
	if err := holder.Store.updateProjects(func(topics map[string]projectTopic) error { topics[key] = project; return nil }); err != nil {
		t.Fatal(err)
	}
	request := newHubID()
	if err := holder.rememberDocumentRoute(ctx, project, original, request); err != nil {
		t.Fatal(err)
	}
	worker := New(materialTestHost{remote: true}, t.TempDir(), nil)
	worker.Via = func() string { return "holder" }
	worker.Route = func(HubMessage, func(error)) {}
	worker.ReplyFileVia = materialTestLink(holder, "worker").ReplyDocument
	id, err := worker.SendSessionDocument(ctx, "manager", 101, request, name, strings.NewReader(content))
	if err != nil || id != 61 {
		t.Fatalf("session document: %d %v", id, err)
	}
	if got := <-sent; got != (delivery{"-100800", "7", original}) {
		t.Fatalf("topic delivery = %+v", got)
	}
	if _, err := materialTestLink(holder, "stranger").ReplyDocument(ctx, "manager", request, name, strings.NewReader(content)); err == nil {
		t.Fatal("an unrelated machine sent a document")
	}
	if _, err := worker.SendSessionDocument(ctx, "manager", 101, "", name, strings.NewReader(content)); !errors.Is(err, ErrDocumentRoute) {
		t.Fatalf("unverified source: %v", err)
	}
	large, err := os.CreateTemp(t.TempDir(), "large-*")
	if err != nil {
		t.Fatal(err)
	}
	defer large.Close()
	if err := large.Truncate(MaxDocumentBytes + 1); err != nil {
		t.Fatal(err)
	}
	peer := materialTestLink(holder, "worker")
	streamOpened := 0
	holder.DocumentOpen = func(ctx context.Context, machine, transfer string) (io.ReadCloser, error) {
		if machine != "worker" {
			t.Errorf("unexpected machine: %s", machine)
		}
		streamOpened++
		return materialTestLink(worker, "holder").OpenDocumentStream(ctx, transfer)
	}
	if _, err := worker.RelayReplyDocument(ctx, peer, "holder", "manager", request, "large.bin", large); err == nil || streamOpened != 0 {
		t.Fatal("hosted API must reject the large file without opening it")
	}
	holder.LocalFilesRoot = t.TempDir()
	if _, err := worker.RelayReplyDocument(ctx, peer, "holder", "manager", newHubID(), "large.bin", large); err == nil || streamOpened != 0 {
		t.Fatal("an unverified Telegram request must not open the file")
	}
	if id, err := worker.RelayReplyDocument(ctx, peer, "holder", "manager", request, "large.bin", large); err != nil || id != 61 {
		t.Fatalf("streamed document: %d, %v", id, err)
	}
	if got := <-sent; got != (delivery{"-100800", "7", original}) || streamOpened != 1 {
		t.Fatalf("large document route: %+v, opened %d times", got, streamOpened)
	}
	if err := holder.Store.updateProjects(func(topics map[string]projectTopic) error { delete(topics, key); return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := worker.SendSessionDocument(ctx, "manager", 101, request, name, strings.NewReader(content)); err == nil {
		t.Fatal("an obsolete topic received a document")
	}
	private := &PrivateTarget{token: token, chat: chat, messageID: 73, at: holder.now()}
	if err := holder.armMiniResult("private", &miniTurn{target: private, request: newHubID(), prompt: 102}); err != nil {
		t.Fatal(err)
	}
	if _, err := holder.SendSessionDocument(ctx, "private", 102, "", name, strings.NewReader(content)); err != nil {
		t.Fatal(err)
	}
	if got := <-sent; got != (delivery{"42", "", 73}) || len(sent) != 0 {
		t.Fatalf("private delivery = %+v, extra sends %d", got, len(sent))
	}
}
