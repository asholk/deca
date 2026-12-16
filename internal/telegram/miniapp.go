package telegram

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"
)

const (
	miniPageSize   = 8
	miniPromptKind = "mini_reply"
	miniWebAppMax  = 4096 // Telegram's sendData byte limit.
)

// PrivateTarget is a reply to a particular owner's message, bound to the bot
// and chat that received it. Queued work cannot follow a later pairing.
type PrivateTarget struct {
	token, chat     string
	holder, request string
	messageID       int64
	at              time.Time
	project         *projectDestination
	nexusBinding    string
	topicDelivery   bool
	alfredPrivate   bool
	nexusFirst      *nexusFirstReply
	nexusPrompt     int64
}

func (t *PrivateTarget) ReplyTo() int64 { return t.messageID }

func (t *PrivateTarget) IsProject() bool {
	return t.project != nil || t.topicDelivery || t.nexusBinding != ""
}

// PromptAt is the time the agent took this request as a turn.
func (t *PrivateTarget) PromptAt() time.Time { return t.at }

// ReplyRef keeps replies to a Mini App result in the same private flow.
func (t *PrivateTarget) ReplyRef(sessionID, promptID string) Ref {
	return Ref{SessionID: sessionID, PromptID: promptID, Kind: miniPromptKind}
}

type miniLaunch struct {
	target   PrivateTarget
	nonce    string
	sessions []MiniSession
	next     int
	expires  time.Time
	card     int64
}

type miniTurn struct {
	target         *PrivateTarget
	request        string
	started        time.Time
	prompt         int64
	queuedDelivery bool
}

type miniSelection struct {
	target  PrivateTarget
	ref     Ref
	expires time.Time
	card    int64
	used    bool
}

type miniSession struct {
	Title          string `json:"title"`
	State          string `json:"state"`
	Status         string `json:"status"`
	Detail         string `json:"detail"`
	History        string `json:"history,omitempty"`
	Agent          string `json:"agent,omitempty"`
	AgentKey       string `json:"agent_key,omitempty"`
	Computer       string `json:"computer,omitempty"`
	Group          int    `json:"group,omitempty"`
	Project        string `json:"project,omitempty"`
	Subagents      int    `json:"subagents,omitempty"`
	SubagentsSince int64  `json:"subagents_since,omitempty"`
}

type miniPage struct {
	ReadOnly bool          `json:"read_only,omitempty"`
	Nonce    string        `json:"nonce"`
	Expires  int64         `json:"expires"`
	Sessions []miniSession `json:"sessions"`
	More     bool          `json:"more"`
	Next     int           `json:"next,omitempty"`
	Language string        `json:"language,omitempty"`
	Voice    string        `json:"voice,omitempty"`
	Hint     string        `json:"hint,omitempty"`
}

func (b *Bridge) privateTarget(m *Message) (PrivateTarget, bool) {
	token, chat := b.Host.Bot()
	if token == "" || m.Chat.Type != "private" || m.From == nil || m.From.IsBot ||
		m.From.ID != m.Chat.ID || strconv.FormatInt(m.Chat.ID, 10) != chat {
		return PrivateTarget{}, false
	}
	return PrivateTarget{token: token, chat: chat, messageID: m.MessageID, at: b.now()}, true
}

func (b *Bridge) openMini(ctx context.Context, m *Message, offset int) {
	target, ok := b.privateTarget(m)
	if !ok || !b.gate(m) {
		return
	}
	if b.historyOnly() {
		b.alfredReply(target, b.tr("Use /start to resume Alfred or /stop to stop him."), nil)
		return
	}
	b.clearExpiredMiniCards(ctx)
	if b.hasMiniDraft(target) {
		b.say(m, "Confirm or cancel the current task first.")
		return
	}
	launch, payload, err := b.miniPage(ctx, target, offset)
	if err != nil {
		b.say(m, "Could not read the running sessions. Try /open again.")
		return
	}
	if len(payload.Sessions) == 0 {
		b.say(m, "There are no more running sessions here. Open one in Caprock and send /open.")
		return
	}
	b.mu.Lock()
	var previous []int64
	if b.mini != nil && b.mini.target.token == target.token && b.mini.target.chat == target.chat {
		previous = append(previous, b.mini.card)
	}
	if b.miniNext != nil && b.miniNext.target.token == target.token && b.miniNext.target.chat == target.chat {
		previous = append(previous, b.miniNext.card)
	}
	b.mini = launch
	b.miniNext = nil
	b.mu.Unlock()
	rows := make([][]InlineButton, 0, len(payload.Sessions)+1)
	for i, session := range payload.Sessions {
		label := session.Title
		if session.Detail != "" {
			label += " · " + session.Detail
		}
		rows = append(rows, []InlineButton{{Text: clipRunes(label, 64),
			CallbackData: "pick:" + launch.nonce + ":" + strconv.Itoa(i)}})
	}
	if payload.More {
		rows = append(rows, []InlineButton{{Text: b.tr("More sessions"), CallbackData: "pick:" + launch.nonce + ":-1"}})
	}
	b.Out.Queue(Out{
		Text:           b.technical("Choose a session, then send your request here."),
		Markup:         &Markup{InlineKeyboard: rows},
		ProtectContent: true,
		Expires:        launch.expires, Target: &target,
		Sent: func(m Message, err error) {
			if err != nil {
				return
			}
			b.suspendReplyMenu(target)
			b.mu.Lock()
			if b.mini == launch {
				launch.card = m.MessageID
			} else {
				previous = append(previous, m.MessageID)
			}
			b.mu.Unlock()
			go b.removeMiniCards(ctx, target, previous...)
		},
	})
}

func (b *Bridge) nativeSessionChoice(ctx context.Context, q *CallbackQuery, toast func(string)) {
	m := *q.Message
	m.From = &q.From
	target, ok := b.privateTarget(&m)
	if !ok || !b.Host.ChatOn() {
		toast("")
		return
	}
	nonce, value, ok := strings.Cut(strings.TrimPrefix(q.Data, "pick:"), ":")
	choice, err := strconv.Atoi(value)
	if !ok || err != nil || !b.pickMiniSession(ctx, target, miniChoice{Nonce: nonce, Choice: &choice}, &m) {
		toast("This picker is out of date. Send /open again.")
		return
	}
	toast("")
}

func (b *Bridge) miniPage(ctx context.Context, target PrivateTarget, offset int) (*miniLaunch, miniPage, error) {
	page := miniPage{Language: b.Language, Sessions: []miniSession{}}
	if b.Alfred {
		page.Voice = b.alfredName()
		page.Hint = b.technical("Choose a session to send a task.")
	}
	live, err := b.localMiniSessions(ctx)
	if err != nil {
		return nil, page, err
	}
	if b.MiniPeers != nil {
		live = append(live, b.MiniPeers(ctx)...)
	}
	if offset >= len(live) {
		return nil, page, nil
	}
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return nil, page, err
	}
	now := b.now()
	launch := &miniLaunch{target: target, nonce: base64.RawURLEncoding.EncodeToString(random[:]), expires: now.Add(confirmFor)}
	end := min(offset+miniPageSize, len(live))
	groups := make(map[string]int)
	for _, s := range live[offset:end] {
		title := strings.TrimSpace(s.Title)
		if title == "" {
			title = b.tr("Untitled session")
		}
		var details []string
		if s.MachineLabel != "" {
			details = append(details, s.MachineLabel)
		}
		if s.Project != "" && s.Project != title {
			details = append(details, clipBytes(s.Project, 36))
		}
		detail := strings.Join(details, " · ")
		state := strings.Join(append(details, b.tr(s.State)), " · ")
		if groups[s.Machine] == 0 {
			groups[s.Machine] = len(groups) + 1
		}
		computer := s.MachineLabel
		if s.Machine == "" && computer == "" {
			computer = b.LocalMachine
		}
		page.Sessions = append(page.Sessions, miniSession{
			Title: clipBytes(title, 88), State: clipBytes(state, 72), Status: s.State, Detail: detail,
			Agent: clipBytes(s.Agent, 32), AgentKey: s.AgentKey, Computer: clipBytes(computer, 48),
			Group: groups[s.Machine], Project: clipBytes(s.Project, 36), Subagents: s.Subagents, SubagentsSince: s.SubagentsSince,
		})
		launch.sessions = append(launch.sessions, s)
	}
	if end < len(live) {
		launch.next = end
	}
	page.Nonce, page.Expires = launch.nonce, launch.expires.UnixMilli()
	page.More, page.Next = launch.next > 0, launch.next
	return launch, page, nil
}

type miniChoice struct {
	Nonce  string  `json:"nonce"`
	Choice *int    `json:"choice"`
	Prompt *string `json:"prompt"`
	Status bool    `json:"status,omitempty"`
}

func (b *Bridge) selectMiniSession(ctx context.Context, m *Message) {
	target, ok := b.privateTarget(m)
	if !ok || !b.gate(m) {
		return
	}
	var selection miniChoice
	if len(m.WebAppData.Data) > miniWebAppMax || json.Unmarshal([]byte(m.WebAppData.Data), &selection) != nil || selection.Choice == nil {
		return
	}
	if !b.pickMiniSession(ctx, target, selection, m) {
		b.say(m, "This picker is out of date. Send /open again.")
	}
}

// Pick consumes a nonce only after verifying it belongs to the paired chat.
// A menu launch has no Telegram service message to reply to.
func (b *Bridge) pickMiniSession(ctx context.Context, target PrivateTarget, selection miniChoice, source *Message) bool {
	if selection.Choice == nil {
		return false
	}
	choice := *selection.Choice
	prompt := ""
	if selection.Status {
		if selection.Prompt != nil || choice < 0 {
			return false
		}
		prompt = b.tr("Briefly report the current status of the work.")
	}
	if selection.Prompt != nil {
		prompt = strings.TrimSpace(*selection.Prompt)
		if prompt == "" || choice < 0 {
			return false
		}
	}
	b.miniPickMu.Lock()
	defer b.miniPickMu.Unlock()
	b.mu.Lock()
	launch := b.mini
	direct := b.miniLive != nil && b.miniLive.nonce == selection.Nonce
	if direct {
		launch = b.miniLive
	}
	if b.miniPrepared != nil && b.miniPrepared.nonce == selection.Nonce {
		launch, direct = b.miniPrepared, true
	}
	var cards []int64
	valid := launch != nil && (source != nil || direct) && launch.nonce == selection.Nonce && launch.target.token == target.token &&
		launch.target.chat == target.chat && target.at.Before(launch.expires) &&
		b.currentDraft(target) == nil &&
		((choice >= 0 && choice < len(launch.sessions)) || (!direct && choice == -1 && launch.next > 0))
	if valid {
		if b.mini != nil {
			cards = append(cards, b.mini.card)
		}
		if b.miniNext != nil {
			cards = append(cards, b.miniNext.card)
			b.miniNext = nil
		}
		b.mini, b.miniLive, b.miniPrepared = nil, nil, nil
	}
	b.mu.Unlock()
	if !valid {
		return false
	}
	go b.removeMiniCards(ctx, target, cards...)
	if choice == -1 {
		b.openMini(ctx, source, launch.next)
		return true
	}
	s := launch.sessions[choice]
	if s.Machine == "" {
		current, ok := b.Host.Session(ctx, s.ID)
		if !ok || !current.Owned || !current.Alive {
			if source != nil {
				b.say(source, "That session has ended. Send /open to choose another.")
				return true
			}
			return false
		}
		s.Title = current.Title
	}
	ref := target.ReplyRef(s.ID, "")
	ref.Machine = s.Machine
	ref.SessionTitle = s.Title
	ref.MachineName = s.MachineLabel
	_ = b.Store.Update(func(state *State) { state.LastMiniSession = &ref })
	if prompt != "" {
		request := MiniRequest{ID: newHubID(), Session: ref.SessionID, Text: prompt}
		draft := &miniDraft{
			id: request.ID, target: target, ref: ref, expires: target.at.Add(confirmFor),
			items: []fwdItem{{text: prompt}}, prepared: &request, sending: true,
		}
		b.mu.Lock()
		b.miniDraft = draft
		b.mu.Unlock()
		go b.submitMiniDraft(ctx, draft)
		return true
	}
	next := &miniSelection{target: target, ref: ref, expires: target.at.Add(confirmFor)}
	b.mu.Lock()
	b.miniNext = next
	b.mu.Unlock()
	out := b.miniTaskCard(ref, "Session selected", "Send the task as text or files. Confirm it when everything is ready.", nil, "")
	out.Markup = &Markup{InlineKeyboard: [][]InlineButton{{{Text: b.tr("Cancel selection"), CallbackData: "pick:cancel"}}}}
	out.ReplyTo, out.AllowMissingReply = launch.target.messageID, true
	out.Target, out.Expires = &target, next.expires
	out.Sent = func(msg Message, err error) {
		if err != nil {
			return
		}
		b.mu.Lock()
		if b.miniNext == next || next.used {
			next.card = msg.MessageID
			used := next.used
			b.mu.Unlock()
			if used {
				go b.hideSelectionButton(ctx, target, msg.MessageID)
			}
			return
		}
		b.mu.Unlock()
		go b.removeMiniCards(ctx, target, msg.MessageID)
	}
	sendAnchor := func(temp Message, err error) {
		if err == nil && temp.MessageID != 0 {
			b.suspendReplyMenu(target)
		}
		b.Deliver(out, ref, func(err error) {
			go b.removeMiniCards(ctx, target, temp.MessageID)
			if err != nil {
				b.mu.Lock()
				if b.miniNext == next {
					b.miniNext = nil
				}
				b.mu.Unlock()
				go b.sendReplyMenu(ctx, target, false)
			}
		})
	}
	if b.PersistentMenu {
		b.Out.Queue(Out{Text: b.tr("Session selected"), Silent: true, RemoveKeyboard: true, Target: &target,
			Expires: next.expires, Sent: sendAnchor})
	} else {
		sendAnchor(Message{}, nil)
	}
	return true
}

func (b *Bridge) hideSelectionButton(ctx context.Context, target PrivateTarget, id int64) {
	if id != 0 && b.sameMiniPair(target) {
		_ = b.client(target.token).EditMarkup(ctx, target.chat, id, &Markup{InlineKeyboard: [][]InlineButton{}})
	}
}

func (b *Bridge) cancelMiniSelection(ctx context.Context, q *CallbackQuery, toast func(string)) {
	m := *q.Message
	m.From = &q.From
	target, ok := b.privateTarget(&m)
	if !ok {
		toast("")
		return
	}
	b.miniPickMu.Lock()
	b.mu.Lock()
	next := b.miniNext
	valid := next != nil && next.card == m.MessageID && next.target.token == target.token &&
		next.target.chat == target.chat && target.at.Before(next.expires)
	if valid {
		b.Store.UpdateRef(m.MessageID, func(r *Ref) { r.Kind, r.SessionID = "", "" })
		_ = b.Store.Update(func(s *State) {
			if r := s.LastMiniSession; r != nil && r.SessionID == next.ref.SessionID && r.Machine == next.ref.Machine {
				s.LastMiniSession = nil
			}
		})
		b.miniNext = nil
	}
	b.mu.Unlock()
	b.miniPickMu.Unlock()
	if !valid {
		toast("This choice is no longer active.")
		return
	}
	toast("")
	out := b.miniTaskCard(next.ref, "Selection cancelled", "You can choose another session.", nil, "")
	out.Markup = &Markup{InlineKeyboard: [][]InlineButton{}}
	_ = b.client(target.token).editRichText(ctx, target.chat, m.MessageID, out)
	b.hideSelectionButton(ctx, target, m.MessageID)
	b.sendReplyMenu(ctx, target, false)
}

type steerClaudeKey struct{}

// SteerClaude reports an authenticated Telegram chat message, not a Mini App draft.
func SteerClaude(ctx context.Context) bool {
	enabled, _ := ctx.Value(steerClaudeKey{}).(bool)
	return enabled
}

func (b *Bridge) forwardMini(ctx context.Context, id, text, request string, target *PrivateTarget) (int64, error) {
	if target.project != nil || target.topicDelivery || target.alfredPrivate {
		ctx = context.WithValue(ctx, steerClaudeKey{}, true)
	}
	text = clipBytes(text, forwardTextMax)
	turn := &miniTurn{target: target, request: request}
	if err := b.armMiniResult(id, turn); err != nil {
		return 0, err
	}
	var queued int64
	var err error
	if b.ForwardMini != nil {
		queued, err = b.ForwardMini(ctx, id, text, request)
	} else {
		queued, err = b.Host.Forward(ctx, id, text)
	}
	if err != nil {
		b.cancelMiniResult(id, turn)
	} else if queued != 0 && (target.project != nil || target.topicDelivery) {
		b.mu.Lock()
		started := !turn.started.IsZero()
		turn.queuedDelivery = !started
		b.mu.Unlock()
		if started {
			b.confirmQueuedProject(target, request)
			target.nexusDeliveryReady()
		}
	} else {
		target.nexusDeliveryReady()
	}
	return queued, err
}

func (b *Bridge) miniSubmitProblem(err error) string {
	detail := b.tr(err.Error())
	if b.Language == "ru" && detail == err.Error() {
		b.Log.Info("telegram: could not submit draft", "err", err)
		detail = b.tr("The session's computer is unavailable. Tap Confirm to retry.")
	}
	return b.tr("Could not send your request. ") + detail
}

func (b *Bridge) armMiniResult(id string, turn *miniTurn) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := b.rememberAlfredTurn(id, turn); err != nil {
		return err
	}
	if b.miniTurns == nil {
		b.miniTurns = make(map[string][]*miniTurn)
	}
	b.miniTurns[id] = append(b.pendingMiniTurns(id, turn.target.token, turn.target.chat), turn)
	return nil
}

func (b *Bridge) cancelMiniResult(id string, turn *miniTurn) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.forgetAlfredTurn(id, turn.target)
	for i, pending := range b.miniTurns[id] {
		if pending == turn {
			b.miniTurns[id][i] = nil
			return
		}
	}
}

// ObserveMiniRequest binds the recorded prompt to the request id carried by
// the daemon. A different turn can finish while this task waits in the queue.
func (b *Bridge) ObserveMiniRequest(id, request string, at time.Time) {
	b.ObserveMiniPrompt(id, request, 0, at)
}

// ObserveMiniPrompt can also persist Alfred's route against the event ID.
func (b *Bridge) ObserveMiniPrompt(id, request string, prompt int64, at time.Time) {
	if request == "" {
		return
	}
	token, chat := b.Host.Bot()
	b.mu.Lock()
	b.observeAlfredTurn(id, request, prompt, at, token, chat)
	for _, turn := range b.pendingMiniTurns(id, token, chat) {
		if turn.started.IsZero() && at.UnixMilli() >= turn.target.at.UnixMilli() &&
			turn.request == request {
			turn.started = at
			turn.prompt = prompt
			queued := turn.queuedDelivery
			turn.queuedDelivery = false
			b.mu.Unlock()
			if queued {
				b.confirmQueuedProject(turn.target, request)
				turn.target.nexusDeliveryReady()
			}
			return
		}
	}
	b.mu.Unlock()
}

// pendingMiniTurns removes expired work and work from a former pairing.
// Called under b.mu.
func (b *Bridge) pendingMiniTurns(id, token, chat string) []*miniTurn {
	turns := b.miniTurns[id]
	now := b.now()
	kept := turns[:0]
	for _, turn := range turns {
		if turn != nil && (turn.target.alfredPrivate || now.Sub(turn.target.at) < replyOnceFor) && b.miniTargetCurrent(turn.target, token, chat) {
			kept = append(kept, turn)
		}
	}
	clear(turns[len(kept):])
	if len(kept) == 0 {
		delete(b.miniTurns, id)
	} else {
		b.miniTurns[id] = kept
	}
	return kept
}

func (b *Bridge) miniTargetCurrent(target *PrivateTarget, token, chat string) bool {
	if target.holder != "" {
		return token == "" && chat == "" && b.Via != nil && b.Via() == target.holder && b.Host.ChatOn()
	}
	return target.token == token && target.chat == chat && (target.project == nil || b.projectDestinationCurrent(target))
}

// MiniSession is the label and opaque session id the holder needs in its picker.
// Machine and MachineLabel are filled in by the holder, from its paired computer.
type MiniSession struct {
	ID             string `json:"id"`
	Title          string `json:"title"`
	State          string `json:"state"`
	Project        string `json:"project,omitempty"`
	Agent          string `json:"agent,omitempty"`
	AgentKey       string `json:"agent_key,omitempty"`
	Subagents      int    `json:"subagents,omitempty"`
	SubagentsSince int64  `json:"subagents_since,omitempty"`
	Header         string `json:"-"`
	Machine        string `json:"-"`
	MachineLabel   string `json:"-"`
}

func (b *Bridge) localMiniSessions(ctx context.Context) ([]MiniSession, error) {
	list, err := b.Host.Sessions(ctx)
	if err != nil {
		return nil, err
	}
	var live []MiniSession
	for _, s := range list {
		if s.Owned && s.Alive {
			state := s.State
			if s.Working && !s.Waiting {
				state = "working"
			}
			live = append(live, MiniSession{ID: s.ID, Title: NexusDisplayName(s.Title), State: state, Project: s.Project, Header: s.Header,
				Agent: s.Agent, AgentKey: s.AgentKey, Subagents: s.Subagents, SubagentsSince: s.SubagentsSince})
		}
	}
	return live, nil
}

type MiniRequest struct {
	ID             string     `json:"id"`
	Session        string     `json:"session"`
	Text           string     `json:"text"`
	Topic          bool       `json:"topic,omitempty"`
	AlfredPrivate  bool       `json:"alfred_private,omitempty"`
	FirstReply     bool       `json:"alfred_first_reply,omitempty"`
	FollowHandover bool       `json:"alfred_follow_handover,omitempty"`
	NexusFirst     bool       `json:"nexus_first_reply,omitempty"`
	File           *MiniFile  `json:"file,omitempty"`
	Files          []MiniFile `json:"files,omitempty"`
}

type MiniFile struct {
	Name string `json:"name"`
	MIME string `json:"mime"`
	Data []byte `json:"data"`
}

type miniRemoteRequest struct {
	machine string
	ref     Ref
	target  PrivateTarget
}

func (b *Bridge) sendRemoteMiniPrompt(ctx context.Context, req MiniRequest, ref Ref, target PrivateTarget) (int64, error) {
	if b.MiniForward == nil {
		return 0, errors.New("The other computer is unavailable.")
	}
	if target.alfredPrivate {
		if err := b.rememberAlfredRequest(req.ID, ref, target); err != nil {
			return 0, err
		}
		return b.MiniForward(ctx, ref.Machine, req)
	}
	b.mu.Lock()
	if b.miniRemote == nil {
		b.miniRemote = make(map[string]miniRemoteRequest)
	}
	for id, pending := range b.miniRemote {
		if !pending.target.alfredPrivate && target.at.Sub(pending.target.at) >= replyOnceFor {
			delete(b.miniRemote, id)
		}
	}
	b.miniRemote[req.ID] = miniRemoteRequest{machine: ref.Machine, ref: ref, target: target}
	b.mu.Unlock()
	return b.MiniForward(ctx, ref.Machine, req)
}

func (b *Bridge) currentMiniTurn(id, token, chat string, skipAlfred bool) *miniTurn {
	var first *miniTurn
	for _, turn := range b.pendingMiniTurns(id, token, chat) {
		if (!skipAlfred || !turn.target.alfredPrivate) && !turn.started.IsZero() && (first == nil || turn.started.Before(first.started)) {
			first = turn
		}
	}
	return first
}

// MiniResult returns the paired destination for a question or a finished turn.
// Only the finish consumes it. Dated events from before the request are ignored.
func (b *Bridge) MiniResult(id string, at time.Time, finished bool) *PrivateTarget {
	token, chat := b.Host.Bot()
	b.mu.Lock()
	defer b.mu.Unlock()
	turn := b.currentMiniTurn(id, token, chat, finished)
	if turn == nil || at.Before(turn.started) {
		return nil
	}
	if finished {
		for i, pending := range b.miniTurns[id] {
			if pending == turn {
				b.miniTurns[id][i] = nil
				break
			}
		}
		if b.replyOnce == nil {
			b.replyOnce = make(map[string]replyAsk)
		}
		b.replyOnce[id] = replyAsk{at: b.now(), taken: true}
	}
	target := *turn.target
	target.at = turn.started
	target.nexusPrompt = turn.prompt
	return &target
}
