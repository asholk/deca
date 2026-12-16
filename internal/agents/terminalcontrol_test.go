package agents

import "testing"

func TestTerminalPromptDetectsCodexAndClaudeStartup(t *testing.T) {
	for _, test := range []struct {
		name   string
		screen []string
		want   string
	}{
		{"Codex MCP approval", []string{"Allow Codex to use DECA?", "› 1. Allow", "4. Cancel", "enter to submit | esc to cancel"}, "allow codex to use deca?"},
		{"Claude add-dir", []string{"Adding a new directory: C:\\Users\\Alex\\caprock\\paste", "No, start without it", "Yes, add it"}, "adding a new directory: c:\\users\\alex\\caprock\\paste"},
		{"Ordinary output", []string{"Built source", "Try a command"}, ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := terminalPromptFromScreen(test.screen); got != test.want {
				t.Fatalf("interaction = %q, want %q", got, test.want)
			}
		})
	}
}
