package agents

import (
	"errors"
	"strings"
	"testing"
)

func codexApprovalLines(app string, selected int) []string {
	options := []string{"1. Allow            Run the tool and continue", "2. Allow for this session", "3. Always allow", "4. Cancel"}
	options[selected] = "› " + options[selected]
	return append(append([]string{"Allow Codex to use " + app + "?", "App: " + app}, options...), "enter to submit | esc to cancel")
}

func TestChatDialogReadsClaudeFolderAndRejectsCodexTranscript(t *testing.T) {
	want := readChatDialog([]string{"Adding a new directory: C:\\Users\\Alex\\caprock\\paste", "❯ No, start without it", "Yes, add it",
		"To add it, press ↓ to Yes, then Enter · To start without it, press ↓↑, then Enter · esc to exit"})
	if len(want.options) != 2 || !strings.Contains(want.question, "«paste»") || strings.Contains(want.question, "Users") {
		t.Fatalf("Claude directory choices = %+v", want)
	}
	rows := codexApprovalLines("DECA", 0)
	for _, stale := range [][]string{rows[:len(rows)-1], append(rows, "Working again")} {
		if readChatDialog(stale).signature != "" {
			t.Fatal("an ordinary or stale terminal transcript was actionable")
		}
	}
}

func TestChatDialogReadsWrappedClaudeStartup(t *testing.T) {
	rows := []string{"Adding a new directory:", "", `C:\Users\Example\caprock\paste`, "",
		"Security guide", "❯ No, exit", "Yes, add it", "", "enter to confirm · esc to exit"}
	menu := readChatDialog(rows)
	if len(menu.options) != 2 || menu.nudgeFirst || menu.selected != 0 ||
		!strings.Contains(menu.question, "«paste»") || strings.Contains(menu.question, "Users") ||
		menu.options[0] != "Завершить запуск без доступа" {
		t.Fatalf("Claude startup choice: %+v", menu)
	}
	rows[5], rows[6] = "No, exit", "❯ Yes, add it"
	if updated := readChatDialog(rows); updated.selected != 1 || updated.signature != menu.signature {
		t.Fatalf("Claude redraw changed dialog identity: %+v", updated)
	}
}

func TestChatDialogReadsClaudeBashApproval(t *testing.T) {
	rows := []string{"Bash command", "Find plugin changes", "", "| grep changes", "",
		"Do you want to proceed?", "❯ 1. Yes", "2. Yes, and don't ask again", "3. Yes, and switch to auto mode", "4. No", "",
		"tab to amend · ctrl+x r to report unwanted prompt · esc to cancel"}
	menu := readChatDialog(rows)
	if len(menu.options) != 2 || menu.positions[0] != 0 || menu.positions[1] != 3 ||
		menu.selected != 0 || !strings.Contains(menu.question, "Find plugin changes") {
		t.Fatalf("Claude Bash choice: %+v", menu)
	}
	rows[6], rows[9] = "1. Yes", "❯ 4. No"
	if updated := readChatDialog(rows); updated.selected != 3 || updated.signature != menu.signature {
		t.Fatalf("Claude redraw changed dialog identity: %+v", updated)
	}
	if readChatDialog(append(rows, "Claude is working")).signature != "" {
		t.Fatal("a completed command transcript was actionable")
	}
}

func TestChatDialogAnswersObservedCodexChoiceOnce(t *testing.T) {
	const session = "fixed-session-id"
	m, pty, _ := spawnOwned(t)
	show(t, m, diffed(0, codexApprovalLines("DECA", 0)...))
	dialog, ok := m.TelegramDialog(session)
	if !ok || len(dialog.Options) != 3 || !strings.Contains(dialog.Question, "DECA") {
		a, _ := m.Get(session)
		t.Fatalf("missing Codex choices: %+v, current=%q, screen=%q", dialog, a.Current(), m.screen(a))
	}
	show(t, m, diffed(7, codexApprovalLines("Other", 0)...))
	if err := m.AnswerTelegramDialog(session, dialog.ID, 0); !errors.Is(err, ErrQuestionGone) || pty.session.typed() != "" {
		t.Fatalf("a stale button sent input: %v, %q", err, pty.session.typed())
	}
	show(t, m, diffed(7, codexApprovalLines("DECA", 0)...))
	dialog, ok = m.TelegramDialog(session)
	if !ok {
		t.Fatal("updated dialog was not offered")
	}
	selected := 0
	pty.session.onWrite = func(key []byte) {
		if string(key) == "\x1b[B" {
			selected++
			show(t, m, diffed(7, codexApprovalLines("DECA", selected)...))
		}
	}
	if err := m.AnswerTelegramDialog(session, dialog.ID, 2); err != nil {
		t.Fatal(err)
	}
	if got := pty.session.typed(); got != strings.Repeat("\x1b[B", 3)+"\r" {
		t.Fatalf("unexpected navigation and confirmation: %q", got)
	}
	if err := m.AnswerTelegramDialog(session, dialog.ID, 2); !errors.Is(err, ErrQuestionGone) {
		t.Fatalf("a duplicate callback was accepted: %v", err)
	}
}
