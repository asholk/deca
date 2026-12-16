package telegram

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
)

// FinalFileBatch is local outbox data; paths never leave the sending machine.
type FinalFileBatch struct {
	Session string   `json:"session"`
	Paths   []string `json:"paths"`
}

func (b *Bridge) SendFinalDocument(ctx context.Context, target PrivateTarget, final int64, name string, file io.Reader) (int64, error) {
	target.messageID = final
	return b.sendDocumentToRequest(ctx, target, name, file)
}

func (b *Bridge) sendRemoteFinalDocument(ctx context.Context, sender Sender, session, final, key, name string, file io.Reader) (int64, error) {
	if sender.ID == "" || !strings.HasPrefix(final, "final-") || len(final) > 64 || len(key) != 24 || strings.Trim(key, "0123456789abcdef") != "" {
		return 0, ErrDocumentRoute
	}
	b.finalFileMu.Lock()
	defer b.finalFileMu.Unlock()
	token, owner, state, err := b.nexusOwner()
	if err != nil {
		return 0, err
	}
	ref, ok := b.Store.LookupRemote(sender.ID, final)
	if !ok || ref.Machine != sender.Key || ref.SessionID != session || ref.MessageID <= 0 || ref.Kind != miniPromptKind {
		return 0, ErrDocumentRoute
	}
	target := &PrivateTarget{token: token, chat: state.ChatID, at: b.now()}
	if ref.GroupChat != 0 {
		topic := state.Projects[topicKey(ref.GroupChat, ref.ThreadID)]
		if topic.Owner != owner || topic.Binding == "" || topic.Binding != ref.ProjectBinding || !topic.contains(session) {
			return 0, ErrDocumentRoute
		}
		target = topic.target(token, state.ChatID, session, ref.MessageID, b.now())
	}
	receipt := "final-file-" + key
	if already, ok := b.Store.LookupRemote(sender.ID, receipt); ok && already.MessageID > 0 {
		return already.MessageID, nil
	}
	id, err := b.SendFinalDocument(ctx, *target, ref.MessageID, name, file)
	if err == nil {
		b.Store.Remember(Ref{MessageID: id, Remote: receipt, HubDevice: sender.ID, Machine: sender.Key,
			SessionID: session, GroupChat: ref.GroupChat, ThreadID: ref.ThreadID, ProjectBinding: ref.ProjectBinding, At: b.now().UnixMilli()})
	}
	return id, err
}

func (c HubClient) FinalDocument(ctx context.Context, session, final, key, name string, file io.Reader) (int64, error) {
	var out struct {
		MessageID int64 `json:"message_id"`
	}
	query := url.Values{"session": {session}, "final": {final}, "file_key": {key}, "name": {name}}
	err := c.callBody(ctx, http.MethodPost, HubReplyDocumentPath+"?"+query.Encode(), file, "application/octet-stream", &out)
	return out.MessageID, err
}
