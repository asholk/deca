package telegram

import (
	"bytes"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestNexusPhotoChecksOwnerGroupAndLiveRights(t *testing.T) {
	const group = int64(-100800)
	b := pairedAlfred(t)
	token, chat := b.Host.Bot()
	owner := miniCacheOwner(token, chat, b.Store.Get().PairedAt)
	if err := b.Store.updateProjects(func(topics map[string]projectTopic) error {
		topics[topicKey(group, 1)] = projectTopic{Chat: group, Thread: 1, Owner: owner, Binding: "binding", ManagerMachine: "test-host"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var imageData bytes.Buffer
	if err := png.Encode(&imageData, image.NewRGBA(image.Rect(0, 0, 4, 4))); err != nil {
		t.Fatal(err)
	}
	var botRight, ownerRight atomic.Bool
	var reads, writes atomic.Int32
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path[strings.LastIndexByte(r.URL.Path, '/')+1:] {
		case "getMe":
			reads.Add(1)
			_, _ = io.WriteString(w, `{"ok":true,"result":{"id":723,"username":"bot","is_bot":true,"can_join_groups":true}}`)
		case "getWebhookInfo":
			_, _ = io.WriteString(w, `{"ok":true,"result":{"url":"https://bot.invalid/SENSITIVE","pending_update_count":4}}`)
		case "getChatMember":
			var req struct {
				Chat int64 `json:"chat_id"`
				User int64 `json:"user_id"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Chat != group || (req.User != 42 && req.User != 723) {
				t.Errorf("unexpected membership query: %+v %v", req, err)
			}
			canChange := botRight.Load()
			if req.User == 42 {
				canChange = ownerRight.Load()
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": map[string]any{
				"status": "administrator", "can_change_info": canChange,
			}})
		case "setChatPhoto":
			writes.Add(1)
			file, header, err := r.FormFile("photo")
			if err != nil {
				t.Errorf("photo: %v", err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			defer file.Close()
			data, err := io.ReadAll(file)
			if err != nil || r.FormValue("chat_id") != "-100800" || header.Filename != "avatar.png" || !bytes.Equal(data, imageData.Bytes()) {
				t.Errorf("wrong group or photo: %q, %q, %v", r.FormValue("chat_id"), header.Filename, err)
			}
			_, _ = io.WriteString(w, `{"ok":true,"result":true}`)
		default:
			t.Errorf("unexpected Telegram call: %s", r.URL.Path)
		}
	}))
	defer fake.Close()
	b.Base = fake.URL
	if err := b.SetNexusChatPhoto(t.Context(), "other", group, imageData.Bytes()); !errors.Is(err, ErrNexusChat) {
		t.Fatalf("another machine reached the group: %v", err)
	}
	if _, err := b.NexusChatPhotoAccess(t.Context(), "test-host", group-1); !errors.Is(err, ErrNexusChat) || reads.Load() != 0 {
		t.Fatalf("unlinked group was queried: %v", err)
	}
	if err := b.SetNexusChatPhoto(t.Context(), "test-host", group, []byte("not a photo")); !errors.Is(err, ErrInvalidChatPhoto) {
		t.Fatalf("invalid photo: %v", err)
	}
	if err := b.SetNexusChatPhoto(t.Context(), "test-host", group, imageData.Bytes()); !errors.Is(err, ErrChatPhotoDenied) {
		t.Fatalf("bot with no right: %v", err)
	}
	botRight.Store(true)
	if err := b.SetNexusChatPhoto(t.Context(), "test-host", group, imageData.Bytes()); !errors.Is(err, ErrChatPhotoDenied) || writes.Load() != 0 {
		t.Fatalf("owner with no right: %v", err)
	}
	ownerRight.Store(true)
	hub := HubClient{Do: func(r *http.Request) (*http.Response, error) {
		w := httptest.NewRecorder()
		ServeHub(b, Sender{ID: "device", Key: "test-host"}, w, r)
		return w.Result(), nil
	}}
	access, err := hub.NexusChatPhotoAccess(t.Context(), group)
	if err != nil || !access.CanSetPhoto || access.ChatID != group || access.Username != "bot" {
		t.Fatalf("photo access: %+v, %v", access, err)
	}
	if err := hub.SetNexusChatPhoto(t.Context(), group, imageData.Bytes()); err != nil || writes.Load() != 1 {
		t.Fatalf("setChatPhoto calls: %d, %v", writes.Load(), err)
	}
	capabilities, err := hub.BotCapabilities(t.Context())
	raw, _ := json.Marshal(capabilities)
	if err != nil || !capabilities.Bot.CanJoinGroups || !capabilities.WebhookConfigured || capabilities.PendingUpdateCount != 4 || bytes.Contains(raw, []byte("SENSITIVE")) {
		t.Fatalf("bot capabilities: %s, %v", raw, err)
	}
}

func TestDesktopTopicsRefreshesOnlyLinkedGroupOnce(t *testing.T) {
	b := pairedAlfred(t)
	token, chat := b.Host.Bot()
	owner := miniCacheOwner(token, chat, b.Store.Get().PairedAt)
	if err := b.Store.updateProjects(func(rows map[string]projectTopic) error {
		for _, id := range []int64{1, 2} {
			rows[topicKey(-100800, id)] = projectTopic{Owner: owner, Chat: -100800, Thread: id, Binding: "x", ManagerMachine: "desk"}
		}
		rows["other"] = projectTopic{Owner: owner, Chat: -100801, Thread: 3, Binding: "y", ManagerMachine: "other"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var body struct {
			Chat int64 `json:"chat_id"`
		}
		if !strings.HasSuffix(r.URL.Path, "/getChat") || json.NewDecoder(r.Body).Decode(&body) != nil || body.Chat != -100800 {
			t.Error("unexpected group lookup")
		}
		_, _ = io.WriteString(w, `{"ok":true,"result":{"id":-100800,"title":"Studio"}}`)
	}))
	defer fake.Close()
	b.Base = fake.URL
	for range 2 {
		rows, err := b.DesktopTopics(t.Context(), "desk")
		if err != nil || len(rows) != 2 || rows[0].ChatTitle != "Studio" || rows[1].ChatTitle != "Studio" {
			t.Fatalf("%v %v", rows, err)
		}
	}
	if calls.Load() != 1 {
		t.Fatal(calls.Load())
	}
}
