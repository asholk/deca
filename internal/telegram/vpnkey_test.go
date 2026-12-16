package telegram_test

import (
	"context"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/dspv/caprock/internal/telegram"
)

const fakeVPNProfile = "ss://2022-blake3-aes-256-gcm:sample%2Bvalue%2F%3D@46.8.124.192:8444#fixture"

func TestVPNKeyOnlyInPairedDM(t *testing.T) {
	h := newHost()
	h.chat = "777"
	h.chatOn = true
	var count atomic.Int32
	s := newStand(t, h, func(b *telegram.Bridge) {
		b.VPNIssue = func(_ context.Context, id int64) (string, error) {
			if id <= 0 {
				t.Error("bad request ID")
			}
			count.Add(1)
			return fakeVPNProfile, nil
		}
	})
	s.bot.Say(778, "Other", "/vpnkey")
	s.bot.SayIn(777, "supergroup", "Owner", "/vpnkey", 0)
	s.bot.Say(777, "Owner", "/vpnkey")
	m := s.message(1)
	if count.Load() != 1 || m.ChatID != "777" || m.Protected || !strings.Contains(m.Text, strings.Split(fakeVPNProfile, "#")[0]) || len(m.Buttons) != 5 || m.Buttons[0] != "copy:"+strings.Split(fakeVPNProfile, "#")[0]+"#VPN%208444" || m.ReplyTo == 0 {
		t.Fatal("wrong issuer use or disclosure boundary")
	}
	for _, link := range []string{"https://apps.apple.com/app/id6596777532", "https://play.google.com/store/apps/details?id=app.hiddify.com", "https://github.com/hiddify/hiddify-app/releases/latest"} {
		if !strings.Contains(m.Text, link) {
			t.Fatalf("missing forwardable URL: %s", link)
		}
	}
	if strings.Contains(s.logs.String(), fakeVPNProfile) {
		t.Fatal("secret in logs")
	}
}

func TestVPNKeyTopicRepliesWithoutDisclosingKey(t *testing.T) {
	h := newHost()
	h.chat = "777"
	h.chatOn = true
	var calls atomic.Int32
	s := newStand(t, h, func(b *telegram.Bridge) {
		b.VPNIssue = func(_ context.Context, id int64) (string, error) {
			if id <= 1<<52 {
				t.Error("group request reused the private ID range")
			}
			calls.Add(1)
			return fakeVPNProfile, nil
		}
	})
	const forum = -10012345
	s.bot.SayForum(forum, 4, 778, "/vpnkey")
	s.bot.SayForum(forum, 4, 777, "/vpnhelp")
	s.bot.SayForum(forum, 4, 777, "/vpnkey")
	help, private, topic := s.message(1), s.message(2), s.message(3)
	if calls.Load() != 1 || help.ChatID != "-10012345" || len(help.Buttons) != 4 ||
		!strings.Contains(help.Text, "IPv4 only") || !strings.Contains(help.Text, "443") || strings.Contains(help.Text, fakeVPNProfile) ||
		private.ChatID != "777" || private.ReplyTo != 0 || !strings.Contains(private.Text, strings.Split(fakeVPNProfile, "#")[0]) ||
		len(private.Buttons) != 5 || private.Buttons[0] != "copy:"+strings.Split(fakeVPNProfile, "#")[0]+"#VPN%208444" ||
		topic.ChatID != "-10012345" || topic.ReplyTo == 0 || strings.Contains(topic.Text, fakeVPNProfile) ||
		len(topic.Buttons) != 4 {
		t.Fatal("wrong help, private delivery or public confirmation")
	}
	if strings.Contains(s.logs.String(), fakeVPNProfile) {
		t.Fatal("secret in logs")
	}
}

func TestVPNKeyPeerMustMatchPinnedHolder(t *testing.T) {
	h := newHost()
	b := telegram.New(h, t.TempDir(), nil)
	b.VPNIssuerPeer = "holder-fingerprint"
	n := 0
	b.VPNIssueLocal = func(_ context.Context, id int64) (string, error) { n++; return fakeVPNProfile, nil }
	cases := []struct {
		key  string
		id   int64
		want bool
	}{{"", 4, false}, {"other", 4, false}, {"holder-fingerprint", 0, false}, {"holder-fingerprint", 4, true}}
	for _, v := range cases {
		c := link(b, telegram.Sender{Key: v.key})
		text, err := c.IssueVPNKey(context.Background(), v.id)
		if (err == nil) != v.want || (text == fakeVPNProfile) != v.want {
			t.Fatal("peer boundary failed")
		}
	}
	if n != 1 {
		t.Fatal("invalid request reached the issuer")
	}
}

func TestVPNKeyPrimaryAndNewUseDistinctIssuers(t *testing.T) {
	h := newHost()
	h.chat = "777"
	h.chatOn = true
	const mobile = "ss://2022-blake3-aes-256-gcm:sample@46.8.124.192:443#mobile"
	var reads, mints atomic.Int32
	s := newStand(t, h, func(b *telegram.Bridge) {
		b.VPNIssuePrimary = func(context.Context) (string, error) { reads.Add(1); return mobile, nil }
		b.VPNIssue = func(_ context.Context, id int64) (string, error) {
			if id <= 0 {
				t.Error("missing message ID")
			}
			mints.Add(1)
			return fakeVPNProfile, nil
		}
	})
	s.bot.Say(778, "Other", "/vpnkey")
	s.bot.Say(777, "Owner", "/vpnmobile")
	m := s.message(1)
	if reads.Load() != 1 || mints.Load() != 0 || m.Protected || m.ChatID != "777" || !strings.Contains(m.Text, mobile) || m.Buttons[0] != "copy:"+mobile {
		t.Fatal("primary leaked or minted a key")
	}
	s.bot.Say(777, "Owner", "/vpnkey iPhone Алекс #1")
	m = s.message(2)
	if reads.Load() != 1 || mints.Load() != 1 || !strings.Contains(m.Text, strings.Split(fakeVPNProfile, "#")[0]) || strings.Contains(m.Text, mobile) {
		t.Fatal("new command did not use independent issuer")
	}
	u, err := url.Parse(strings.TrimPrefix(m.Buttons[0], "copy:"))
	if err != nil || u.Fragment != "iPhone Алекс #1" || u.Port() != "8444" || !strings.HasPrefix(m.Buttons[0], "copy:"+strings.Split(fakeVPNProfile, "#")[0]+"#") {
		t.Fatal("named profile was not encoded")
	}
	s.bot.Say(777, "Owner", "/vpnkey "+strings.Repeat("x", 41))
	if invalid := s.message(3); mints.Load() != 1 || !strings.Contains(invalid.Text, "40 символов") {
		t.Fatal("invalid name reached issuer")
	}
	s.bot.Say(777, "Owner", "/vpnkey")
	if fresh := s.message(4); mints.Load() != 2 || fresh.Buttons[0] != "copy:"+strings.Split(fakeVPNProfile, "#")[0]+"#VPN%208444" {
		t.Fatal("bare command did not mint")
	}
	if strings.Contains(s.logs.String(), mobile) || strings.Contains(s.logs.String(), fakeVPNProfile) {
		t.Fatal("credential reached logs")
	}
}

func TestVPNKeyPrimaryDoesNotFallBackOrSendWrongPort(t *testing.T) {
	h := newHost()
	h.chat = "777"
	h.chatOn = true
	var mints atomic.Int32
	s := newStand(t, h, func(b *telegram.Bridge) {
		b.VPNIssuePrimary = func(context.Context) (string, error) { return fakeVPNProfile, nil }
		b.VPNIssue = func(context.Context, int64) (string, error) { mints.Add(1); return fakeVPNProfile, nil }
	})
	s.bot.Say(777, "Owner", "/vpnmobile")
	m := s.message(1)
	if mints.Load() != 0 || strings.Contains(m.Text, strings.Split(fakeVPNProfile, "#")[0]) || !strings.Contains(m.Text, "Не удалось") {
		t.Fatal("wrong-port primary was exposed or minted fallback")
	}
}

func TestVPNLinkReadsExistingPortAndNeverMints(t *testing.T) {
	h := newHost()
	h.chat, h.chatOn = "777", true
	var reads, mints atomic.Int32
	code := strings.Replace(fakeVPNProfile, ":8444", ":18443", 1)
	s := newStand(t, h, func(b *telegram.Bridge) {
		b.VPNLookupPort = func(_ context.Context, port int) (string, error) {
			reads.Add(1)
			return code, nil
		}
		b.VPNIssue = func(context.Context, int64) (string, error) {
			mints.Add(1)
			return fakeVPNProfile, nil
		}
	})
	const forum = -10012345
	s.bot.SayForum(forum, 4, 778, "/vpnlink 18443")
	s.bot.SayForum(forum, 4, 777, "/vpnlink 18443 Катя")
	dm, topic := s.message(1), s.message(2)
	raw := strings.Split(code, "#")[0]
	if dm.ChatID != "777" || !strings.Contains(dm.Text, raw+"#%D0%9A%D0%B0%D1%82%D1%8F") ||
		topic.ChatID != "-10012345" || strings.Contains(topic.Text, "ss://") || reads.Load() != 1 {
		t.Fatal("existing link not rebuilt safely")
	}
	s.bot.Say(777, "Owner", "/vpnlink 18444")
	if m := s.message(3); strings.Contains(m.Text, "ss://") || !strings.Contains(m.Text, "Не удалось") {
		t.Fatal("wrong port link delivered")
	}
	s.bot.Say(777, "Owner", "/vpnlink 22")
	if m := s.message(4); !strings.Contains(m.Text, "Укажите порт") || reads.Load() != 2 || mints.Load() != 0 {
		t.Fatal("invalid port reached issuer or lookup minted a key")
	}
}
