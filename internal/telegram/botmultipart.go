package telegram

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"mime/multipart"
	"strings"
)

// Upload is a multipart part. A method can refer to it in a nested JSON
// parameter with attach:// followed by Field. The client never opens a path.
type Upload struct {
	Field, Name string
	Data        io.Reader
}

// CallMultipart sends the JSON fields as form values plus one or more files.
// The combined file limit is chosen by the caller for its operation. The
// bounded body is reusable after a Telegram rate limit response.
func (c *Client) CallMultipart(ctx context.Context, method string, params any, files []Upload, limit int64, out any) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if strings.TrimSpace(c.Token) == "" {
		return ErrNoToken
	}
	if err := checkMethod(method, true); err != nil {
		return err
	}
	if len(files) == 0 || limit <= 0 || limit == math.MaxInt64 {
		return errors.New("telegram: a multipart upload requires files and a positive size limit")
	}
	var fields map[string]json.RawMessage
	if params != nil {
		raw, err := json.Marshal(params)
		if err != nil {
			return err
		}
		if err := json.Unmarshal(raw, &fields); err != nil {
			return err
		}
	}
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	for name, raw := range fields {
		if name == "" || strings.ContainsAny(name, "\r\n\x00") {
			return errors.New("telegram: invalid multipart field")
		}
		value := string(raw)
		if raw[0] == '"' {
			if err := json.Unmarshal(raw, &value); err != nil {
				return err
			}
		}
		if err := w.WriteField(name, value); err != nil {
			return err
		}
	}
	seen := make(map[string]bool, len(files))
	for _, file := range files {
		if file.Field == "" || file.Name == "" || file.Data == nil ||
			strings.ContainsAny(file.Field+file.Name, "\r\n\x00") || seen[file.Field] || fields[file.Field] != nil {
			return errors.New("telegram: invalid or duplicate multipart file field")
		}
		seen[file.Field] = true
		part, err := w.CreateFormFile(file.Field, file.Name)
		if err != nil {
			return err
		}
		n, err := io.Copy(part, io.LimitReader(file.Data, limit+1))
		if err != nil {
			return err
		}
		if n > limit {
			return errMultipartTooLarge
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		limit -= n
	}
	if err := w.Close(); err != nil {
		return err
	}
	return c.retrying(ctx, func() error {
		return c.post(ctx, method, w.FormDataContentType(), body.Bytes(), out, photoTimeout)
	})
}

var errMultipartTooLarge = errors.New("telegram: multipart files exceed the upload limit")

// SetChatPhoto uploads a group photo. Applications should authorize the
// owner and target before using this low-level client operation.
func (c *Client) SetChatPhoto(ctx context.Context, chatID int64, name string, photo []byte) error {
	var ok bool
	err := c.CallMultipart(ctx, "setChatPhoto", struct {
		ChatID int64 `json:"chat_id"`
	}{chatID}, []Upload{{Field: "photo", Name: name, Data: bytes.NewReader(photo)}}, MaxChatPhotoBytes, &ok)
	if err == nil && !ok {
		return errors.New("telegram: setChatPhoto: expected success")
	}
	return err
}
