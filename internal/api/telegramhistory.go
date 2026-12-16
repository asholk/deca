package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/dspv/caprock/internal/config"
	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/pairing"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/telegram"
)

const miniHistoryPageSize = 20

var miniConversation = store.EventFilter{MainOnly: true, Kinds: []string{string(event.KindTurnUser), string(event.KindTurnAssistant)}, ConversationText: true}

func (s *Server) MiniHistory(ctx context.Context, id string, before int64) (telegram.MiniHistoryPage, error) {
	page := telegram.MiniHistoryPage{Messages: []telegram.MiniHistoryMessage{}}
	q := s.d.Store.DB()
	sess, err := store.GetSession(ctx, q, id)
	if errors.Is(err, sql.ErrNoRows) && before == telegram.MiniStatusCursor {
		page.Ended = true
		return page, nil
	}
	if err != nil {
		return page, err
	}
	page.Ended = sess.Status == store.StatusEnded
	if page.Ended {
		page.ClosedAt = sess.IdleEndedAt
		if ends, err := store.LastEventsFiltered(ctx, q, id, 1, store.EventFilter{MainOnly: true, Kinds: []string{string(event.KindSessionEnd)}}); err == nil && len(ends) > 0 {
			// A session may have resumed since the last recorded close.
			if end := ends[0].Ts.UnixMilli(); end >= sess.LastEventAt {
				page.ClosedAt = max(page.ClosedAt, end)
			}
		}
	}
	if before == telegram.MiniStatusCursor {
		return page, nil
	}
	if before == telegram.MiniFilesCursor {
		page.Files, err = s.miniFileCatalog(ctx, sess)
		return page, err
	}
	rows, err := store.EventsBeforeFiltered(ctx, q, id, before, miniHistoryPageSize+1, miniConversation)
	if err != nil {
		return page, err
	}
	if len(rows) > miniHistoryPageSize {
		rows = rows[1:]
		page.Before = rows[0].ID
	}
	var files []telegram.MiniHistoryMedia
	for _, row := range rows {
		role, body, prompt := miniConversationText(row)
		if body == "" {
			continue
		}
		media := s.miniHistoryFiles(sess, body, prompt)
		files = append(files, media...)
		if len(body) > 16<<10 {
			body = strings.ToValidUTF8(body[:16<<10], "") + "…"
		}
		page.Messages = append(page.Messages, telegram.MiniHistoryMessage{Role: role, Text: body, At: row.Ts.UnixMilli(), Media: media})
	}
	return page, s.keepMiniFiles(ctx, id, files, false)
}

func miniConversationText(row event.Event) (role, body string, prompt int64) {
	var payload struct {
		Prompt string `json:"prompt"`
		Text   string `json:"text"`
	}
	if json.Unmarshal(row.Payload, &payload) != nil {
		return "", "", 0
	}
	role, body = "assistant", payload.Text
	if row.Kind == event.KindTurnUser {
		role, prompt = "user", row.ID
		if payload.Prompt != "" {
			body = payload.Prompt
		}
		body, _, _ = strings.Cut(body, "\n\n[Caprock Telegram request ")
	}
	return role, strings.TrimSpace(body), prompt
}

func (s *Server) miniFileCatalog(ctx context.Context, sess store.Session) ([]telegram.MiniHistoryMedia, error) {
	const batch = 150
	var files []telegram.MiniHistoryMedia
	seen := map[string]bool{}
	for before := int64(0); ; {
		rows, err := store.EventsBeforeFiltered(ctx, s.d.Store.DB(), sess.SessionID, before, batch, miniConversation)
		if err != nil {
			return nil, err
		}
		for i := len(rows) - 1; i >= 0; i-- {
			_, body, prompt := miniConversationText(rows[i])
			for _, file := range s.miniHistoryFiles(sess, body, prompt) {
				if !seen[file.Path] {
					seen[file.Path] = true
					files = append(files, file)
				}
			}
		}
		if len(rows) < batch {
			break
		}
		before = rows[0].ID
	}
	return files, s.keepMiniFiles(ctx, sess.SessionID, files, true)
}

func (s *Server) keepMiniFiles(ctx context.Context, id string, files []telegram.MiniHistoryMedia, replace bool) error {
	rows := make([]store.TelegramFile, 0, len(files))
	for _, file := range files {
		rows = append(rows, store.TelegramFile{Ref: file.Path, Name: file.Name, MIME: file.MIME, Size: file.Size})
	}
	return s.d.Store.KeepTelegramFiles(ctx, id, rows, replace)
}

// Only paths already present in the conversation can be previewed. Quoted and
// Markdown paths preserve spaces, and bare workspace paths cover simple replies.
var miniMediaReferences = regexp.MustCompile("(?:\\]\\(([^()\\r\\n]+)\\)|\"([^\"\\r\\n]+)\"|`([^`\\r\\n]+)`|((?:[A-Za-z]:[\\\\/]|[./\\\\])?[\\pL\\pN_@+.-]+(?:[\\\\/][\\pL\\pN_@+.-]+)*\\.(?i:png|jpe?g|gif|webp|avif|svg|bmp|ico|mp4|m4v|mov|webm|mp3|wav|m4a|ogg|pdf|txt|docx?|xlsx?|pptx?|csv|zip|md)\\b))")

func (s *Server) miniHistoryFiles(sess store.Session, body string, prompt int64) []telegram.MiniHistoryMedia {
	var out []telegram.MiniHistoryMedia
	seen := map[string]bool{}
	for _, match := range miniMediaReferences.FindAllStringSubmatch(body, -1) {
		var name string
		switch {
		case match[1] != "":
			name, _ = url.PathUnescape(strings.Trim(match[1], "<>"))
		case match[2] != "":
			name = match[2]
		case match[3] != "":
			name = match[3]
		default:
			name = match[4]
		}
		if name == "" || len(name) > 1024 || strings.Contains(name, "://") {
			continue
		}
		name = filepath.FromSlash(strings.TrimSpace(name))
		root, rel, ok := miniRelative(sess.Cwd, name)
		ref := rel
		if !ok && prompt > 0 && s.d.DataDir != "" && filepath.IsAbs(name) {
			root, rel, ok = miniRelative(config.PasteDir(s.d.DataDir), name)
			ref = "paste:" + rel
		}
		var real string
		switch {
		case ok && miniFileType(rel) != "":
			real, _ = miniMediaRealPath(root, rel)
		case prompt > 0 && miniPromptVideo(name) && promptNames(body, name):
			rel = filepath.ToSlash(name)
			ref = "video:" + strconv.FormatInt(prompt, 10) + ":" + name
			real, _ = filepath.EvalSymlinks(name)
		}
		if real == "" || seen[ref] {
			continue
		}
		// Metadata only. File bytes are read by MiniMedia on demand.
		info, err := os.Stat(real)
		if err != nil || !info.Mode().IsRegular() || info.Size() > telegram.MiniMediaMaxBytes {
			continue
		}
		seen[ref] = true
		out = append(out, telegram.MiniHistoryMedia{Name: filepath.Base(rel), MIME: miniFileType(rel), Size: info.Size(), Path: ref})
	}
	return out
}

func miniFileType(rel string) string {
	if typ := chatFileType(rel); typ != "application/octet-stream" {
		return typ
	}
	ext := strings.ToLower(filepath.Ext(rel))
	switch ext {
	case ".doc":
		return "application/msword"
	case ".docx":
		return "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
	case ".xlsx":
		return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
	case ".pptx":
		return "application/vnd.openxmlformats-officedocument.presentationml.presentation"
	case ".xls", ".ppt", ".odt", ".ods", ".rtf", ".zip", ".7z", ".rar", ".mp3", ".wav", ".m4a", ".ogg", ".flac", ".opus":
		if typ := mime.TypeByExtension(ext); typ != "" {
			return typ
		}
		return "application/octet-stream"
	default:
		return ""
	}
}

// Desktop video drops leave their absolute path in the user's prompt.
func miniPromptVideo(name string) bool {
	if !filepath.IsAbs(name) || strings.HasPrefix(filepath.ToSlash(name), "//") {
		return false
	}
	_, supported := videoTypes[strings.ToLower(filepath.Ext(name))]
	return supported
}

func miniRelative(root, name string) (string, string, bool) {
	if !filepath.IsAbs(root) {
		return "", "", false
	}
	if filepath.IsAbs(name) {
		var err error
		name, err = filepath.Rel(root, name)
		if err != nil {
			return "", "", false
		}
	}
	name = strings.TrimPrefix(name, "."+string(filepath.Separator))
	rel := filepath.ToSlash(name)
	return root, rel, filepath.IsLocal(name) && chatRelPath(rel)
}

func miniMediaRealPath(root, rel string) (string, error) {
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", err
	}
	real, err := filepath.EvalSymlinks(filepath.Join(root, filepath.FromSlash(rel)))
	if err != nil {
		return "", err
	}
	if _, _, ok := miniRelative(root, real); !ok {
		return "", os.ErrPermission
	}
	return real, nil
}

func (s *Server) MiniMedia(ctx context.Context, id, ref string) (*os.File, string, error) {
	sess, err := store.GetSession(ctx, s.d.Store.DB(), id)
	if err != nil {
		return nil, "", err
	}
	if source, ok := strings.CutPrefix(ref, "video:"); ok {
		return s.miniAttachedVideo(ctx, id, source)
	}
	root, rel := sess.Cwd, ref
	if path, paste := strings.CutPrefix(ref, "paste:"); paste && s.d.DataDir != "" {
		root, rel = config.PasteDir(s.d.DataDir), path
	}
	kind := chatFileKind(rel)
	if !filepath.IsAbs(root) || !chatRelPath(rel) || miniFileType(rel) == "" {
		return nil, "", os.ErrPermission
	}
	if kind != "image" && kind != "video" && !s.d.Store.HasTelegramFile(ctx, id, ref) {
		return nil, "", os.ErrPermission
	}
	// Match the workspace artifact boundary and keep the open below a rooted
	// directory even if a symlink is swapped after its target is checked.
	root, err = filepath.EvalSymlinks(root)
	if err != nil {
		return nil, "", err
	}
	real, err := miniMediaRealPath(root, rel)
	if err != nil {
		return nil, "", err
	}
	name, err := filepath.Rel(root, real)
	if err != nil {
		return nil, "", err
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		return nil, "", err
	}
	defer dir.Close()
	info, err := dir.Stat(name)
	if err != nil || !info.Mode().IsRegular() {
		return nil, "", os.ErrNotExist
	}
	f, err := dir.Open(name)
	if err != nil {
		return nil, "", err
	}
	return miniMediaFile(f, rel)
}

func (s *Server) miniAttachedVideo(ctx context.Context, session, ref string) (*os.File, string, error) {
	cursor, name, _ := strings.Cut(ref, ":")
	id, err := strconv.ParseInt(cursor, 10, 64)
	if err != nil || id <= 0 || !miniPromptVideo(name) {
		return nil, "", os.ErrPermission
	}
	text, err := store.SessionPromptText(ctx, s.d.Store.DB(), id, session)
	if err != nil || !promptNames(text, name) {
		return nil, "", os.ErrPermission
	}
	resolved, err := filepath.EvalSymlinks(name)
	if err != nil || !miniPromptVideo(resolved) {
		return nil, "", os.ErrPermission
	}
	info, err := os.Stat(resolved)
	if err != nil || !info.Mode().IsRegular() {
		return nil, "", os.ErrNotExist
	}
	f, err := os.Open(resolved)
	if err != nil {
		return nil, "", err
	}
	return miniMediaFile(f, filepath.ToSlash(name))
}

func miniMediaFile(f *os.File, rel string) (*os.File, string, error) {
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > telegram.MiniMediaMaxBytes {
		_ = f.Close()
		return nil, "", errors.New("media is not a supported regular file")
	}
	return f, miniFileType(rel), nil
}

func (s *Server) handleTelegramHistory(w http.ResponseWriter, r *http.Request) {
	access, ok := s.d.Telegram.(interface{ AllowsMiniHistory(string) bool })
	dev := deviceFrom(r)
	if !ok || dev == nil || dev.Kind != pairing.KindMachine || dev.Pending || !access.AllowsMiniHistory(dev.Key) {
		s.failCode(w, http.StatusForbidden, errors.New("only this computer's paired Telegram holder can read Mini App history"))
		return
	}
	id := r.URL.Query().Get("session")
	if r.URL.Path == telegram.HubMediaPath {
		file, mime, err := s.MiniMedia(r.Context(), id, r.URL.Query().Get("file"))
		if err != nil {
			s.failCode(w, http.StatusNotFound, errors.New("media unavailable"))
			return
		}
		defer file.Close()
		w.Header().Set("Content-Type", mime)
		w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
		http.ServeContent(w, r, "", time.Time{}, file)
		return
	}
	before, err := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	if err != nil || before < telegram.MiniFilesCursor {
		s.failCode(w, http.StatusBadRequest, errors.New("invalid history cursor"))
		return
	}
	page, err := s.MiniHistory(r.Context(), id, before)
	if err != nil {
		s.notFoundOrFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, page)
}
