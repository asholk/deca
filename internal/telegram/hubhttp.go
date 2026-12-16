package telegram

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// The hub's wire: the holder's routes as another computer calls them over
// their link (ADR-067), served by ServeHub and called by HubClient. The
// routes are registered by the API, which decides who may call them (a
// computer the owner allowed, never a phone) and names the Sender from its
// own device record.
const (
	HubPath         = "/v1/telegram/hub"
	HubMessagesPath = "/v1/telegram/hub/messages"
	HubPressesPath  = "/v1/telegram/hub/presses"
	HubResultsPath  = "/v1/telegram/hub/results"
	HubHandoverPath = "/v1/telegram/hub/handover"
)

const (
	HubMiniPath          = "/v1/telegram/hub/mini"
	HubMiniBatchPath     = "/v1/telegram/hub/mini/batch"
	HubDocumentPath      = "/v1/telegram/hub/document"
	HubReplyDocumentPath = "/v1/telegram/hub/document/reply"
	HubNexusPath         = "/v1/telegram/hub/nexus"
	HubNexusUnlinkPath   = "/v1/telegram/hub/nexus/unlink"
	HubNexusAgentPath    = "/v1/telegram/hub/nexus/agent"
	HubNexusMessagePath  = "/v1/telegram/hub/nexus/message"
	HubNexusPhotoPath    = "/v1/telegram/hub/nexus/chat-photo"
	HubCapabilitiesPath  = "/v1/telegram/hub/bot-capabilities"
	HubAlfredPath        = "/v1/telegram/hub/alfred"
	// MaxHubDocumentBytes is the encrypted computer link's request limit.
	MaxHubDocumentBytes = 32 << 20
)

type miniHub interface {
	HubMiniSessions(context.Context, Sender) ([]MiniSession, error)
	HubMiniPrompt(context.Context, Sender, MiniRequest) (int64, error)
	SendDocument(context.Context, string, io.Reader) (int64, error)
}

// HubPressWait is the longest a presses request is held open.
const HubPressWait = 25 * time.Second

// Hub is the holder's half as the routes need it; *Bridge is one.
type Hub interface {
	HubInfo() HubInfo
	HubPost(ctx context.Context, s Sender, m HubMessage) (int64, error)
	HubPresses(ctx context.Context, s Sender, wait time.Duration) []HubPress
	HubResult(ctx context.Context, s Sender, r HubResult) error
	Handover(ctx context.Context, s Sender) (Handover, error)
}

// maxHubBody bounds a message or a result: Telegram's own limit is 4096
// characters, a few of them four bytes, plus the buttons.
const maxHubBody = 64 << 10

// ServeHub answers one hub request from computer s:
//
//	GET  /v1/telegram/hub           → HubInfo
//	POST /v1/telegram/hub/messages  HubMessage → {message_id}; 409 not a holder, 400 a message it will not post, 502 Telegram's words
//	GET  /v1/telegram/hub/presses?wait=<s> → {presses: [HubPress]} (held up to 25 s while none waits)
//	POST /v1/telegram/hub/results   HubResult → {ok}; 404 for a message it never posted
//	POST /v1/telegram/hub/handover  → Handover; 409 not a holder
func ServeHub(h Hub, s Sender, w http.ResponseWriter, r *http.Request) {
	switch r.Method + " " + r.URL.Path {
	case "GET " + HubCapabilitiesPath:
		bridge, ok := h.(*Bridge)
		if !ok || s.Key == "" {
			hubFail(w, errMiniPeer)
			return
		}
		result, err := bridge.BotCapabilities(r.Context())
		hubMiniAnswer(w, err, result)
	case "GET " + HubNexusPhotoPath, "POST " + HubNexusPhotoPath:
		serveHubNexusPhoto(h, s, w, r)
	case "GET " + HubNexusBacklogPath, "POST " + HubNexusBacklogPath:
		bridge, ok := h.(*Bridge)
		if !ok || s.Key == "" {
			hubFail(w, errMiniPeer)
			return
		}
		serveHubNexusBacklog(bridge, w, r)
	case "POST " + HubNexusMaterialsPath, "POST " + HubNexusMaterialSavePath:
		bridge, ok := h.(*Bridge)
		if !ok || s.Key == "" {
			hubFail(w, errMiniPeer)
			return
		}
		bridge.serveHubNexusMaterials(s, w, r)
	case "POST " + HubVPNKeyPath:
		serveHubVPNKey(h, s, w, r)
	case "POST " + HubAlfredPath:
		bridge, ok := h.(*Bridge)
		if !ok || !bridge.acceptsMini(s) || bridge.AlfredHome == nil {
			hubFail(w, errMiniPeer)
			return
		}
		var req AlfredRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 6*forwardTextMax+4096)).Decode(&req); err != nil {
			hubFail(w, errHubBad("invalid Alfred request"))
			return
		}
		result, err := bridge.hubAlfred(r.Context(), s, req)
		hubMiniAnswer(w, err, result)
	case "GET " + HubNexusPath, "POST " + HubNexusPath, "POST " + HubNexusAgentPath, "POST " + HubNexusMessagePath, "POST " + HubNexusUnlinkPath:
		bridge, ok := h.(*Bridge)
		if !ok || s.Key == "" {
			hubFail(w, errMiniPeer)
			return
		}
		if r.Method == http.MethodGet {
			list, err := bridge.DesktopTopics(r.Context(), s.Key)
			hubMiniAnswer(w, err, list)
		} else if r.URL.Path == HubNexusUnlinkPath {
			var req NexusUnlink
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
				hubFail(w, errHubBad("invalid unlink request"))
				return
			}
			err := bridge.UnlinkNexus(s.Key, req)
			hubMiniAnswer(w, err, map[string]bool{"unlinked": err == nil})
		} else if r.URL.Path == HubNexusMessagePath {
			var req NexusMessage
			if err := json.NewDecoder(io.LimitReader(r.Body, maxHubBody)).Decode(&req); err != nil {
				hubFail(w, errHubBad("invalid topic message"))
				return
			}
			id, err := bridge.PostNexus(r.Context(), s.Key, req)
			hubMiniAnswer(w, err, map[string]int64{"message_id": id})
		} else if r.URL.Path == HubNexusAgentPath {
			var req NexusAgentRequest
			if !bridge.acceptsMini(s) || bridge.NexusAgent == nil {
				hubFail(w, errMiniPeer)
				return
			}
			if err := json.NewDecoder(io.LimitReader(r.Body, maxHubBody)).Decode(&req); err != nil {
				hubFail(w, errHubBad("invalid manager request"))
				return
			}
			id, err := bridge.NexusAgent(r.Context(), "", req)
			hubMiniAnswer(w, err, map[string]string{"session_id": id})
		} else {
			var req NexusBinding
			if err := json.NewDecoder(io.LimitReader(r.Body, maxHubBody)).Decode(&req); err != nil {
				hubFail(w, errHubBad("invalid topic binding"))
				return
			}
			topic, err := bridge.BindNexus(r.Context(), s.Key, req)
			hubMiniAnswer(w, err, topic)
		}
	case "POST " + HubSessionMenuPath:
		bridge, ok := h.(*Bridge)
		if !ok {
			hubFail(w, errMiniPeer)
			return
		}
		bridge.serveHubSessionMenu(s, w, r)
	case "POST " + HubTerminalPath:
		bridge, ok := h.(*Bridge)
		if !ok {
			hubFail(w, errMiniPeer)
			return
		}
		bridge.serveHubTerminal(s, w, r)
	case "GET " + HubNexusMaterialsPath:
		bridge, ok := h.(*Bridge)
		if !ok {
			hubFail(w, errMiniPeer)
			return
		}
		if stream := r.URL.Query().Get("document_transfer"); stream != "" {
			bridge.serveDocumentStream(s, w, r, stream)
			return
		}
		bridge.serveHubNexusMaterials(s, w, r)
	case "POST " + HubReplyDocumentPath:
		bridge, ok := h.(*Bridge)
		if !ok || s.Key == "" {
			hubFail(w, errMiniPeer)
			return
		}
		query := r.URL.Query()
		name := query.Get("name")
		if name == "" || len(name) > 255 {
			hubFail(w, errHubBad("invalid document name"))
			return
		}
		var file io.Reader = http.MaxBytesReader(w, r.Body, MaxHubDocumentBytes)
		if transfer := query.Get("transfer"); transfer != "" {
			stream, err := bridge.remoteDocument(r.Context(), s, transfer, query.Get("size"))
			if err != nil {
				hubFail(w, err)
				return
			}
			defer stream.Close()
			file = stream
		}
		var id int64
		var err error
		if final := query.Get("final"); final != "" {
			id, err = bridge.sendRemoteFinalDocument(r.Context(), s, query.Get("session"), final, query.Get("file_key"), name, file)
		} else {
			id, err = bridge.sendRequestDocument(r.Context(), s.Key, query.Get("session"), query.Get("request"), name, file)
		}
		hubMiniAnswer(w, err, map[string]int64{"message_id": id})
	case "GET " + HubMiniPath, "POST " + HubMiniPath, "POST " + HubMiniBatchPath, "POST " + HubDocumentPath:
		mh, ok := h.(miniHub)
		if !ok {
			hubJSON(w, http.StatusNotFound, map[string]string{"error": "Telegram session picker is unavailable"})
			return
		}
		serveMiniHub(h, mh, s, w, r)
	case "GET " + HubPath:
		hubJSON(w, http.StatusOK, h.HubInfo())
	case "POST " + HubMessagesPath:
		var m HubMessage
		if err := json.NewDecoder(io.LimitReader(r.Body, maxHubBody)).Decode(&m); err != nil {
			hubJSON(w, http.StatusBadRequest, map[string]string{"error": "body must be a message: {id, text, parse_mode?, buttons?, reply?, late_s?}"})
			return
		}
		id, err := h.HubPost(r.Context(), s, m)
		if err != nil {
			hubFail(w, err)
			return
		}
		hubJSON(w, http.StatusOK, map[string]int64{"message_id": id})
	case "GET " + HubPressesPath:
		wait := HubPressWait
		if v, err := strconv.Atoi(r.URL.Query().Get("wait")); err == nil && v >= 0 && time.Duration(v)*time.Second < wait {
			wait = time.Duration(v) * time.Second
		}
		ps := h.HubPresses(r.Context(), s, wait)
		if ps == nil {
			ps = []HubPress{}
		}
		hubJSON(w, http.StatusOK, map[string]any{"presses": ps})
	case "POST " + HubResultsPath:
		var res HubResult
		if err := json.NewDecoder(io.LimitReader(r.Body, maxHubBody)).Decode(&res); err != nil || res.ID == "" {
			hubJSON(w, http.StatusBadRequest, map[string]string{"error": "body must be a result: {id, label?, say?, react?, reply?}"})
			return
		}
		if err := h.HubResult(r.Context(), s, res); err != nil {
			hubFail(w, err)
			return
		}
		hubJSON(w, http.StatusOK, map[string]bool{"ok": true})
	case "POST " + HubHandoverPath:
		ho, err := h.Handover(r.Context(), s)
		if err != nil {
			hubFail(w, err)
			return
		}
		hubJSON(w, http.StatusOK, ho)
	default:
		hubJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	}
}

func serveHubNexusPhoto(h Hub, s Sender, w http.ResponseWriter, r *http.Request) {
	bridge, ok := h.(*Bridge)
	if !ok || s.Key == "" {
		hubFail(w, errMiniPeer)
		return
	}
	chatID, err := strconv.ParseInt(r.URL.Query().Get("chat_id"), 10, 64)
	if err != nil || chatID >= 0 {
		hubFail(w, errHubBad("choose a group by its negative numeric chat_id"))
		return
	}
	if r.Method == http.MethodGet {
		access, err := bridge.NexusChatPhotoAccess(r.Context(), s.Key, chatID)
		hubMiniAnswer(w, err, access)
		return
	}
	var body struct {
		Photo []byte `json:"photo"`
	}
	const maxPhotoJSON = 4*((MaxChatPhotoBytes+2)/3) + 128
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxPhotoJSON)).Decode(&body); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			hubJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": ErrInvalidChatPhoto.Error()})
		} else {
			hubFail(w, ErrInvalidChatPhoto)
		}
		return
	}
	err = bridge.SetNexusChatPhoto(r.Context(), s.Key, chatID, body.Photo)
	hubMiniAnswer(w, err, map[string]bool{"set": err == nil})
}

func hubFail(w http.ResponseWriter, err error) {
	var bad errHubBad
	switch {
	case errors.Is(err, errMiniPeer), errors.Is(err, ErrNexusChat), errors.Is(err, ErrChatPhotoDenied):
		hubJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
	case errors.Is(err, ErrDocumentRoute):
		hubJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
	case errors.Is(err, ErrNotHolder):
		hubJSON(w, http.StatusConflict, map[string]string{"error": err.Error(), "reason": "not_holder"})
	case errors.Is(err, errHubUnknown), errors.Is(err, ErrNexusMaterialUnknown):
		hubJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
	case errors.As(err, &bad), errors.Is(err, ErrInvalidChatPhoto), errors.Is(err, ErrNexusBacklogInput), errors.Is(err, ErrNexusMaterialInput):
		hubJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
	default:
		hubJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
	}
}

func serveMiniHub(h Hub, mh miniHub, s Sender, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	switch {
	case r.Method == http.MethodGet:
		list, err := mh.HubMiniSessions(ctx, s)
		hubMiniAnswer(w, err, list)
	case r.URL.Path == HubMiniPath || r.URL.Path == HubMiniBatchPath:
		var req MiniRequest
		var limit int64 = 15 << 20
		if r.URL.Path == HubMiniBatchPath {
			limit = 29 << 20
		}
		r.Body = http.MaxBytesReader(w, r.Body, limit)
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || (r.URL.Path == HubMiniPath && len(req.Files) > 0) {
			hubFail(w, errHubBad("invalid Telegram request"))
			return
		}
		queued, err := mh.HubMiniPrompt(ctx, s, req)
		hubMiniAnswer(w, err, map[string]int64{"queued": queued})
	default:
		if !h.HubInfo().Holder {
			hubFail(w, ErrNotHolder)
			return
		}
		name := r.URL.Query().Get("name")
		if name == "" || len(name) > 255 {
			hubFail(w, errHubBad("invalid document name"))
			return
		}
		var file io.Reader = http.MaxBytesReader(w, r.Body, MaxHubDocumentBytes)
		if transfer := r.URL.Query().Get("transfer"); transfer != "" {
			bridge, ok := h.(*Bridge)
			if !ok {
				hubFail(w, errMiniPeer)
				return
			}
			stream, err := bridge.remoteDocument(ctx, s, transfer, r.URL.Query().Get("size"))
			if err != nil {
				hubFail(w, err)
				return
			}
			defer stream.Close()
			file = stream
		}
		id, err := mh.SendDocument(ctx, name, file)
		hubMiniAnswer(w, err, map[string]int64{"message_id": id})
	}
}

func hubMiniAnswer(w http.ResponseWriter, err error, result any) {
	if err != nil {
		hubFail(w, err)
		return
	}
	hubJSON(w, http.StatusOK, result)
}
func hubJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// HubError is the holder refusing a request, in its words.
type HubError struct {
	Status int
	Msg    string
	Reason string
}

func (e *HubError) Error() string {
	if e.Msg != "" {
		return e.Msg
	}
	return fmt.Sprintf("the other computer answered %d", e.Status)
}

// NotHolder reports the holder saying it has no bot any more.
func NotHolder(err error) bool {
	var he *HubError
	return errors.As(err, &he) && he.Status == http.StatusConflict
}

// Refused reports an answer that will not change on a retry: the message
// itself was refused (400), or the route is not there (404, 403 — an older
// Caprock, or a computer not allowed to). A 502 (Telegram's) or a transport
// error is worth trying again.
func Refused(err error) bool {
	var he *HubError
	return errors.As(err, &he) && (he.Status == http.StatusBadRequest || he.Status == http.StatusNotFound || he.Status == http.StatusForbidden)
}

// MiniResultRejected reports that the holder no longer knows the private request.
func MiniResultRejected(err error) bool {
	var he *HubError
	return errors.As(err, &he) && he.Status == http.StatusNotFound
}

// HubClient calls a holder's hub routes; Do carries one request to it
// (peers.Manager.Do with the holder's id, in the daemon).
type HubClient struct {
	Do func(*http.Request) (*http.Response, error)
}

func (c HubClient) call(ctx context.Context, method, path string, body, out any) error {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	return c.callBody(ctx, method, path, rd, "application/json", out)
}

func (c HubClient) callBody(ctx context.Context, method, path string, body io.Reader, contentType string, out any) error {
	req, err := http.NewRequestWithContext(ctx, method, "http://caprock"+path, body)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := c.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode >= 300 {
		var e struct {
			Error  string `json:"error"`
			Reason string `json:"reason"`
		}
		_ = json.Unmarshal(raw, &e)
		return &HubError{Status: res.StatusCode, Msg: e.Error, Reason: e.Reason}
	}
	if out != nil {
		return json.Unmarshal(raw, out)
	}
	return nil
}

func (c HubClient) MiniSessions(ctx context.Context) ([]MiniSession, error) {
	var list []MiniSession
	err := c.call(ctx, http.MethodGet, HubMiniPath, nil, &list)
	return list, err
}

func (c HubClient) NexusChatPhotoAccess(ctx context.Context, chatID int64) (NexusPhotoAccess, error) {
	var access NexusPhotoAccess
	err := c.call(ctx, http.MethodGet, HubNexusPhotoPath+"?chat_id="+strconv.FormatInt(chatID, 10), nil, &access)
	return access, err
}

func (c HubClient) SetNexusChatPhoto(ctx context.Context, chatID int64, photo []byte) error {
	return c.call(ctx, http.MethodPost, HubNexusPhotoPath+"?chat_id="+strconv.FormatInt(chatID, 10), struct {
		Photo []byte `json:"photo"`
	}{photo}, nil)
}

func (c HubClient) BotCapabilities(ctx context.Context) (BotCapabilities, error) {
	var capabilities BotCapabilities
	err := c.call(ctx, http.MethodGet, HubCapabilitiesPath, nil, &capabilities)
	return capabilities, err
}

func (c HubClient) Alfred(ctx context.Context, req AlfredRequest) (AlfredHome, error) {
	var home AlfredHome
	err := c.call(ctx, http.MethodPost, HubAlfredPath, req, &home)
	return home, err
}

func (c HubClient) NexusTopics(ctx context.Context) ([]NexusTopic, error) {
	var topics []NexusTopic
	err := c.call(ctx, http.MethodGet, HubNexusPath, nil, &topics)
	return topics, err
}

func (c HubClient) UnlinkNexus(ctx context.Context, req NexusUnlink) error {
	var result struct {
		Unlinked bool `json:"unlinked"`
	}
	if err := c.call(ctx, http.MethodPost, HubNexusUnlinkPath, req, &result); err != nil {
		return err
	}
	if !result.Unlinked {
		return errHubBad("holder did not confirm unlinking")
	}
	return nil
}

func (c HubClient) BindNexus(ctx context.Context, req NexusBinding) (NexusTopic, error) {
	var topic NexusTopic
	err := c.call(ctx, http.MethodPost, HubNexusPath, req, &topic)
	return topic, err
}

func (c HubClient) StartNexus(ctx context.Context, req NexusAgentRequest) (string, error) {
	var result struct {
		ID string `json:"session_id"`
	}
	err := c.call(ctx, http.MethodPost, HubNexusAgentPath, req, &result)
	return result.ID, err
}

func (c HubClient) PostNexus(ctx context.Context, req NexusMessage) (int64, error) {
	var result struct {
		ID int64 `json:"message_id"`
	}
	err := c.call(ctx, http.MethodPost, HubNexusMessagePath, req, &result)
	return result.ID, err
}

func (c HubClient) MiniHistory(ctx context.Context, session string, before int64) (MiniHistoryPage, error) {
	page, err := c.readHistory(ctx, session, before)
	var remote *HubError
	if before == MiniFilesCursor && errors.As(err, &remote) && remote.Status == http.StatusBadRequest {
		return c.legacyMiniFiles(ctx, session)
	}
	return page, err
}

func (c HubClient) readHistory(ctx context.Context, session string, before int64) (MiniHistoryPage, error) {
	query := url.Values{"session": {session}, "before": {strconv.FormatInt(before, 10)}}
	body, err := c.readMini(ctx, HubHistoryPath, query)
	if err != nil {
		return MiniHistoryPage{}, err
	}
	defer body.Close()
	var page MiniHistoryPage
	err = json.NewDecoder(io.LimitReader(body, 4<<20)).Decode(&page)
	return page, err
}

// Older sources reject the catalog cursor but include media references in
// ordinary history. Keep recent previews working during a staged upgrade.
func (c HubClient) legacyMiniFiles(ctx context.Context, session string) (MiniHistoryPage, error) {
	const historyPages = 4
	result := MiniHistoryPage{LegacyFiles: true}
	seen := make(map[string]bool)
	var before int64
	for i := 0; i < historyPages; i++ {
		page, err := c.readHistory(ctx, session, before)
		if err != nil {
			if i == 0 {
				return result, err
			}
			break
		}
		if i == 0 {
			result.Ended, result.ClosedAt = page.Ended, page.ClosedAt
		}
		for j := len(page.Messages) - 1; j >= 0; j-- {
			for _, media := range page.Messages[j].Media {
				if media.Path != "" && !seen[media.Path] && (strings.HasPrefix(media.MIME, "image/") || strings.HasPrefix(media.MIME, "video/")) {
					seen[media.Path] = true
					result.Files = append(result.Files, media)
				}
			}
		}
		if page.Before <= 0 || page.Before == before {
			break
		}
		before = page.Before
	}
	return result, nil
}

func (c HubClient) MiniMedia(ctx context.Context, session, file string) (io.ReadCloser, error) {
	return c.readMini(ctx, HubMediaPath, url.Values{"session": {session}, "file": {file}})
}

func (c HubClient) readMini(ctx context.Context, path string, query url.Values) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://caprock"+path+"?"+query.Encode(), nil)
	if err != nil {
		return nil, err
	}
	res, err := c.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		_ = res.Body.Close()
		return nil, &HubError{Status: res.StatusCode, Msg: "the session's computer could not provide this history"}
	}
	return res.Body, nil
}

func (c HubClient) MiniPrompt(ctx context.Context, request MiniRequest) (int64, error) {
	var out struct {
		Queued int64 `json:"queued"`
	}
	path := HubMiniPath
	if len(request.Files) > 0 {
		path = HubMiniBatchPath
	}
	err := c.call(ctx, http.MethodPost, path, request, &out)
	return out.Queued, err
}

// EndSession uses the paired computer's owned-process signal route.
func (c HubClient) EndSession(ctx context.Context, id string) error {
	return c.call(ctx, http.MethodPost, "/v1/agents/"+url.PathEscape(id)+"/signal", map[string]string{"action": "end"}, nil)
}

func (c HubClient) Document(ctx context.Context, name string, file io.Reader) (int64, error) {
	var out struct {
		MessageID int64 `json:"message_id"`
	}
	err := c.callBody(ctx, http.MethodPost, HubDocumentPath+"?name="+url.QueryEscape(name), file, "application/octet-stream", &out)
	return out.MessageID, err
}

func (c HubClient) ReplyDocument(ctx context.Context, session, request, name string, file io.Reader) (int64, error) {
	var out struct {
		MessageID int64 `json:"message_id"`
	}
	query := url.Values{"session": {session}, "request": {request}, "name": {name}}
	err := c.callBody(ctx, http.MethodPost, HubReplyDocumentPath+"?"+query.Encode(), file, "application/octet-stream", &out)
	return out.MessageID, err
}

// Info asks whether the holder has a bot to send through.
func (c HubClient) Info(ctx context.Context) (HubInfo, error) {
	var h HubInfo
	err := c.call(ctx, http.MethodGet, HubPath, nil, &h)
	return h, err
}

// Post hands the holder one message.
func (c HubClient) Post(ctx context.Context, m HubMessage) (int64, error) {
	var out struct {
		MessageID int64 `json:"message_id"`
	}
	err := c.call(ctx, http.MethodPost, HubMessagesPath, m, &out)
	return out.MessageID, err
}

// Presses waits up to wait for presses and replies under this machine's
// messages.
func (c HubClient) Presses(ctx context.Context, wait time.Duration) ([]HubPress, error) {
	var out struct {
		Presses []HubPress `json:"presses"`
	}
	err := c.call(ctx, http.MethodGet, HubPressesPath+"?wait="+strconv.Itoa(int(wait/time.Second)), nil, &out)
	return out.Presses, err
}

// Result tells the holder what this machine did with a press.
func (c HubClient) Result(ctx context.Context, r HubResult) error {
	return c.call(ctx, http.MethodPost, HubResultsPath, r, nil)
}

// Handover asks the holder for its bot.
func (c HubClient) Handover(ctx context.Context) (Handover, error) {
	var h Handover
	err := c.call(ctx, http.MethodPost, HubHandoverPath, map[string]any{}, &h)
	return h, err
}
