package api

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/dspv/caprock/internal/config"
	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/remote"
	"github.com/dspv/caprock/internal/rollup"
	"github.com/dspv/caprock/internal/telegram"
)

type miniHistoryHost struct{ tgHost }

func (*miniHistoryHost) ChatOn() bool { return true }

func TestTelegramMiniHistoryOnlyThroughTheConfiguredHolder(t *testing.T) {
	e, cwd := chatEnv(t)
	const image = "Scene preview.png"
	const video = "Demo clip.mp4"
	const document = "Project notes.docx"
	mustWrite := func(path, contents string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}
	mustWrite(filepath.Join(cwd, image), "image bytes")
	mustWrite(filepath.Join(cwd, document), "word bytes")
	mustWrite(filepath.Join(cwd, "Unshared.txt"), "not an attachment")
	pasted := filepath.Join(config.PasteDir(e.api.d.DataDir), "pasted", video)
	mustWrite(pasted, "video bytes")
	for i := range miniHistoryPageSize + 2 {
		kind := event.KindTurnAssistant
		fields := map[string]string{"text": fmt.Sprintf("Reply %d", i)}
		if i == 0 {
			fields["text"] += " [Notes](Project%20notes.docx)"
		}
		if i == miniHistoryPageSize {
			fields["text"] += " ![preview](Scene%20preview.png)"
		}
		if i == miniHistoryPageSize+1 {
			kind = event.KindTurnUser
			fields = map[string]string{"prompt": "Please review.\n\nAttachment: \"" + pasted + "\"\n\n[Caprock Telegram request abc]\nRouting"}
		}
		body, _ := json.Marshal(fields)
		ev := &event.Event{SessionID: "c1", Source: event.SourceTranscript, Kind: kind, Key: fmt.Sprintf("history:%d", i), Ts: e.now.Add(time.Duration(i+10) * time.Second), Payload: body}
		if _, err := e.rec.Record(t.Context(), ev, rollup.SessionInfo{Cwd: cwd}); err != nil {
			t.Fatal(err)
		}
	}
	for i := range miniHistoryPageSize + 1 {
		ev := &event.Event{
			SessionID: "c1", Source: event.SourceTranscript, Kind: event.KindTurnAssistant,
			Key: fmt.Sprintf("usage-only:%d", i), Ts: e.now.Add(time.Duration(i+100) * time.Second),
			Payload: json.RawMessage(`{"reasoning":"internal"}`),
		}
		if _, err := e.rec.Record(t.Context(), ev, rollup.SessionInfo{Cwd: cwd}); err != nil {
			t.Fatal(err)
		}
	}
	b := telegram.New(&miniHistoryHost{}, t.TempDir(), nil)
	d := e.api.d
	d.Telegram = b
	s, ps, phone, _ := pairedPhones(t, d)
	const holderKey = "holder-key"
	code, err := ps.NewCodeForKey(holderKey)
	if err != nil {
		t.Fatal(err)
	}
	holder, err := ps.RedeemFrom(code, "Telegram holder", holderKey)
	if err != nil {
		t.Fatal(err)
	}
	other := pairedComputer(t, ps, "Other computer", true)
	b.Via = func() string { return holderKey }
	b.Route = func(telegram.HubMessage, func(error)) {}
	askHolder := func(path string) *http.Request {
		r := fromDevice(http.MethodGet, path, "", holder.Token)
		remote.SetPeerKey(r.Header, holderKey)
		return r
	}
	history := telegram.HubHistoryPath + "?session=c1&before="
	for _, dev := range []string{phone.Token, other.Token} {
		if w := serve(s, fromDevice(http.MethodGet, history+"0", "", dev)); w.Code != http.StatusForbidden {
			t.Fatalf("unexpected history access: %d", w.Code)
		}
	}
	read := func(path string) telegram.MiniHistoryPage {
		t.Helper()
		w := serve(s, askHolder(path))
		var got telegram.MiniHistoryPage
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &got) != nil {
			t.Fatalf("history: %d %s", w.Code, w.Body)
		}
		return got
	}
	page := read(history + "0")
	if len(page.Messages) != miniHistoryPageSize || page.Before == 0 || page.Messages[0].Text != "Reply 2" {
		t.Fatalf("wrong first page: %+v", page)
	}
	drawing := page.Messages[miniHistoryPageSize-2]
	prompt := page.Messages[miniHistoryPageSize-1]
	if len(drawing.Media) != 1 || drawing.Media[0].Name != image || len(prompt.Media) != 1 || prompt.Media[0].Name != video || strings.Contains(prompt.Text, "Routing") {
		t.Fatalf("wrong media or prompt: %+v; %+v", drawing, prompt)
	}
	mediaPath := telegram.HubMediaPath + "?session=c1&file="
	if w := serve(s, askHolder(mediaPath+url.QueryEscape(document))); w.Code != http.StatusNotFound {
		t.Fatalf("unindexed document was available: %d", w.Code)
	}
	catalog := read(fmt.Sprintf("%s%d", history, telegram.MiniFilesCursor))
	if len(catalog.Files) != 3 || len(catalog.Messages) != 0 {
		t.Fatalf("catalog missed a file outside the first page: %+v", catalog)
	}
	file := catalog.Files[2]
	if file.Name != document || file.Size != int64(len("word bytes")) || !strings.Contains(file.MIME, "wordprocessingml") {
		t.Fatalf("document metadata: %+v", file)
	}
	if w := serve(s, askHolder(mediaPath+url.QueryEscape(file.Path))); w.Code != http.StatusOK || w.Body.String() != "word bytes" {
		t.Fatalf("document download: %d %q", w.Code, w.Body)
	}
	if w := serve(s, askHolder(mediaPath+"Unshared.txt")); w.Code != http.StatusNotFound {
		t.Fatalf("unshared file was available: %d", w.Code)
	}
	older := read(fmt.Sprintf("%s%d", history, page.Before))
	if len(older.Messages) != 4 || older.Messages[3].Text != "Reply 1" || older.Before != 0 {
		t.Fatalf("wrong older page: %+v", older)
	}
	media := telegram.HubMediaPath + "?session=c1&file=" + url.QueryEscape(prompt.Media[0].Path)
	out := serve(s, askHolder(media))
	raw, _ := io.ReadAll(out.Body)
	if out.Code != http.StatusOK || string(raw) != "video bytes" || out.Header().Get("Content-Type") != "video/mp4" {
		t.Fatalf("media: %d %q", out.Code, raw)
	}
	out = serve(s, askHolder(telegram.HubMediaPath+"?session=c1&file=..%2Fother.png"))
	if out.Code != http.StatusNotFound {
		t.Fatalf("traversal returned %d", out.Code)
	}
}
