package telegram

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	MiniLaunchPath  = "/telegram-sessions/launch"
	menuGrantTTL    = 24 * time.Hour
	menuRenewBefore = 5 * time.Minute
)

func (b *Bridge) liveMiniPageURL() *url.URL {
	if !b.LiveMini || b.MiniURL == "" {
		return nil
	}
	u, err := url.Parse(strings.TrimSuffix(b.MiniURL, "#caprock="))
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.Fragment != "" {
		return nil
	}
	return u
}

// liveMiniGrant has readable scope only. Telegram does not supply initData
// for reply-keyboard apps, so the protected button carries this grant in
// its fragment. Only a paired Telegram service message can select a session.
func liveMiniGrant(target PrivateTarget, pairedAt, until int64) string {
	return signMiniGrant(target, pairedAt, strconv.FormatInt(until, 10))
}

func signMiniGrant(target PrivateTarget, pairedAt int64, exp string) string {
	mac := hmac.New(sha256.New, []byte(target.token))
	_, _ = mac.Write([]byte("caprock.telegram.mini.read.v1\x00" + target.chat + "\x00" +
		strconv.FormatInt(pairedAt, 10) + "\x00" + exp))
	return exp + "." + hex.EncodeToString(mac.Sum(nil))
}

func (b *Bridge) liveMiniTarget(grant string) (PrivateTarget, bool) {
	last := strings.LastIndexByte(grant, '.')
	if last <= 0 {
		return PrivateTarget{}, false
	}
	signed := grant[:last]
	prefix := ""
	untilText := signed
	if split := strings.LastIndexByte(signed, '.'); split >= 0 {
		prefix, untilText = signed[:split], signed[split+1:]
	}
	until, err := strconv.ParseInt(untilText, 10, 64)
	now := b.now()
	if err != nil || until <= now.Unix() || until > now.Add(menuGrantTTL).Unix() {
		return PrivateTarget{}, false
	}
	token, chat := b.Host.Bot()
	target := PrivateTarget{token: token, chat: chat, at: now}
	if token == "" || chat == "" || !b.Host.ChatOn() {
		return PrivateTarget{}, false
	}
	b.menuMu.Lock()
	state := b.Store.Get()
	issued := !b.MenuOnly && (until == state.ReplyMenuUntil || (b.menuPending && until == b.menuGrantUntil))
	b.menuMu.Unlock()
	if prefix == "menu" {
		issued = until <= now.Add(menuAuthorizationTTL).Unix()
	} else if selector, topic := strings.CutPrefix(prefix, "topic."); topic {
		key, binding, found := strings.Cut(selector, "~")
		project, current := b.historyTopic(state, miniCacheOwner(token, chat, state.PairedAt), key)
		issued = found && current && project.Binding == binding && until <= now.Add(menuAuthorizationTTL).Unix()
		if issued {
			target = *project.target(token, chat, project.Manager, 0, now)
		}
	} else if prefix != "" {
		issued = false
	}
	if state.ChatID != chat || state.PairedAt == 0 || !issued ||
		!hmac.Equal([]byte(grant), []byte(signMiniGrant(target, state.PairedAt, signed))) {
		return PrivateTarget{}, false
	}
	return target, true
}

// ServeMiniLaunch handles the public-facing reads for a self-hosted picker.
// The daemon's HTTP server calls it only from a loopback peer, such as Caddy.
func (b *Bridge) ServeMiniLaunch(w http.ResponseWriter, r *http.Request) {
	pageURL := b.liveMiniPageURL()
	if pageURL == nil || !(b.PersistentMenu || b.MenuOnly) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if !miniSameOrigin(r, pageURL) {
		http.Error(w, "forbidden origin", http.StatusForbidden)
		return
	}
	if r.URL.Path == MiniMediaPath {
		b.serveMiniMedia(w, r)
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	contentType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if contentType != "application/json" {
		http.Error(w, "JSON required", http.StatusUnsupportedMediaType)
		return
	}
	var body struct {
		Grant       string          `json:"grant"`
		Offset      int             `json:"offset"`
		History     string          `json:"history"`
		Files       bool            `json:"files"`
		Prepare     string          `json:"prepare"`
		Before      int64           `json:"before"`
		Share       string          `json:"share"`
		Text        string          `json:"text"`
		Init        string          `json:"init_data"`
		Topic       string          `json:"topic"`
		Submit      json.RawMessage `json:"submit"`
		Interaction string          `json:"interaction"`
		Terminal    TerminalInput   `json:"terminal"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10)).Decode(&body); err != nil ||
		body.Offset < 0 || body.Offset > 10_000 || body.Offset%miniPageSize != 0 || body.Before < 0 {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	if body.Interaction != "" {
		b.serveMiniTerminal(w, r, body.Init, body.Interaction, body.Terminal)
		return
	}
	if body.Init != "" || body.Submit != nil {
		b.serveMiniMenu(w, r, body.Init, body.Topic, body.Submit)
		return
	}
	target, ok := b.liveMiniTarget(body.Grant)
	if !ok {
		http.Error(w, "picker authorization expired", http.StatusUnauthorized)
		return
	}
	if body.History != "" {
		if body.Files {
			body.Before = MiniFilesCursor
		}
		b.serveMiniHistory(w, r, target, body.Grant, body.History, body.Before)
		return
	}
	if target.project != nil {
		http.Error(w, "topic grants only read the bound session", http.StatusForbidden)
		return
	}
	if body.Share != "" {
		b.serveMiniShare(w, r, target, body.Grant, body.Share, body.Text)
		return
	}
	if b.historyOnly() && body.Prepare != "" {
		http.Error(w, "send tasks in the private chat", http.StatusForbidden)
		return
	}
	if !b.historyOnly() && b.hasMiniDraft(target) {
		http.Error(w, "finish the current draft", http.StatusConflict)
		return
	}
	if body.Prepare != "" {
		b.prepareMiniSelection(w, target, body.Grant, body.Prepare)
		return
	}
	launch, payload, err := b.miniPage(r.Context(), target, body.Offset)
	if err != nil {
		http.Error(w, "could not read sessions", http.StatusServiceUnavailable)
		return
	}
	if _, ok := b.liveMiniTarget(body.Grant); !ok {
		http.Error(w, "picker authorization expired", http.StatusUnauthorized)
		return
	}
	if b.MiniHistory != nil {
		for i := range payload.Sessions {
			s := launch.sessions[i]
			payload.Sessions[i].History = sealMiniTicket(target, miniTicket{
				Grant: body.Grant, Machine: s.Machine, Session: s.ID, Title: payload.Sessions[i].Title, Computer: clipBytes(s.MachineLabel, 128),
			})
		}
	}
	payload.ReadOnly = b.historyOnly()
	b.mu.Lock()
	b.miniLive = launch
	b.mu.Unlock()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(payload)
}

// Both controls use the same session ticket to get a selection nonce at the
// time of the tap. Reading a long transcript need not consume that nonce.
func (b *Bridge) prepareMiniSelection(w http.ResponseWriter, target PrivateTarget, grant, encoded string) {
	ref, ok := openMiniTicket(target, encoded)
	if !ok || !ref.sessionTicket() || !hmac.Equal([]byte(ref.Grant), []byte(grant)) {
		http.Error(w, "invalid session authorization", http.StatusUnauthorized)
		return
	}
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		http.Error(w, "could not prepare selection", http.StatusServiceUnavailable)
		return
	}
	launch := &miniLaunch{
		target: target, nonce: base64.RawURLEncoding.EncodeToString(random[:]), expires: target.at.Add(confirmFor),
		sessions: []MiniSession{{ID: ref.Session, Machine: ref.Machine, Title: ref.Title, MachineLabel: ref.Computer}},
	}
	b.mu.Lock()
	b.miniPrepared = launch
	b.mu.Unlock()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(struct {
		Nonce  string `json:"nonce"`
		Choice int    `json:"choice"`
	}{Nonce: launch.nonce, Choice: 0})
}

func miniSameOrigin(r *http.Request, page *url.URL) bool {
	origin := r.Header.Get("Origin")
	site := r.Header.Get("Sec-Fetch-Site")
	return strings.EqualFold(r.Host, page.Host) && (origin == "" || origin == page.Scheme+"://"+page.Host) &&
		site != "cross-site" && site != "same-site"
}
