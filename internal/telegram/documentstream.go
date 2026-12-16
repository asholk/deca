package telegram

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// MaxLocalDocumentBytes is Telegram's local Bot API upload limit.
const MaxLocalDocumentBytes = 2_000_000_000
const DocumentUploadTimeout = 30 * time.Minute

var ErrLocalDocumentTooLarge = errors.New("telegram: the file is larger than 2000 MB")

func (c *Client) localDocumentUploads() bool {
	base, err := url.Parse(c.base())
	if err != nil || base.User != nil || (base.Scheme != "http" && base.Scheme != "https") {
		return false
	}
	ip, err := netip.ParseAddr(base.Hostname())
	return err == nil && ip.IsLoopback() && filepath.IsAbs(c.LocalFilesRoot)
}

func documentSize(file io.Reader) (int64, bool) {
	switch value := file.(type) {
	case *os.File:
		info, err := value.Stat()
		if err == nil && info.Mode().IsRegular() {
			return info.Size(), true
		}
	case *remoteDocumentStream:
		return value.size, true
	}
	return 0, false
}

// Only the form headers live in memory. A fixed Content-Length ensures the
// upload fails if the source cannot supply the entire declared document.
func (c *Client) sendLargeDocument(ctx context.Context, params map[string]any, name string, file io.Reader, size int64) (Message, error) {
	var header bytes.Buffer
	writer := multipart.NewWriter(&header)
	for key, value := range params {
		field, ok := value.(string)
		if !ok {
			raw, err := json.Marshal(value)
			if err != nil {
				return Message{}, err
			}
			field = string(raw)
		}
		if err := writer.WriteField(key, field); err != nil {
			return Message{}, err
		}
	}
	if _, err := writer.CreateFormFile("document", name); err != nil {
		return Message{}, err
	}
	prefix := bytes.Clone(header.Bytes())
	header.Reset()
	if err := writer.Close(); err != nil {
		return Message{}, err
	}
	length := int64(len(prefix)+header.Len()) + size
	body := io.MultiReader(bytes.NewReader(prefix), io.LimitReader(file, size), &header)
	var result Message
	err := c.postBody(ctx, "sendDocument", writer.FormDataContentType(), body, length, &result, DocumentUploadTimeout)
	return result, err
}

type documentStream struct {
	holder string
	file   *os.File
	size   int64
}

func (b *Bridge) relayDocument(ctx context.Context, hub HubClient, holder, route string, query url.Values, file io.Reader) (int64, error) {
	var result struct {
		MessageID int64 `json:"message_id"`
	}
	size, known := documentSize(file)
	if !known || size <= MaxHubDocumentBytes {
		err := hub.callBody(ctx, http.MethodPost, route+"?"+query.Encode(), file, "application/octet-stream", &result)
		return result.MessageID, err
	}
	if size > MaxLocalDocumentBytes {
		return 0, ErrLocalDocumentTooLarge
	}
	source, ok := file.(*os.File)
	if !ok || holder == "" || b.Via == nil || b.Via() != holder {
		return 0, ErrDocumentRoute
	}
	transfer := rand.Text()
	b.documentStreams.Store(transfer, documentStream{holder: holder, file: source, size: size})
	defer b.documentStreams.Delete(transfer)
	query.Set("transfer", transfer)
	query.Set("size", strconv.FormatInt(size, 10))
	ctx, cancel := context.WithTimeout(ctx, DocumentUploadTimeout)
	defer cancel()
	err := hub.call(ctx, http.MethodPost, route+"?"+query.Encode(), map[string]string{}, &result)
	return result.MessageID, err
}

func (b *Bridge) RelayDocument(ctx context.Context, hub HubClient, holder, name string, file io.Reader) (int64, error) {
	return b.relayDocument(ctx, hub, holder, HubDocumentPath, url.Values{"name": {name}}, file)
}

func (b *Bridge) RelayReplyDocument(ctx context.Context, hub HubClient, holder, session, request, name string, file io.Reader) (int64, error) {
	return b.relayDocument(ctx, hub, holder, HubReplyDocumentPath, url.Values{"session": {session}, "request": {request}, "name": {name}}, file)
}

func (b *Bridge) RelayFinalDocument(ctx context.Context, hub HubClient, holder, session, final, key, name string, file io.Reader) (int64, error) {
	return b.relayDocument(ctx, hub, holder, HubReplyDocumentPath, url.Values{"session": {session}, "final": {final}, "file_key": {key}, "name": {name}}, file)
}

func (c HubClient) OpenDocumentStream(ctx context.Context, transfer string) (io.ReadCloser, error) {
	return c.readMini(ctx, HubNexusMaterialsPath, url.Values{"document_transfer": {transfer}})
}

func (b *Bridge) serveDocumentStream(sender Sender, w http.ResponseWriter, r *http.Request, transfer string) {
	value, ok := b.documentStreams.Load(transfer)
	if !ok {
		hubFail(w, ErrDocumentRoute)
		return
	}
	stream := value.(documentStream)
	if b.Via == nil || b.Via() != stream.holder || sender.Key != stream.holder {
		hubFail(w, ErrDocumentRoute)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(stream.size, 10))
	_, _ = io.Copy(w, io.NewSectionReader(stream.file, 0, stream.size))
}

// Open the stream only once, when the holder has checked the original
// Telegram request or final-message receipt and starts reading the document.
type remoteDocumentStream struct {
	open func() (io.ReadCloser, error)
	body io.ReadCloser
	size int64
}

func (s *remoteDocumentStream) Read(p []byte) (int, error) {
	if s.body == nil {
		body, err := s.open()
		if err != nil {
			return 0, err
		}
		s.body = body
	}
	return s.body.Read(p)
}

func (s *remoteDocumentStream) Close() error {
	if s.body != nil {
		return s.body.Close()
	}
	return nil
}

func (b *Bridge) remoteDocument(ctx context.Context, sender Sender, transfer, length string) (*remoteDocumentStream, error) {
	size, err := strconv.ParseInt(length, 10, 64)
	if err != nil || size <= MaxHubDocumentBytes || len(transfer) != 26 || strings.Trim(transfer, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") != "" || b.DocumentOpen == nil {
		return nil, ErrDocumentRoute
	}
	if size > MaxLocalDocumentBytes {
		return nil, ErrLocalDocumentTooLarge
	}
	if !b.client("").localDocumentUploads() {
		return nil, ErrDocumentTooLarge
	}
	return &remoteDocumentStream{size: size, open: func() (io.ReadCloser, error) {
		return b.DocumentOpen(ctx, sender.Key, transfer)
	}}, nil
}
