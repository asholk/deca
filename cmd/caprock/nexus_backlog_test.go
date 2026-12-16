package main

import (
	"bytes"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"testing"

	"github.com/dspv/caprock/internal/config"
	"github.com/dspv/caprock/internal/telegram"
)

func TestNexusBacklogCLIUsesSelectedRuntime(t *testing.T) {
	dir := t.TempDir()
	t.Setenv(config.ProfileEnv(), dir)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			return
		}
		if r.URL.Path != telegram.NexusBacklogPath || r.Header.Get("Authorization") != "Bearer runtime-token" {
			t.Errorf("unexpected method, path or runtime authorization: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusForbidden)
			return
		}
		switch r.Method {
		case http.MethodGet:
			if query := r.URL.Query().Get("query"); query != "one two" {
				t.Errorf("query = %q", query)
			}
			_ = json.NewEncoder(w).Encode(telegram.NexusBacklogPage{
				Items: []telegram.NexusBacklogItem{{ID: "BL-1", Title: "One two"}},
			})
		case http.MethodPost:
			var body telegram.NexusBacklogInput
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Title != "One two" || body.Project != "DECA" {
				t.Errorf("bad backlog body: %+v, %v", body, err)
			}
			_ = json.NewEncoder(w).Encode(telegram.NexusBacklogAdd{Item: telegram.NexusBacklogItem{ID: "BL-1"}})
		default:
			t.Errorf("unexpected method: %s", r.Method)
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer srv.Close()
	_, portText, err := net.SplitHostPort(srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}
	if err := config.WriteRuntime(dir, config.Runtime{Port: port, Token: "runtime-token", PID: os.Getpid(), Product: "DECA"}); err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) []byte {
		t.Helper()
		cmd := newRoot()
		var output bytes.Buffer
		cmd.SetOut(&output)
		cmd.SetArgs(append([]string{"nexus", "backlog"}, args...))
		if err := cmd.Execute(); err != nil {
			t.Fatal(err)
		}
		return output.Bytes()
	}
	var list telegram.NexusBacklogPage
	if err := json.Unmarshal(run("list", "--query", "one two"), &list); err != nil || len(list.Items) != 1 || list.Items[0].ID != "BL-1" {
		t.Fatalf("list = %+v, %v", list, err)
	}
	var add telegram.NexusBacklogAdd
	if err := json.Unmarshal(run("add", "One two", "--project", "DECA"), &add); err != nil || add.Created || add.Item.ID != "BL-1" {
		t.Fatalf("add duplicate = %+v, %v", add, err)
	}
}
