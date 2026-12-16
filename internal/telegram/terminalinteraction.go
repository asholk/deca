package telegram

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const HubTerminalPath = "/v1/telegram/hub/terminal"
const terminalStart = "terminal_"
const terminalTTL = 2 * time.Hour

const MiniTerminalInput = "The session is waiting for input. Could not read the choices in this dialog."

var ErrTerminalChanged = errors.New("the terminal changed; check the current screen before responding")

type TerminalInput struct {
	Session string `json:"session,omitempty"`
	Frame   string `json:"frame,omitempty"`
	Key     string `json:"key,omitempty"`
	Text    string `json:"text,omitempty"`
}

type TerminalView struct {
	Screen string `json:"screen"`
	Frame  string `json:"frame"`
}

type terminalTicket struct {
	mu     sync.Mutex
	target PrivateTarget
	ref    Ref
	pair   int64
	until  time.Time
	used   string
}

func (b *Bridge) terminalButton(m Out, ref Ref) Out {
	if link := b.terminalLink(m.Target, ref); link != "" {
		if m.Markup == nil {
			m.Markup = &Markup{}
		}
		m.Markup.InlineKeyboard = append(m.Markup.InlineKeyboard, []InlineButton{{Text: b.tr("Open terminal"), URL: link}})
	}
	return m
}

func (b *Bridge) terminalLink(target *PrivateTarget, ref Ref) string {
	st := b.Store.Get()
	if target == nil || ref.SessionID == "" || st.BotUsername == "" || b.liveMiniPageURL() == nil ||
		!b.sameMiniPair(*target) || (target.project != nil && !b.projectDestinationCurrent(target)) {
		return ""
	}
	now := b.now()
	b.terminalTickets.Range(func(key, value any) bool {
		if !now.Before(value.(*terminalTicket).until) {
			b.terminalTickets.Delete(key)
		}
		return true
	})
	id := terminalStart + rand.Text()
	b.terminalTickets.Store(id, &terminalTicket{target: *target, ref: ref, pair: st.PairedAt, until: now.Add(terminalTTL)})
	return (&url.URL{Scheme: "https", Host: "t.me", Path: "/" + st.BotUsername,
		RawQuery: (url.Values{"startapp": {id}, "mode": {"compact"}}).Encode()}).String()
}

func (b *Bridge) serveMiniTerminal(w http.ResponseWriter, r *http.Request, init, id string, input TerminalInput) {
	owner, _, authorized := b.miniInit(init, true)
	values, _ := url.ParseQuery(init)
	if !authorized || !strings.HasPrefix(id, terminalStart) || values.Get("start_param") != id {
		http.Error(w, "terminal access requires the paired Telegram owner", http.StatusForbidden)
		return
	}
	value, ok := b.terminalTickets.Load(id)
	if !ok {
		http.Error(w, "terminal link expired", http.StatusGone)
		return
	}
	ticket := value.(*terminalTicket)
	ticket.mu.Lock()
	defer ticket.mu.Unlock()
	state := b.Store.Get()
	if !b.now().Before(ticket.until) || ticket.pair != state.PairedAt || owner.token != ticket.target.token ||
		owner.chat != ticket.target.chat || (ticket.target.project != nil && !b.projectDestinationCurrent(&ticket.target)) {
		http.Error(w, "terminal link expired", http.StatusGone)
		return
	}
	input.Session = ticket.ref.SessionID
	mutating := input.Key != "" || input.Text != ""
	if b.TerminalView == nil || (mutating && (input.Frame == "" || input.Frame == ticket.used)) {
		http.Error(w, "refresh the terminal before responding", http.StatusConflict)
		return
	}
	view, err := b.TerminalView(r.Context(), ticket.ref.Machine, input)
	if err != nil {
		http.Error(w, "could not read or update this terminal; refresh its screen", http.StatusConflict)
		return
	}
	if mutating {
		// The worker advances its frame revision before writing input, so it
		// also rejects a retry after an uncertain relay outcome.
		ticket.used = input.Frame
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(view)
}

func (b *Bridge) serveHubTerminal(s Sender, w http.ResponseWriter, r *http.Request) {
	if !b.acceptsMini(s) || b.TerminalView == nil {
		hubFail(w, errMiniPeer)
		return
	}
	var input TerminalInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&input); err != nil || input.Session == "" {
		hubFail(w, errHubBad("invalid terminal input"))
		return
	}
	view, err := b.TerminalView(r.Context(), "", input)
	hubMiniAnswer(w, err, view)
}

func (c HubClient) Terminal(ctx context.Context, input TerminalInput) (TerminalView, error) {
	var view TerminalView
	err := c.call(ctx, http.MethodPost, HubTerminalPath, input, &view)
	return view, err
}
