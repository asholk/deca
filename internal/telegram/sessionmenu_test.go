package telegram

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSessionMenuOwnerAndSteps(t *testing.T) {
	b := pairedAlfred(t)
	var sent []Send
	bot := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/sendMessage") {
			var body Send
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			sent = append(sent, body)
		}
		io.WriteString(w, `{"ok":true,"result":{"message_id":19}}`)
	}))
	defer bot.Close()
	b.Base = bot.URL
	var changes int
	b.SessionMenu = func(_ context.Context, machine string, req SessionMenuRequest) (SessionMenuState, error) {
		if machine != "worker" || req.Session != "session" {
			t.Errorf("wrong target: %+v", req)
		}
		if req.Action == "model" {
			changes++
			if req.Value != "sonnet" {
				t.Errorf("wrong choice %q", req.Value)
			}
		}
		return SessionMenuState{Agent: "Claude Code", Status: "Готов", Model: "sonnet", Mode: "План",
			Models: []SessionMenuChoice{{Value: "sonnet", Label: "Sonnet"}}}, nil
	}
	token, chat := b.Host.Bot()
	target := &PrivateTarget{token: token, chat: chat}
	card := b.sessionMenuButton(Out{Target: target}, Ref{SessionID: "session", Machine: "worker"})
	if card.Markup == nil || len(card.Markup.InlineKeyboard) != 1 {
		t.Fatal("menu button is missing")
	}
	keys := func(i int) *Markup {
		raw, _ := json.Marshal(sent[i].ReplyMarkup)
		var m Markup
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatal(err)
		}
		return &m
	}
	press := func(user int64, data string) {
		b.handleCallback(t.Context(), &CallbackQuery{ID: "press", From: User{ID: user}, Data: data, Message: &Message{MessageID: 19, Chat: Chat{ID: 42, Type: "private"}}})
	}
	open := card.Markup.InlineKeyboard[0][0].CallbackData
	press(77, open)
	if len(sent) != 0 {
		t.Fatal("observer saw a menu")
	}
	press(42, open)
	if len(sent) != 1 || sent[0].Text != "Что вы хотите сделать?" {
		t.Fatalf("root menu: %+v", sent)
	}
	press(42, keys(0).InlineKeyboard[2][0].CallbackData)
	if len(sent) != 2 || !strings.Contains(sent[1].Text, "Выберите модель") {
		t.Fatalf("model submenu: %+v", sent)
	}
	pick := keys(1).InlineKeyboard[0][0].CallbackData
	press(42, pick)
	press(42, pick)
	if len(sent) != 3 || changes != 1 {
		t.Fatalf("expected one model change and a separate reply: %d %d", changes, len(sent))
	}
}

func TestFinalDocumentKeepsReceiptTopicAndDeduplicates(t *testing.T) {
	b := pairedAlfred(t)
	projectQuestionTestBinding(t, b, -100800, 4, "worker")
	p := b.Store.Get().Projects[topicKey(-100800, 4)]
	b.Store.Remember(Ref{MessageID: 31, Remote: "final-fixture", SessionID: "manager", GroupChat: -100800,
		ThreadID: 4, ProjectBinding: p.Binding, Machine: "worker", HubDevice: "device", Kind: miniPromptKind})
	sends := 0
	bot := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/sendDocument") {
			t.Errorf("wrong method %s", r.URL.Path)
		}
		f, _, err := r.FormFile("document")
		if err != nil {
			t.Error(err)
			return
		}
		defer f.Close()
		data, _ := io.ReadAll(f)
		if string(data) != "fixture" || r.FormValue("chat_id") != "-100800" || r.FormValue("message_thread_id") != "4" ||
			!strings.Contains(r.FormValue("reply_parameters"), `"message_id":31`) {
			t.Errorf("unexpected document route")
		}
		sends++
		io.WriteString(w, `{"ok":true,"result":{"message_id":32}}`)
	}))
	defer bot.Close()
	b.Base = bot.URL
	client := func(key string) HubClient {
		return HubClient{Do: func(r *http.Request) (*http.Response, error) {
			w := httptest.NewRecorder()
			ServeHub(b, Sender{ID: "device", Key: key}, w, r)
			return w.Result(), nil
		}}
	}
	const fileKey = "aa1122334455667788990011"
	send := func(machine string) (int64, error) {
		return client(machine).FinalDocument(t.Context(), "manager", "final-fixture", fileKey, "test.txt", strings.NewReader("fixture"))
	}
	if _, err := send("other"); err == nil {
		t.Fatal("wrong computer became the file sender")
	}
	for range 2 {
		if id, err := send("worker"); err != nil || id != 32 {
			t.Fatalf("upload receipt: %d %v", id, err)
		}
	}
	if sends != 1 {
		t.Fatalf("sent %d copies", sends)
	}
}
