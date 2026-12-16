package telegram

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	vpnIOSURL      = "https://apps.apple.com/app/id6596777532"
	vpnAndroidURL  = "https://play.google.com/store/apps/details?id=app.hiddify.com"
	vpnDesktopURL  = "https://github.com/hiddify/hiddify-app/releases/latest"
	vpnInstallText = "Скачать Hiddify:\n" +
		"iPhone / iPad: " + vpnIOSURL + "\n" +
		"Android: " + vpnAndroidURL + "\n" +
		"Windows / macOS: " + vpnDesktopURL + "\n\n" +
		"Скопируйте ключ целиком. В Hiddify нажмите «+» → «Из буфера обмена» → «Подключиться»."
)

const vpnMobileTroubleshooting = "Если Hiddify обрывается на LTE/5G:\n" +
	"1. Выключите Wi-Fi и проверьте, что выбран профиль на 443 из /vpnmobile. Не правьте порт вручную.\n" +
	"2. В Hiddify откройте «Настройки → DNS → Стратегия удалённого DNS», если этот пункт есть. Попробуйте IPv4 only и переподключитесь. Если не помогло, верните прежнее значение.\n" +
	"3. Откройте сайт в браузере, затем проверьте Telegram или длинный ответ ChatGPT. Повторите отдельно по Wi-Fi. Задержка в Hiddify измеряется через HTTP и не равна обычному пингу.\n" +
	"4. Если обрыв повторится, запишите время, версию Hiddify и одну строку ошибки из «Журнала», без ссылки ss:// и ключа."

func vpnInstallButtons() *Markup {
	return &Markup{InlineKeyboard: [][]InlineButton{
		{{Text: "iPhone / iPad", URL: vpnIOSURL},
			{Text: "Android", URL: vpnAndroidURL}},
		{{Text: "Windows", URL: vpnDesktopURL},
			{Text: "macOS", URL: vpnDesktopURL}},
	}}
}

// handleVPNKey consumes service commands before any agent or project routing.
// The paired owner can request a key from a forum topic; only the private
// paired chat may receive the credential itself.
func (b *Bridge) handleVPNKey(ctx context.Context, m *Message) bool {
	words := strings.Fields(m.Text)
	if len(words) == 0 {
		return false
	}
	parts := strings.SplitN(words[0], "@", 2)
	command := strings.ToLower(parts[0])
	if command != "/vpnkey" && command != "/vpnmobile" && command != "/vpnhelp" && command != "/vpnlink" {
		return false
	}
	if m.MessageID <= 0 || b.staleMessage(m) || forwarded(m) || m.ViaBot != nil || m.SenderChat != nil {
		return true
	}

	token, owner := b.Host.Bot()
	if token == "" || owner == "" || !b.Host.ChatOn() || m.From == nil || m.From.IsBot ||
		strconv.FormatInt(m.From.ID, 10) != owner {
		return true
	}
	if len(parts) == 2 && !strings.EqualFold(parts[1], b.Store.Get().BotUsername) {
		return true
	}
	_, private := b.privateTarget(m)
	if !private && (m.Chat.Type != "supergroup" || !m.Chat.IsForum || m.Chat.ID >= 0) {
		return true
	}
	topicReply := Send{ChatID: strconv.FormatInt(m.Chat.ID, 10), ThreadID: projectSendThread(m.ThreadID),
		DisableNotification: true, DisablePreview: true,
		ReplyParameters: &ReplyParameters{MessageID: m.MessageID, AllowSendingWithoutReply: true}}
	mobile := command == "/vpnmobile"
	if command == "/vpnhelp" || (mobile && len(words) != 1) {
		topicReply.Text = "Новый ключ: /vpnkey. Чтобы задать имя, напишите, например, /vpnkey iPhone Алекс. Новый профиль получит отдельный порт. Существующий профиль на 443: /vpnmobile. Пересобрать ссылку без нового ключа: /vpnlink 18443 или /vpnlink 18443 Имя. Ключи приходят только в личку.\n\n" + vpnInstallText + "\n\n" + vpnMobileTroubleshooting
		topicReply.Markup = vpnInstallButtons()
		_, _ = b.client(token).SendMessage(ctx, topicReply)
		return true
	}
	lookup := command == "/vpnlink"
	nameWords := words[1:]
	port := 0
	if lookup {
		if len(nameWords) > 0 {
			v, err := strconv.Atoi(nameWords[0])
			if err == nil && v >= 18441 && v <= 18448 && nameWords[0] == strconv.Itoa(v) {
				port = v
			}
		}
		if port == 0 {
			topicReply.Text = "Укажите порт существующего профиля, например: /vpnlink 18443 Имя. Профиль на 443: /vpnmobile."
			_, _ = b.client(token).SendMessage(ctx, topicReply)
			return true
		}
		nameWords = nameWords[1:]
	}
	name := strings.Join(nameWords, " ")
	if !mobile && (!utf8.ValidString(name) || utf8.RuneCountInString(name) > 40 || strings.IndexFunc(name, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) }) >= 0) {
		topicReply.Text = "Имя профиля должно быть не длиннее 40 символов и без невидимых знаков. Например: /vpnkey iPhone Алекс."
		_, _ = b.client(token).SendMessage(ctx, topicReply)
		return true
	}
	var key string
	if lookup && b.VPNLookupPort != nil {
		qctx, cancel := context.WithTimeout(ctx, 25*time.Second)
		result, err := b.VPNLookupPort(qctx, port)
		cancel()
		if err == nil && validVPNProfile(result) {
			u, _ := url.Parse(result)
			if u.Port() == strconv.Itoa(port) {
				key = withVPNProfileName(result, name, u.Port())
			}
		}
	} else if mobile && b.VPNIssuePrimary != nil {
		qctx, cancel := context.WithTimeout(ctx, 25*time.Second)
		result, err := b.VPNIssuePrimary(qctx)
		cancel()
		if err == nil && validVPNProfile(result) {
			u, _ := url.Parse(result)
			if u.Port() == "443" {
				key = result
			}
		}
	} else if !mobile && !lookup && b.VPNIssue != nil {
		request := m.MessageID
		if !private {
			// A forum's message IDs can collide with private and other group IDs.
			// Use a stable, separate range to preserve issuer retry semantics.
			sum := sha256.Sum256(fmt.Appendf(nil, "%d:%d", m.Chat.ID, m.MessageID))
			request = int64(binary.BigEndian.Uint64(sum[:8])&((1<<52)-1) | 1<<52)
		}
		qctx, cancel := context.WithTimeout(ctx, 25*time.Second)
		result, err := b.VPNIssue(qctx, request)
		cancel()
		if err == nil && validVPNProfile(result) {
			u, _ := url.Parse(result)
			key = withVPNProfileName(result, name, u.Port())
		}
	}
	if liveToken, liveOwner := b.Host.Bot(); liveToken != token || liveOwner != owner || !b.Host.ChatOn() {
		return true
	}
	if key == "" {
		topicReply.Text = "Не удалось выдать ключ. Повторите ту же команду позже."
		if lookup {
			topicReply.Text = "Не удалось собрать ссылку: проверьте порт действующего профиля. Новый ключ не создавался."
		}
		_, _ = b.client(token).SendMessage(ctx, topicReply)
		return true
	}
	markup := vpnInstallButtons()
	if len(key) <= 256 {
		copyRow := []InlineButton{{Text: "Скопировать ключ", CopyText: &CopyTextButton{Text: key}}}
		markup.InlineKeyboard = append([][]InlineButton{copyRow}, markup.InlineKeyboard...)
	}
	dm := Send{ChatID: owner, Text: "<code>" + Escape(key) + "</code>\n\n" + vpnInstallText,
		ParseMode: "HTML", Markup: markup, DisableNotification: true, DisablePreview: true}
	if private {
		dm.ReplyParameters = topicReply.ReplyParameters
	}
	if lookup {
		dm.Text += "\n\nСсылка пересобрана. Ключ и порт не изменились."
	} else if !mobile {
		dm.Text += "\n\nЭтот профиль на отдельном порту; работа на LTE/5G не проверена. Для прежнего профиля на 443 отправьте /vpnmobile."
	}
	// Never queue, persist or log the credential or a Telegram error that could echo it.
	_, err := b.client(token).SendMessage(ctx, dm)
	if !private {
		topicReply.Text = "Ключ отправил в личку.\n\n" + vpnInstallText
		if err != nil {
			topicReply.Text = "Не удалось доставить ключ в личку. Откройте личный чат с ботом и повторите команду."
		}
		topicReply.Markup = vpnInstallButtons()
		_, _ = b.client(token).SendMessage(ctx, topicReply)
	}
	return true
}

func withVPNProfileName(profile, name, port string) string {
	if name == "" {
		name = "VPN " + port
	}
	// Keep the issuer's userinfo encoding byte-for-byte.
	raw, _, _ := strings.Cut(profile, "#")
	return raw + "#" + (&url.URL{Fragment: name}).EscapedFragment()
}

func validVPNProfile(s string) bool {
	if len(s) > 2048 || strings.ContainsAny(s, "\r\n\t ") {
		return false
	}
	u, err := url.Parse(s)
	if err != nil || u.Scheme != "ss" || u.Hostname() != "46.8.124.192" || u.User == nil || u.RawQuery != "" {
		return false
	}
	n, err := strconv.ParseUint(u.Port(), 10, 16)
	_, password := u.User.Password()
	return err == nil && n > 0 && password && strings.HasPrefix(u.User.Username(), "2022-blake3-")
}

const HubVPNKeyPath = "/v1/telegram/hub/vpn-key"

type vpnKeyRequest struct {
	ID int64 `json:"id"`
}
type vpnKeyReply struct {
	Profile string `json:"profile"`
}

func serveHubVPNKey(h Hub, s Sender, w http.ResponseWriter, r *http.Request) {
	b, ok := h.(*Bridge)
	if !ok || s.Key == "" || s.Key != b.VPNIssuerPeer || b.VPNIssueLocal == nil {
		hubFail(w, errMiniPeer)
		return
	}
	var req vpnKeyRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || req.ID <= 0 {
		hubFail(w, errHubBad("invalid request ID"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	key, err := b.VPNIssueLocal(ctx, req.ID)
	if err != nil || !validVPNProfile(key) {
		hubMiniAnswer(w, errors.New("VPN issuer failed"), nil)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	hubMiniAnswer(w, nil, vpnKeyReply{Profile: key})
}

func (c HubClient) IssueVPNKey(ctx context.Context, id int64) (string, error) {
	var out vpnKeyReply
	if err := c.call(ctx, http.MethodPost, HubVPNKeyPath, vpnKeyRequest{ID: id}, &out); err != nil {
		return "", errors.New("VPN issuer unavailable")
	}
	return out.Profile, nil
}
