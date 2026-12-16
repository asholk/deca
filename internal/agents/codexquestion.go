package agents

import (
	"crypto/sha256"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dspv/caprock/internal/narrate"
)

var (
	codexQuestionHeading = regexp.MustCompile(`^Questions? [1-9][0-9]*/[1-9][0-9]*(?: \([^)]*\))?(?: · auto-resolves in .+)?$`)
	codexQuestionOption  = regexp.MustCompile(`^(›\s*)?([1-9])\.\s+(.+)$`)
	codexClippedOptions  = regexp.MustCompile(`(?i)^option [1-9][0-9]*/[1-9][0-9]*(?:\s|$)`)
)

// CodexTerminalQuestion contains only the recognizable parts of Codex's
// question overlay. PromptID stays stable while that overlay is visible.
type CodexTerminalQuestion struct {
	PromptID string
	Question string
	Options  []string

	signature string
}

type codexQuestionState struct {
	mu         sync.Mutex
	bytes      uint64
	cols, rows int
	waiting    bool
	answered   string
	question   CodexTerminalQuestion
}

// CodexQuestionPending reads the live TUI Caprock owns. Codex does not
// persist the interactive question overlay in its rollout.
func (m *Manager) CodexQuestionPending(id string) bool {
	_, waiting := m.CodexQuestion(id)
	return waiting
}

func (m *Manager) CodexQuestion(id string) (CodexTerminalQuestion, bool) {
	a, ok := m.Get(id)
	if !ok || a.Kind != AgentCodex || a.ring == nil {
		return CodexTerminalQuestion{}, false
	}
	state := &a.codexQuestion
	state.mu.Lock()
	defer state.mu.Unlock()
	m.refreshCodexQuestion(a)
	return state.question, state.waiting
}

// refreshCodexQuestion is called with the agent's question lock held.
func (m *Manager) refreshCodexQuestion(a *Agent) {
	state := &a.codexQuestion
	total := a.ring.r.Total()
	cols, rows := a.size()
	if total != state.bytes || cols != state.cols || rows != state.rows {
		state.bytes, state.cols, state.rows = total, cols, rows
		state.readScreen(m.screen(a))
	}
}

func (s *codexQuestionState) readScreen(screen []string) {
	heading, footer := codexQuestionBounds(screen)
	s.waiting = heading >= 0
	previous := s.question
	s.question = CodexTerminalQuestion{}
	if !s.waiting {
		return
	}
	words, options := parseCodexQuestion(screen[heading : footer+1])
	if words == "" {
		return
	}
	sum := sha256.Sum256([]byte(words + "\x00" + strings.Join(options, "\x00")))
	fingerprint := fmt.Sprintf("%x", sum[:8])
	prompt := previous.PromptID
	if previous.signature != fingerprint {
		prompt = fmt.Sprintf("codex:%d:%s", s.bytes, fingerprint)
	}
	s.question = CodexTerminalQuestion{PromptID: prompt, Question: words, Options: options, signature: fingerprint}
}

func codexQuestionOnScreen(screen []string) bool {
	heading, _ := codexQuestionBounds(screen)
	return heading >= 0
}

func codexQuestionBounds(screen []string) (int, int) {
	for i := len(screen) - 1; i >= max(0, len(screen)-24); i-- {
		row := strings.TrimSpace(screen[i])
		if row == "" {
			continue
		}
		footer := strings.ToLower(row)
		if !strings.Contains(footer, "enter to submit answer") &&
			!strings.Contains(footer, "enter to submit all") &&
			!strings.Contains(footer, "tab or esc to clear notes") &&
			!(strings.Contains(footer, "tab to add notes") && strings.Contains(footer, "esc to interrupt")) {
			return -1, -1
		}
		for h := i - 1; h >= max(0, i-23); h-- {
			if codexQuestionHeading.MatchString(strings.TrimSpace(screen[h])) {
				return h, i
			}
		}
		return -1, -1
	}
	return -1, -1
}

// parseCodexQuestion accepts only a single numbered list in the options
// focus. Other overlays may be reported as waiting, with terminal fallback.
func parseCodexQuestion(rows []string) (string, []string) {
	if len(rows) < 4 {
		return "", nil
	}
	head, foot := strings.TrimSpace(rows[0]), strings.ToLower(rows[len(rows)-1])
	if !(head == "Question 1/1" || head == "Question 1/1 (1 unanswered)") ||
		!strings.Contains(foot, "tab to add notes") || !strings.Contains(foot, "enter to submit answer") ||
		codexClippedOptions.MatchString(strings.TrimSpace(foot)) {
		return "", nil
	}
	var words, options []string
	selected := 0
	for _, line := range rows[1 : len(rows)-1] {
		line = strings.TrimSpace(line)
		if codexClippedOptions.MatchString(line) {
			return "", nil
		}
		if match := codexQuestionOption.FindStringSubmatch(line); match != nil {
			label := strings.TrimSpace(match[3])
			// A partial list, an Other row or a clipped label is ambiguous.
			if match[2] != strconv.Itoa(len(options)+1) || label == "" || strings.HasSuffix(label, "…") ||
				strings.EqualFold(label, "Other") || strings.Contains(strings.ToLower(label), "provide a different answer") {
				return "", nil
			}
			options = append(options, label)
			if match[1] != "" {
				selected++
			}
		} else if len(options) == 0 && line != "" {
			words = append(words, line)
		}
	}
	if len(words) == 0 || len(options) < 2 || len(options) > 4 || selected != 1 {
		return "", nil
	}
	return strings.Join(words, "\n"), options
}

// AnswerCodexQuestion rechecks the latest question before applying one
// digit. Codex commits that digit on a single-question options overlay
// (openai/codex, request_user_input/mod.rs, Focus::Options numeric key).
func (m *Manager) AnswerCodexQuestion(id, prompt string, option int) error {
	a, ok := m.Get(id)
	if !ok || a.Kind != AgentCodex || a.ring == nil {
		return ErrQuestionGone
	}
	state := &a.codexQuestion
	state.mu.Lock()
	defer state.mu.Unlock()
	m.refreshCodexQuestion(a)
	if !state.waiting || prompt == "" || prompt != state.question.PromptID || prompt == state.answered ||
		option < 0 || option >= len(state.question.Options) || state.bytes != a.ring.r.Total() {
		return ErrQuestionGone
	}
	if _, err := a.sess.Write([]byte(strconv.Itoa(option + 1))); err != nil {
		return err
	}
	state.answered = prompt
	a.TouchIO(time.Now())
	m.noteNudge(a, narrate.NudgeApproved, m.now())
	return nil
}
