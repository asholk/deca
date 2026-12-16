package telegram

import (
	"context"
	"errors"
	"html"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
)

var richInline = regexp.MustCompile("\\*\\*([^*\\r\\n]+)\\*\\*|\x60([^\x60\\r\\n]+)\x60|" +
	`\[([^\]\r\n]+)\]\((<https?://[^>\r\n]+>|https?://(?:[^\s()]|\([^\s()]*\))+)\)`)

func namedWebLink(label, raw string) string {
	u, err := url.Parse(strings.Trim(raw, "<>"))
	if err != nil || u.Host == "" || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") {
		return ""
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if ip, err := netip.ParseAddr(host); err == nil {
		ip = ip.Unmap()
		if !ip.IsGlobalUnicast() || ip.IsPrivate() || netip.MustParsePrefix("100.64.0.0/10").Contains(ip) {
			return ""
		}
	} else if !strings.Contains(host, ".") || strings.HasSuffix(host, ".localhost") ||
		strings.HasSuffix(host, ".local") || strings.HasPrefix(host, "127.") {
		return ""
	}
	return `<a href="` + html.EscapeString(u.String()) + `">` + Escape(label) + "</a>"
}

func renderInline(text string, rich bool) (string, bool) {
	var out strings.Builder
	end := 0
	linked := false
	for _, span := range richInline.FindAllStringSubmatchIndex(text, -1) {
		out.WriteString(Escape(text[end:span[0]]))
		raw := text[span[0]:span[1]]
		switch {
		case span[2] >= 0:
			inner, hasLink := renderInline(text[span[2]:span[3]], rich)
			linked = linked || hasLink
			if rich {
				out.WriteString("<b>" + inner + "</b>")
			} else {
				out.WriteString("**" + inner + "**")
			}
		case span[4] >= 0 && rich:
			out.WriteString("<code>" + Escape(text[span[4]:span[5]]) + "</code>")
		case span[6] >= 0 && (span[0] == 0 || !strings.ContainsRune("!\\", rune(text[span[0]-1]))):
			link := namedWebLink(text[span[6]:span[7]], text[span[8]:span[9]])
			if link != "" {
				out.WriteString(link)
				linked = true
			} else {
				out.WriteString(Escape(raw))
			}
		default:
			out.WriteString(Escape(raw))
		}
		end = span[1]
	}
	out.WriteString(Escape(text[end:]))
	return out.String(), linked
}

func richWords(text string) string {
	words, _ := renderInline(text, true)
	return words
}

func richFence(line string) string {
	trimmed := strings.TrimSpace(line)
	for _, marker := range []string{"```", "~~~"} {
		if strings.HasPrefix(trimmed, marker) {
			return marker
		}
	}
	return ""
}

// Old Telegram servers can reject rich messages. Use HTML with just the
// named links so a fallback delivers the same words without broken brackets.
func linkFallback(text, mode string) (string, string) {
	if mode != "" {
		return text, mode
	}
	lines := strings.Split(text, "\n")
	var fence string
	linked := false
	for i, line := range lines {
		marker := richFence(line)
		switch {
		case fence != "":
			lines[i] = Escape(line)
			if marker == fence {
				fence = ""
			}
		case marker != "":
			fence = marker
			lines[i] = Escape(line)
		default:
			formatted, found := renderInline(line, false)
			linked = linked || found
			lines[i] = formatted
		}
	}
	if linked {
		return strings.Join(lines, "\n"), "HTML"
	}
	return text, mode
}

// miniRichReply escapes the agent's HTML. Explicit named links are rendered
// as anchors while automatic entity detection remains off.
func miniRichReply(heading, text string) string {
	var out strings.Builder
	if heading != "" {
		out.WriteString("<h3>" + Escape(heading) + "</h3>")
	}
	var paragraph []string
	flush := func() {
		if len(paragraph) > 0 {
			out.WriteString("<p>" + strings.Join(paragraph, "<br>") + "</p>")
			paragraph = nil
		}
	}
	block, fence := "", ""
	for _, line := range strings.Split(text, "\n") {
		trimmed := strings.TrimSpace(line)
		marker := richFence(line)
		switch {
		case marker != "" && (block != "pre" || marker == fence):
			flush()
			if block == "pre" {
				out.WriteString("</pre>")
				block = ""
			} else {
				if block == "ul" {
					out.WriteString("</ul>")
				}
				out.WriteString("<pre>")
				block = "pre"
				fence = marker
			}
		case block == "pre":
			out.WriteString(Escape(line) + "\n")
		case strings.HasPrefix(trimmed, "- ") || strings.HasPrefix(trimmed, "* "):
			flush()
			if block != "ul" {
				out.WriteString("<ul>")
				block = "ul"
			}
			out.WriteString("<li>" + richWords(trimmed[2:]) + "</li>")
		default:
			if block == "ul" {
				out.WriteString("</ul>")
				block = ""
			}
			if label := strings.TrimLeft(trimmed, "#"); label != trimmed && strings.HasPrefix(label, " ") {
				flush()
				out.WriteString("<h4>" + richWords(strings.TrimSpace(label)) + "</h4>")
			} else if trimmed == "" {
				flush()
			} else {
				paragraph = append(paragraph, richWords(line))
			}
		}
	}
	flush()
	if block == "pre" {
		out.WriteString("</pre>")
	} else if block == "ul" {
		out.WriteString("</ul>")
	}
	return out.String()
}

func (c *Client) sendRichMessage(ctx context.Context, html string, send Send) (Message, error) {
	body := map[string]any{
		"chat_id": send.ChatID, "protect_content": send.ProtectContent, "disable_notification": send.DisableNotification,
		"rich_message": richInput(html),
	}
	if markup := send.resolvedMarkup(); markup != nil {
		body["reply_markup"] = markup
	}
	if send.ThreadID != 0 {
		body["message_thread_id"] = send.ThreadID
	}
	if send.ReplyParameters != nil {
		body["reply_parameters"] = send.ReplyParameters
	}
	var msg Message
	err := c.Call(ctx, "sendRichMessage", body, &msg)
	return msg, err
}

func richInput(html string) map[string]any {
	return map[string]any{"html": html, "skip_entity_detection": true}
}

func richRefused(err error) bool {
	var api *APIError
	return errors.As(err, &api) && (api.Code == http.StatusBadRequest || api.Code == http.StatusNotFound)
}

func (c *Client) editRichText(ctx context.Context, chat string, id int64, m Out) error {
	if err := c.Call(ctx, "editMessageText", map[string]any{
		"chat_id": chat, "message_id": id, "rich_message": richInput(m.RichHTML), "reply_markup": m.Markup,
	}, nil); !richRefused(err) || notModified(err) {
		return err
	}
	text, mode := linkFallback(m.Text, m.ParseMode)
	return c.EditText(ctx, chat, id, text, mode, m.Markup)
}
