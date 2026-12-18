package daemon

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestBootToolCheck(t *testing.T) {
	for _, tc := range []struct{ kind, latest, after, want, actions string }{
		{"codex", "v0.178.0", "", "ready", "--version"},
		{"codex", "v0.177.0", "", "ready", "--version"},
		{"codex", "v0.179.0", "0.179.0", "ready", "--version update --version"},
		{"codex", "v0.179.0", "0.178.0", "failed", "--version update --version"},
		{"codex", "bogus", "", "offline", "--version"},
		{"claude", "", "", "failed", "--version update"},
		{"claude", "", "0.178.0", "ready", "--version update --version"},
	} {
		var calls []string
		current := "0.178.0"
		state, _ := checkBootTool(t.Context(), tc.kind, func(_ context.Context, arg string) (string, error) {
			calls = append(calls, arg)
			if arg == "update" {
				if tc.after == "" {
					return "", errors.New("locked")
				}
				current = tc.after
			}
			return "cli " + current, nil
		}, func(context.Context) (string, error) { return tc.latest, nil }, func(string) {})
		if state != tc.want || strings.Join(calls, " ") != tc.actions {
			t.Fatalf("%v: %s %v", tc, state, calls)
		}
	}
}
func TestBootToolGates(t *testing.T) {
	done := make(chan struct{})
	gates := bootTools{"a": done, "b": done}
	if !gates.waiting("a") || gates.waiting("other") {
		t.Fatal("wrong gate")
	}
	close(done)
	if gates.waiting("a") || gates.waiting("b") {
		t.Fatal("gate not released")
	}
}
