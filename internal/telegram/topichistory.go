package telegram

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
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

func (b *Bridge) handleHistoryStart(_ context.Context, m *Message) bool {
	command, selector, ok := strings.Cut(strings.TrimSpace(m.Text), " ")
	command, _, _ = strings.Cut(command, "@")
	if !ok || command != "/start" || !strings.HasPrefix(selector, "nexus_") {
		return false
	}
	target, auth := b.privateTarget(m)
	if !auth || !b.gate(m) {
		return true
	}
	state := b.Store.Get()
	project, ok := b.historyTopic(state, miniCacheOwner(target.token, target.chat, state.PairedAt), selector)
	if ok {
		link := fmt.Sprintf("https://t.me/c/%d/%d", -project.Chat-1000000000000, project.Thread)
		b.alfredReply(target, b.tr("Open the Telegram topic"), &Markup{InlineKeyboard: [][]InlineButton{{{Text: b.tr("Open the Telegram topic"), URL: link}}}})
	}
	return true
}
