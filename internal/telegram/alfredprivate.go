package telegram

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"maps"
	"strconv"
	"strings"
	"time"
)

type AlfredRequest struct {
	Session string                `json:"session,omitempty"`
	Agent   string                `json:"agent,omitempty"`
	Model   string                `json:"model,omitempty"`
	Project *AlfredProjectRequest `json:"project,omitempty"`
	Status  *AlfredStatusRequest  `json:"status,omitempty"`
	Task    *AlfredTaskRequest    `json:"task,omitempty"`
}

type AlfredModel struct {
	Agent string `json:"agent"`
	Model string `json:"model"`
	Label string `json:"label"`
}

type AlfredHome struct {
	Session  string              `json:"session,omitempty"`
	Models   []AlfredModel       `json:"models,omitempty"`
	Problem  string              `json:"problem,omitempty"`
	Projects []AlfredProject     `json:"projects,omitempty"`
	Status   *AlfredWorkerStatus `json:"status,omitempty"`
	Task     *AlfredTaskStatus   `json:"task,omitempty"`
}

type alfredSession struct {
	Owner   string `json:"owner"`
	Machine string `json:"machine"`
	Session string `json:"session"`
}

// alfredPrivateRoute records where the holder received a private task. The
// pairing fingerprint binds it to the original owner without storing a token.
type alfredPrivateRoute struct {
	alfredSession
	MessageID int64            `json:"message_id"`
	At        int64            `json:"at"`
	Receipts  map[string]int64 `json:"receipts,omitempty"`
	Card      *alfredTaskCard  `json:"card,omitempty"`
}

// AlfredTurn holds a private request on the work computer. Prompt is the
// exact event that started it. Typed and Digest let transcript ingestion
// recover that association if the daemon missed the live prompt event.
type AlfredTurn struct {
	Holder           string `json:"holder"`
	Request          string `json:"request"`
	Session          string `json:"session"`
	Requested        int64  `json:"requested"`
	Prompt           int64  `json:"prompt,omitempty"`
	Started          int64  `json:"started,omitempty"`
	StartQueued      bool   `json:"start_queued,omitempty"`
	FirstReply       bool   `json:"first_reply,omitempty"`
	FirstReplyQueued bool   `json:"first_reply_queued,omitempty"`
	FollowHandover   bool   `json:"follow_handover,omitempty"`
	HandoverID       int64  `json:"handover_id,omitempty"`
	HandoverPending  bool   `json:"handover_pending,omitempty"`
	ParentRequest    string `json:"parent_request,omitempty"`
	Typed            int64  `json:"typed,omitempty"`
	Dispatching      bool   `json:"dispatching,omitempty"`
	DispatchQueueID  int64  `json:"dispatch_queue_id,omitempty"`
	Entered          bool   `json:"entered,omitempty"`
	Digest           string `json:"digest,omitempty"`
	Queued           int64  `json:"queued,omitempty"`
	Accepted         bool   `json:"accepted,omitempty"`
	Closed           bool   `json:"closed,omitempty"`
	Interrupted      bool   `json:"interrupted,omitempty"`
	Boundary         int64  `json:"boundary,omitempty"`
	Rechecked        bool   `json:"rechecked,omitempty"`
	Durable          bool   `json:"durable,omitempty"`
	Cutover          int64  `json:"cutover,omitempty"`
	EditSuffixBytes  int    `json:"edit_suffix_bytes,omitempty"`
	EditSuffixDigest string `json:"edit_suffix_digest,omitempty"`
	Editable         bool   `json:"editable,omitempty"`
}

type alfredRemoteTurn = AlfredTurn

type alfredDraft struct {
	id         string
	recoveryID string
	owner      string
	machine    string
	target     PrivateTarget
	items      []fwdItem
	models     []AlfredModel
}

func (b *Bridge) historyOnly() bool { return b.AlfredComputer != "" }

func (b *Bridge) alfredReply(target PrivateTarget, line string, markup *Markup) {
	b.Out.Queue(Out{Target: &target, ReplyTo: target.ReplyTo(), AllowMissingReply: true, Text: line, Markup: markup})
}

func (b *Bridge) handleAlfredPrivate(ctx context.Context, m *Message) bool {
	if !b.historyOnly() {
		return false
	}
	if m == nil {
		return true
	}
	text := strings.TrimSpace(m.Text)
	if !strings.HasPrefix(text, "/") || forwarded(m) || alfredShared(m) {
		handled, _ := b.handleAlfredInput(ctx, m, "")
		return handled
	}
	target, owner, ok := b.alfredInputTarget(m)
	if !ok {
		return true
	}
	command, args, _ := strings.Cut(text, " ")
	command, username, mentioned := strings.Cut(command, "@")
	if mentioned && !strings.EqualFold(username, b.Store.Get().BotUsername) {
		return true
	}
	setup := false
	var project *AlfredProjectRequest
	switch command {
	case "/start", "/stop":
		if b.gate(m) {
			b.alfredLifecycle(ctx, target, owner, command == "/start")
		}
		return true
	case "/open", "/menu", "/sessions":
		b.alfredReply(target, b.tr("Use /start to resume Alfred or /stop to stop him."), nil)
		return true
	case "/cancel":
		if b.hasMiniDraft(target) {
			b.cancelMiniDraft(ctx, m)
			return true
		}
		b.alfredInputMu.Lock()
		b.alfredDraft = nil
		b.cancelAlfredAlbums(owner)
		b.alfredInputMu.Unlock()
		b.alfredReply(target, b.tr("Alfred setup cancelled."), nil)
		return true
	case "/alfred":
		setup = true
	case "/projects", "/project_create", "/project_rename":
		request, usage := parseAlfredProject(command, args)
		if usage != "" {
			b.alfredReply(target, usage, nil)
			return true
		}
		project = &request
	case "/status":
		b.replyAlfredStatus(ctx, m, target)
		return true
	case "/missed":
		b.showAlfredMissed(target, 0)
		return true
	case "/help":
		b.alfredReply(target, b.tr("Tell Alfred what to do and name a session if the task belongs there."), nil)
		return true
	default:
		return false
	}
	if b.gate(m) {
		b.alfredInputMu.Lock()
		defer b.alfredInputMu.Unlock()
		b.dispatchAlfredItems(ctx, target, owner, "", "", b.alfredInputMachine(), nil, nil, setup, project)
	}
	return true
}

func (b *Bridge) alfredPress(ctx context.Context, q *CallbackQuery, dismiss func()) {
	dismiss()
	if !b.historyOnly() || q.Message == nil || q.Message.Chat.Type != "private" || q.From.IsBot || q.From.ID != q.Message.Chat.ID || !b.Host.ChatOn() {
		return
	}
	b.alfredInputMu.Lock()
	defer b.alfredInputMu.Unlock()
	draft := b.alfredDraft
	if draft == nil || !b.alfredDraftCurrent(draft) || b.now().Sub(draft.target.at) >= confirmFor {
		return
	}
	value, ok := strings.CutPrefix(q.Data, "alfred:"+draft.id+":")
	if !ok {
		return
	}
	if value == "cancel" {
		b.alfredDraft = nil
		_ = b.client(draft.target.token).EditMarkup(ctx, draft.target.chat, q.Message.MessageID, nil)
		b.alfredReply(draft.target, b.tr("Alfred setup cancelled."), nil)
		return
	}
	index, err := strconv.Atoi(value)
	if err != nil || index < 0 || index >= len(draft.models) {
		return
	}
	model := draft.models[index]
	home, err := b.AlfredHome(ctx, draft.machine, AlfredRequest{Agent: model.Agent, Model: model.Model})
	if err != nil {
		b.alfredReply(draft.target, b.alfredOffline(ctx), nil)
		return
	}
	if home.Session == "" {
		b.alfredReply(draft.target, b.tr("Alfred could not start with the selected model."), nil)
		return
	}
	b.alfredDraft = nil
	_ = b.client(draft.target.token).EditMarkup(ctx, draft.target.chat, q.Message.MessageID, nil)
	if b.sendAlfredTask(ctx, draft, home.Session) {
		b.finishAlfredMissed(draft.owner, draft.recoveryID)
	}
}

func (b *Bridge) sendAlfredTask(ctx context.Context, draft *alfredDraft, session string) bool {
	if !b.alfredDraftCurrent(draft) {
		return false
	}
	var linked bool
	if err := b.Store.Update(func(s *State) {
		if draft.target.chat != s.ChatID || draft.owner != miniCacheOwner(draft.target.token, draft.target.chat, s.PairedAt) {
			return
		}
		s.AlfredSession = &alfredSession{Owner: draft.owner, Machine: draft.machine, Session: session}
		linked = true
	}); err != nil {
		b.alfredReply(draft.target, b.tr("Alfred could not save the session link."), nil)
		return false
	}
	if !linked {
		return false
	}
	if len(draft.items) == 0 {
		b.alfredReply(draft.target, b.tr("Tell Alfred what to do and name a session if the task belongs there."), nil)
		return true
	}
	return b.openAlfredCard(ctx, draft, session, true)
}

func (b *Bridge) rememberAlfredRequest(id string, ref Ref, target PrivateTarget) error {
	var valid bool
	err := b.Store.Update(func(s *State) {
		if !alfredPrivateRouteCurrent(*s, ref, target) || s.AlfredSession.Session != ref.SessionID {
			return
		}
		valid = true
		if s.AlfredRequests == nil {
			s.AlfredRequests = make(map[string]alfredPrivateRoute)
		}
		if saved, exists := s.AlfredRequests[id]; exists {
			valid = saved.alfredSession == *s.AlfredSession && saved.MessageID == target.messageID
			return
		}
		s.AlfredRequests[id] = alfredPrivateRoute{alfredSession: *s.AlfredSession, MessageID: target.messageID, At: target.at.UnixMilli()}
	})
	if !valid {
		return errHubUnknown
	}
	return err
}

func (b *Bridge) restoreAlfredRequest(id string) (miniRemoteRequest, bool) {
	state := b.Store.Get()
	saved, ok := state.AlfredRequests[id]
	if !ok || saved.Session == "" {
		return miniRemoteRequest{}, false
	}
	token, chat := b.Host.Bot()
	target := PrivateTarget{token: token, chat: chat, messageID: saved.MessageID, at: time.UnixMilli(saved.At), alfredPrivate: true}
	ref := Ref{Machine: saved.Machine, SessionID: saved.Session, SessionTitle: "Alfred", Kind: miniPromptKind}
	if saved.Owner != miniCacheOwner(token, chat, state.PairedAt) || !alfredPrivateRouteCurrent(state, ref, target) {
		return miniRemoteRequest{}, false
	}
	return miniRemoteRequest{machine: saved.Machine, ref: ref, target: target}, true
}

func (b *Bridge) alfredPrivateTargetCurrent(pending miniRemoteRequest) bool {
	return b.historyOnly() && b.Host.ChatOn() && b.sameMiniPair(pending.target) &&
		alfredPrivateRouteCurrent(b.Store.Get(), pending.ref, pending.target)
}

func alfredPrivateRouteCurrent(state State, ref Ref, target PrivateTarget) bool {
	owner := miniCacheOwner(target.token, target.chat, state.PairedAt)
	link := state.AlfredSession
	return owner != "" && target.chat == state.ChatID && target.at.UnixMilli() >= state.PairedAt &&
		link != nil && link.Owner == owner && link.Machine == ref.Machine
}

// privateAlfredSession also recognizes earlier sessions in the current
// pairing so a rotation cannot expose their private history to a forum.
func (s State) privateAlfredSession(owner, session string) bool {
	if owner == "" || session == "" {
		return false
	}
	if link := s.AlfredSession; link != nil && link.Owner == owner && link.Session == session {
		return true
	}
	for _, route := range s.AlfredRequests {
		if route.Owner == owner && route.Session == session {
			return true
		}
	}
	return false
}

// AlfredFinalPrefix separates durable private finals from expiring alerts.
const AlfredFinalPrefix = "final-alfred-"

// AlfredAcceptancePrefix sorts first replies ahead of simultaneous finals.
const AlfredAcceptancePrefix = "accept-alfred-"

// AlfredPromptDigest is the normalized text actually typed for a request.
func AlfredPromptDigest(text string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join(strings.Fields(text), " "))))
}

// PendingAlfredTurns lists the open requests for the current holder only.
func (b *Bridge) PendingAlfredTurns() []AlfredTurn {
	return b.alfredTurns("", 0)
}

// AlfredBoundaryTurns includes a closed request only for its own boundary.
func (b *Bridge) AlfredBoundaryTurns(session string, boundary int64) []AlfredTurn {
	return b.alfredTurns(session, boundary)
}

func (b *Bridge) alfredTurns(session string, boundary int64) []AlfredTurn {
	token, chat := b.Host.Bot()
	if token != "" || chat != "" || b.Via == nil || !b.Host.ChatOn() {
		return nil
	}
	holder := b.Via()
	if holder == "" {
		return nil
	}
	s := b.Store
	s.mu.Lock()
	defer s.mu.Unlock()
	var work []AlfredTurn
	for key, saved := range s.st.AlfredTurns {
		if saved.Session == "" {
			saved.Session = key // Earlier state keyed a started turn by session.
		}
		if !saved.HandoverPending && (session == "" || saved.Session == session) && (!saved.Closed || boundary != 0 && saved.Boundary == boundary) &&
			saved.Holder == holder && saved.Request != "" {
			work = append(work, saved)
		}
	}
	return work
}

// RecoverAlfredResult finds the route for this exact user event.
func (b *Bridge) RecoverAlfredResult(id string, prompt int64) *PrivateTarget {
	if prompt > 0 {
		for _, saved := range b.PendingAlfredTurns() {
			if saved.HandoverID == 0 && saved.Session == id && saved.Prompt == prompt {
				return &PrivateTarget{holder: saved.Holder, request: saved.Request, at: time.UnixMilli(saved.Started), alfredPrivate: true}
			}
		}
	}
	return nil
}

func alfredHandoverRequest(id int64) string { return "assignment-" + strconv.FormatInt(id, 10) }

// TrackAlfredHandover records only an exact Telegram-origin turn. The
// receiver is still untouched until the normal approval code delivers it.
func (b *Bridge) TrackAlfredHandover(id int64, source, receiver string, prompt int64, now time.Time) error {
	if prompt <= 0 {
		return nil
	}
	for _, work := range b.PendingAlfredTurns() {
		if work.Session != source || work.Prompt != prompt || work.HandoverID != 0 || !work.FollowHandover {
			continue
		}
		request := alfredHandoverRequest(id)
		return b.Store.updateAlfredTurn(request, func(saved *AlfredTurn) {
			if saved.Request == "" {
				*saved = AlfredTurn{Holder: work.Holder, Request: request, Session: receiver,
					Requested: now.UnixMilli(), Durable: true, HandoverID: id, HandoverPending: true, ParentRequest: work.Request}
			}
		})
	}
	return nil
}

// BeginAlfredHandover joins an already approved assignment to the original
// private chat. A replaced holder cannot receive a previous pairing's data.
func (b *Bridge) BeginAlfredHandover(id int64, receiver string, now time.Time) (string, error) {
	token, chat := b.Host.Bot()
	request := alfredHandoverRequest(id)
	var tracked string
	err := b.Store.updateAlfredTurn(request, func(saved *AlfredTurn) {
		if saved.HandoverID == id && saved.HandoverPending && saved.Session == receiver &&
			b.miniTargetCurrent(&PrivateTarget{holder: saved.Holder}, token, chat) {
			saved.HandoverPending, saved.Requested = false, now.UnixMilli()
			tracked = request
		}
	})
	if err != nil {
		return "", err
	}
	return tracked, nil
}

func (b *Bridge) RecordAlfredHandover(request string, queued int64, accepted bool) error {
	return b.Store.updateAlfredTurn(request, func(saved *AlfredTurn) {
		if saved.Request != "" && saved.HandoverID != 0 && !saved.Closed {
			saved.Accepted, saved.Queued = accepted, queued
			if !accepted && saved.Typed == 0 && saved.Prompt == 0 {
				*saved = AlfredTurn{}
			}
		}
	})
}

func (b *Bridge) rememberAlfredTurn(id string, turn *miniTurn) error {
	if !turn.target.alfredPrivate || turn.target.holder == "" {
		return nil
	}
	return b.Store.updateAlfredTurn(turn.request, func(saved *AlfredTurn) {
		if saved.Request == "" {
			*saved = AlfredTurn{Holder: turn.target.holder, Request: turn.request, Session: id, Requested: turn.target.at.UnixMilli(), Durable: true}
		}
	})
}

// BeginAlfredDispatch records an ambiguous handoff before its first terminal
// write. Requests without a private Alfred receipt use the existing path.
func (b *Bridge) BeginAlfredDispatch(id, request string, queueID int64) (bool, error) {
	var private bool
	var refused error
	err := b.Store.updateAlfredTurn(request, func(saved *AlfredTurn) {
		if saved.Request == "" {
			return
		}
		if saved.Session != id {
			refused = ErrAlfredSessionReplaced
			return
		}
		if saved.Closed || saved.Prompt != 0 || saved.Typed != 0 || saved.Entered ||
			saved.Dispatching && (queueID == 0 || saved.DispatchQueueID != queueID) {
			refused = errors.New("the Alfred request's terminal handoff has already started")
			return
		}
		// The queue holds its session lock and has this exact waiting row.
		// Its removal always precedes the first terminal write.
		saved.Dispatching, saved.DispatchQueueID = true, queueID
		private = true
	})
	if refused != nil {
		return false, refused
	}
	return private, err
}

// AbortAlfredDispatch rolls back the reservation when a waiting row could not
// be removed and Caprock has made no terminal writes.
func (b *Bridge) AbortAlfredDispatch(id, request string) error {
	return b.Store.updateAlfredTurn(request, func(saved *AlfredTurn) {
		if saved.Session == id && saved.Prompt == 0 && saved.Typed == 0 && !saved.Closed {
			saved.Dispatching, saved.DispatchQueueID = false, 0
		}
	})
}

// RecordAlfredTyping records proof of the terminal handoff before Enter can
// produce a prompt. A queued task has no typing proof until it leaves the queue.
func (b *Bridge) RecordAlfredTyping(id, request, text string, at time.Time) error {
	return b.Store.updateAlfredTurn(request, func(saved *AlfredTurn) {
		if saved.Session == id && saved.Typed == 0 && !saved.Closed {
			saved.Typed, saved.Digest = at.UnixMilli(), AlfredPromptDigest(text)
		}
	})
}

// RecordAlfredEnter confirms that the terminal accepted Enter. Pasting alone
// is not acceptance, even though its marker can still identify a later prompt.
func (b *Bridge) RecordAlfredEnter(id, request string) error {
	return b.Store.updateAlfredTurn(request, func(saved *AlfredTurn) {
		if saved.Session == id && saved.Typed > 0 && !saved.Closed {
			saved.Entered = true
		}
	})
}

func (b *Bridge) observeAlfredTurn(id, request string, prompt int64, at time.Time, token, chat string) {
	if token != "" || chat != "" {
		return
	}
	if _, err := b.BindAlfredPrompt(id, request, prompt, at); err != nil {
		b.Log.Warn("telegram: could not save the Alfred reply prompt", "err", err)
	}
}

// BindAlfredPrompt saves the original prompt once, whether the live event or
// reconciliation saw it first. A different prompt cannot take over a request.
func (b *Bridge) BindAlfredPrompt(id, request string, prompt int64, at time.Time) (bool, error) {
	if prompt <= 0 {
		return false, nil
	}
	token, chat := b.Host.Bot()
	var bound bool
	err := b.Store.updateAlfredTurn(request, func(saved *AlfredTurn) {
		if saved.Session != id || saved.Closed || at.UnixMilli() < saved.Requested || saved.Holder == "" ||
			!b.miniTargetCurrent(&PrivateTarget{holder: saved.Holder}, token, chat) {
			return
		}
		if saved.Prompt == 0 {
			saved.Prompt, saved.Started = prompt, at.UnixMilli()
		}
		bound = saved.Prompt == prompt
	})
	return bound, err
}

// AlfredSession reports whether this computer has served Alfred in a session.
func (b *Bridge) AlfredSession(session string) bool {
	return b.hasAlfredSession(session, false)
}

// ReconcilesAlfredReplies also wakes the waiter for an active approved
// assignment. Its receiver retains its own session access and reply routes.
func (b *Bridge) ReconcilesAlfredReplies(session string) bool {
	return b.hasAlfredSession(session, true)
}

func (b *Bridge) hasAlfredSession(session string, includeHandover bool) bool {
	s := b.Store
	s.mu.Lock()
	defer s.mu.Unlock()
	for key, saved := range s.st.AlfredTurns {
		if saved.HandoverID != 0 && (!includeHandover || saved.Closed || saved.HandoverPending) {
			continue
		}
		if saved.Session == session || saved.Session == "" && key == session {
			return true
		}
	}
	return false
}

// AlfredDeliveryCutover records when reconciliation first saw a legacy
// route. A previously completed answer may already be on the owner's phone
// even if its old receipt aged out of the bounded reference list.
func (b *Bridge) AlfredDeliveryCutover(work AlfredTurn, now int64) (int64, error) {
	key := b.alfredTurnKey(work)
	var cutover int64
	err := b.Store.updateAlfredTurn(key, func(saved *AlfredTurn) {
		if saved.Request != work.Request || saved.Holder != work.Holder || saved.Durable {
			return
		}
		if saved.Cutover == 0 {
			saved.Cutover = now
		}
		cutover = saved.Cutover
	})
	return cutover, err
}

func (b *Bridge) alfredTurnKey(work AlfredTurn) string {
	s := b.Store
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, exists := s.st.AlfredTurns[work.Request]; exists {
		return work.Request
	}
	return work.Session // Compatibility with started routes keyed by session.
}

// CloseAlfredTurn commits the reconciliation decision before the relay can
// send its queued parts. It also clears the transient question destination.
func (b *Bridge) CloseAlfredTurn(work AlfredTurn, boundary int64, interrupted bool) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := b.Store.updateAlfredTurn(b.alfredTurnKey(work), func(saved *AlfredTurn) {
		if saved.Request == work.Request && saved.Holder == work.Holder {
			saved.Closed, saved.Accepted, saved.Digest, saved.Boundary = true, true, "", boundary
			saved.Interrupted = interrupted
			if saved.Session == "" {
				saved.Session = work.Session
			}
		}
	}); err != nil {
		return err
	}
	for i, turn := range b.miniTurns[work.Session] {
		if turn != nil && turn.request == work.Request {
			b.miniTurns[work.Session][i] = nil
		}
	}
	return nil
}

// RecordAlfredStartQueued saves that the reconciler published the recorded
// prompt's start notice. The relay uses the same ID as the live notice.
func (b *Bridge) RecordAlfredStartQueued(work AlfredTurn, prompt int64) error {
	return b.Store.updateAlfredTurn(work.Request, func(saved *AlfredTurn) {
		if saved.Request == work.Request && saved.Holder == work.Holder && saved.Session == work.Session &&
			saved.Prompt == prompt && saved.Durable && !saved.Closed {
			saved.StartQueued = true
		}
	})
}

func (b *Bridge) RecordAlfredFirstReplyQueued(work AlfredTurn, prompt int64) error {
	return b.Store.updateAlfredTurn(work.Request, func(saved *AlfredTurn) {
		if saved.Holder == work.Holder && saved.Session == work.Session && saved.Prompt == prompt && saved.FirstReply && !saved.Closed {
			saved.FirstReplyQueued = true
		}
	})
}

// ClosedAlfredPrompts returns route decisions that may have treated a
// legacy Codex steering prompt as the end of the request.
func (b *Bridge) ClosedAlfredPrompts() []AlfredTurn {
	s := b.Store
	s.mu.Lock()
	defer s.mu.Unlock()
	var work []AlfredTurn
	for _, turn := range s.st.AlfredTurns {
		if turn.HandoverID == 0 && turn.Closed && turn.Prompt > 0 && turn.Boundary != 0 && turn.Boundary != turn.Prompt && !turn.Rechecked {
			work = append(work, turn)
		}
	}
	return work
}

// RecheckAlfredClosure saves the result of an exact rollout check.
func (b *Bridge) RecheckAlfredClosure(work AlfredTurn, reopen bool) error {
	return b.Store.updateAlfredTurn(b.alfredTurnKey(work), func(saved *AlfredTurn) {
		if *saved == work {
			saved.Rechecked = true
			if reopen {
				saved.Closed, saved.Interrupted, saved.Boundary = false, false, 0
			}
		}
	})
}

// AlfredRelayReady reports whether the reconciliation decision was saved.
func (b *Bridge) AlfredRelayReady(request string) bool {
	s := b.Store
	s.mu.Lock()
	defer s.mu.Unlock()
	if work, exists := s.st.AlfredTurns[request]; exists {
		return work.Closed
	}
	for _, work := range s.st.AlfredTurns {
		if work.Request == request {
			return work.Closed
		}
	}
	return false
}

func (s *Store) updateAlfredTurn(request string, update func(*AlfredTurn)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	old, existed := s.st.AlfredTurns[request]
	saved := old
	update(&saved)
	if saved == old {
		return nil
	}
	if s.st.AlfredTurns == nil {
		s.st.AlfredTurns = make(map[string]AlfredTurn)
	}
	if saved.Request == "" {
		delete(s.st.AlfredTurns, request)
	} else {
		s.st.AlfredTurns[request] = saved
	}
	if err := s.writeLocked(); err != nil {
		if existed {
			s.st.AlfredTurns[request] = old
		} else {
			delete(s.st.AlfredTurns, request)
		}
		return err
	}
	return nil
}

func (b *Bridge) forgetAlfredTurn(id string, target *PrivateTarget) {
	if !target.alfredPrivate || target.holder == "" {
		return
	}
	if err := b.Store.updateAlfredTurn(target.request, func(saved *AlfredTurn) {
		if saved.Session == id && saved.Holder == target.holder && saved.Prompt == 0 && saved.Typed == 0 && !saved.Dispatching && !saved.Accepted {
			*saved = AlfredTurn{}
		}
	}); err != nil {
		b.Log.Warn("telegram: could not clear the Alfred reply route", "err", err)
	}
}

// Keep private receipts with their route. The bounded reply-reference list can
// age out while the sender is still offline after losing a POST response.
func (b *Bridge) rememberAlfredReceipt(request string, ref Ref) error {
	s := b.Store
	s.mu.Lock()
	defer s.mu.Unlock()
	old, exists := s.st.AlfredRequests[request]
	if !exists || old.Machine != ref.Machine {
		return errHubUnknown
	}
	saved := old
	saved.Receipts = maps.Clone(old.Receipts)
	if saved.Receipts == nil {
		saved.Receipts = make(map[string]int64)
	}
	saved.Receipts[ref.Remote] = ref.MessageID
	s.st.AlfredRequests[request] = saved
	if err := s.writeLocked(); err != nil {
		// Telegram already accepted this part. Keep the receipt in memory so
		// a retry can persist it without making a second Telegram call.
		return err
	}
	return nil
}

const alfredThinkingEvent = "alfred.thinking"

func (b *Bridge) alfredThinkingLine(ctx context.Context) string {
	return b.alfredCopyLine(ctx, alfredThinkingEvent, b.tr("One moment, sir."))
}

func (b *Bridge) alfredOffline(ctx context.Context) string {
	return b.alfredCopyLine(ctx, "alfred.computer_offline", b.tr("Sir, the main computer is off or unavailable."))
}

func (b *Bridge) alfredCopyLine(ctx context.Context, event, fallback string) string {
	if b.alfredDB == nil {
		return fallback
	}
	lang := "en"
	if b.Language == "ru" {
		lang = "ru"
	}
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	var line string
	if b.alfredDB.QueryRowContext(ctx, `SELECT body FROM telegram_alfred_copy WHERE event = ? AND language = ? ORDER BY RANDOM() LIMIT 1`, event, lang).Scan(&line) == nil {
		if line = strings.Join(strings.Fields(line), " "); line != "" {
			return line
		}
	}
	return fallback
}
