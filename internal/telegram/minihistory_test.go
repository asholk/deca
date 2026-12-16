package telegram

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

type mediaTestHost struct{ Host }

func (mediaTestHost) Bot() (string, string) { return "2:history-token", "42" }
func (mediaTestHost) ChatOn() bool          { return true }

func TestMiniFilesFromAnOlderLinkedComputer(t *testing.T) {
	var cursors []string
	client := HubClient{Do: func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != HubHistoryPath || r.URL.Query().Get("session") != "fixture" {
			t.Fatalf("unexpected request: %s", r.URL.Path)
		}
		cursor := r.URL.Query().Get("before")
		cursors = append(cursors, cursor)
		w := httptest.NewRecorder()
		switch cursor {
		case "-2":
			w.WriteHeader(http.StatusBadRequest)
		case "0":
			_, _ = io.WriteString(w, `{"before":11,"messages":[{"media":[{"name":"poster.png","mime":"image/png","path":"poster.png"}]}]}`)
		case "11":
			_, _ = io.WriteString(w, `{"messages":[{"media":[{"name":"poster.png","mime":"image/png","path":"poster.png"},{"name":"clip.mp4","mime":"video/mp4","path":"clip.mp4"}]}]}`)
		default:
			t.Fatalf("unexpected cursor: %s", cursor)
		}
		return w.Result(), nil
	}}
	page, err := client.MiniHistory(t.Context(), "fixture", MiniFilesCursor)
	if err != nil || !page.LegacyFiles || len(page.Files) != 2 || page.Files[1].Name != "clip.mp4" || strings.Join(cursors, ",") != "-2,0,11" {
		t.Fatalf("legacy catalog: %+v, %v, cursors %v", page, err, cursors)
	}
}

func TestMiniHistoryMediaIsLazyRangedAndExpiresAfterClose(t *testing.T) {
	now := time.Now().Truncate(time.Second)
	pairedAt, until := now.UnixMilli(), now.Add(menuGrantTTL).Unix()
	b := New(mediaTestHost{}, t.TempDir(), nil)
	b.Now = func() time.Time { return now }
	b.LiveMini, b.PersistentMenu = true, true
	b.MiniURL = "https://mini.example/telegram-sessions/#caprock="
	if err := b.Store.Update(func(s *State) {
		s.ChatID, s.PairedAt, s.ReplyMenuUntil = "42", pairedAt, until
	}); err != nil {
		t.Fatal(err)
	}
	token, chat := b.Host.Bot()
	target := PrivateTarget{token: token, chat: chat}
	grant := liveMiniGrant(target, pairedAt, until)
	session := miniTicket{Grant: grant, Machine: "peer", Session: "session"}
	var closedAt int64
	calls := 0
	b.MiniHistory = func(_ context.Context, machine, id string, before int64) (MiniHistoryPage, error) {
		if id != session.Session || machine != session.Machine {
			t.Fatalf("wrong session: %s %s", machine, id)
		}
		if before == MiniStatusCursor {
			return MiniHistoryPage{Ended: closedAt > 0, ClosedAt: closedAt}, nil
		}
		if before == MiniFilesCursor {
			return MiniHistoryPage{Files: []MiniHistoryMedia{{Name: "Notes.docx", Path: "Notes.docx", MIME: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", Size: 10}}}, nil
		}
		return MiniHistoryPage{Messages: []MiniHistoryMessage{{
			Role: "assistant", Text: "Here is the clip.", At: now.UnixMilli(),
			Media: []MiniHistoryMedia{{Name: "clip.mp4", Path: "folder/clip.mp4", MIME: "video/mp4"}},
		}}}, nil
	}
	b.MiniMedia = func(_ context.Context, machine, id, path string) (io.ReadCloser, error) {
		calls++
		if machine != session.Machine || id != session.Session || (path != "folder/clip.mp4" && path != "Notes.docx") {
			t.Fatalf("wrong file source: %s %s %s", machine, id, path)
		}
		return io.NopCloser(strings.NewReader("0123456789")), nil
	}
	request := func(method, path, body, origin, rng string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "https://mini.example"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		r.Header.Set("Range", rng)
		w := httptest.NewRecorder()
		b.ServeMiniLaunch(w, r)
		return w
	}
	path := MiniLaunchPath
	body := `{"grant":` + strconv.Quote(grant) + `,"history":` + strconv.Quote(sealMiniTicket(target, session)) + `}`
	w := request(http.MethodPost, path, body, "", "")
	var page MiniHistoryPage
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Messages) != 1 || calls != 0 {
		t.Fatalf("history did not return text before media: %d %s (%d calls)", w.Code, w.Body, calls)
	}
	media := page.Messages[0].Media[0]
	if media.Path != "" || !strings.HasPrefix(media.URL, MiniMediaPath) {
		t.Fatalf("history exposed a source path or omitted the media ticket: %+v", media)
	}
	if w := request(http.MethodHead, media.URL, "", "https://another.example", ""); w.Code != http.StatusForbidden || calls != 0 {
		t.Fatalf("cross-origin media request: %d", w.Code)
	}
	if w := request(http.MethodHead, media.URL+"tampered", "", "", ""); w.Code != http.StatusUnauthorized || calls != 0 {
		t.Fatalf("tampered media request: %d", w.Code)
	}
	if w := request(http.MethodHead, media.URL, "", "", ""); w.Code != http.StatusOK || w.Body.Len() != 0 || calls != 1 {
		t.Fatalf("media did not stage on demand: %d, %d calls", w.Code, calls)
	}
	if w := request(http.MethodGet, media.URL, "", "", "bytes=2-5"); w.Code != http.StatusPartialContent || w.Body.String() != "2345" || calls != 1 {
		t.Fatalf("cached range: %d %q, %d calls", w.Code, w.Body, calls)
	}
	w = request(http.MethodPost, path, strings.TrimSuffix(body, "}")+`,"files":true}`, "", "")
	page = MiniHistoryPage{}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Files) != 1 || page.Files[0].Path != "" || page.Files[0].Size != 10 || calls != 1 {
		t.Fatalf("catalog read file bytes or exposed a source path: %d %s (%d calls)", w.Code, w.Body, calls)
	}
	if w := request(http.MethodGet, page.Files[0].URL+"&download=1", "", "", ""); w.Code != http.StatusOK || w.Body.String() != "0123456789" || !strings.Contains(w.Header().Get("Content-Disposition"), "attachment; filename=Notes.docx") || calls != 2 {
		t.Fatalf("download: %d %q (%d calls)", w.Code, w.Header().Get("Content-Disposition"), calls)
	}
	closedAt = now.UnixMilli()
	b.sweepMiniMedia(t.Context())
	now = now.Add(miniMediaKeep - time.Second)
	b.sweepMiniMedia(t.Context())
	if w := request(http.MethodGet, media.URL, "", "", ""); w.Code != http.StatusOK || calls != 2 {
		t.Fatalf("media was removed before the retention period: %d", w.Code)
	}
	now = now.Add(time.Second)
	b.sweepMiniMedia(t.Context())
	if dirs, _ := os.ReadDir(b.miniCache.root); len(dirs) != 0 {
		t.Fatalf("closed session still has media cached: %v", dirs)
	}
}
