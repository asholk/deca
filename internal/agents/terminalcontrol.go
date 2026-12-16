package agents

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
)

// TerminalPrompt identifies interactive overlays that are absent from agent
// transcripts. The full terminal is available for layouts without a parser.
func (m *Manager) TerminalPrompt(id string) string {
	a, ok := m.Get(id)
	if !ok || a.ring == nil || a.Current() != id {
		return ""
	}
	a.telegramTerminalMu.Lock()
	defer a.telegramTerminalMu.Unlock()
	total := a.ring.r.Total()
	if a.telegramPromptBytes != total {
		a.telegramPromptBytes = total
		a.telegramPrompt = terminalPromptFromScreen(m.screen(a))
	}
	return a.telegramPrompt
}

func terminalPromptFromScreen(screen []string) string {
	fallback := ""
	for i := len(screen) - 1; i >= max(0, len(screen)-24); i-- {
		line := strings.ToLower(strings.TrimSpace(screen[i]))
		switch {
		case strings.HasPrefix(line, "allow codex to use "),
			strings.HasPrefix(line, "adding a new directory:"),
			strings.Contains(line, "yes, i trust this folder"):
			return line
		case strings.Contains(line, "enter to submit") && strings.Contains(line, "esc to cancel"):
			fallback = line
		}
	}
	return fallback
}

var terminalKeys = map[string]string{
	"enter": "\r", "tab": "\t", "backtab": "\x1b[Z", "escape": "\x1b", "space": " ", "backspace": "\x7f",
	"up": "\x1b[A", "down": "\x1b[B", "right": "\x1b[C", "left": "\x1b[D",
}

// TelegramTerminal reads an owned PTY and accepts input against the exact
// process and frame the owner saw. Text is bracketed paste, separate from Enter.
func (m *Manager) TelegramTerminal(id, frame, key, text string) (string, string, error) {
	a, ok := m.Get(id)
	if !ok || a.ring == nil || a.Current() != id {
		return "", "", errors.New("terminal is no longer available")
	}
	a.telegramTerminalMu.Lock()
	defer a.telegramTerminalMu.Unlock()
	current := func(screen string) string {
		cols, rows := a.size()
		return telegramTerminalFrame(id, a.PID(), a.StartedAt.UnixNano(), cols, rows, a.telegramTerminalRev, screen)
	}
	total := a.ring.r.Total()
	screen := strings.Join(m.screen(a), "\n")
	if key != "" || text != "" {
		if _, exited := a.Exited(); frame == "" || frame != current(screen) || a.Current() != id || exited {
			return "", "", errors.New("the terminal frame has changed")
		}
		input := terminalKeys[key]
		if text != "" && key == "" && len(text) <= 8192 && strings.IndexFunc(text, func(r rune) bool {
			return unicode.IsControl(r) && r != '\n' && r != '\t'
		}) < 0 {
			input = "\x1b[200~" + text + "\x1b[201~"
		}
		if input == "" || text != "" && key != "" {
			return "", "", errors.New("unsupported terminal input")
		}
		if a.ring.r.Total() != total && frame != current(strings.Join(m.screen(a), "\n")) {
			return "", "", errors.New("the terminal frame has changed")
		}
		a.telegramTerminalRev++
		if _, err := a.sess.Write([]byte(input)); err != nil {
			return "", "", err
		}
		a.TouchIO(time.Now())
	}
	if key != "" || text != "" {
		screen = strings.Join(m.screen(a), "\n")
	}
	return screen, current(screen), nil
}

// Repaints and invisible terminal sequences do not make a visible choice stale.
func telegramTerminalFrame(id string, pid int, started int64, cols, rows int, revision uint64, screen string) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s/%d/%d/%d/%d/%d\x00%s", id, pid, started, cols, rows, revision, screen)))
	return fmt.Sprintf("%x", sum[:16])
}
