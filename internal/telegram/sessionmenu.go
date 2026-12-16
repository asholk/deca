package telegram

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const HubSessionMenuPath = "/v1/telegram/hub/session-menu"
const sessionMenuPrefix = "sm:"

type SessionMenuRequest struct {
	Session string `json:"session"`
	Action  string `json:"action"`
	Value   string `json:"value,omitempty"`
}

type SessionMenuChoice struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type SessionMenuState struct {
	Status string              `json:"status"`
	Agent  string              `json:"agent"`
	Model  string              `json:"model"`
	Mode   string              `json:"mode"`
	Modes  []SessionMenuChoice `json:"modes,omitempty"`
	Models []SessionMenuChoice `json:"models,omitempty"`
}

type sessionMenuTicket struct {
	target  PrivateTarget
	ref     Ref
	until   time.Time
	action  string
	choices []SessionMenuChoice
	once    sync.Once
}

func (b *Bridge) sessionMenuButton(m Out, ref Ref) Out {
	if m.Target == nil || b.SessionMenu == nil || ref.SessionID == "" || !b.sameMiniPair(*m.Target) {
		return m
	}
	ticket := &sessionMenuTicket{target: *m.Target, ref: ref, until: b.now().Add(24 * time.Hour)}
	if m.Markup == nil {
		m.Markup = &Markup{}
	}
	rows := append([][]InlineButton(nil), m.Markup.InlineKeyboard...)
	rows = append(rows, []InlineButton{{Text: "Меню", CallbackData: b.sessionMenuAction(ticket, "open")}})
	m.Markup = &Markup{InlineKeyboard: rows}
	return m
}

func (b *Bridge) answeredSessionMarkup(token, chat, label string, ref Ref) *Markup {
	target := &PrivateTarget{token: token, chat: chat, at: b.now()}
	if ref.GroupChat != 0 {
		target = b.projectQuestionTarget(ref)
	}
	out := Out{Target: target, Markup: &Markup{InlineKeyboard: [][]InlineButton{
		{{Text: label, CallbackData: "-"}},
	}}}
	return b.sessionMenuButton(out, ref).Markup
}

func (b *Bridge) sessionMenuAction(ticket *sessionMenuTicket, action string) string {
	now := b.now()
	b.sessionMenus.Range(func(key, value any) bool {
		if !now.Before(value.(*sessionMenuTicket).until) {
			b.sessionMenus.Delete(key)
		}
		return true
	})
	id := rand.Text()
	b.sessionMenus.Store(id, ticket)
	return sessionMenuPrefix + id + ":" + action
}

func (b *Bridge) sessionMenuPress(ctx context.Context, q *CallbackQuery, toast func(string)) {
	if q.Message == nil || q.From.IsBot || b.SessionMenu == nil || !b.Host.ChatOn() {
		toast("")
		return
	}
	id, action, ok := strings.Cut(strings.TrimPrefix(q.Data, sessionMenuPrefix), ":")
	entry, found := b.sessionMenus.Load(id)
	if !ok || !found {
		toast("Меню устарело. Откройте его под свежим сообщением.")
		return
	}
	t := entry.(*sessionMenuTicket)
	m := q.Message
	target := &t.target
	thread := m.ThreadID
	if thread == 0 {
		thread = generalProjectThread
	}
	private := target.project == nil && m.Chat.Type == "private" && strconv.FormatInt(m.Chat.ID, 10) == target.chat
	group := target.project != nil && m.Chat.Type == "supergroup" && m.Chat.IsForum &&
		m.Chat.ID == target.project.chat && thread == target.project.thread && b.projectDestinationCurrent(target)
	if (!private && !group) || strconv.FormatInt(q.From.ID, 10) != target.chat || m.SenderChat != nil ||
		!b.sameMiniPair(*target) || !b.now().Before(t.until) {
		toast("")
		return
	}
	toast("")
	send := func(text string, rows [][]InlineButton) {
		chat := target.chat
		thread := int64(0)
		if target.project != nil {
			if !b.projectDestinationCurrent(target) {
				return
			}
			chat, thread = strconv.FormatInt(target.project.chat, 10), projectSendThread(target.project.thread)
		}
		if !b.sameMiniPair(*target) {
			return
		}
		var markup *Markup
		if len(rows) != 0 {
			markup = &Markup{InlineKeyboard: rows}
		}
		_, _ = b.client(target.token).SendMessage(ctx, Send{ChatID: chat, ThreadID: thread, Text: text, Markup: markup,
			ReplyParameters: &ReplyParameters{MessageID: m.MessageID, AllowSendingWithoutReply: true}})
	}
	switch action {
	case "open":
		send("Что вы хотите сделать?", [][]InlineButton{
			{{Text: "Статус", CallbackData: b.sessionMenuAction(t, "status")}},
			{{Text: "Режим разрешений", CallbackData: b.sessionMenuAction(t, "mode")}},
			{{Text: "Модель", CallbackData: b.sessionMenuAction(t, "model")}},
		})
	case "status", "mode", "model":
		state, err := b.SessionMenu(ctx, t.ref.Machine, SessionMenuRequest{Session: t.ref.SessionID, Action: "status"})
		if err != nil {
			send("Не удалось получить состояние сессии.", nil)
			return
		}
		if action == "status" {
			send(fmt.Sprintf("%s · %s\nМодель — %s\nРазрешения — %s", state.Agent, state.Status, state.Model, state.Mode), nil)
			return
		}
		title, choices := "Выберите режим разрешений. Сейчас — "+state.Mode+".", state.Modes
		if action == "model" {
			title, choices = "Выберите модель. Сейчас — "+state.Model+". Переключение продолжит сессию с её историей.", state.Models
		}
		if len(choices) == 0 {
			send("Это действие сейчас недоступно для сессии.", nil)
			return
		}
		if action == "mode" && state.Agent == "Codex" {
			title += "\nНовый режим применяется при продолжении сессии."
		}
		selectTicket := &sessionMenuTicket{target: *target, ref: t.ref, until: b.now().Add(10 * time.Minute), action: action, choices: choices}
		var rows [][]InlineButton
		for i, choice := range choices {
			rows = append(rows, []InlineButton{{Text: choice.Label, CallbackData: b.sessionMenuAction(selectTicket, "pick"+strconv.Itoa(i))}})
		}
		send(title, rows)
	default:
		index, err := strconv.Atoi(strings.TrimPrefix(action, "pick"))
		if !strings.HasPrefix(action, "pick") || err != nil || index < 0 || index >= len(t.choices) {
			return
		}
		t.once.Do(func() {
			state, err := b.SessionMenu(ctx, t.ref.Machine, SessionMenuRequest{Session: t.ref.SessionID, Action: t.action, Value: t.choices[index].Value})
			if err != nil {
				send("Не удалось применить настройку. Если Claude или Codex ждёт ответа или ещё работает, сначала завершите текущий шаг и откройте меню снова.", nil)
				return
			}
			label := "Режим разрешений — " + state.Mode
			if t.action == "model" {
				label = "Сессия продолжена с моделью " + state.Model + "."
			}
			send(label, nil)
		})
	}
}

func (b *Bridge) serveHubSessionMenu(s Sender, w http.ResponseWriter, r *http.Request) {
	if !b.acceptsMini(s) || b.SessionMenu == nil {
		hubFail(w, errMiniPeer)
		return
	}
	var req SessionMenuRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil || req.Session == "" {
		hubFail(w, errHubBad("invalid session menu request"))
		return
	}
	state, err := b.SessionMenu(r.Context(), "", req)
	if err != nil {
		hubFail(w, errHubBad("session setting unavailable"))
		return
	}
	hubMiniAnswer(w, nil, state)
}

func (c HubClient) SessionMenu(ctx context.Context, req SessionMenuRequest) (SessionMenuState, error) {
	var state SessionMenuState
	err := c.call(ctx, http.MethodPost, HubSessionMenuPath, req, &state)
	return state, err
}
