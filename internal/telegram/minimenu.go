package telegram

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

const menuAuthorizationTTL = 30 * time.Minute

func (b *Bridge) miniInit(raw string, direct bool) (PrivateTarget, int64, bool) {
	values, err := url.ParseQuery(raw)
	if err != nil || len(values["hash"]) != 1 || (!direct && values.Get("query_id") == "") {
		return PrivateTarget{}, 0, false
	}
	token, chat := b.Host.Bot()
	state := b.Store.Get()
	now := b.now()
	auth, err := strconv.ParseInt(values.Get("auth_date"), 10, 64)
	if err != nil || token == "" || chat == "" || chat != state.ChatID || state.PairedAt == 0 || !b.Host.ChatOn() ||
		auth < state.PairedAt/1000 || auth <= now.Add(-menuAuthorizationTTL).Unix() || auth > now.Add(time.Minute).Unix() {
		return PrivateTarget{}, 0, false
	}
	var keys []string
	for key, value := range values {
		if len(value) != 1 || strings.ContainsAny(key, "=\r\n") || strings.ContainsAny(value[0], "\r\n") {
			return PrivateTarget{}, 0, false
		}
		if key != "hash" {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	var fields []string
	for _, key := range keys {
		fields = append(fields, key+"="+values.Get(key))
	}
	key := hmac.New(sha256.New, []byte("WebAppData"))
	_, _ = key.Write([]byte(token))
	mac := hmac.New(sha256.New, key.Sum(nil))
	_, _ = mac.Write([]byte(strings.Join(fields, "\n")))
	hash, err := hex.DecodeString(values.Get("hash"))
	if err != nil || !hmac.Equal(hash, mac.Sum(nil)) {
		return PrivateTarget{}, 0, false
	}
	var user struct {
		ID  int64 `json:"id"`
		Bot bool  `json:"is_bot"`
	}
	if json.Unmarshal([]byte(values.Get("user")), &user) != nil || user.Bot || user.ID <= 0 || strconv.FormatInt(user.ID, 10) != chat {
		return PrivateTarget{}, 0, false
	}
	return PrivateTarget{token: token, chat: chat, at: now}, auth, true
}

func (b *Bridge) menuInit(raw string) (PrivateTarget, int64, bool) {
	return b.miniInit(raw, false)
}

func (b *Bridge) serveMiniMenu(w http.ResponseWriter, r *http.Request, init, topic string, submit json.RawMessage) {
	values, _ := url.ParseQuery(init)
	launch := values.Get("start_param")
	direct := strings.HasPrefix(launch, "nexus_")
	if direct {
		topic = launch
	}
	target, auth, ok := b.miniInit(init, direct)
	if !ok {
		http.Error(w, "picker authorization expired", http.StatusUnauthorized)
		return
	}
	if submit != nil {
		if b.historyOnly() || topic != "" {
			http.Error(w, "send tasks in the private chat", http.StatusForbidden)
			return
		}
		var choice miniChoice
		if len(submit) > miniWebAppMax || json.Unmarshal(submit, &choice) != nil || choice.Choice == nil {
			http.Error(w, "invalid selection", http.StatusBadRequest)
			return
		}
		// The resulting bot message and queue submission outlive this HTTP request.
		if !b.pickMiniSession(context.WithoutCancel(r.Context()), target, choice, nil) {
			http.Error(w, "selection expired or another task is pending", http.StatusConflict)
			return
		}
		w.WriteHeader(http.StatusAccepted)
		return
	}
	state := b.Store.Get()
	until := min(auth+int64(menuAuthorizationTTL/time.Second), target.at.Add(menuAuthorizationTTL).Unix())
	if topic != "" {
		b.serveTopicLaunch(w, target, state, until, topic)
		return
	}
	grant := signMiniGrant(target, state.PairedAt, "menu."+strconv.FormatInt(until, 10))
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(map[string]any{"grant": grant, "read_only": b.historyOnly()})
}
