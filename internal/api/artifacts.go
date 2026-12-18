package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/telegram"
)

// sessionArtifactPath resolves a file within the session's working folder.
// Both the shown name and the resolved name must be ordinary workspace paths.
func (s *Server) sessionArtifactPath(w http.ResponseWriter, r *http.Request, name string) (root, rel string, ok bool) {
	sess, err := store.GetSession(r.Context(), s.d.Store.DB(), r.PathValue("id"))
	if err != nil {
		s.notFoundOrFail(w, err)
		return "", "", false
	}
	if !filepath.IsAbs(sess.Cwd) {
		s.failCode(w, http.StatusNotFound, errors.New("this session has no local folder"))
		return "", "", false
	}
	root, err = filepath.EvalSymlinks(sess.Cwd)
	if err != nil {
		s.failCode(w, http.StatusNotFound, errors.New("this session's folder is gone"))
		return "", "", false
	}
	if filepath.IsAbs(name) {
		name, err = filepath.Rel(sess.Cwd, name)
	}
	rel = filepath.ToSlash(name)
	if err != nil || !chatRelPath(rel) || !filepath.IsLocal(name) {
		s.failCode(w, http.StatusBadRequest, errors.New("choose a file inside this session's folder"))
		return "", "", false
	}
	return root, rel, true
}

func (s *Server) openArtifactFile(w http.ResponseWriter, root, rel string) (*os.File, os.FileInfo, bool) {
	real, ok := s.resolveArtifact(w, root, rel)
	if !ok {
		return nil, nil, false
	}
	name, err := filepath.Rel(root, real)
	if err != nil {
		s.fail(w, err)
		return nil, nil, false
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		s.failCode(w, http.StatusNotFound, errors.New("this session's folder is gone"))
		return nil, nil, false
	}
	defer func() { _ = dir.Close() }()
	info, err := dir.Stat(name)
	if err != nil {
		s.failCode(w, http.StatusNotFound, errors.New("no such file inside this session's folder"))
		return nil, nil, false
	}
	if !info.Mode().IsRegular() {
		s.failCode(w, http.StatusBadRequest, errors.New("not a regular file"))
		return nil, nil, false
	}
	file, err := dir.Open(name)
	if err != nil {
		s.failCode(w, http.StatusNotFound, errors.New("no such file inside this session's folder"))
		return nil, nil, false
	}
	info, err = file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		_ = file.Close()
		s.failCode(w, http.StatusBadRequest, errors.New("not a regular file"))
		return nil, nil, false
	}
	return file, info, true
}

func (s *Server) resolveArtifact(w http.ResponseWriter, root, rel string) (string, bool) {
	real, err := filepath.EvalSymlinks(filepath.Join(root, filepath.FromSlash(rel)))
	if err != nil {
		s.failCode(w, http.StatusNotFound, errors.New("no such file"))
		return "", false
	}
	back, err := filepath.Rel(root, real)
	if err != nil || !filepath.IsLocal(back) || !chatRelPath(filepath.ToSlash(back)) {
		s.failCode(w, http.StatusForbidden, errors.New("that path leads outside the session's files"))
		return "", false
	}
	return real, true
}

func (s *Server) handleSessionArtifact(w http.ResponseWriter, r *http.Request) {
	if !isLocal(r) {
		s.failCode(w, http.StatusForbidden, errors.New("previews are available on the computer running this session"))
		return
	}
	name := r.URL.Query().Get("path")
	file, info := s.replyMediaForPreview(r, name)
	rel := filepath.ToSlash(name)
	if file == nil {
		root, path, ok := s.sessionArtifactPath(w, r, name)
		if !ok {
			return
		}
		rel = path
		kind := chatFileKind(rel)
		if kind != "video" && kind != "image" {
			s.failCode(w, http.StatusUnsupportedMediaType, errors.New("only images and videos are previewed"))
			return
		}
		file, info, ok = s.openArtifactFile(w, root, rel)
		if !ok {
			return
		}
	}
	kind := chatFileKind(rel)
	defer func() { _ = file.Close() }()
	if kind == "image" && info.Size() > chatFileMaxBytes {
		s.failCode(w, http.StatusRequestEntityTooLarge, errors.New("this image is larger than 50 MB"))
		return
	}
	w.Header().Set("Content-Type", chatFileType(rel))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
	http.ServeContent(w, r, filepath.Base(rel), info.ModTime(), file)
}

func (s *Server) replyMediaForPreview(r *http.Request, name string) (*os.File, os.FileInfo) {
	if s.d.DataDir == "" || !store.IsReplyScratchMedia(name) {
		return nil, nil
	}
	session := r.PathValue("id")
	if file, info := store.OpenReplyMedia(s.d.DataDir, session, name); file != nil {
		return file, info
	}
	if store.ReplyMediaRecorded(r.Context(), s.d.Store.DB(), session, name) &&
		store.CaptureReplyMedia(s.d.DataDir, session, name) == nil {
		return store.OpenReplyMedia(s.d.DataDir, session, name)
	}
	return nil, nil
}

// The native opener accepts ordinary documents and media. Other file types
// can be shown in their folder.
func canOpenArtifact(name string) bool {
	kind := chatFileKind(name)
	if kind == "image" || kind == "video" || kind == "pdf" || kind == "markdown" || kind == "html" {
		return true
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".txt", ".csv", ".tsv", ".json", ".log", ".doc", ".docx", ".xls", ".xlsx",
		".ppt", ".pptx", ".odt", ".ods", ".odp", ".rtf", ".mp3", ".wav", ".m4a",
		".flac", ".ogg", ".zip", ".7z", ".rar":
		return true
	}
	return false
}

var showArtifactFolder = revealArtifact

func (s *Server) handleOpenSessionArtifact(w http.ResponseWriter, r *http.Request) {
	if !isLocal(r) {
		s.failCode(w, http.StatusForbidden, errors.New("files open on the computer running this session"))
		return
	}
	var body struct {
		Path string `json:"path"`
		Mode string `json:"mode"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&body); err != nil || (body.Mode != "app" && body.Mode != "folder") {
		s.failCode(w, http.StatusBadRequest, errors.New("choose whether to open the file or its folder"))
		return
	}
	root, rel, ok := s.sessionArtifactPath(w, r, body.Path)
	if !ok {
		return
	}
	real, ok := s.resolveArtifact(w, root, rel)
	if !ok {
		return
	}
	if info, err := os.Stat(real); err != nil || !info.Mode().IsRegular() {
		s.failCode(w, http.StatusBadRequest, errors.New("not a regular file"))
		return
	}
	var err error
	if body.Mode == "folder" {
		err = showArtifactFolder(real)
	} else if canOpenArtifact(rel) && canOpenArtifact(real) {
		err = openWithSystem(real)
	} else {
		s.failCode(w, http.StatusUnsupportedMediaType, errors.New("open the containing folder for this file type"))
		return
	}
	if err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"opened": true})
}

func (s *Server) handleSendSessionArtifact(w http.ResponseWriter, r *http.Request) {
	if !isLocal(r) {
		s.failCode(w, http.StatusForbidden, errors.New("send files through the bot on the computer running this session"))
		return
	}
	if !s.requireTelegram(w) {
		return
	}
	var body struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&body); err != nil {
		s.failCode(w, http.StatusBadRequest, errors.New("choose the file to send"))
		return
	}
	root, rel, ok := s.sessionArtifactPath(w, r, body.Path)
	if !ok {
		return
	}
	file, info, ok := s.openArtifactFile(w, root, rel)
	if !ok {
		return
	}
	defer func() { _ = file.Close() }()
	if info.Size() > telegram.MaxLocalDocumentBytes {
		s.failCode(w, http.StatusRequestEntityTooLarge, telegram.ErrLocalDocumentTooLarge)
		return
	}
	sender, supported := s.d.Telegram.(interface {
		SendSessionDocument(context.Context, string, int64, string, string, io.Reader) (int64, error)
	})
	if !supported {
		s.failCode(w, http.StatusNotImplemented, telegram.ErrDocumentRoute)
		return
	}
	session := r.PathValue("id")
	prompts, err := store.LastEventsFiltered(r.Context(), s.d.Store.DB(), session, 1,
		store.EventFilter{MainOnly: true, Kinds: []string{string(event.KindTurnUser)}})
	if err != nil {
		s.fail(w, err)
		return
	}
	if len(prompts) == 0 {
		s.failCode(w, http.StatusConflict, telegram.ErrDocumentRoute)
		return
	}
	var origin struct {
		Request string `json:"telegram_request"`
	}
	_ = json.Unmarshal(prompts[0].Payload, &origin)
	id, err := sender.SendSessionDocument(r.Context(), session, prompts[0].ID, origin.Request, filepath.Base(rel), file)
	switch {
	case errors.Is(err, telegram.ErrDocumentTooLarge):
		s.failCode(w, http.StatusRequestEntityTooLarge, err)
	case errors.Is(err, telegram.ErrNotPaired), errors.Is(err, telegram.ErrDocumentRoute):
		s.failCode(w, http.StatusConflict, err)
	case err != nil:
		s.failCode(w, http.StatusBadGateway, err)
	default:
		writeJSON(w, http.StatusOK, map[string]any{"sent": true, "message_id": id})
	}
}

// TelegramOutputFileType is the set of regular artifact formats used in automatic
// final replies. Web URLs and private config paths are never file candidates.
func TelegramOutputFileType(name string) bool {
	if strings.Contains(name, "://") {
		return false
	}
	base := strings.ToLower(filepath.Base(name))
	stem := strings.TrimSuffix(base, filepath.Ext(base))
	switch stem {
	case "agents", "claude", "credentials", "secrets", "tokens", "passwords", "auth":
		return false
	}
	kind := chatFileKind(name)
	if kind == "image" || kind == "video" || kind == "pdf" {
		return true
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".md", ".txt", ".docx", ".doc", ".pptx", ".ppt", ".xlsx", ".xls", ".csv", ".tsv", ".odt", ".ods", ".odp",
		".rtf", ".mp3", ".wav", ".m4a", ".ogg", ".flac", ".zip", ".7z", ".rar", ".patch", ".diff":
		return true
	}
	return false
}

// OpenTelegramOutputFile opens a normal output inside a local session workspace.
// Both the named and resolved path must be eligible. os.Root blocks symlink races.
func OpenTelegramOutputFile(cwd, name string) (*os.File, string, error) {
	refused := errors.New("output file is not available in the session workspace")
	if !filepath.IsAbs(cwd) || !TelegramOutputFileType(name) {
		return nil, "", refused
	}
	var err error
	if filepath.IsAbs(name) {
		name, err = filepath.Rel(cwd, name)
	}
	if err != nil || !filepath.IsLocal(name) || !chatRelPath(filepath.ToSlash(name)) {
		return nil, "", refused
	}
	root, err := filepath.EvalSymlinks(cwd)
	if err != nil {
		return nil, "", refused
	}
	actual, err := filepath.EvalSymlinks(filepath.Join(root, name))
	if err != nil {
		return nil, "", refused
	}
	rel, err := filepath.Rel(root, actual)
	if err != nil || !filepath.IsLocal(rel) || !chatRelPath(filepath.ToSlash(rel)) || !TelegramOutputFileType(rel) {
		return nil, "", refused
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		return nil, "", refused
	}
	defer dir.Close()
	info, err := dir.Stat(rel)
	if err != nil || !info.Mode().IsRegular() || info.Size() > telegram.MaxLocalDocumentBytes {
		return nil, "", refused
	}
	file, err := dir.Open(rel)
	if err != nil {
		return nil, "", refused
	}
	info, err = file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > telegram.MaxLocalDocumentBytes {
		file.Close()
		return nil, "", refused
	}
	return file, filepath.Base(name), nil
}
