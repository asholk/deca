package telegram

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

func topicSelector(chat, thread int64) string {
	return fmt.Sprintf("nexus_%d_%d", -chat, thread)
}

func (b *Bridge) historyTopic(state State, owner, selector string) (projectTopic, bool) {
	value, ok := strings.CutPrefix(selector, "nexus_")
	chatText, threadText, parent := strings.Cut(value, "_")
	chat, e1 := strconv.ParseInt(chatText, 10, 64)
	thread, e2 := strconv.ParseInt(threadText, 10, 64)
	if !ok || !parent || e1 != nil || e2 != nil || chat <= 0 || thread <= 0 || owner == "" {
		return projectTopic{}, false
	}
	project := state.Projects[topicKey(-chat, thread)]
	return project, project.Owner == owner && project.Binding != "" && project.Manager != "" && !state.privateAlfredSession(owner, project.Manager)
}

func (b *Bridge) serveTopicLaunch(w http.ResponseWriter, target PrivateTarget, state State, until int64, selector string) {
	project, ok := b.historyTopic(state, miniCacheOwner(target.token, target.chat, state.PairedAt), selector)
	if !ok || b.MiniHistory == nil {
		http.Error(w, "topic is not linked", http.StatusNotFound)
		return
	}
	selector = topicSelector(project.Chat, project.Thread)
	grant := signMiniGrant(target, state.PairedAt, "topic."+selector+"~"+project.Binding+"."+strconv.FormatInt(until, 10))
	history := sealMiniTicket(target, miniTicket{Grant: grant, Machine: project.ManagerMachine, Session: project.Manager, Title: project.Name})
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(map[string]any{"grant": grant, "read_only": true, "session": miniSession{Title: project.Name, History: history}})
}

func (b *Bridge) handleHistoryStart(ctx context.Context, m *Message) bool {
	command, selector, ok := strings.Cut(strings.TrimSpace(m.Text), " ")
	command, _, _ = strings.Cut(command, "@")
	if !ok || command != "/start" || !strings.HasPrefix(selector, "nexus_") {
		return false
	}
	target, auth := b.privateTarget(m)
	page := b.liveMiniPageURL()
	if !auth || page == nil || !b.gate(m) {
		return true
	}
	st := b.Store.Get()
	if _, ok := b.historyTopic(st, miniCacheOwner(target.token, target.chat, st.PairedAt), selector); !ok {
		return true
	}
	query := page.Query()
	query.Set("view", "menu")
	query.Set("topic", selector)
	query.Set("lang", b.Language)
	page.RawQuery = query.Encode()
	label := b.tr("Session history")
	b.alfredReply(target, label, &Markup{InlineKeyboard: [][]InlineButton{{{Text: label, WebApp: &WebAppInfo{URL: page.String()}}}}})
	return true
}

func (b *Bridge) postTopicHistory(ctx context.Context, token string, project projectTopic) {
	if b.liveMiniPageURL() == nil || b.MiniHistory == nil || project.Binding == "" || b.Store.Get().privateAlfredSession(project.Owner, project.Manager) {
		return
	}
	me, err := b.client(token).GetMe(ctx)
	if err != nil || me.Username == "" {
		return
	}
	query := url.Values{"start": []string{topicSelector(project.Chat, project.Thread)}}
	if me.HasMainWebApp {
		query = url.Values{"startapp": []string{topicSelector(project.Chat, project.Thread)}}
	}
	link := (&url.URL{Scheme: "https", Host: "t.me", Path: "/" + me.Username, RawQuery: query.Encode()}).String()
	label := b.tr("Session history")
	if _, err := b.client(token).SendMessage(ctx, Send{ChatID: strconv.FormatInt(project.Chat, 10), ThreadID: projectSendThread(project.Thread), Text: label,
		Markup: &Markup{InlineKeyboard: [][]InlineButton{{{Text: label, URL: link}}}}}); err != nil {
		b.Log.Warn("telegram: could not post history link", "err", err)
	}
}
