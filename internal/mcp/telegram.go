package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strings"
)

func (t *tools) telegramFileTool() Tool {
	return Tool{
		Name:  "send_telegram_file",
		Title: "Reply with a file in Telegram",
		Description: "Send one file, with its original name and bytes, through the Caprock bot paired on this computer. " +
			"Call only when the user explicitly asks to send this file to Telegram. Use whoami for this session's ID. " +
			"The file must be inside the session's working folder. The file goes to the chat or topic that requested it. If the origin is unavailable or delivery is uncertain, report it before trying again.",
		Schema: obj(map[string]any{
			"session_id": str("This session's ID, from whoami."),
			"path":       str("A file inside this session's working folder, relative to it or absolute."),
		}, "session_id", "path"),
		OpenWorld: true,
		Writes:    true,
		Call:      t.sendTelegramFile,
	}
}

func (t *tools) sendTelegramFile(ctx context.Context, raw json.RawMessage) (any, error) {
	var args struct {
		SessionID string `json:"session_id"`
		Path      string `json:"path"`
	}
	if err := json.Unmarshal(raw, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.SessionID) == "" || strings.TrimSpace(args.Path) == "" {
		return nil, errors.New("give this session's ID and the path of the file to send")
	}
	var out struct {
		Sent      bool  `json:"sent"`
		MessageID int64 `json:"message_id"`
	}
	err := t.c.post(ctx, "/v1/sessions/"+url.PathEscape(args.SessionID)+"/artifact/telegram", map[string]string{"path": args.Path}, &out)
	if err != nil {
		return nil, err
	}
	return out, nil
}
