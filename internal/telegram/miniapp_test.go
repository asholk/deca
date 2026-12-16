package telegram_test

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/dspv/caprock/internal/telegram"
	"github.com/dspv/caprock/internal/telegram/telegramtest"
)

func TestNativePickerRoutesOnlyThePairedOwnersBoundReply(t *testing.T) {
	const owner = 777
	s := talking(t, func(h *host) {
		h.order = []string{"mine", "watched", "ended"}
		h.sessions["mine"] = telegram.Live{ID: "mine", Owned: true, Alive: true, Title: "Fix the build", State: "idle"}
		h.sessions["watched"] = telegram.Live{ID: "watched", Alive: true, Title: "External process"}
		h.sessions["ended"] = telegram.Live{ID: "ended", Owned: true, Title: "Finished work"}
	})
	requests := observeMiniDispatch(s.b, s.h)
	s.bot.Say(owner, "Owner", "/open")
	button := awaitNativePicker(t, s.bot)
	if !button.Protected || button.ChatID != "777" || len(button.Buttons) != 1 {
		t.Fatalf("picker destination, protection or owned session count: %+v", button)
	}
	callback := button.Buttons[0]
	if strings.Contains(callback, "mine") || len(callback) > 64 {
		t.Fatalf("picker callback contained internal data: %q", callback)
	}
	s.bot.Send(owner, telegram.Message{WebAppData: &telegram.WebAppData{Data: "{}"}})
	s.bot.Press(778, button.MessageID, callback)
	s.bot.Press(owner, button.MessageID, callback)
	s.bot.Press(owner, button.MessageID, callback)

	var prompt telegramtest.Sent
	eventually(t, "confirmation releases the normal Telegram composer", func() bool {
		for _, m := range s.bot.Messages() {
			if slices.Contains(m.Buttons, "pick:cancel") {
				prompt = m
				return true
			}
		}
		return false
	})
	if prompt.Protected || prompt.ChatID != "777" {
		t.Fatalf("reply prompt destination or protection: %+v", prompt)
	}
	s.bot.Reply(778, prompt.MessageID, "Other person's instruction")
	s.bot.Say(owner, "Owner", "/help")
	s.bot.Say(owner, "Owner", "Run the suite and send the report file")
	card := awaitDraftCard(t, s.bot, 0)
	eventually(t, "picker is removed and the session heading stays above the task", func() bool {
		for _, m := range s.bot.Sent() {
			if m.Method == "deleteMessage" && m.ReplyTo == button.MessageID {
				return true
			}
		}
		return false
	})
	if !strings.Contains(card.Text, "💬") || !strings.Contains(card.Text, "📎") {
		t.Fatal("draft is missing its message and attachment icons")
	}
	if len(s.h.forwarded()) != 0 {
		t.Fatal("the task was sent before Finish")
	}
	s.bot.Press(778, card.MessageID, card.Buttons[0])
	s.bot.Press(owner, card.MessageID, card.Buttons[0])
	s.bot.Press(owner, card.MessageID, card.Buttons[0])
	eventually(t, "only the owner's instruction went into the queue", func() bool {
		got := s.h.forwarded()
		return len(got) == 1 && got[0] == "mine|Run the suite and send the report file"
	})
	eventually(t, "accepted task receives a visible confirmation", func() bool {
		for _, msg := range s.bot.Messages() {
			if strings.Contains(msg.Text, "<b>Task accepted</b>") && msg.ReplyTo == card.ReplyTo {
				return !msg.Protected
			}
		}
		return false
	})
	for _, action := range s.bot.Sent() {
		if action.Method == "deleteMessage" && action.ReplyTo == prompt.MessageID {
			t.Fatal("the heading was removed after accepting the task")
		}
	}
	if s.b.MiniResult("mine", time.Now(), true) != nil {
		t.Fatal("an earlier turn's answer must not consume this request")
	}
	s.b.ObserveMiniRequest("mine", "unrelated", time.Now())
	if s.b.MiniResult("mine", time.Now(), false) != nil {
		t.Fatal("an unrelated request identifier armed the result")
	}
	s.b.ObserveMiniRequest("mine", <-requests, time.Now())
	if dst := s.b.MiniResult("mine", time.Now(), false); dst == nil || dst.ReplyTo() == 0 {
		t.Fatal("the recorded prompt did not arm its result destination")
	}
	if s.b.MiniResult("mine", time.Now().Add(-time.Hour), true) != nil ||
		s.b.MiniResult("mine", time.Now(), true) == nil ||
		s.b.MiniResult("mine", time.Now(), true) != nil {
		t.Fatal("the result was not restricted to the requested turn")
	}

	s.h.mu.Lock()
	s.h.busy = map[string]bool{"mine": true}
	s.h.mu.Unlock()
	s.bot.Reply(owner, prompt.MessageID, "This task will be cancelled")
	cancelCard := awaitDraftCard(t, s.bot, card.MessageID)
	s.bot.Press(owner, cancelCard.MessageID, cancelCard.Buttons[1])
	s.bot.Press(owner, cancelCard.MessageID, cancelCard.Buttons[0])
	eventually(t, "cancelled task card is removed", func() bool {
		for _, action := range s.bot.Sent() {
			if action.Method == "deleteMessage" && action.ReplyTo == cancelCard.MessageID {
				return true
			}
		}
		return false
	})
	if len(s.h.forwarded()) != 1 {
		t.Fatal("cancelling the card submitted a task")
	}
	s.bot.AddFile("voice", "voice/request.oga", []byte("OGG"))
	s.bot.Send(owner, telegram.Message{
		ReplyTo: &telegram.Message{MessageID: prompt.MessageID},
		Voice:   &telegram.FileRef{FileID: "voice", MimeType: "audio/ogg", FileSize: 3},
	})
	voiceCard := awaitDraftCard(t, s.bot, cancelCard.MessageID)
	s.bot.Press(owner, voiceCard.MessageID, voiceCard.Buttons[0])
	eventually(t, "queued voice note is acknowledged with a reaction", func() bool {
		for _, m := range s.bot.Sent() {
			if m.Method == "setMessageReaction" && m.Emoji == "👍" && m.ReplyTo == voiceCard.ReplyTo {
				return true
			}
		}
		return false
	})
	queued := s.h.forwarded()
	if len(queued) != 2 || !strings.Contains(queued[1], "/data/paste/1/voice.ogg") ||
		strings.Contains(queued[1], "Caprock Telegram request") {
		t.Fatalf("voice request: %q", queued)
	}
	if s.b.MiniResult("mine", time.Now(), false) != nil {
		t.Fatal("a request still in the queue must not get the current turn's result")
	}
	s.b.QueuedSent(1)
	if s.b.MiniResult("mine", time.Now(), true) != nil {
		t.Fatal("delivery alone cannot claim the previous turn's result")
	}
	s.b.ObserveMiniRequest("mine", <-requests, time.Now())
	if s.b.MiniResult("mine", time.Now(), false) == nil {
		t.Fatal("the queued request's result was not armed when typed")
	}
	if err := s.h.SaveChat("778"); err != nil {
		t.Fatal(err)
	}
	if s.b.MiniResult("mine", time.Now(), true) != nil {
		t.Fatal("the result followed the bot to a different chat")
	}
}

func TestNativePickerReturnsTheSelectedComputersReply(t *testing.T) {
	workerHost := newHost()
	workerHost.token, workerHost.chat, workerHost.chatOn = "", "", true
	worker := telegram.New(workerHost, t.TempDir(), nil)
	requests := observeMiniDispatch(worker, workerHost)
	worker.Via = func() string { return "holder-key" }
	holderDevice := telegram.Sender{ID: "holder-device", Key: "holder-key"}
	workerDevice := telegram.Sender{ID: "worker-device", Key: "worker-key"}
	if _, err := worker.HubMiniSessions(t.Context(), telegram.Sender{Key: "other-key"}); err == nil {
		t.Fatal("an unrelated peer could read Telegram sessions")
	}

	h := newHost()
	h.chat, h.chatOn, h.sessions = "777", true, nil
	bot := telegramtest.New(token, "mini_peer_bot")
	defer bot.Close()
	holder := telegram.New(h, t.TempDir(), nil)
	holder.Base = bot.URL()
	holder.Out.Gap = time.Millisecond
	holder.Language = "ru"
	holder.PersistentMenu = true
	holder.LiveMini = true
	holder.MiniURL = "https://mini.example/telegram-sessions/#caprock="
	if err := holder.Store.Update(func(s *telegram.State) {
		s.ChatID, s.PairedAt = "777", time.Now().UnixMilli()
	}); err != nil {
		t.Fatal(err)
	}
	holder.MiniPeers = func(ctx context.Context) []telegram.MiniSession {
		list, err := worker.HubMiniSessions(ctx, holderDevice)
		if err != nil {
			t.Error(err)
		}
		for i := range list {
			list[i].Machine, list[i].MachineLabel = workerDevice.Key, "Work PC"
		}
		return list
	}
	hub := telegram.HubClient{Do: func(r *http.Request) (*http.Response, error) {
		w := httptest.NewRecorder()
		telegram.ServeHub(worker, holderDevice, w, r)
		return w.Result(), nil
	}}
	holder.MiniForward = func(ctx context.Context, machine string, req telegram.MiniRequest) (int64, error) {
		if machine != workerDevice.Key {
			t.Errorf("picker chose %q", machine)
		}
		if strings.Contains(req.Text, "Caprock Telegram request") || strings.Contains(req.Text, "Send the result to") {
			t.Errorf("request contains visible delivery metadata: %q", req.Text)
		}
		if len(req.Files) != 0 && len(req.Files) != 2 {
			t.Errorf("wanted two files in the same request, got %d", len(req.Files))
		}
		if _, err := hub.MiniPrompt(ctx, req); err != nil {
			return 0, err
		}
		return hub.MiniPrompt(ctx, req) // A retried finish must not queue a second turn.
	}
	holder.MiniHistory = func(context.Context, string, string, int64) (telegram.MiniHistoryPage, error) {
		return telegram.MiniHistoryPage{}, nil
	}
	stopped := make(chan [2]string, 1)
	holder.MiniStop = func(_ context.Context, machine, id string) error {
		stopped <- [2]string{machine, id}
		return nil
	}
	result := make(chan telegram.HubMessage, 1)
	worker.Route = func(m telegram.HubMessage, _ func(error)) { result <- m }

	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); holder.Run(ctx) }()
	defer func() { cancel(); <-done }()
	eventually(t, "holder polling", func() bool { return holder.Status().Polling })
	var menu telegramtest.Sent
	eventually(t, "native reply keyboard appears in paired chat", func() bool {
		for _, m := range bot.Messages() {
			if m.KeyboardPersistent && m.WebAppURL == "" && len(m.KeyboardLabels) == 1 {
				menu = m
				return true
			}
		}
		return false
	})
	bot.Say(owner, "Owner", "/open")
	button := awaitNativePicker(t, bot)
	bot.Press(778, button.MessageID, button.Buttons[0])
	bot.Press(owner, button.MessageID, button.Buttons[0])
	var prompt telegramtest.Sent
	eventually(t, "reply card for the worker", func() bool {
		for _, m := range bot.Messages() {
			if slices.Contains(m.Buttons, "pick:cancel") && strings.Contains(m.Text, "Fix the cache test") {
				prompt = m
				return true
			}
		}
		return false
	})
	bot.Say(owner, "Owner", "Run the checks")
	first := awaitDraftCard(t, bot, 0)
	if !strings.HasPrefix(first.Text, "<b>Fix the cache test</b>") {
		t.Fatalf("the session name is not the card heading: %q", first.Text)
	}
	bot.AddFile("one", "documents/one.txt", []byte("one"))
	bot.AddFile("two", "documents/two.txt", []byte("two"))
	bot.Send(owner, telegram.Message{Document: &telegram.FileRef{FileID: "one", FileName: "one.txt", FileSize: 3}})
	second := awaitDraftCard(t, bot, first.MessageID)
	bot.Send(owner, telegram.Message{Document: &telegram.FileRef{FileID: "two", FileName: "two.txt", FileSize: 3}})
	last := awaitDraftCard(t, bot, second.MessageID)
	eventually(t, "old draft card removed", func() bool {
		for _, msg := range bot.Sent() {
			if msg.Method == "deleteMessage" && msg.ReplyTo == second.MessageID {
				return true
			}
		}
		return false
	})
	if len(workerHost.forwarded()) != 0 {
		t.Fatal("the worker received content before Finish")
	}
	bot.Press(owner, second.MessageID, second.Buttons[0])
	bot.Press(owner, last.MessageID, last.Buttons[0])
	eventually(t, "only the worker received the prompt", func() bool {
		return len(workerHost.forwarded()) == 1
	})
	eventually(t, "the latest attachment gets the like and the receipt", func() bool {
		var liked, accepted bool
		for _, action := range bot.Sent() {
			if action.Method == "setMessageReaction" && action.ReplyTo == last.ReplyTo && action.Emoji == "👍" {
				liked = true
			}
			if action.Method == "sendMessage" && action.ReplyTo == last.ReplyTo && strings.Contains(action.Text, "\u0420\u0430\u0431\u043e\u0442\u0430 \u043d\u0430\u0447\u0438\u043d\u0430\u0435\u0442\u0441\u044f") {
				accepted = !action.Protected
			}
		}
		return liked && accepted
	})
	text := strings.TrimPrefix(workerHost.forwarded()[0], "own|")
	if !strings.HasPrefix(text, "Run the checks") ||
		!strings.Contains(text, "/one.txt\"") || !strings.Contains(text, "/two.txt\"") {
		t.Fatalf("the prompt did not include both attachments: %q", text)
	}
	eventually(t, "the menu returns after Finish and its old message is retired", func() bool {
		state := holder.Store.Get()
		if state.ReplyMenu == 0 || state.ReplyMenu == menu.MessageID || state.ReplyMenuSuspended {
			return false
		}
		for _, action := range bot.Sent() {
			if action.Method == "deleteMessage" && action.ReplyTo == menu.MessageID {
				return true
			}
		}
		return false
	})
	worker.ObserveMiniRequest("own", <-requests, time.Now())
	question := worker.MiniResult("own", time.Now(), false)
	if question == nil {
		t.Fatal("worker did not bind the question")
	}
	worker.MiniAnswer = func(session, prompt string, option int) error {
		if session != "own" || prompt != "question-id" || option != 0 {
			t.Errorf("unexpected answer destination: %q, %q, %d", session, prompt, option)
		}
		return nil
	}
	worker.DeliverMiniResult(telegram.Out{
		Text: "<b>Which check?</b>", ParseMode: "HTML", Target: question,
		Markup: &telegram.Markup{InlineKeyboard: [][]telegram.InlineButton{{{Text: "Unit tests", CallbackData: "q:0"}}}},
	}, question.ReplyRef("own", "question-id"), nil)
	select {
	case m := <-result:
		id, err := holder.HubPost(ctx, workerDevice, m)
		if err != nil {
			t.Fatal(err)
		}
		bot.Press(778, id, "h:0")
		bot.Press(owner, id, "h:0")
		wait, cancel := context.WithTimeout(ctx, 5*time.Second)
		presses := holder.HubPresses(wait, workerDevice, 5*time.Second)
		cancel()
		if len(presses) != 1 || presses[0].ID != m.ID || presses[0].Action != "q:0" {
			t.Fatalf("question was not sent to its worker: %+v", presses)
		}
		answer := worker.Act(ctx, presses[0])
		if answer.Label != "✅ Answered" {
			t.Fatalf("worker rejected the selected answer: %+v", answer)
		}
		if err := holder.HubResult(ctx, workerDevice, answer); err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("worker did not route its question")
	}
	target := worker.MiniResult("own", time.Now(), true)
	if target == nil {
		t.Fatal("worker did not bind the answer")
	}
	worker.Deliver(telegram.Out{Text: "All checks passed.", Target: target}, target.ReplyRef("own", ""), nil)
	select {
	case m := <-result:
		if _, err := holder.HubPost(ctx, telegram.Sender{Key: "other-key"}, m); err == nil {
			t.Fatal("another computer could send a result for this request")
		}
		id, err := holder.HubPost(ctx, workerDevice, m)
		if err != nil {
			t.Fatal(err)
		}
		if again, err := holder.HubPost(ctx, workerDevice, m); err != nil || again != id {
			t.Fatalf("replayed result ID = %d, want %d (err %v)", again, id, err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("worker did not route its result")
	}
	var results int
	for _, m := range bot.Messages() {
		if strings.HasSuffix(m.Text, "\n\nAll checks passed.") {
			if m.Protected || !m.AllowMissingReply || m.ReplyTo != first.ReplyTo || m.ReplyTo == prompt.MessageID {
				t.Fatalf("result went outside the request's private reply: %+v", m)
			}
			if !strings.Contains(m.Text, "Fix the cache test · Work PC") {
				t.Fatalf("result is missing its selected session and computer: %q", m.Text)
			}
			results++
		}
	}
	if results != 1 {
		t.Fatalf("result appeared %d times, want one", results)
	}
	bot.Say(owner, "Owner", "/status")
	eventually(t, "status goes to the last selected computer without another confirmation", func() bool {
		return len(workerHost.forwarded()) == 2
	})
	bot.Say(owner, "Owner", "/stop")
	var stopCard telegramtest.Sent
	eventually(t, "stop asks for confirmation for the selected session", func() bool {
		for _, msg := range bot.Messages() {
			if len(msg.Buttons) == 2 && msg.Buttons[0] == "k" {
				stopCard = msg
				return strings.Contains(msg.Text, "Fix the cache test")
			}
		}
		return false
	})
	bot.Press(owner, stopCard.MessageID, stopCard.Buttons[0])
	select {
	case got := <-stopped:
		if got != [2]string{workerDevice.Key, "own"} {
			t.Fatalf("confirmed stop went to %v", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("confirmed stop did not reach the selected computer")
	}
	if !slices.Contains(bot.Calls(), "setChatMenuButton") {
		t.Fatal("the bot did not register its command menu")
	}
}

func TestNativePickerCancelsAnAccidentalSessionChoice(t *testing.T) {
	const owner = 777
	s := talking(t, func(h *host) {
		h.order = []string{"mine"}
		h.sessions["mine"] = telegram.Live{ID: "mine", Owned: true, Alive: true, Title: "Test session"}
	})
	s.bot.Say(owner, "Owner", "/open")
	button := awaitNativePicker(t, s.bot)
	s.bot.Press(owner, button.MessageID, button.Buttons[0])
	var card telegramtest.Sent
	eventually(t, "session card with an inline cancellation button", func() bool {
		for _, m := range s.bot.Messages() {
			if slices.Equal(m.Buttons, []string{"pick:cancel"}) {
				card = m
			}
		}
		return card.MessageID != 0
	})
	s.bot.Press(778, card.MessageID, "pick:cancel")
	eventually(t, "the non-owner's callback was answered", func() bool { return len(s.bot.Answers()) > 0 })
	if s.b.Store.Get().LastMiniSession == nil {
		t.Fatal("a different user cancelled the choice")
	}
	s.bot.Press(owner, card.MessageID, "pick:cancel")
	eventually(t, "the inactive card lost its session binding", func() bool {
		ref, _ := s.b.Store.Lookup(card.MessageID)
		return s.b.Store.Get().LastMiniSession == nil && ref.SessionID == ""
	})
	eventually(t, "the card shows cancellation in place", func() bool {
		for _, edit := range s.bot.Sent() {
			if edit.Method == "editMessageText" && edit.ReplyTo == card.MessageID &&
				strings.Contains(edit.Text, "Selection cancelled") {
				return true
			}
		}
		return false
	})
}

func TestNativeMenuRetiresTheOldWebAppKeyboard(t *testing.T) {
	h := newHost()
	h.chat, h.chatOn = "777", true
	bot := telegramtest.New(token, "mini_console_bot")
	defer bot.Close()
	b := telegram.New(h, t.TempDir(), nil)
	b.Base = bot.URL()
	b.Out.Gap = time.Millisecond
	if err := b.Store.Update(func(s *telegram.State) {
		s.ChatID, s.PairedAt = "777", time.Now().UnixMilli()
		s.ReplyMenu, s.ReplyMenuUntil = 41, time.Now().Add(time.Hour).Unix()
	}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); b.Run(ctx) }()
	defer func() { cancel(); <-done }()
	eventually(t, "native menu registered and old keyboard retired", func() bool {
		return b.Store.Get().ReplyMenu == 0 && slices.Contains(bot.Calls(), "setChatMenuButton")
	})
	initial := bot.Messages()
	if len(initial) != 1 || !initial[0].RemoveKeyboard || initial[0].Protected {
		t.Fatalf("keyboard migration sent %+v", initial)
	}
	bot.Say(777, "Owner", "/open")
	button := awaitNativePicker(t, bot)
	if button.KeyboardPersistent || button.KeyboardOneTime || button.WebAppURL != "" || len(button.Buttons) == 0 {
		t.Fatalf("open recreated a Web App: %+v", button)
	}
}

func awaitNativePicker(t *testing.T, bot *telegramtest.Bot) telegramtest.Sent {
	t.Helper()
	var picker telegramtest.Sent
	eventually(t, "native session picker", func() bool {
		for _, m := range bot.Messages() {
			if m.WebAppURL == "" && len(m.Buttons) > 0 && strings.HasPrefix(m.Buttons[0], "pick:") && m.Buttons[0] != "pick:cancel" {
				picker = m
				return true
			}
		}
		return false
	})
	return picker
}

func signedMiniMenu(t *testing.T, id int64, at time.Time) string {
	t.Helper()
	fields := url.Values{"auth_date": {strconv.FormatInt(at.Unix(), 10)}, "query_id": {"menu-session"}, "signature": {"test-signature"},
		"user": {`{"id":` + strconv.FormatInt(id, 10) + `,"first_name":"Owner"}`}}
	var lines []string
	for _, key := range []string{"auth_date", "query_id", "signature", "user"} {
		lines = append(lines, key+"="+fields.Get(key))
	}
	key := hmac.New(sha256.New, []byte("WebAppData"))
	_, _ = key.Write([]byte(token))
	mac := hmac.New(sha256.New, key.Sum(nil))
	_, _ = mac.Write([]byte(strings.Join(lines, "\n")))
	fields.Set("hash", hex.EncodeToString(mac.Sum(nil)))
	return fields.Encode()
}

func observeMiniDispatch(b *telegram.Bridge, h *host) <-chan string {
	requests := make(chan string, 8)
	b.ForwardMini = func(ctx context.Context, id, text, request string) (int64, error) {
		requests <- request
		return h.Forward(ctx, id, text)
	}
	return requests
}

func awaitDraftCard(t *testing.T, bot *telegramtest.Bot, after int64) telegramtest.Sent {
	t.Helper()
	var card telegramtest.Sent
	eventually(t, "current draft card", func() bool {
		for _, m := range bot.Messages() {
			if m.MessageID > after && len(m.Buttons) == 2 && strings.HasPrefix(m.Buttons[0], "draft:done:") &&
				strings.HasPrefix(m.Buttons[1], "draft:cancel:") {
				card = m
			}
		}
		return card.MessageID != 0
	})
	if card.Protected || len(card.Styles) != 2 || card.Styles[0] != "" {
		t.Fatalf("draft card lost its protection or styles: %+v", card)
	}
	return card
}
