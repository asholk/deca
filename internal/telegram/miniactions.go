package telegram

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"time"
)

const questionChoice = "q:"

func isQuestionChoice(action string) bool {
	option, ok := strings.CutPrefix(action, questionChoice)
	n, err := strconv.Atoi(option)
	return ok && err == nil && n >= 0 && n < 4
}

func (b *Bridge) answerMiniQuestion(ref Ref, action string) error {
	if !b.questionCurrent(ref) || !isQuestionChoice(action) || ref.PromptID == "" || ref.Machine != "" || b.MiniAnswer == nil {
		return errors.New("no matching local question")
	}
	n, _ := strconv.Atoi(strings.TrimPrefix(action, questionChoice))
	return b.MiniAnswer(ref.SessionID, ref.PromptID, n)
}

const questionUnavailable = "That question is no longer available here. Open it in Caprock."

func (b *Bridge) questionCurrent(ref Ref) bool {
	return !ref.QuestionClosed && ref.At != 0 && b.now().Sub(time.UnixMilli(ref.At)) < replyOnceFor
}

func (b *Bridge) answerQuestionText(ref Ref, text string) error {
	if !b.questionCurrent(ref) || !ref.QuestionText || ref.PromptID == "" || ref.Machine != "" || b.MiniTextAnswer == nil {
		return errors.New("no matching local question")
	}
	return b.MiniTextAnswer(ref.SessionID, ref.PromptID, text)
}

func (b *Bridge) projectQuestionTarget(ref Ref) *PrivateTarget {
	token, owner, st, err := b.nexusOwner()
	if err != nil || ref.GroupChat == 0 || ref.ProjectBinding == "" {
		return nil
	}
	project := st.Projects[topicKey(ref.GroupChat, ref.ThreadID)]
	if project.Owner != owner || project.Binding != ref.ProjectBinding || !project.contains(ref.SessionID) || st.privateAlfredSession(owner, ref.SessionID) {
		return nil
	}
	if ref.Machine != "" && (project.Manager != ref.SessionID || project.ManagerMachine != ref.Machine) {
		return nil
	}
	return project.target(token, st.ChatID, ref.SessionID, ref.MessageID, b.now())
}

func (b *Bridge) handleProjectCallback(ctx context.Context, q *CallbackQuery, toast func(string)) {
	token, chat := b.Host.Bot()
	if chat == "" || q.From.IsBot || strconv.FormatInt(q.From.ID, 10) != chat {
		toast("")
		return
	}
	thread := q.Message.ThreadID
	if thread == 0 {
		thread = generalProjectThread
	}
	ref, ok := b.Store.projectRef(q.Message.Chat.ID, thread, q.Message.MessageID)
	if !ok || !b.questionCurrent(ref) || b.projectQuestionTarget(ref) == nil {
		toast(questionUnavailable)
		return
	}
	if arg, remote := strings.CutPrefix(q.Data, "h:"); remote && ref.HubDevice != "" {
		i, err := strconv.Atoi(arg)
		if err == nil && i >= 0 && i < len(ref.Actions) && isQuestionChoice(ref.Actions[i]) {
			b.hubPress(ref, arg, toast)
			return
		}
	} else if err := b.answerMiniQuestion(ref, q.Data); err == nil {
		b.markQuestionAnswered(ctx, token, strconv.FormatInt(ref.GroupChat, 10), ref)
		toast("Answered.")
		return
	}
	toast(questionUnavailable)
}

func (b *Bridge) markQuestionAnswered(ctx context.Context, token, chat string, ref Ref) {
	b.Store.finishQuestion(ref)
	_ = b.client(token).EditMarkup(ctx, chat, ref.MessageID, b.answeredSessionMarkup(token, chat, b.tr("✅ Answered"), ref))
}

func (b *Bridge) handlePrivateQuestionText(ctx context.Context, m *Message) bool {
	if m.Chat.Type != "private" || m.ReplyTo == nil || m.Text == "" || strings.HasPrefix(strings.TrimSpace(m.Text), "/") {
		return false
	}
	ref, ok := b.Store.Lookup(m.ReplyTo.MessageID)
	if !ok || !ref.QuestionText {
		return false
	}
	_, chat := b.Host.Bot()
	if m.From != nil && !m.From.IsBot && strconv.FormatInt(m.From.ID, 10) == chat && b.Host.ChatOn() {
		b.handleQuestionText(ctx, m, ref, nil)
	}
	return true
}

func (b *Bridge) handleQuestionText(ctx context.Context, m *Message, ref Ref, target *PrivateTarget) {
	token, chat := b.Host.Bot()
	if !b.questionCurrent(ref) || target != nil && b.projectQuestionTarget(ref) == nil {
		b.Out.Queue(Out{Target: target, ReplyTo: m.MessageID, Text: b.tr(questionUnavailable)})
		return
	}
	if ref.HubDevice != "" {
		b.queuePress(ref.HubDevice, HubPress{ID: ref.Remote, Action: ActQuestionText, Text: strings.TrimSpace(m.Text), Reply: m.MessageID})
		return
	}
	if err := b.answerQuestionText(ref, m.Text); err != nil {
		b.Out.Queue(Out{Target: target, ReplyTo: m.MessageID, Text: b.tr(questionUnavailable)})
		return
	}
	if target != nil {
		chat = strconv.FormatInt(ref.GroupChat, 10)
	}
	b.markQuestionAnswered(ctx, token, chat, ref)
}
