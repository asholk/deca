package daemon

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dspv/caprock/internal/agents"
	"github.com/dspv/caprock/internal/alerts"
	"github.com/dspv/caprock/internal/api"
	"github.com/dspv/caprock/internal/config"
	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/relay"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/telegram"
)

// The daemon's half of the Telegram bridge (ADR-047): what the bridge needs
// to know about sessions and settings, and the messages it carries out.

// newTelegram builds the bridge; run() starts it once the agent manager and
// the API it calls exist. It reads updates only while a bot is set up and
// something needs answering, so a machine with no bot makes no call at all.
func (d *Daemon) newTelegram() *telegram.Bridge {
	b := telegram.New(&tgHost{d: d}, d.opt.DataDir, d.log)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	if err := b.Store.OpenNexus(ctx, d.store.DB()); err != nil {
		d.log.Warn("telegram: could not open Nexus bindings", "err", err)
	}
	cancel()
	b.BaseFrom = d.telegramBase
	b.PersistentMenu = os.Getenv("CAPROCK_TELEGRAM_PERSISTENT_MENU") == "1"
	b.MenuOnly = os.Getenv("CAPROCK_TELEGRAM_MINIAPP_MENU_ONLY") == "1" || b.AlfredComputer != ""
	if b.MenuOnly {
		b.PersistentMenu = false
	}
	b.ChooseIcon = strings.TrimSpace(os.Getenv("CAPROCK_TELEGRAM_SESSION_ICON"))
	b.LocalMachine = machineName()
	if strings.EqualFold(strings.TrimSpace(os.Getenv("CAPROCK_TELEGRAM_LANGUAGE")), "ru") {
		b.Language = "ru"
	}
	if os.Getenv("CAPROCK_TELEGRAM_TECHNICAL_VOICE") == "alfred" {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		if err := b.EnableAlfred(ctx, d.store.DB()); err != nil {
			d.log.Warn("telegram: could not initialize Alfred copy", "err", err)
		}
		cancel()
	}
	if os.Getenv("CAPROCK_TELEGRAM_VPN_ISSUE") == "1" {
		if runtime.GOOS == "linux" {
			b.VPNIssuePrimary = readTelegramVPNPrimary
			b.VPNLookupPort = readTelegramVPNPort
		}
		if peer := strings.TrimSpace(os.Getenv("CAPROCK_VPN_ISSUER_MACHINE_KEY")); peer != "" {
			b.VPNIssue = func(ctx context.Context, id int64) (string, error) { return d.hubClient(peer).IssueVPNKey(ctx, id) }
		} else {
			b.VPNIssue = issueTelegramVPN
		}
	}
	if peer := strings.TrimSpace(os.Getenv("CAPROCK_VPN_ALLOWED_HOLDER_KEY")); peer != "" {
		b.VPNIssuerPeer = peer
		b.VPNIssueLocal = issueTelegramVPN
	}
	b.ModuleAnswer = d.moduleAnswer
	// One bot for several computers (telegramvia.go).
	if d.via == nil {
		d.via = newViaState()
	}
	b.Via = func() string { return d.config().TelegramVia }
	b.Route = d.viaRoute
	b.ViaStatus = d.viaStatus
	b.OnMoved = d.telegramMoved
	if u, err := url.Parse(os.Getenv("CAPROCK_TELEGRAM_MINI_APP_URL")); err == nil &&
		u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Fragment == "" {
		b.MiniURL = u.String() + "#caprock="
		b.LiveMini = os.Getenv("CAPROCK_TELEGRAM_MINI_APP_LIVE") == "1"
	}
	b.MiniPeers = d.telegramMiniPeers
	b.MiniForward = d.telegramMiniForward
	b.MiniStop = d.telegramMiniStop
	b.NexusAgent = d.startNexusAgent
	b.NexusMachine = d.nexusMachine
	b.NexusMaterialForward = func(ctx context.Context, machine string, req telegram.NexusMaterialSave) (string, error) {
		return d.hubClient(machine).SaveNexusMaterial(ctx, req)
	}
	b.LocalFilesRoot = strings.TrimSpace(os.Getenv("CAPROCK_TELEGRAM_BOT_FILE_ROOT"))
	b.DocumentOpen = func(ctx context.Context, machine, transfer string) (io.ReadCloser, error) {
		return d.hubClient(machine).OpenDocumentStream(ctx, transfer)
	}
	b.NexusMaterialOpen = func(ctx context.Context, transfer string) (io.ReadCloser, error) {
		holder := d.config().TelegramVia
		if holder == "" {
			return nil, errors.New("Telegram holder is unavailable")
		}
		return d.hubClient(holder).OpenNexusMaterial(ctx, transfer)
	}
	b.NexusLookup = func(ctx context.Context, id string) (telegram.NexusTopic, bool) {
		ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		topics, err := d.NexusTopics(ctx)
		if err != nil {
			return telegram.NexusTopic{}, false
		}
		for _, topic := range topics {
			if topic.Session == id {
				return topic, true
			}
		}
		return telegram.NexusTopic{}, false
	}
	b.AlfredComputer = strings.TrimSpace(d.config().TelegramAlfredComputer)
	b.AlfredHome = d.alfredHome
	b.RestoreBound = func(ctx context.Context, id string) (string, error) {
		if d.api == nil {
			return "", errors.New("the agent controller is unavailable")
		}
		return d.api.RestoreBoundTelegram(ctx, id)
	}
	b.MiniAnswer = func(id, prompt string, option int) error {
		if d.mgr == nil {
			return agents.ErrQuestionGone
		}
		if strings.HasPrefix(prompt, "codex:") {
			return d.mgr.AnswerCodexQuestion(id, prompt, option)
		}
		if strings.HasPrefix(prompt, "chatdlg:") {
			return d.mgr.AnswerTelegramDialog(id, prompt, option)
		}
		if permission, ok := strings.CutPrefix(prompt, "permission:"); ok {
			if option != 0 && option != 1 {
				return agents.ErrQuestionGone
			}
			return (&tgHost{d: d}).Answer(id, permission, option == 0)
		}
		_, input, ok := d.mgr.PendingQuestion(id, prompt)
		if !ok {
			return agents.ErrQuestionGone
		}
		return d.mgr.AnswerQuestion(id, input, option, "")
	}
	b.MiniTextAnswer = func(id, prompt, words string) error {
		if d.mgr == nil || !d.mgr.PendingQuestionAllowsText(id, prompt) {
			return agents.ErrQuestionGone
		}
		_, input, ok := d.mgr.PendingQuestion(id, prompt)
		if !ok {
			return agents.ErrQuestionGone
		}
		return d.mgr.AnswerQuestion(id, input, -1, words)
	}
	b.ForwardMini = func(ctx context.Context, id, text, request string) (int64, error) {
		return (&tgHost{d: d}).forwardVia(ctx, id, text, miniViaPrefix+request)
	}
	b.MiniHistory = d.telegramMiniHistory
	b.MiniMedia = d.telegramMiniMedia
	b.FileVia = d.telegramFileVia
	b.ReplyFileVia = d.telegramReplyFileVia
	b.TerminalView = func(ctx context.Context, machine string, input telegram.TerminalInput) (telegram.TerminalView, error) {
		if machine != "" {
			return d.hubClient(machine).Terminal(ctx, input)
		}
		screen, frame, err := d.mgr.TelegramTerminal(input.Session, input.Frame, input.Key, input.Text)
		return telegram.TerminalView{Screen: screen, Frame: frame}, err
	}
	b.SessionMenu = func(ctx context.Context, machine string, req telegram.SessionMenuRequest) (telegram.SessionMenuState, error) {
		if machine != "" {
			return d.hubClient(machine).SessionMenu(ctx, req)
		}
		return (&agentAdapter{m: d.mgr, d: d}).telegramSessionMenu(ctx, req)
	}
	b.PrivateAttachmentName = api.TelegramAttachmentName
	return b
}

// telegramBase is the API host: a stand-in in tests and preview stands,
// Telegram's own otherwise.
func (d *Daemon) telegramBase() string {
	d.report.mu.RLock()
	base := d.report.base
	d.report.mu.RUnlock()
	if base == "" {
		base = os.Getenv(EnvTelegramAPI)
	}
	return base
}

// tgHost is the daemon as the bridge sees it.
type tgHost struct{ d *Daemon }

func (h *tgHost) Bot() (string, string) {
	cfg := h.d.config()
	return strings.TrimSpace(cfg.ReportBotToken), strings.TrimSpace(cfg.ReportChatID)
}

func (h *tgHost) saveConfig(f func(*config.Config)) error {
	h.d.cfgMu.Lock()
	f(&h.d.opt.Config)
	cfg := h.d.opt.Config
	h.d.cfgMu.Unlock()
	return config.Save(h.d.opt.DataDir, cfg)
}

// SaveBot keeps the token in the secret store, never in config.json. The
// bridge saves only a token Telegram's getMe accepted (or "" to disconnect),
// so the last alert's outcome, which was the old bot's, is forgotten.
func (h *tgHost) SaveBot(token string) error {
	token = strings.TrimSpace(token)
	if err := h.d.putSecret(context.Background(), telegramSecret, token); err != nil {
		return err
	}
	if err := h.saveConfig(func(c *config.Config) {
		applySecret(c, telegramSecret, token)
		if token != "" {
			// A bot of its own: this machine is a holder now, and sends
			// through no other (what waited goes through this bot once a
			// chat is paired, telegramvia.go).
			c.TelegramVia = ""
		}
	}); err != nil {
		return err
	}
	h.d.botChanged()
	return nil
}

// SaveChat stores the paired chat; a different chat forgets the last
// alert's outcome, which was about the old one.
func (h *tgHost) SaveChat(chat string) error {
	chat = strings.TrimSpace(chat)
	changed := chat != strings.TrimSpace(h.d.config().ReportChatID)
	if err := h.saveConfig(func(c *config.Config) { c.ReportChatID = chat }); err != nil {
		return err
	}
	if changed {
		h.d.botChanged()
	}
	return nil
}

func (h *tgHost) ChatOn() bool { return h.d.config().TelegramChatOn() }

func (h *tgHost) AlertsOn() bool {
	cfg := h.d.config()
	return cfg.AlertApprovalOn() || cfg.AlertFinishedOn()
}

func (h *tgHost) Sessions(ctx context.Context) ([]telegram.Live, error) {
	list, err := store.ListSessions(ctx, h.d.store.DB(), true, 60)
	if err != nil {
		return nil, err
	}
	var out []telegram.Live
	db, now := h.d.store.DB(), time.Now()
	for _, s := range list {
		if s.Status == "ended" {
			continue
		}
		if h.d.mgr != nil && h.d.mgr.IsShell(s.SessionID) {
			continue
		}
		live := h.live(ctx, s)
		if live.Owned && live.Alive {
			background, err := store.BackgroundWork(ctx, db, s.SessionID, now.UnixMilli())
			if err == nil {
				live.Subagents, live.SubagentsSince, _ = store.LiveSubagentSummary(ctx, db, s.SessionID,
					now.Add(-store.LiveSubagentWindow).UnixMilli(), background)
			}
		}
		out = append(out, live)
	}
	return out, nil
}

func (h *tgHost) Session(ctx context.Context, id string) (telegram.Live, bool) {
	s, err := store.GetSession(ctx, h.d.store.DB(), id)
	if err != nil {
		return telegram.Live{}, false
	}
	return h.live(ctx, s), true
}

// live describes a session the way every Telegram message heads it.
func (h *tgHost) live(ctx context.Context, s store.Session) telegram.Live {
	det := h.d.sessionDetails(ctx, s)
	l := telegram.Live{ID: s.SessionID, Cwd: s.Cwd, Header: alerts.Header(det), Title: det.Title, Project: det.Project,
		Agent: det.Agent, AgentKey: det.AgentKey, Owned: s.Owned,
		Chat: s.Chat, LastAt: time.UnixMilli(max(s.WorkedAt, s.LastEventAt)), IdleEnded: s.IdleEndedAt > 0}
	if l.Title == "" {
		l.Title = det.Project
	}
	if h.d.mgr != nil {
		if a, ok := h.d.mgr.Get(s.SessionID); ok {
			l.Owned, l.Alive = true, true
			if _, waiting := h.d.mgr.PendingPermission(s.SessionID); waiting {
				l.Waiting = true
			} else if h.d.queue != nil {
				// The queue's reading of a turn: what the forward picker
				// calls working.
				w, _ := h.d.queue.waiting(ctx, a)
				l.Working = w == api.WaitingTurn
				switch {
				case w == api.WaitingQuestion:
					l.State = "waiting for answer"
				case a.Kind == agents.AgentCodex:
					evs, _ := store.LastEventsFiltered(ctx, h.d.store.DB(), s.SessionID, 8, store.EventFilter{
						MainOnly: true, Kinds: []string{string(event.KindTurnUser), string(event.KindTurnEnd)},
					})
					l.State = codexPickerState(evs, a.StartedAt)
				}
			}
		}
	}
	switch {
	case l.Waiting:
		l.State = "waiting for approval"
	case l.State != "":
	case s.Status == "active":
		l.State = "active"
	case s.Status == "idle":
		l.State = "idle"
	}
	return l
}

// codexPickerState describes recorded rollouts for the picker. It is separate
// from the queue's rules for when the live terminal accepts a message.
func codexPickerState(events []event.Event, startedAt time.Time) string {
	for i := len(events) - 1; i >= 0; i-- {
		e := events[i]
		if e.Source != event.SourceCodex || e.Ts.Before(startedAt) {
			continue
		}
		switch e.Kind {
		case event.KindTurnUser:
			return "working"
		case event.KindTurnEnd:
			var outcome struct {
				Interrupted bool `json:"interrupted"`
			}
			_ = json.Unmarshal(e.Payload, &outcome)
			if outcome.Interrupted {
				return "interrupted"
			}
			return "ready"
		}
	}
	return "open"
}

// Type puts a message into a session's prompt and sends it the way the
// message queue does (typeMessage: a paste where the session takes one, the
// Enter on its own after a pause, and once more if the prompt still holds
// the text a moment later).
func (h *tgHost) Type(id, text string) error {
	if h.d.mgr == nil {
		return errors.New("this daemon cannot type into sessions")
	}
	if _, ok := h.d.mgr.Get(id); !ok {
		// Rule 7, said again below the bridge.
		return errors.New("caprock did not start this session, so it never types into it")
	}
	if _, waiting := h.d.mgr.PendingPermission(id); waiting {
		return errors.New("it is waiting for an approval; answer that first")
	}
	if _, err := typeMessage(h.d.mgr, id, text, queueTypeGap, nil); err != nil {
		return err
	}
	go func() {
		time.Sleep(queueConfirmAfter)
		if _, ok := h.d.mgr.Get(id); ok && confirmMessage(h.d.mgr, id, text) {
			h.d.log.Info("telegram: the prompt still held the message; pressed Enter again", "component", "telegram", "session_id", id)
		}
	}()
	return nil
}

// Answer goes through the same call as the app's card: the menu is read off
// the screen and the matching option's key pressed, never a digit typed
// blind (ADR-035) — the 0.78.2 fix for phantom rejections.
func (h *tgHost) Answer(id, promptID string, allow bool) error {
	if h.d.mgr == nil {
		return errors.New("this daemon cannot answer prompts")
	}
	choice := agents.PermissionDeny
	if allow {
		choice = agents.PermissionAllow
	}
	return h.d.mgr.AnswerPermission(id, promptID, choice)
}

func (h *tgHost) Stop(id string) error {
	if h.d.mgr == nil {
		return errors.New("this daemon cannot stop sessions")
	}
	return (&agentAdapter{m: h.d.mgr, d: h.d}).Signal(id, "kill")
}

func (h *tgHost) Projects(ctx context.Context) ([]telegram.Project, error) {
	ps, err := store.ListProjects(ctx, h.d.store.DB(), false)
	if err != nil {
		return nil, err
	}
	out := make([]telegram.Project, 0, len(ps))
	for _, p := range ps {
		out = append(out, telegram.Project{Name: p.Name, Root: p.Root})
	}
	return out, nil
}

func (h *tgHost) SpawnMode() string { return h.d.config().SpawnPermissionMode }

func (h *tgHost) Start(ctx context.Context, dir, prompt, mode string) (string, error) {
	if h.d.api == nil {
		return "", errors.New("this daemon cannot start sessions")
	}
	req := map[string]any{"cwd": dir, "agent": "claude"}
	if prompt != "" {
		req["prompt"] = prompt
	}
	if mode != "" {
		req["permission_mode"] = mode
	}
	id, err := h.d.api.StartSession(ctx, req)
	if errors.Is(err, api.ErrBypassConsent) {
		return "", telegram.ErrBypassConsent
	}
	if err == nil {
		h.d.log.Info("session started from Telegram", "component", "telegram", "session_id", id)
	}
	return id, err
}

// Forward sends a forward through the message queue, as the app's chat
// field does, marked as from Telegram (ADR-081). Rule 7 is the queue's: a
// session Caprock did not start, or that ended, is refused.
func (h *tgHost) Forward(ctx context.Context, id, text string) (int64, error) {
	return h.forwardVia(ctx, id, text, viaTelegram)
}

func (h *tgHost) forwardVia(ctx context.Context, id, text, via string) (int64, error) {
	if h.d.queue == nil {
		return 0, errors.New("this daemon cannot type into sessions")
	}
	res, err := h.d.queue.sendVia(ctx, id, text, via, via == viaTelegram || telegram.SteerClaude(ctx))
	if err != nil {
		return 0, err
	}
	h.d.log.Info("telegram: a forward was sent to a session", "component", "telegram", "session_id", id, "queued", !res.Sent)
	if res.Queued != nil {
		return res.Queued.ID, nil
	}
	return 0, nil
}

// StartChat starts a new chat (ADR-071) with the forward as its first
// message, in mode; Bypass still needs the one-time consent of ADR-041.
func (h *tgHost) StartChat(ctx context.Context, text, mode string) (string, error) {
	if h.d.api == nil {
		return "", errors.New("this daemon cannot start sessions")
	}
	req := map[string]any{"chat": true, "agent": "claude", "prompt": text}
	if mode != "" {
		req["permission_mode"] = mode
	}
	id, err := h.d.api.StartSession(ctx, req)
	if errors.Is(err, api.ErrBypassConsent) {
		return "", telegram.ErrBypassConsent
	}
	if err != nil {
		return "", err
	}
	if h.d.queue != nil {
		h.d.queue.markVia(id, viaTelegram)
	}
	h.d.log.Info("chat started from a Telegram forward", "component", "telegram", "session_id", id)
	return id, nil
}

// Continue carries on a session Caprock ended for sitting idle (endidle.go)
// with text as its next message: --resume under its own id, in the mode it
// last ran in (the API's default for a continue), as the app's Continue does.
func (h *tgHost) Continue(ctx context.Context, id, text string) error {
	if h.d.api == nil {
		return errors.New("this daemon cannot start sessions")
	}
	s, err := store.GetSession(ctx, h.d.store.DB(), id)
	if err != nil {
		return err
	}
	if s.IdleEndedAt == 0 || s.Status != store.StatusEnded {
		return errors.New("it was not ended for sitting idle")
	}
	req := map[string]any{"cwd": s.Cwd, "resume": id, "fork": false, "prompt": text}
	if s.Agent != "" {
		req["agent"] = s.Agent
	}
	got, err := h.d.api.StartSession(ctx, req)
	if errors.Is(err, api.ErrBypassConsent) {
		return telegram.ErrBypassConsent
	}
	if err != nil {
		return err
	}
	if h.d.queue != nil {
		h.d.queue.markVia(got, viaTelegram)
	}
	h.d.log.Info("telegram: continued a session ended for idling", "component", "telegram", "session_id", got)
	return nil
}

// SaveFile keeps a forwarded photo, file or voice note where pasted files
// go, with the paste endpoint's checks.
func (h *tgHost) SaveFile(name, mimeType string, data []byte) (string, error) {
	return api.SaveFile(h.d.opt.DataDir, time.Now(), name, mimeType, data)
}

// viaTelegram marks a queued message and its prompt as forwarded from
// Telegram.
const viaTelegram = "telegram"
const miniViaPrefix = viaTelegram + ":"

// queuedTyped is the queue typing a held message in: a forward's picker
// says it went.
func (d *Daemon) queuedTyped(m store.QueuedMessage) {
	if m.Via == viaTelegram && d.tg != nil {
		d.tg.QueuedSent(m.ID)
	}
}

// sessionDetails is what a message says about a session: its agent, project,
// title, folder and branch.
func (d *Daemon) sessionDetails(ctx context.Context, s store.Session) alerts.Details {
	det := alerts.Details{Agent: relay.AgentName(s.Agent), AgentKey: s.Agent, Title: api.Describe(ctx, d.store.DB(), s),
		Cwd: s.Cwd, Branch: s.GitBranch, Project: s.Project}
	if s.Agent == "grok" {
		det.Agent = "Grok Build"
	}
	det.Home, _ = os.UserHomeDir()
	return det
}

// alertMarkup is the buttons under an alert: Approve and Deny when the
// two-way chat is on and the prompt can be answered from here, Open on phone
// when the dashboard is reachable from one, and Mute.
func (d *Daemon) alertMarkup(a alerts.Alert, link, promptID string) *telegram.Markup {
	var rows [][]telegram.InlineButton
	if promptID != "" && !a.Question && d.tg != nil && d.tg.Active() {
		rows = append(rows, []telegram.InlineButton{{Text: "✅ Approve", CallbackData: "y"}, {Text: "✖️ Deny", CallbackData: "n"}})
	}
	if promptID != "" && a.Question && d.mgr != nil && d.tg != nil && d.tg.Active() {
		if question, _, ok := d.mgr.PendingQuestion(a.SessionID, promptID); ok && len(question.Options) <= 4 {
			for i, option := range question.Options {
				if i%2 == 0 {
					rows = append(rows, nil)
				}
				rows[len(rows)-1] = append(rows[len(rows)-1], telegram.InlineButton{Text: option.Display, CallbackData: "q:" + strconv.Itoa(i)})
			}
		}
	}
	var row []telegram.InlineButton
	if link != "" {
		row = append(row, telegram.InlineButton{Text: "Open on phone", URL: link})
	}
	row = append(row, telegram.InlineButton{Text: "🔕 Mute this session", CallbackData: "m"})
	return &telegram.Markup{InlineKeyboard: append(rows, row)}
}

// conversation is the bridge's own path for a session the owner talks to
// from Telegram: its question goes at once, every time, with buttons, and
// its reply goes whole the moment its turn ends — not after the alert's
// minute, which exists so that someone at the keyboard is not paged.
type conversation struct {
	mu   sync.Mutex
	seen map[string]time.Time
}

// once reports whether key is new, forgetting keys older than an hour.
func (c *conversation) once(key string, now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.seen == nil {
		c.seen = map[string]time.Time{}
	}
	for k, at := range c.seen {
		if now.Sub(at) > time.Hour {
			delete(c.seen, k)
		}
	}
	if _, ok := c.seen[key]; ok {
		return false
	}
	c.seen[key] = now
	return true
}

// conversationFresh is how old an event may be and still be sent: a
// transcript read again after a restart replays every Stop it holds.
const conversationFresh = 2 * time.Minute

func isClaudeStopHook(ev event.Event) bool {
	return ev.Kind == event.KindAgentStop && ev.Source == event.SourceHook && !ev.Subagent() &&
		payloadString(ev.Payload, "hook_event_name") == "Stop"
}

// Observe interactive overlays that are visible in an owned terminal but
// are absent from its transcript, and route them back to Telegram.
func (d *Daemon) watchTelegramTerminal(ctx context.Context) {
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	type visibleQuestion struct {
		id     string
		prompt time.Time
	}
	seen := make(map[string]visibleQuestion)
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-tick.C:
			if !d.tg.Active() {
				clear(seen)
				continue
			}
			current := make(map[string]visibleQuestion)
			for _, a := range d.mgr.List() {
				id := a.Current()
				question, waiting := d.mgr.CodexQuestion(id)
				dialog := question.PromptID
				if !waiting {
					if menu, ok := d.mgr.TelegramDialog(id); ok {
						if len(menu.Options) == 0 {
							continue
						}
						question.PromptID, question.Question, question.Options = menu.ID, menu.Question, menu.Options
						dialog = menu.ID
					} else if dialog = d.mgr.TerminalPrompt(id); dialog == "" {
						continue
					}
				}
				target := d.tg.MiniResult(id, now, false)
				if target == nil {
					for _, work := range d.tg.PendingAlfredTurns() {
						if work.Session == id && work.Prompt > 0 {
							target = d.tg.RecoverAlfredResult(id, work.Prompt)
							break
						}
					}
				}
				key := visibleQuestion{id: dialog}
				if target != nil {
					key.prompt = target.PromptAt()
				}
				if last, ok := seen[id]; ok && last == key {
					current[id] = key
					continue
				}
				if target == nil {
					target = d.tg.ProjectTarget(ctx, id, now)
					if target == nil {
						continue
					}
				}
				current[id] = key
				det := d.alertDetails(ctx, alerts.Alert{SessionID: id})
				ref := target.ReplyRef(id, question.PromptID)
				ref.SessionTitle, ref.MachineName = det.Title, machineName()
				out := telegram.Out{Text: telegram.MiniTerminalInput, Target: target, ReplyTo: target.ReplyTo(), Expires: now.Add(alertSendTimeout)}
				if question.Question != "" {
					out.Text, out.ParseMode = question.Question, ""
				}
				out.Markup = telegramQuestionMarkup(question.Options, "")
				d.tg.DeliverMiniResult(out, ref, nil)
			}
			seen = current
		}
	}
}

// observeConversation sends what a session the owner talks to from Telegram
// said or asked.
func (d *Daemon) observeConversation(ctx context.Context, ev event.Event) {
	if d.tg == nil || ev.SessionID == "" || !d.tg.Active() || isClaudeStopHook(ev) {
		return
	}
	if d.via != nil && (ev.Kind == event.KindTurnUser || ev.Kind == event.KindTurnAssistant || ev.Kind == event.KindTurnEnd || ev.Kind == event.KindContextClear) &&
		!ev.Subagent() && d.tg.ReconcilesAlfredReplies(ev.SessionID) {
		poke(d.via.wake)
	}
	now := d.rec.Now()
	if now.Sub(ev.Ts) > conversationFresh {
		return
	}
	var a alerts.Alert
	switch {
	case ev.Kind == event.KindTurnUser && !ev.Subagent():
		request := payloadString(ev.Payload, "telegram_request")
		if request == "" && d.queue != nil {
			request, _ = trackedTelegramPrompt(d.queue.takePromptVia(&ev, true))
		}
		d.tg.ObserveMiniPrompt(ev.SessionID, request, ev.ID, ev.Ts)
		if request != "" && d.via != nil {
			poke(d.via.wake)
		}
		return
	case ev.Kind == event.KindPermissionPrompt:
		a = alerts.Alert{Kind: alerts.KindApproval, SessionID: ev.SessionID, Question: ev.Tool == "AskUserQuestion", Trigger: ev}
	case (ev.Kind == event.KindAgentStop || ev.Kind == event.KindTurnEnd || ev.Kind == event.KindThrottle) && !ev.Subagent():
		if d.alfredOwnsBoundary(ctx, ev) {
			return // This exact private result belongs to relay reconciliation.
		}
		if text, known := ev.FinalAnswer(); ev.Kind == event.KindTurnEnd && known && strings.TrimSpace(text) == "" {
			// Close a correlated request whose turn ended without an answer.
			// It must not absorb the following turn's answer.
			target := d.tg.MiniResult(ev.SessionID, ev.Ts, true)
			if target == nil {
				d.tg.TakeReplyOnceAt(ev.SessionID, ev.Ts)
			} else if target.NexusPromptID() > 0 {
				go d.publishNexusFirstReply(ctx, ev.SessionID, target, "")
			}
			return
		}
		a = alerts.Alert{Kind: alerts.KindFinished, SessionID: ev.SessionID, Trigger: ev}
	default:
		return
	}
	key := string(a.Kind) + "|" + ev.SessionID + "|" + ev.Ts.Format(time.RFC3339Nano)
	if ev.Kind == event.KindThrottle && d.tg.MiniResult(ev.SessionID, ev.Ts, false) != nil && d.apiResumeCovers(ctx, ev.SessionID) {
		return
	}
	if target := d.tg.MiniResult(ev.SessionID, ev.Ts, a.Kind == alerts.KindFinished); target != nil {
		if d.talk.once(key, now) {
			d.sendMiniResult(ctx, a, target)
		}
		return
	}

	if d.mgr != nil && (a.Question || a.Kind == alerts.KindFinished && ev.Kind != event.KindThrottle) {
		if _, owned := d.mgr.Get(ev.SessionID); owned {
			// Resolving a remote topic must not hold up the event feed.
			go func() {
				if !d.sendLinkedProjectResult(ctx, a, key, now) {
					d.notifyRecentConversation(ctx, a, key, now)
				}
			}()
			return
		}
	}
	d.notifyRecentConversation(ctx, a, key, now)
}

func (d *Daemon) notifyRecentConversation(ctx context.Context, a alerts.Alert, key string, now time.Time) {
	if d.tg.Muted(a.SessionID) {
		return
	}
	// A conversation hears everything; a forward sent with Reply here on
	// hears only the answer to its own turn (ADR-081).
	conversing := d.tg.Conversing(a.SessionID)
	if !conversing && (a.Kind != alerts.KindFinished || !d.tg.Replying(a.SessionID)) {
		return
	}
	if !d.talk.once(key, now) {
		return
	}
	var turn int64
	if a.Kind == alerts.KindFinished && a.Trigger.Kind != event.KindThrottle {
		if prompt, ok := d.telegramTurnPrompt(ctx, a); ok {
			turn = prompt.ID
			if !d.claimTelegramTurn(a.SessionID, turn) {
				return
			}
		} else {
			turn = a.Trigger.ID
		}
	}
	if !conversing && !d.tg.TakeReplyOnceAt(a.SessionID, a.Trigger.Ts) {
		return
	}
	if answer, known := a.Trigger.FinalAnswer(); a.Trigger.Kind == event.KindTurnEnd && known {
		go d.sendPairedAnswer(ctx, a, answer, turn)
		return
	}
	go d.sendToTelegram(ctx, a, true)
}

// sendMiniResult sends the actual final reply, split for Telegram's message
// limit. An approval or a finished turn without prose uses the usual alert.
func (d *Daemon) sendMiniResult(ctx context.Context, a alerts.Alert, target *telegram.PrivateTarget) {
	text := ""
	var turn int64
	if a.Kind == alerts.KindFinished {
		text = strings.TrimSpace(d.finalReplySince(ctx, a, target.PromptAt()))
		if text != "" {
			if prompt, ok := d.telegramTurnPrompt(ctx, a); ok {
				turn = prompt.ID
				if !d.claimTelegramTurn(a.SessionID, turn) || !d.tg.ClaimProjectReply(target, turn) {
					return
				}
			}
		}
	}
	go func() {
		if a.Kind == alerts.KindFinished && target.NexusPromptID() > 0 {
			if !target.WaitNexusConfirmation(ctx) {
				return
			}
			d.publishNexusFirstReply(ctx, a.SessionID, target, text)
			if target.CloseNexusFirstReply(text) {
				return
			}
		}
		d.sendMiniReply(ctx, a, target, text, turn)
	}()
}

func (d *Daemon) telegramTurnPrompt(ctx context.Context, a alerts.Alert) (event.Event, bool) {
	rows, err := store.EventsBeforeFiltered(ctx, d.store.DB(), a.SessionID, a.Trigger.ID, 1, store.EventFilter{
		MainOnly: true, Kinds: []string{string(event.KindTurnUser)},
	})
	if err != nil || len(rows) == 0 || rows[0].Ts.After(a.Trigger.Ts) {
		return event.Event{}, false
	}
	return rows[0], true
}

func (d *Daemon) claimTelegramTurn(id string, turn int64) bool {
	return d.talk.once("final|"+id+"|"+strconv.FormatInt(turn, 10), d.rec.Now())
}

func (d *Daemon) sendLinkedProjectResult(ctx context.Context, a alerts.Alert, key string, now time.Time) bool {
	if a.Question {
		target := d.tg.ProjectTarget(ctx, a.SessionID, a.Trigger.Ts)
		if target != nil && d.talk.once(key, now) {
			d.sendMiniReply(ctx, a, target, "", 0)
		}
		return target != nil
	}
	prompt, ok := d.telegramTurnPrompt(ctx, a)
	if !ok {
		// A canonical answer is still usable if the client did not record
		// a user record (for example a restored agent turn).
		text, known := a.Trigger.FinalAnswer()
		if !known || strings.TrimSpace(text) == "" || a.Trigger.ID == 0 {
			return false
		}
		prompt = a.Trigger
	}
	target := d.tg.ProjectTarget(ctx, a.SessionID, prompt.Ts)
	if target == nil {
		return false
	}
	text := strings.TrimSpace(d.finalReplySince(ctx, a, prompt.Ts))
	if text != "" && d.claimTelegramTurn(a.SessionID, prompt.ID) && d.tg.ClaimProjectReply(target, prompt.ID) {
		d.sendMiniReply(ctx, a, target, text, prompt.ID)
	}
	return true
}

func telegramQuestionMarkup(options []string, link string) *telegram.Markup {
	var rows [][]telegram.InlineButton
	for i, option := range options {
		if i%2 == 0 {
			rows = append(rows, nil)
		}
		rows[len(rows)-1] = append(rows[len(rows)-1], telegram.InlineButton{Text: option, CallbackData: "q:" + strconv.Itoa(i)})
	}
	if link != "" {
		rows = append(rows, []telegram.InlineButton{{Text: "Open on phone", URL: link}})
	}
	if len(rows) == 0 {
		return nil
	}
	return &telegram.Markup{InlineKeyboard: rows}
}

func (d *Daemon) sendMiniReply(ctx context.Context, a alerts.Alert, target *telegram.PrivateTarget, text string, turn int64) {
	det := d.alertDetails(ctx, a)
	prompt := d.waitingPrompt(a)
	out := telegram.Out{
		ReplyTo: target.ReplyTo(), Target: target, Expires: time.Now().Add(alertSendTimeout),
	}
	freeText := false
	part := 0
	send := func(m telegram.Out) {
		ref := target.ReplyRef(a.SessionID, prompt)
		ref.QuestionText = freeText
		ref.SessionTitle = det.Title
		if ref.SessionTitle == "" {
			ref.SessionTitle = det.Project
		}
		ref.MachineName = machineName()
		m.DeliveryKey = finalDeliveryKey(a.SessionID, turn, part)
		part++
		d.tg.DeliverMiniResult(m, ref, func(err error) { d.recordAlert(a, err) })
	}
	if text == "" {
		if a.Kind == alerts.KindApproval && !a.Question && prompt != "" && d.mgr != nil {
			if p, ok := d.mgr.PendingPermission(a.SessionID); ok && p.ID == prompt && p.Queued == 0 && p.Tool != "" {
				out.Text = "Разрешить вызов инструмента «" + store.ClipRunes(p.Tool, 160) + "»?"
				if !target.IsProject() && strings.TrimSpace(p.Detail) != "" {
					out.Text += "\n\n" + store.ClipRunes(strings.TrimSpace(p.Detail), 600)
				}
				prompt = "permission:" + prompt
				out.Markup = telegramQuestionMarkup([]string{"Разрешить один раз", "Отклонить"}, "")
				send(out)
				return
			}
		}
		if a.Question && d.mgr != nil {
			question, _, ok := d.mgr.PendingQuestion(a.SessionID, prompt)
			if ok && strings.TrimSpace(question.Question) != "" && len(question.Options) <= 4 {
				var labels []string
				for _, option := range question.Options {
					labels = append(labels, option.Display)
				}
				freeText = d.mgr.PendingQuestionAllowsText(a.SessionID, prompt)
				out.Text = question.Question
				if freeText {
					out.Text += "\n\nЕсли нужен другой ответ, напишите его в ответ на это сообщение."
				}
				out.Markup = telegramQuestionMarkup(labels, "")
				send(out)
				return
			}
		}
		det.Reply = ""
		out.Text = alerts.Message(a, det)
		out.ParseMode = alerts.ParseMode
		if a.Question || a.Kind == alerts.KindApproval {
			out.Text += "\nВарианты ответа не удалось прочитать."
		} else {
			out.Markup = d.alertMarkup(a, det.Link, prompt)
		}
		send(out)
		return
	}
	// Each character can occupy two UTF-16 units. Leave room under the
	// Telegram limit for both halves of any character.
	const partRunes = telegram.MaxText/2 - 64
	runes := []rune(text)
	for len(runes) > 0 {
		end := min(len(runes), partRunes)
		out.Text = string(runes[:end])
		if end == len(runes) {
			out.FinalPaths = telegramFinalPaths(text)
			if len(out.FinalPaths) != 0 && !d.tg.Routing() {
				out.Sent = func(msg telegram.Message, err error) {
					if err == nil && msg.MessageID > 0 {
						go d.sendLocalFinalFiles(ctx, target, msg.MessageID, a.SessionID, out.FinalPaths)
					}
				}
			}
		}
		send(out)
		runes = runes[end:]
	}
}

func finalDeliveryKey(session string, turn int64, part int) string {
	if turn <= 0 {
		return ""
	}
	key := sha256.Sum256([]byte(fmt.Sprintf("%s:%d", session, turn)))
	// Outbox rows inserted in the same millisecond sort by ID.
	return fmt.Sprintf("final-%x-%08d", key[:16], part)
}
