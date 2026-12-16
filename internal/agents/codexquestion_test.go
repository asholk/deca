package agents

import (
	"reflect"
	"testing"
)

func TestCodexQuestionParsesOnlyKnownSingleChoiceLayout(t *testing.T) {
	t.Parallel()
	footer := "tab to add notes · enter to submit answer · esc to interrupt"
	rows := []string{"Question 1/1", "What color?", "›  1. Blue", "   2. Red", footer}
	if question, options := parseCodexQuestion(rows); question != "What color?" || !reflect.DeepEqual(options, []string{"Blue", "Red"}) {
		t.Fatalf("question = %q, choices = %v", question, options)
	}
	for _, invalid := range [][]string{
		{"Question 2/2 (1 unanswered)", "What color?", "›  1. Blue", "   2. Red", footer},
		{"Question 1/1", "What color?", "›  2. Red", "   3. Green", footer},
		{"Question 1/1", "What color?", "›  1. Blue", "   2. Other", footer},
		{"Question 1/1", "What color?", "›  1. Blue", "   2. Red", "tab or esc to clear notes · enter to submit answer"},
	} {
		if question, options := parseCodexQuestion(invalid); question != "" || options != nil {
			t.Fatalf("unsafe layout was actionable: %q, %v", question, options)
		}
	}
}

func TestCodexQuestionKeepsIdentityUntilTheDialogChanges(t *testing.T) {
	t.Parallel()
	footer := "tab to add notes · enter to submit answer · esc to interrupt"
	first := []string{"Question 1/1", "What color?", "›  1. Blue", "   2. Red", footer}
	state := codexQuestionState{bytes: 10}
	state.readScreen(first)
	id := state.question.PromptID
	state.bytes = 20
	state.readScreen([]string{"Question 1/1", "What color?", "   1. Blue", "›  2. Red", footer})
	if !state.waiting || id == "" || state.question.PromptID != id {
		t.Fatal("moving selection invalidated a matching question")
	}
	state.bytes = 30
	state.readScreen([]string{"Working"})
	if state.waiting || state.question.PromptID != "" {
		t.Fatal("closed question remained actionable")
	}
	state.bytes = 40
	state.readScreen(first)
	if !state.waiting || state.question.PromptID == "" || state.question.PromptID == id {
		t.Fatal("a reopened dialog reused prior button identity")
	}
}

func TestCodexQuestionOnScreen(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		name string
		rows []string
		want bool
	}{
		{"single question", []string{"  Question 1/1", "›  1. Blue", "  tab to add notes · enter to submit answer · esc to interrupt", ""}, true},
		{"multiple questions", []string{"Question 2/2 (1 unanswered)", "›  1. Blue", "←/→ to navigate questions · enter to submit all"}, true},
		{"notes open", []string{"Question 1/1", "› Add notes", "tab or esc to clear notes"}, true},
		{"question dismissed", []string{"Question 1/1", "enter to submit answer", "› Next message"}, false},
		{"working footer", []string{"Question 1/1", "Working (12s · esc to interrupt)"}, false},
		{"footer text alone", []string{"Documentation", "enter to submit answer"}, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := codexQuestionOnScreen(tt.rows); got != tt.want {
				t.Fatalf("question pending = %v, want %v", got, tt.want)
			}
		})
	}
}
