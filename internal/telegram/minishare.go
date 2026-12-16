package telegram

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
)

type miniShare struct {
	Ticket string `json:"ticket"`
	Text   string `json:"text"`
}

// Keep structured file references separate from the conversation. Ordinary
// square brackets and fenced code continue to be shown as written.
var miniPathLink = regexp.MustCompile(`!?\[([^\]\r\n]*)\]\(((?:[A-Za-z]:[\\/]|/)[^)\r\n]+)\)`)
var miniBracketPath = regexp.MustCompile(`\[((?:[A-Za-z]:[\\/]|/)[^\]\r\n]+)\]|\x60((?:[A-Za-z]:[\\/]|/)[^\x60\r\n]+)\x60`)

func miniReadableText(body string) (string, []string) {
	var details []string
	seen := map[string]bool{}
	note := func(raw string) string {
		name := strings.Trim(strings.TrimSpace(raw), `"<>`)
		if !seen[name] {
			seen[name] = true
			details = append(details, name)
		}
		return path.Base(strings.ReplaceAll(name, "\\", "/"))
	}
	lines := strings.Split(body, "\n")
	var visible []string
	fence := ""
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if fence != "" {
			visible = append(visible, line)
			if strings.HasPrefix(trimmed, fence) {
				fence = ""
			}
			continue
		}
		if strings.HasPrefix(trimmed, "\x60\x60\x60") || strings.HasPrefix(trimmed, "~~~") {
			fence = trimmed[:3]
			visible = append(visible, line)
			continue
		}
		if v, ok := strings.CutPrefix(strings.TrimSuffix(trimmed, "]"), "[Attachment: "); ok {
			note(v)
			continue
		}
		if v, ok := strings.CutPrefix(trimmed, "Attachment: "); ok {
			note(v)
			continue
		}
		line = miniPathLink.ReplaceAllStringFunc(line, func(match string) string {
			m := miniPathLink.FindStringSubmatch(match)
			name := note(m[2])
			if m[1] != "" {
				return m[1]
			}
			return name
		})
		line = miniBracketPath.ReplaceAllStringFunc(line, func(match string) string {
			m := miniBracketPath.FindStringSubmatch(match)
			return note(m[1] + m[2])
		})
		visible = append(visible, line)
	}
	return strings.TrimSpace(strings.Join(visible, "\n")), details
}

func miniShareDigest(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

func (b *Bridge) formatMiniMessage(target PrivateTarget, ref miniTicket, m *MiniHistoryMessage) {
	m.Text, m.Technical = miniReadableText(m.Text)
	if target.project != nil {
		// Topic grants can read chat and files. Only a separate
		// private picker grant can prepare a share into another chat.
		m.Share = nil
		return
	}
	var names []string
	for _, media := range m.Media {
		names = append(names, media.Name)
	}
	words := m.Text
	if len(names) != 0 {
		words = strings.TrimSpace(words + "\n\n" + strings.Join(names, "\n"))
	}
	if words == "" {
		return
	}
	title := ref.Title
	if title == "" {
		title = b.tr("Untitled session")
	}
	if ref.Computer != "" {
		title += " · " + ref.Computer
	}
	words = strings.ToValidUTF8(title+"\n\n"+words, "")
	units := 0
	for i, r := range words {
		units++
		if r > 0xffff {
			units++
		}
		if units >= MaxText {
			words = words[:i] + "…"
			break
		}
	}
	ref.Digest = miniShareDigest(words)
	m.Share = &miniShare{Ticket: sealMiniTicket(target, ref), Text: words}
}

func (b *Bridge) serveMiniShare(w http.ResponseWriter, r *http.Request, target PrivateTarget, grant, encoded, words string) {
	ref, ok := openMiniTicket(target, encoded)
	if !ok || words == "" || ref.Path != "" || !hmac.Equal([]byte(ref.Grant), []byte(grant)) ||
		!hmac.Equal([]byte(ref.Digest), []byte(miniShareDigest(words))) {
		http.Error(w, "invalid share authorization", http.StatusUnauthorized)
		return
	}
	user, err := strconv.ParseInt(target.chat, 10, 64)
	if err != nil || user <= 0 {
		http.Error(w, "private chat required", http.StatusUnauthorized)
		return
	}
	title := strings.Join(strings.Fields(ref.Title), " ")
	if title == "" {
		title = "Caprock"
	}
	var result struct {
		ID string `json:"id"`
	}
	// Preparing a message for this user sends it nowhere. The Telegram
	// client lets the user choose a destination and confirm sending.
	err = b.client(target.token).Call(r.Context(), "savePreparedInlineMessage", map[string]any{
		"user_id": user, "allow_user_chats": true, "allow_bot_chats": true,
		"allow_group_chats": true, "allow_channel_chats": true,
		"result": map[string]any{
			"type": "article", "id": newHubID(), "title": clipBytes(title, 100),
			"input_message_content": map[string]any{
				"message_text":         words,
				"link_preview_options": map[string]bool{"is_disabled": true},
			},
		},
	}, &result)
	if err != nil || result.ID == "" {
		http.Error(w, "could not prepare Telegram share", http.StatusBadGateway)
		return
	}
	if _, ok := b.liveMiniTarget(grant); !ok {
		http.Error(w, "picker authorization expired", http.StatusUnauthorized)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(result)
}
