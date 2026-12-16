package telegram

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"strconv"
)

var ErrDocumentRoute = errors.New("could not verify the originating Telegram chat for this request; ask for the file again in that chat")

func (b *Bridge) rememberDocumentRoute(ctx context.Context, project projectTopic, message int64, request string) error {
	db := b.Store.nexusDB()
	if db == nil || !b.LiveMini {
		return nil
	}
	_, err := db.ExecContext(ctx, `INSERT INTO telegram_nexus_requests (request, owner, chat_id, thread_id, message_id, binding)
  VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
		request, project.Owner, project.Chat, project.Thread, message, project.Binding)
	return err
}

// SendSessionDocument uses the current recorded user turn. A missing or stale
// route must never fall back to the paired owner's chat.
func (b *Bridge) SendSessionDocument(ctx context.Context, session string, prompt int64, request, name string, file io.Reader) (int64, error) {
	if prompt <= 0 {
		return 0, ErrDocumentRoute
	}
	token, chat := b.Host.Bot()
	b.mu.Lock()
	var target *PrivateTarget
	for _, turn := range b.pendingMiniTurns(session, token, chat) {
		if turn.prompt == prompt || request != "" && turn.request == request {
			copy := *turn.target
			target = &copy
			break
		}
	}
	b.mu.Unlock()
	if !b.routing() {
		if target != nil {
			return b.sendDocumentToRequest(ctx, *target, name, file)
		}
		return b.sendRequestDocument(ctx, "", session, request, name, file)
	}
	if b.ReplyFileVia == nil {
		return 0, ErrDocumentRoute
	}
	if target == nil {
		target = b.RecoverAlfredResult(session, prompt)
	}
	if target != nil {
		request = target.request
	}
	if !validMiniRequestID(request) || target != nil && target.holder != b.Via() {
		return 0, ErrDocumentRoute
	}
	return b.ReplyFileVia(ctx, session, request, name, file)
}

func (b *Bridge) sendRequestDocument(ctx context.Context, machine, session, request, name string, file io.Reader) (int64, error) {
	if session == "" || len(session) > 160 || !validMiniRequestID(request) {
		return 0, ErrDocumentRoute
	}
	token, owner, state, err := b.nexusOwner()
	if err != nil {
		return 0, err
	}
	b.mu.Lock()
	pending, ok := b.miniRemote[request]
	b.mu.Unlock()
	if !ok {
		pending, ok = b.restoreAlfredRequest(request)
	}
	if ok {
		if pending.machine != machine || pending.ref.SessionID != session ||
			pending.target.alfredPrivate && !b.alfredPrivateTargetCurrent(pending) {
			return 0, ErrDocumentRoute
		}
		if pending.target.alfredPrivate || b.now().Sub(pending.target.at) < replyOnceFor {
			return b.sendDocumentToRequest(ctx, pending.target, name, file)
		}
	}
	// Nexus stores the exact message and binding even across a holder restart.
	db := b.Store.nexusDB()
	if db == nil {
		return 0, ErrDocumentRoute
	}
	var group, thread, message int64
	var binding string
	err = db.QueryRowContext(ctx, `SELECT chat_id, thread_id, message_id, binding FROM telegram_nexus_requests
		WHERE request = ? AND owner = ?`, request, owner).Scan(&group, &thread, &message, &binding)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrDocumentRoute
	}
	if err != nil {
		return 0, err
	}
	topic := state.Projects[topicKey(group, thread)]
	if binding == "" || topic.Binding != binding || topic.Manager != session || topic.ManagerMachine != machine {
		return 0, ErrDocumentRoute
	}
	target := topic.target(token, state.ChatID, session, message, b.now())
	return b.sendDocumentToRequest(ctx, *target, name, file)
}

func (b *Bridge) sendDocumentToRequest(ctx context.Context, target PrivateTarget, name string, file io.Reader) (int64, error) {
	if target.holder != "" || target.messageID <= 0 || !b.sameMiniPair(target) || !b.Host.ChatOn() ||
		target.project != nil && !b.projectDestinationCurrent(&target) {
		return 0, ErrDocumentRoute
	}
	params := map[string]any{"chat_id": target.chat, "reply_parameters": ReplyParameters{MessageID: target.messageID}}
	if project := target.project; project != nil {
		params["chat_id"] = strconv.FormatInt(project.chat, 10)
		if thread := projectSendThread(project.thread); thread > 0 {
			params["message_thread_id"] = thread
		}
	}
	message, err := b.client(target.token).sendDocument(ctx, params, name, file)
	return message.MessageID, err
}
