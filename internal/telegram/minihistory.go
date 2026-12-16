package telegram

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"mime"
	"net/http"
	"strings"
	"time"
)

const (
	MiniMediaPath    = "/telegram-sessions/media"
	HubHistoryPath   = "/v1/telegram/hub/mini/history"
	HubMediaPath     = "/v1/telegram/hub/mini/media"
	MiniStatusCursor = -1
	MiniFilesCursor  = -2
	// Bound a single transfer and its temporary allocation on the holder.
	MiniMediaMaxBytes = 512 << 20
	miniMediaKeep     = 24 * time.Hour
)

type MiniHistoryPage struct {
	Messages    []MiniHistoryMessage `json:"messages"`
	Before      int64                `json:"before,omitempty"`
	Ended       bool                 `json:"ended,omitempty"`
	ClosedAt    int64                `json:"closed_at,omitempty"`
	Files       []MiniHistoryMedia   `json:"files,omitempty"`
	LegacyFiles bool                 `json:"legacy_files,omitempty"`
}

type MiniHistoryMessage struct {
	Role      string             `json:"role"`
	Text      string             `json:"text"`
	At        int64              `json:"at"`
	Media     []MiniHistoryMedia `json:"media,omitempty"`
	Technical []string           `json:"technical,omitempty"`
	Share     *miniShare         `json:"share,omitempty"`
}

type MiniHistoryMedia struct {
	Name string `json:"name"`
	MIME string `json:"mime"`
	Size int64  `json:"size"`
	Path string `json:"path,omitempty"`
	URL  string `json:"url,omitempty"`
}

type miniTicket struct {
	Grant    string `json:"g"`
	Machine  string `json:"m,omitempty"`
	Session  string `json:"s"`
	Title    string `json:"l,omitempty"`
	Computer string `json:"n,omitempty"`
	Path     string `json:"p,omitempty"`
	MIME     string `json:"t,omitempty"`
	Name     string `json:"f,omitempty"`
	ClosedAt int64  `json:"c,omitempty"`
	Digest   string `json:"d,omitempty"`
}

func (t miniTicket) sessionTicket() bool { return t.Path == "" && t.Digest == "" }

func miniTicketCipher(token string) cipher.AEAD {
	key := sha256.Sum256([]byte("caprock.telegram.mini.ticket.v1\x00" + token))
	block, _ := aes.NewCipher(key[:])
	aead, _ := cipher.NewGCMWithRandomNonce(block)
	return aead
}

func sealMiniTicket(target PrivateTarget, ticket miniTicket) string {
	body, _ := json.Marshal(ticket)
	sealed := miniTicketCipher(target.token).Seal(nil, nil, body, []byte(target.chat))
	return base64.RawURLEncoding.EncodeToString(sealed)
}

func openMiniTicket(target PrivateTarget, encoded string) (miniTicket, bool) {
	var ticket miniTicket
	if target.token == "" || target.chat == "" || len(encoded) > 4096 {
		return ticket, false
	}
	sealed, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return ticket, false
	}
	body, err := miniTicketCipher(target.token).Open(nil, nil, sealed, []byte(target.chat))
	return ticket, err == nil && json.Unmarshal(body, &ticket) == nil && ticket.Session != ""
}

func (b *Bridge) serveMiniHistory(w http.ResponseWriter, r *http.Request, target PrivateTarget, grant, encoded string, before int64) {
	ref, ok := openMiniTicket(target, encoded)
	if !ok || !ref.sessionTicket() || !hmac.Equal([]byte(ref.Grant), []byte(grant)) {
		http.Error(w, "invalid session authorization", http.StatusUnauthorized)
		return
	}
	if target.project != nil && ref.Session != target.project.session {
		http.Error(w, "topic binding changed", http.StatusUnauthorized)
		return
	}
	if b.MiniHistory == nil {
		http.NotFound(w, r)
		return
	}
	page, err := b.MiniHistory(r.Context(), ref.Machine, ref.Session, before)
	if err != nil {
		http.Error(w, "could not read messages", http.StatusServiceUnavailable)
		return
	}
	if _, ok := b.liveMiniTarget(grant); !ok {
		http.Error(w, "picker authorization expired", http.StatusUnauthorized)
		return
	}
	link := func(media *MiniHistoryMedia) {
		ticket := ref
		ticket.Title, ticket.Computer = "", ""
		ticket.Path, ticket.MIME, ticket.Name, ticket.ClosedAt = media.Path, media.MIME, media.Name, page.ClosedAt
		media.URL = MiniMediaPath + "?ticket=" + sealMiniTicket(target, ticket)
		media.Path = ""
	}
	for i := range page.Files {
		link(&page.Files[i])
	}
	for i := range page.Messages {
		b.formatMiniMessage(target, ref, &page.Messages[i])
		for j := range page.Messages[i].Media {
			link(&page.Messages[i].Media[j])
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(page)
}

func (b *Bridge) serveMiniMedia(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	token, chat := b.Host.Bot()
	ticket, ok := openMiniTicket(PrivateTarget{token: token, chat: chat}, r.URL.Query().Get("ticket"))
	if !ok || ticket.Path == "" || ticket.MIME == "" {
		http.Error(w, "invalid media authorization", http.StatusUnauthorized)
		return
	}
	target, ok := b.liveMiniTarget(ticket.Grant)
	if !ok || target.token != token || target.chat != chat || (target.project != nil && ticket.Session != target.project.session) {
		http.Error(w, "picker authorization expired", http.StatusUnauthorized)
		return
	}
	if b.MiniMedia == nil || (ticket.ClosedAt > 0 && b.now().Sub(time.UnixMilli(ticket.ClosedAt)) >= miniMediaKeep) {
		http.NotFound(w, r)
		return
	}
	owner := miniCacheOwner(target.token, target.chat, b.Store.Get().PairedAt)
	file, err := b.miniCache.open(r.Context(), owner, ticket, b.MiniMedia)
	if err != nil {
		http.Error(w, "media unavailable", http.StatusBadGateway)
		return
	}
	defer file.Close()
	if _, ok := b.liveMiniTarget(ticket.Grant); !ok {
		http.Error(w, "picker authorization expired", http.StatusUnauthorized)
		return
	}
	inline := strings.HasPrefix(ticket.MIME, "image/") || strings.HasPrefix(ticket.MIME, "video/") || strings.HasPrefix(ticket.MIME, "audio/")
	if r.URL.Query().Get("download") == "1" || !inline {
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": ticket.Name}))
	}
	w.Header().Set("Content-Type", ticket.MIME)
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", time.Time{}, file)
}
