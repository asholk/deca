package telegram

import "strings"

// MiniCodexQuestion is the notice for a live Codex TUI-only question.
const MiniCodexQuestion = "Codex is waiting for your answer. Open the session to respond."

// DeliverMiniResult keeps the result's original reply destination. When a
// holder posts for another computer, it supplies the session and machine
// labels it showed in the picker.
func (b *Bridge) DeliverMiniResult(m Out, ref Ref, done func(error)) {
	if m.Target.project != nil {
		m.Markup = projectResultMarkup(m.Markup)
	}
	if m.Target.holder == "" {
		m = b.miniResultMessage(m, ref)
	}
	b.Deliver(m, ref, done)
}

func (b *Bridge) miniResultMessage(m Out, ref Ref) Out {
	m = b.sessionMenuButton(m, ref)
	m.AllowMissingReply = true
	if m.Text == MiniTerminalInput {
		m.Text, m.ParseMode = b.tr(MiniTerminalInput), ""
	}
	if m.Target != nil && (m.Target.project != nil || m.Target.alfredPrivate) {
		if m.Text == MiniCodexQuestion {
			m.Text, m.ParseMode = b.tr(MiniCodexQuestion), ""
		} else if m.ParseMode == "HTML" {
			// Technical alerts from older linked computers start with their
			// source and then a status. Only the status belongs in a topic.
			_, body, found := strings.Cut(m.Text, "\n")
			line, _, _ := strings.Cut(body, "\n")
			if found && (strings.HasPrefix(line, "✅ <b>") || strings.HasPrefix(line, "⚠️ <b>") ||
				strings.HasPrefix(line, "⏳ <b>") || strings.HasPrefix(line, "❓ <b>")) {
				m.Text = line
			}
		}
		if m.ParseMode == "" {
			m.RichHTML = miniRichReply("", m.Text)
		}
		return m
	}
	header := b.miniOrigin(ref)
	if m.ParseMode == "HTML" {
		header = "<b>" + Escape(header) + "</b>"
		if m.Text == MiniCodexQuestion {
			m.Text = b.technicalCard(m.Text)
		} else {
			m.Text = b.signTechnicalHTML(m.Text)
		}
	} else if m.Markup == nil {
		m.RichHTML = miniRichReply(header, m.Text)
	}
	m.Text = header + "\n\n" + m.Text
	return m
}

func projectResultMarkup(markup *Markup) *Markup {
	if markup == nil {
		return nil
	}
	var result Markup
	for _, row := range markup.InlineKeyboard {
		var options []InlineButton
		for _, option := range row {
			if option.URL != "" || isQuestionChoice(option.CallbackData) {
				options = append(options, option)
			}
		}
		if len(options) > 0 {
			result.InlineKeyboard = append(result.InlineKeyboard, options)
		}
	}
	if len(result.InlineKeyboard) == 0 {
		return nil
	}
	return &result
}

func (b *Bridge) miniOrigin(ref Ref) string {
	title := strings.Join(strings.Fields(NexusDisplayName(ref.SessionTitle)), " ")
	if title == "" {
		title = clipBytes(ref.SessionID, 16)
	}
	header := b.tr("📍 Session · ") + clipBytes(title, 70)
	if machine := strings.Join(strings.Fields(ref.MachineName), " "); machine != "" {
		header += " · " + clipBytes(machine, 24)
	}
	return header
}
