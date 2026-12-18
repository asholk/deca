package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/rollup"
	"github.com/dspv/caprock/internal/telegram"
)

func TestSessionArtifactVideoRanges(t *testing.T) {
	e, cwd := chatEnv(t)
	name := filepath.Join(cwd, "Demo clip.mp4")
	if err := os.WriteFile(name, []byte("0123456789"), 0o600); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(http.MethodGet, e.srv.URL+"/v1/sessions/c1/artifact?path="+url.QueryEscape(name), nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Range", "bytes=2-5")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	if res.StatusCode != http.StatusPartialContent || res.Header.Get("Content-Type") != "video/mp4" || string(body) != "2345" {
		t.Fatalf("video response: %s %v %q", res.Status, res.Header, body)
	}
	req.Header.Set("X-Forwarded-For", "192.0.2.1")
	refused, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer refused.Body.Close()
	if refused.StatusCode != http.StatusUnauthorized && refused.StatusCode != http.StatusForbidden {
		t.Fatalf("forwarded file read: %s", refused.Status)
	}
}

func TestSessionArtifactOpensAndSendsOnlyWithinItsFolder(t *testing.T) {
	e, cwd := chatEnv(t)
	name := "Report, draft.pdf"
	if err := os.WriteFile(filepath.Join(cwd, name), []byte("file contents"), 0o600); err != nil {
		t.Fatal(err)
	}
	const token = "1:TEST-artifact"
	type sentFile struct{ chat, name, data string }
	sent := make(chan sentFile, 2)
	bot := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/bot"+token+"/sendDocument" {
			http.NotFound(w, r)
			return
		}
		f, header, err := r.FormFile("document")
		if err != nil {
			http.Error(w, "bad multipart upload", http.StatusBadRequest)
			return
		}
		defer f.Close()
		body, _ := io.ReadAll(f)
		sent <- sentFile{r.FormValue("chat_id"), header.Filename, string(body)}
		_, _ = io.WriteString(w, `{"ok":true,"result":{"message_id":19}}`)
	}))
	defer bot.Close()
	host := &tgHost{token: token}
	bridge := telegram.New(host, t.TempDir(), nil)
	bridge.Base = bot.URL
	e.api.d.Telegram = bridge

	post := func(route, path, mode string) *httptest.ResponseRecorder {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"path": path, "mode": mode})
		req := httptest.NewRequest(http.MethodPost, "/v1/sessions/c1/artifact/"+route, strings.NewReader(string(body)))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "127.0.0.1:8123"
		req.Host = "127.0.0.1"
		res := httptest.NewRecorder()
		e.api.ServeHTTP(res, req)
		return res
	}
	if res := post("telegram", name, ""); res.Code != http.StatusConflict {
		t.Fatalf("without pairing: %d %s", res.Code, res.Body)
	}
	_ = host.SaveChat("777")
	if res := post("telegram", "../"+name, ""); res.Code != http.StatusBadRequest {
		t.Fatalf("parent path: %d %s", res.Code, res.Body)
	}
	if res := post("telegram", name, ""); res.Code != http.StatusConflict || len(sent) != 0 {
		t.Fatalf("pairing alone must not route a document: %d %s", res.Code, res.Body)
	}
	const request = "0123456789abcdef01234567"
	ev := &event.Event{SessionID: "c1", Source: event.SourceHook, Kind: event.KindTurnUser, Key: "prompt:telegram", Ts: e.now.Add(2 * time.Second),
		Payload: json.RawMessage(`{"prompt":"send the report","telegram_request":"` + request + `"}`)}
	if _, err := e.rec.Record(t.Context(), ev, rollup.SessionInfo{Cwd: cwd}); err != nil {
		t.Fatal(err)
	}
	worker := telegram.New(&tgHost{}, t.TempDir(), nil)
	worker.Via = func() string { return "holder" }
	worker.Route = func(telegram.HubMessage, func(error)) {}
	worker.ReplyFileVia = func(ctx context.Context, session, origin, filename string, file io.Reader) (int64, error) {
		if session != "c1" || origin != request {
			return 0, telegram.ErrDocumentRoute
		}
		return bridge.SendDocument(ctx, filename, file)
	}
	e.api.d.Telegram = worker
	if res := post("telegram", name, ""); res.Code != http.StatusOK || !strings.Contains(res.Body.String(), `"message_id":19`) {
		t.Fatalf("send: %d %s", res.Code, res.Body)
	}
	if got := <-sent; got != (sentFile{"777", name, "file contents"}) {
		t.Fatalf("upload: %+v", got)
	}
	if len(sent) != 0 {
		t.Fatal("sent more than one file")
	}

	oldOpen, oldFolder := openWithSystem, showArtifactFolder
	t.Cleanup(func() { openWithSystem, showArtifactFolder = oldOpen, oldFolder })
	var opened, revealed string
	openWithSystem = func(p string) error { opened = p; return nil }
	showArtifactFolder = func(p string) error { revealed = p; return nil }
	want, err := filepath.EvalSymlinks(filepath.Join(cwd, name))
	if err != nil {
		t.Fatal(err)
	}
	if res := post("open", name, "app"); res.Code != http.StatusOK || opened != want {
		t.Fatalf("open: %d %s %s", res.Code, res.Body, opened)
	}
	if res := post("open", filepath.Join(cwd, name), "folder"); res.Code != http.StatusOK || revealed != want {
		t.Fatalf("folder: %d %s %s", res.Code, res.Body, revealed)
	}
}

func TestSessionArtifactArchivesRecordedScratchpadMedia(t *testing.T) {
	temp := t.TempDir()
	t.Setenv("TMP", temp)
	t.Setenv("TEMP", temp)
	t.Setenv("TMPDIR", temp)
	e, _ := chatEnv(t)
	source := filepath.Join(temp, "claude", "s", "123", "scratchpad", "game capture.jpg")
	if err := os.MkdirAll(filepath.Dir(source), 0o700); err != nil {
		t.Fatal(err)
	}
	const content = "capture bytes"
	if err := os.WriteFile(source, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	route := "/artifact?path=" + url.QueryEscape(filepath.ToSlash(source))
	// The file exists, but an unrelated session or an unrecorded reference
	// cannot reach the scratchpad through the preview endpoint.
	if code := e.get(t, "/v1/sessions/c1"+route, nil); code != http.StatusBadRequest {
		t.Fatalf("unrecorded preview: %d", code)
	}
	payload, _ := json.Marshal(map[string]string{"text": "Result: " + "\x60" + source + "\x60"})
	ev := &event.Event{SessionID: "c1", Source: event.SourceTranscript, Kind: event.KindTurnAssistant,
		Ts: e.now.Add(2 * time.Second), Key: "scratchpad-preview", Payload: payload}
	if _, err := e.rec.Record(t.Context(), ev, rollup.SessionInfo{}); err != nil {
		t.Fatal(err)
	}
	check := func() {
		t.Helper()
		res, err := http.Get(e.srv.URL + "/v1/sessions/c1" + route)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, err := io.ReadAll(res.Body)
		if err != nil || res.StatusCode != http.StatusOK || string(body) != content ||
			res.Header.Get("Content-Type") != "image/jpeg" {
			t.Fatalf("scratchpad preview: %v %v %q", res.Status, err, body)
		}
	}
	check()
	if err := os.Remove(source); err != nil {
		t.Fatal(err)
	}
	check()
	if code := e.get(t, "/v1/sessions/w1"+route, nil); code != http.StatusBadRequest {
		t.Fatalf("other session's preview: %d", code)
	}
}
