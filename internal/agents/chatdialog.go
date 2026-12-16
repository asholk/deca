package agents

import (
	"crypto/rand"
	"strconv"
	"strings"
	"time"
)

type TelegramDialog struct {
	ID, Question string
	Options      []string
}

type chatDialogMenu struct {
	signature  string
	question   string
	options    []string
	positions  []int
	nudgeFirst bool
	selected   int
}

type chatDialogState struct {
	menu     chatDialogMenu
	id       string
	answered bool
}

// Match known live menus. Transcript lists cannot opt into terminal input.
func readChatDialog(screen []string) chatDialogMenu {
	rows := make([]string, len(screen))
	for i, line := range screen {
		rows[i] = strings.TrimSpace(trimFrame(line))
	}
	for len(rows) > 0 && rows[len(rows)-1] == "" {
		rows = rows[:len(rows)-1]
	}
	for i := len(rows) - 1; i >= max(0, len(rows)-28); i-- {
		line := strings.ToLower(rows[i])
		switch {
		case strings.HasPrefix(line, "allow codex to use ") && strings.HasSuffix(line, "?"):
			return readCodexApproval(rows[i:])
		case strings.HasPrefix(line, "adding a new directory:"):
			return readClaudeDirectoryChoice(rows[i:])
		case line == "bash command":
			return readClaudeBashChoice(rows[i:])
		}
	}
	return chatDialogMenu{}
}

func readCodexApproval(rows []string) chatDialogMenu {
	footer := ""
	for i := len(rows) - 1; i >= 0; i-- {
		if rows[i] != "" {
			footer = strings.ToLower(rows[i])
			break
		}
	}
	if !strings.Contains(footer, "enter to submit") || !strings.Contains(footer, "esc to cancel") {
		return chatDialogMenu{}
	}
	want := []string{"Allow", "Allow for this session", "Always allow", "Cancel"}
	menu := chatDialogMenu{question: rows[0], selected: -1}
	var found []string
	for _, line := range rows[1:] {
		if strings.HasPrefix(line, "App: ") && len(found) == 0 {
			menu.question += "\n" + line
		}
		m := optionLine.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		i := len(found)
		if i >= len(want) || m[3] != strconv.Itoa(i+1) || !matchesApprovalLabel(m[4], want[i]) {
			return chatDialogMenu{}
		}
		if m[2] != "" {
			if menu.selected != -1 {
				return chatDialogMenu{}
			}
			menu.selected = i
		}
		found = append(found, strings.TrimSpace(m[4]))
	}
	if len(found) != len(want) || menu.selected < 0 {
		return chatDialogMenu{}
	}
	menu.signature = strings.Join(append([]string{menu.question}, found...), "\x00")
	menu.options = []string{"Разрешить один раз", "Разрешить для этой сессии", "Отменить"}
	menu.positions = []int{0, 1, 3}
	return menu
}

func matchesApprovalLabel(line, label string) bool {
	if label == "Allow" && strings.HasPrefix(line, "Allow for") {
		return false
	}
	return line == label || strings.HasPrefix(line, label+" ")
}

func readClaudeDirectoryChoice(rows []string) chatDialogMenu {
	footer := strings.ToLower(rows[len(rows)-1])
	if !strings.Contains(footer, "esc to exit") ||
		(!strings.Contains(footer, "enter to confirm") && !strings.Contains(footer, "to add it, press")) {
		return chatDialogMenu{}
	}
	directory := strings.TrimSpace(strings.TrimPrefix(rows[0], "Adding a new directory:"))
	for _, line := range rows[1:] {
		if directory != "" || line == "" {
			continue
		}
		if strings.HasPrefix(line, "/") || (len(line) > 3 && line[1] == ':' && (line[2] == '\\' || line[2] == '/')) {
			directory = line
		}
		break
	}
	name := strings.ReplaceAll(strings.TrimRight(directory, "\\/"), "\\", "/")
	name = name[strings.LastIndex(name, "/")+1:]
	if name == "" {
		return chatDialogMenu{}
	}

	menu := chatDialogMenu{selected: -1}
	decline := ""
	next := 0
	for _, line := range rows[1:] {
		marked := strings.HasPrefix(line, "❯") || strings.HasPrefix(line, "›")
		label := strings.ToLower(strings.TrimSpace(strings.TrimLeft(line, "❯›")))
		switch {
		case next == 0 && (label == "no, start without it" || label == "no, exit"):
			decline = label
		case next == 1 && label == "yes, add it":
		default:
			continue
		}
		if marked {
			if menu.selected != -1 {
				return chatDialogMenu{}
			}
			menu.selected = next
		}
		next++
	}
	if next != 2 || menu.selected < 0 {
		return chatDialogMenu{}
	}
	menu.signature = "claude-dir:" + directory + "\x00" + decline
	menu.question = "Разрешить Claude Code доступ к дополнительной папке «" + name + "» для этой сессии?"
	menu.options = []string{"Завершить запуск без доступа", "Разрешить доступ на эту сессию"}
	if decline == "no, start without it" {
		menu.options[0] = "Запустить без папки"
		menu.nudgeFirst = true
	}
	menu.positions = []int{0, 1}
	return menu
}

// A live Bash confirmation can survive the daemon that received its hook.
// Use the exact screen to recover one-time allow and deny without changing
// permissions for subsequent commands.
func readClaudeBashChoice(rows []string) chatDialogMenu {
	footer := strings.ToLower(rows[len(rows)-1])
	if !strings.HasPrefix(footer, "tab to amend") || !strings.Contains(footer, "esc to cancel") {
		return chatDialogMenu{}
	}
	opts, selected, first, ok := findMenu(rows)
	if !ok || len(opts) < 2 || !isPlainYes(opts[0].text) || !isNo(opts[len(opts)-1].text) ||
		first < 2 || rows[first-1] != "Do you want to proceed?" {
		return chatDialogMenu{}
	}
	description := strings.TrimSpace(rows[1])
	question := "Разрешить Claude Code выполнить команду Bash?"
	if description != "" && !strings.HasPrefix(description, "|") {
		question += "\n" + string([]rune(description)[:min(160, len([]rune(description)))])
	}
	return chatDialogMenu{
		signature: "claude-bash:" + strings.Join(rows[:first], "\x00") + "\x00" + opts[len(opts)-1].text,
		question:  question, selected: selected - 1,
		options:   []string{"Разрешить один раз", "Отклонить"},
		positions: []int{0, len(opts) - 1},
	}
}

func (m *Manager) currentChatDialog(a *Agent) *chatDialogState {
	state := &a.telegramChatDialog
	menu := readChatDialog(m.screen(a))
	if menu.signature == "" {
		*state = chatDialogState{}
	} else if menu.signature != state.menu.signature {
		*state = chatDialogState{menu: menu, id: "chatdlg:" + rand.Text()}
	} else {
		state.menu = menu
	}
	return state
}

func (m *Manager) TelegramDialog(id string) (TelegramDialog, bool) {
	a, ok := m.Get(id)
	if !ok || a.ring == nil || a.Current() != id {
		return TelegramDialog{}, false
	}
	a.telegramTerminalMu.Lock()
	defer a.telegramTerminalMu.Unlock()
	state := m.currentChatDialog(a)
	if state.id == "" {
		return TelegramDialog{}, false
	}
	if state.answered {
		return TelegramDialog{ID: state.id}, true
	}
	return TelegramDialog{ID: state.id, Question: state.menu.question, Options: state.menu.options}, true
}

func (m *Manager) AnswerTelegramDialog(id, prompt string, option int) error {
	a, ok := m.Get(id)
	if !ok || a.ring == nil || a.Current() != id {
		return ErrQuestionGone
	}
	a.telegramTerminalMu.Lock()
	defer a.telegramTerminalMu.Unlock()
	state := m.currentChatDialog(a)
	if state.id != prompt || state.answered || option < 0 || option >= len(state.menu.positions) {
		return ErrQuestionGone
	}
	position, selected := state.menu.positions[option], state.menu.selected
	waypoints := []int{position}
	if state.menu.nudgeFirst && position == 0 && selected == 0 {
		waypoints = []int{1, 0}
	}
	for _, target := range waypoints {
		for selected != target {
			next, key := selected+1, terminalKeys["down"]
			if selected > target {
				next, key = selected-1, terminalKeys["up"]
			}
			if _, err := a.sess.Write([]byte(key)); err != nil {
				return err
			}
			for i := 0; i < 12; i++ {
				time.Sleep(40 * time.Millisecond)
				state = m.currentChatDialog(a)
				if state.id != prompt || a.Current() != id {
					return ErrQuestionGone
				}
				if state.menu.selected != selected {
					break
				}
			}
			if state.menu.selected != next {
				return ErrQuestionGone
			}
			selected = next
		}
	}
	state = m.currentChatDialog(a)
	if state.id != prompt || state.menu.selected != position || a.Current() != id {
		return ErrQuestionGone
	}
	// Consume before writing. Retrying an uncertain Enter could answer a second dialog.
	state.answered = true
	a.telegramTerminalRev++
	_, err := a.sess.Write([]byte(terminalKeys["enter"]))
	return err
}
