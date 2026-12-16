package daemon

import (
	"slices"
	"testing"
	"time"
)

func TestDECARecoveryDistinguishesDaemonRestartFromOSRestart(t *testing.T) {
	boot := time.Unix(1_000_000, 0)
	state := bootInventory{Boot: boot.UnixMilli(), Saved: boot.Add(time.Hour).UnixMilli(),
		Open: []string{"manager", "assistant"}, Pending: []string{"manager", "older"}}
	state.start(boot.Add(time.Second))
	if !slices.Equal(state.Pending, []string{"manager", "older"}) {
		t.Fatalf("daemon restart changed recovery scope: %v", state.Pending)
	}
	state.start(boot.Add(2 * time.Hour))
	if !slices.Equal(state.Pending, []string{"assistant", "manager", "older"}) {
		t.Fatalf("full reboot lost an open session: %v", state.Pending)
	}
}
