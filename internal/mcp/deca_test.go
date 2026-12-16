package mcp

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/dspv/caprock/internal/config"
	"github.com/dspv/caprock/internal/version"
)

func TestDECAProfileRejectsLegacyRuntime(t *testing.T) {
	dir := t.TempDir()
	t.Setenv(config.EnvDECADataDir, dir)
	t.Setenv(config.EnvDataDir, t.TempDir())
	t.Setenv("HTTP_PROXY", "http://127.0.0.1:1")
	product := version.Product
	version.Product = version.DECA
	t.Cleanup(func() { version.Product = product })

	client := DECAClient()
	rt := config.Runtime{Port: config.DefaultPort}
	if err := config.WriteRuntime(dir, rt); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Base(); err == nil {
		t.Fatal("DECA accepted an unmarked runtime")
	}
	rt.Product, rt.Port = version.DECA, config.DECADefaultPort
	if err := config.WriteRuntime(dir, rt); err != nil {
		t.Fatal(err)
	}
	if base, err := client.Base(); err != nil || base != "http://127.0.0.1:22779" {
		t.Fatalf("base = %q, err = %v", base, err)
	}
}

func TestDECAObservationIsExplicitAndOnlyUsedForSnapshots(t *testing.T) {
	active := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("observer wrote to %s", r.URL)
		}
		if r.URL.Path == "/v1/sessions" {
			_, _ = io.WriteString(w, "[]")
		} else {
			_, _ = io.WriteString(w, "{}")
		}
	}))
	defer active.Close()
	dir := t.TempDir()
	t.Setenv(config.EnvDECADataDir, "")
	t.Setenv("DECA_OBSERVE_PROFILE", dir)
	t.Setenv(config.EnvDataDir, dir)
	rt := config.Runtime{Port: active.Listener.Addr().(*net.TCPAddr).Port}
	if err := config.WriteRuntime(dir, rt); err != nil {
		t.Fatal(err)
	}
	client := DECAClient()
	if out := DECAContext(context.Background(), client, DECAContextOptions{}); out.Source != "migration_observer" || len(out.Errors) > 0 {
		t.Fatalf("snapshot: %+v", out)
	}
	if _, err := client.Base(); err == nil {
		t.Fatal("an explicit observation source reached the operations client")
	}
	t.Setenv(config.EnvDECADataDir, dir)
	if out := DECAContext(context.Background(), client, DECAContextOptions{}); out.Source != "deca" || out.Errors["daemon"] == "" {
		t.Fatalf("managed profile should not use the observer: %+v", out)
	}
}

func TestDECASnapshotAndHookUseReadOnlyQueries(t *testing.T) {
	var calls, writes atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Method != http.MethodGet {
			writes.Add(1)
		}
		switch r.URL.Path {
		case "/v1/sessions":
			if r.URL.Query().Get("q") == "Research" && r.URL.Query().Get("active") != "false" {
				t.Error("session search lost IncludeEnded")
			}
			_, _ = io.WriteString(w, `[{"session_id":"owned","name":"Research","cwd":"/private/path","owned":true,"status":"active","prompt":"not part of snapshot"},{"session_id":"older","status":"ended"}]`)
		case "/v1/projects":
			_, _ = io.WriteString(w, `{"projects":[{"id":7,"name":"Research","root":"/private/path","kind":"folder"},{"id":8,"name":"Other"}]}`)
		case "/v1/telegram":
			_, _ = io.WriteString(w, `{"bot_set":false,"token_masked":"ignored","via":{"name":"Holder","queued":2,"token":"ignored"}}`)
		case "/v1/telegram/nexus":
			http.Error(w, "unreachable", http.StatusBadGateway)
		default:
			t.Errorf("unexpected route %s", r.URL)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	client := &Client{Base: func() (string, error) { return server.URL, nil }}
	out := DECAContext(context.Background(), client, DECAContextOptions{Query: "Research", IncludeEnded: true, Limit: 1})
	if out.CollectedAt.IsZero() || len(out.Sessions) != 1 || out.Sessions[0].ID != "owned" ||
		len(out.Projects) != 1 || out.Projects[0].ID != 7 || out.Telegram == nil || out.Telegram.Via == nil || out.Telegram.Via.Queued != 2 ||
		len(out.More) != 1 || out.More[0] != "sessions" || out.NexusTopics != nil || out.Errors["nexus_topics"] == "" {
		t.Fatalf("unexpected snapshot: %+v", out)
	}
	hook := DECAPromptContext(context.Background(), client)
	_, data, found := strings.Cut(hook, "\n")
	if !found || !json.Valid([]byte(data)) || strings.Contains(hook, "/private/path") || strings.Contains(hook, "ignored") || !strings.Contains(hook, "owned") {
		t.Fatalf("unexpected hook context: %q", hook)
	}
	if got := calls.Load(); got != 8 || writes.Load() != 0 {
		t.Fatalf("sent %d requests, %d writes", got, writes.Load())
	}
}

func TestDECATypedOperationsRejectExtraFieldsAndUnlistedModel(t *testing.T) {
	var writes atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /v1/agents/catalog":
			_, _ = io.WriteString(w, `{"agents":[{"id":"codex","ready":true,"models":[{"id":"known"},{"id":"refused","refused":true}]}]}`)
		case "PATCH /v1/projects/7":
			writes.Add(1)
			_, _ = io.WriteString(w, `{"project":{"id":7,"name":"Updated","kind":"folder"}}`)
		case "POST /v1/agents":
			writes.Add(1)
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil ||
				body["permission_mode"] != "default" || body["model"] != "known" || body["command"] != nil {
				t.Errorf("unexpected launch request: %v, %v", body, err)
			}
			_, _ = io.WriteString(w, `{"session_id":"launched"}`)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	client := &Client{Base: func() (string, error) { return server.URL, nil }}
	tools := DECATools(client)
	call := func(name string, body any) (any, error) {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		for _, tool := range tools {
			if tool.Name == name {
				return tool.Call(context.Background(), data)
			}
		}
		t.Fatalf("no tool %s", name)
		return nil, nil
	}
	if _, err := call("rename_project", map[string]any{"project_id": 7, "name": "Updated", "pinned": true}); err == nil {
		t.Fatal("rename accepted an extra mutation")
	}
	if out, err := call("rename_project", decaRename{ID: 7, Name: "Updated"}); err != nil || out.(decaProject).Name != "Updated" {
		t.Fatalf("rename = %v, %v", out, err)
	}
	launch := decaLaunch{Cwd: t.TempDir(), Name: "Research", Agent: "codex", Model: "refused"}
	if _, err := call("start_session", launch); err == nil {
		t.Fatal("launch accepted a refused model")
	}
	launch.Model = "known"
	if _, err := call("start_session", launch); err != nil {
		t.Fatal(err)
	}
	if got := writes.Load(); got != 2 {
		t.Fatalf("got %d writes, want 2", got)
	}
}
