package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/dspv/caprock/internal/telegram"
	"github.com/dspv/caprock/internal/telegram/telegramtest"
)

// tgHost is the least a bridge needs to be set up through the API.
type tgHost struct {
	mu          sync.Mutex
	token, chat string
}

type nexusPhotoTestController struct {
	TelegramVia
	chatID int64
	photo  string
}

type nexusBacklogTestController struct {
	TelegramVia
	filter telegram.NexusBacklogFilter
	input  telegram.NexusBacklogInput
}

func (c *nexusBacklogTestController) NexusBacklog(_ context.Context, filter telegram.NexusBacklogFilter) (telegram.NexusBacklogPage, error) {
	c.filter = filter
	return telegram.NexusBacklogPage{Items: []telegram.NexusBacklogItem{{ID: "BL-1", Title: "Title"}}}, nil
}

func (c *nexusBacklogTestController) AddNexusBacklog(_ context.Context, input telegram.NexusBacklogInput) (telegram.NexusBacklogAdd, error) {
	c.input = input
	return telegram.NexusBacklogAdd{Created: true}, nil
}

func TestNexusBacklogRequiresLocalRuntimeOwner(t *testing.T) {
	controller := &nexusBacklogTestController{}
	s := New(Deps{Token: "runtime-token", TelegramVia: controller})
	call := func(method, path, body, bearer, forwarded string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "http://127.0.0.1"+path, strings.NewReader(body))
		r.RemoteAddr = "127.0.0.1:12345"
		r.Header.Set("Authorization", bearer)
		if forwarded != "" {
			r.Header.Set("X-Forwarded-For", forwarded)
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		return w
	}
	const path = telegram.NexusBacklogPath
	const auth = "Bearer runtime-token"
	if got := call(http.MethodGet, path, "", "", ""); got.Code != http.StatusUnauthorized && got.Code != http.StatusForbidden {
		t.Fatalf("no runtime token: %d %s", got.Code, got.Body)
	}
	if got := call(http.MethodPost, path, `{"title":"blocked"}`, auth, "192.0.2.1"); got.Code == http.StatusOK || controller.input.Title != "" {
		t.Fatalf("forwarded request reached controller: %d %s", got.Code, got.Body)
	}
	if got := call(http.MethodGet, path+"?query=history+artifacts&before=8", "", auth, ""); got.Code != http.StatusOK ||
		controller.filter.Query != "history artifacts" || controller.filter.Before != 8 {
		t.Fatalf("read: %d %s %+v", got.Code, got.Body, controller.filter)
	}
	if got := call(http.MethodPost, path, `{"title":"bad"} {"title":"extra"}`, auth, ""); got.Code != http.StatusBadRequest || controller.input.Title != "" {
		t.Fatalf("trailing data: %d %s", got.Code, got.Body)
	}
	if got := call(http.MethodPost, path, `{"title":"New idea","project":"DECA","detail":"Context"}`, auth, ""); got.Code != http.StatusOK ||
		controller.input.Title != "New idea" || controller.input.Project != "DECA" {
		t.Fatalf("add: %d %s %+v", got.Code, got.Body, controller.input)
	}
}

func (c *nexusPhotoTestController) NexusChatPhotoAccess(_ context.Context, chatID int64) (telegram.NexusPhotoAccess, error) {
	c.chatID = chatID
	return telegram.NexusPhotoAccess{ChatID: chatID, CanSetPhoto: true}, nil
}

func (c *nexusPhotoTestController) SetNexusChatPhoto(_ context.Context, chatID int64, photo []byte) error {
	c.chatID, c.photo = chatID, string(photo)
	return nil
}

func (c *nexusPhotoTestController) TelegramBotCapabilities(context.Context) (telegram.BotCapabilities, error) {
	return telegram.BotCapabilities{CatalogVersion: "10.5"}, nil
}

func TestTelegramNexusPhotoRequiresLocalRuntimeOwner(t *testing.T) {
	controller := &nexusPhotoTestController{}
	s := New(Deps{Token: "runtime-token", TelegramVia: controller})
	const photoPath = "/v1/telegram/nexus/chat-photo?chat_id=-100800"
	call := func(method, path, body, auth, forwarded string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "http://127.0.0.1"+path, strings.NewReader(body))
		r.RemoteAddr = "127.0.0.1:12345"
		r.Header.Set("Authorization", auth)
		if forwarded != "" {
			r.Header.Set("X-Forwarded-For", forwarded)
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		return w
	}
	const auth = "Bearer runtime-token"
	if got := call(http.MethodGet, photoPath, "", "", ""); got.Code != http.StatusForbidden {
		t.Fatalf("no runtime token: %d %s", got.Code, got.Body)
	}
	if got := call(http.MethodPost, photoPath, "bypass", "Bearer wrong", ""); got.Code != http.StatusForbidden {
		t.Fatalf("wrong runtime token: %d %s", got.Code, got.Body)
	}
	if got := call(http.MethodPost, photoPath, "bypass", auth, "192.0.2.1"); got.Code == http.StatusOK || controller.chatID != 0 {
		t.Fatalf("forwarded request reached controller: %d %s", got.Code, got.Body)
	}
	if got := call(http.MethodGet, photoPath, "", auth, ""); got.Code != http.StatusOK || !strings.Contains(got.Body.String(), `"can_set_chat_photo":true`) {
		t.Fatalf("access: %d %s", got.Code, got.Body)
	}
	if got := call(http.MethodPost, photoPath, "photo bytes", auth, ""); got.Code != http.StatusOK || controller.chatID != -100800 || controller.photo != "photo bytes" {
		t.Fatalf("upload: %d %s", got.Code, got.Body)
	}
	if got := call(http.MethodGet, "/v1/telegram/bot-capabilities", "", auth, ""); got.Code != http.StatusOK || !strings.Contains(got.Body.String(), `"catalog_version":"10.5"`) {
		t.Fatalf("capabilities: %d %s", got.Code, got.Body)
	}
}

func (h *tgHost) Bot() (string, string)   { h.mu.Lock(); defer h.mu.Unlock(); return h.token, h.chat }
func (h *tgHost) SaveBot(t string) error  { h.mu.Lock(); h.token = t; h.mu.Unlock(); return nil }
func (h *tgHost) SaveChat(c string) error { h.mu.Lock(); h.chat = c; h.mu.Unlock(); return nil }
func (h *tgHost) Licensed() bool          { return false }
func (h *tgHost) ChatOn() bool            { return false }
func (h *tgHost) AlertsOn() bool          { return false }
func (h *tgHost) Sessions(context.Context) ([]telegram.Live, error) {
	return nil, nil
}
func (h *tgHost) Session(context.Context, string) (telegram.Live, bool) {
	return telegram.Live{}, false
}
func (h *tgHost) Type(string, string) error         { return nil }
func (h *tgHost) Answer(string, string, bool) error { return nil }
func (h *tgHost) Stop(string) error                 { return nil }
func (h *tgHost) Projects(context.Context) ([]telegram.Project, error) {
	return nil, nil
}
func (h *tgHost) SpawnMode() string { return "" }
func (h *tgHost) Start(context.Context, string, string, string) (string, error) {
	return "", nil
}
func (h *tgHost) Forward(context.Context, string, string) (int64, error) { return 0, nil }
func (h *tgHost) StartChat(context.Context, string, string) (string, error) {
	return "", nil
}
func (h *tgHost) SaveFile(string, string, []byte) (string, error) { return "", nil }
func (h *tgHost) Continue(context.Context, string, string) error  { return nil }

// The token goes in through PUT, is checked with Telegram, and never comes
// back out: the status carries a mask and the bot's name.
func TestTelegramSetupNeverReturnsTheToken(t *testing.T) {
	const token = "4242:SECRET-api-test-token"
	bot := telegramtest.New(token, "my_caprock_bot")
	defer bot.Close()
	h := &tgHost{}
	b := telegram.New(h, t.TempDir(), nil)
	b.Base = bot.URL()
	srv := httptest.NewServer(New(Deps{Version: "t", Token: "tok", Telegram: b}))
	defer srv.Close()

	call := func(method, path, body string) (int, string) {
		req, _ := http.NewRequest(method, srv.URL+path, bytes.NewReader([]byte(body)))
		req.Header.Set("Content-Type", "application/json")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(raw)
	}
	if code, body := call(http.MethodPut, "/v1/telegram/token", `{"token":"1:wrong"}`); code != http.StatusBadRequest || !strings.Contains(body, "does not recognise") {
		t.Fatalf("a wrong token: %d %s", code, body)
	}
	code, body := call(http.MethodPut, "/v1/telegram/token", `{"token":"`+token+`"}`)
	if code != http.StatusOK || strings.Contains(body, "SECRET") {
		t.Fatalf("connect: %d %s", code, body)
	}
	var st telegram.Status
	_ = json.Unmarshal([]byte(body), &st)
	if !st.BotSet || st.BotUsername != "my_caprock_bot" || st.TokenMasked != "••••••oken" {
		t.Fatalf("status = %+v", st)
	}
	code, body = call(http.MethodPost, "/v1/telegram/pair", ``)
	_ = json.Unmarshal([]byte(body), &st)
	if code != http.StatusOK || st.Pairing == nil || len(st.Pairing.Code) != 6 || !strings.HasPrefix(st.Pairing.Link, "https://t.me/my_caprock_bot?start=") {
		t.Fatalf("pair: %d %s", code, body)
	}
	if _, body := call(http.MethodGet, "/v1/telegram", ``); strings.Contains(body, "SECRET") {
		t.Fatalf("GET carried the token: %s", body)
	}
	if code, _ := call(http.MethodDelete, "/v1/telegram", ``); code != http.StatusOK {
		t.Fatalf("disconnect: %d", code)
	}
	if tok, _ := h.Bot(); tok != "" {
		t.Fatal("disconnect kept the token")
	}
}

// A share card goes to the paired chat as a photo with its caption, only
// once a chat is paired; anything that is not a PNG is refused before
// Telegram is asked.
func TestTelegramPhotoGoesToThePairedChat(t *testing.T) {
	const token = "4242:SECRET-photo-token"
	bot := telegramtest.New(token, "my_caprock_bot")
	defer bot.Close()
	h := &tgHost{token: token}
	b := telegram.New(h, t.TempDir(), nil)
	b.Base = bot.URL()
	srv := httptest.NewServer(New(Deps{Version: "t", Token: "tok", Telegram: b}))
	defer srv.Close()

	png := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, []byte("card")...)
	send := func(body string) (int, string) {
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/telegram/photo", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(raw)
	}
	good := `{"png":"` + base64.StdEncoding.EncodeToString(png) + `","caption":"a private repo: 2.9 PRs/day — via caprock.dev"}`

	if code, body := send(good); code != http.StatusConflict || strings.Contains(body, "SECRET") {
		t.Fatalf("no chat paired: %d %s", code, body)
	}
	_ = h.SaveChat("777")
	if code, _ := send(`{"png":"` + base64.StdEncoding.EncodeToString([]byte("GIF89a")) + `"}`); code != http.StatusBadRequest {
		t.Fatalf("a GIF: %d", code)
	}
	if code, _ := send(`{"png":"not base64!"}`); code != http.StatusBadRequest {
		t.Fatalf("bad base64: %d", code)
	}
	if code, _ := send(`{}`); code != http.StatusBadRequest {
		t.Fatalf("empty: %d", code)
	}
	if n := len(bot.Sent()); n != 0 {
		t.Fatalf("a refused body reached Telegram: %d calls", n)
	}
	if code, body := send(good); code != http.StatusOK || !strings.Contains(body, `"sent":true`) {
		t.Fatalf("send: %d %s", code, body)
	}
	sent := bot.Sent()
	if len(sent) != 1 || sent[0].Method != "sendPhoto" || sent[0].ChatID != "777" ||
		sent[0].Text != "a private repo: 2.9 PRs/day — via caprock.dev" || !bytes.Equal(sent[0].Photo, png) {
		t.Fatalf("sent = %+v", sent)
	}
}
