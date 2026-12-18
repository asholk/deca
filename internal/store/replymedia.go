package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/dspv/caprock/internal/event"
)

const maxReplyMediaBytes = 256 << 20

var replyMediaReference = regexp.MustCompile("(\x60[^\r\n\x60]+\x60)|\\]\\((<[^\\r\\n>]+>|[^()\\s]+)\\)")
var replyMediaSuffix = regexp.MustCompile(`(?i)\.(?:png|jpe?g|gif|webp|avif|bmp|ico|mp4|mov|m4v|webm)$`)

// Other external files still require explicit attach. This only handles the
// per-session Claude scratchpad below the local account's temporary directory.
func replyScratchFile(temp, raw string) (root, name string) {
	if !filepath.IsAbs(raw) || !replyMediaSuffix.MatchString(raw) || len(raw) > 4096 ||
		strings.ContainsAny(raw, "\x00\r\n") {
		return "", ""
	}
	for _, part := range strings.Split(filepath.ToSlash(raw), "/") {
		if part == "." || part == ".." {
			return "", ""
		}
	}
	rel, err := filepath.Rel(temp, filepath.FromSlash(raw))
	if err != nil || !filepath.IsLocal(rel) {
		return "", ""
	}
	parts := strings.Split(filepath.ToSlash(rel), "/")
	if len(parts) < 5 || parts[0] != "claude" || parts[1] != "s" || parts[3] != "scratchpad" {
		return "", ""
	}
	if _, err := strconv.ParseUint(parts[2], 10, 64); err != nil {
		return "", ""
	}
	return filepath.Join(temp, filepath.FromSlash(strings.Join(parts[:4], "/"))),
		filepath.FromSlash(strings.Join(parts[4:], "/"))
}

func ReplyMediaPaths(ev event.Event) []string {
	if ev.Subagent() || ev.Source == event.SourceImport {
		return nil
	}
	var text string
	switch ev.Kind {
	case event.KindAgentStop, event.KindTurnEnd:
		text, _ = ev.FinalAnswer()
	case event.KindTurnAssistant:
		var payload struct{ Text string }
		_ = json.Unmarshal(ev.Payload, &payload)
		text = payload.Text
	}
	return replyMediaPaths(os.TempDir(), text)
}

func replyMediaPaths(temp, text string) []string {
	var paths []string
	var fence byte
	for _, line := range strings.Split(text, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "\x60\x60\x60") || strings.HasPrefix(trimmed, "~~~") {
			switch fence {
			case 0:
				fence = trimmed[0]
			case trimmed[0]:
				fence = 0
			}
			continue
		}
		if fence != 0 {
			continue
		}
		for _, match := range replyMediaReference.FindAllStringSubmatch(line, -1) {
			raw := strings.Trim(match[1], "\x60")
			if raw == "" {
				raw = strings.Trim(match[2], "<>")
				if decoded, err := url.PathUnescape(raw); err == nil {
					raw = decoded
				}
			}
			if len(raw) >= 4 && raw[0] == '/' && raw[2] == ':' {
				raw = raw[1:]
			}
			raw = filepath.ToSlash(raw)
			if root, _ := replyScratchFile(temp, raw); root != "" && !slices.Contains(paths, raw) {
				paths = append(paths, raw)
				if len(paths) == 12 {
					return paths
				}
			}
		}
	}
	return paths
}

// A historical cache miss may be filled only from a reference in that same
// session's recorded assistant conversation.
func ReplyMediaRecorded(ctx context.Context, q Querier, session, file string) bool {
	expr := "lower(replace(COALESCE(json_extract(" + ZPayloadE + ", '$.last_assistant_message')," +
		"json_extract(" + ZPayloadE + ", '$.text'), ''), char(92), '/'))"
	needle := strings.ToLower(filepath.ToSlash(file))
	rows, err := q.QueryContext(ctx, "SELECT "+eventCols+` FROM events e
		WHERE e.sid = (SELECT sid FROM sessions WHERE session_id = ?)
		  AND e.kind IN ('turn.assistant', 'turn.end', 'agent.stop')
		  AND (instr(`+expr+`, ?) > 0 OR instr(`+expr+`, ?) > 0)
		ORDER BY e.ts DESC, e.id DESC`, session, needle, strings.ToLower((&url.URL{Path: needle}).EscapedPath()))
	if err != nil {
		return false
	}
	defer rows.Close()
	for rows.Next() {
		ev, err := scanEvent(rows)
		if err != nil {
			return false
		}
		for _, found := range ReplyMediaPaths(ev) {
			if strings.EqualFold(found, filepath.ToSlash(file)) {
				return true
			}
		}
	}
	return false
}

func IsReplyScratchMedia(file string) bool {
	root, _ := replyScratchFile(os.TempDir(), file)
	return root != ""
}

func replyMediaKey(session, file string) string {
	name := filepath.ToSlash(file)
	if filepath.VolumeName(file) != "" {
		name = strings.ToLower(name)
	}
	key := sha256.Sum256([]byte(session + "\x00" + name))
	return hex.EncodeToString(key[:])
}

func OpenReplyMedia(dir, session, file string) (*os.File, os.FileInfo) {
	if dir == "" || !IsReplyScratchMedia(file) {
		return nil, nil
	}
	f, err := os.Open(filepath.Join(dir, "reply-media", replyMediaKey(session, file)))
	if err != nil {
		return nil, nil
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		_ = f.Close()
		return nil, nil
	}
	return f, info
}

func CaptureReplyMedia(dir, session, file string) error {
	return captureReplyMedia(os.TempDir(), dir, session, file)
}

func captureReplyMedia(temp, dir, session, file string) error {
	root, name := replyScratchFile(temp, file)
	if dir == "" || root == "" {
		return os.ErrInvalid
	}
	// Reject reparse points along the scratchpad root and use OpenRoot to
	// prevent a file inside it from resolving to somewhere else.
	realTemp, err := filepath.EvalSymlinks(temp)
	if err != nil {
		return err
	}
	tail, err := filepath.Rel(temp, root)
	if err != nil {
		return err
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return err
	}
	if same, err := filepath.Rel(filepath.Join(realTemp, tail), realRoot); err != nil || same != "." {
		return os.ErrInvalid
	}
	source, err := os.OpenRoot(realRoot)
	if err != nil {
		return err
	}
	defer source.Close()
	input, err := source.Open(name)
	if err != nil {
		return err
	}
	defer input.Close()
	info, err := input.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 || info.Size() > maxReplyMediaBytes {
		return os.ErrInvalid
	}
	cache := filepath.Join(dir, "reply-media")
	if err := os.MkdirAll(cache, 0o700); err != nil {
		return err
	}
	dest := filepath.Join(cache, replyMediaKey(session, file))
	if previous, err := os.Stat(dest); err == nil && previous.Size() == info.Size() &&
		previous.ModTime().Equal(info.ModTime()) {
		return nil
	}
	tmp, err := os.CreateTemp(cache, ".capture-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	count, copyErr := io.Copy(tmp, io.LimitReader(input, maxReplyMediaBytes+1))
	if err := errors.Join(copyErr, tmp.Close()); err != nil {
		return err
	}
	if count != info.Size() {
		return os.ErrInvalid
	}
	if err := os.Chtimes(tmp.Name(), info.ModTime(), info.ModTime()); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), dest)
}
