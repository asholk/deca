package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/dspv/caprock/internal/agents"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/update"
	"regexp"
)

type bootTools map[string]<-chan struct{}

func (b bootTools) waiting(id string) bool {
	done := b[id]
	if done == nil {
		return false
	}
	select {
	case <-done:
		return false
	default:
		return true
	}
}

// Each provider has one writer and one gate, even with many restored tabs.
func (d *Daemon) prepareBootTools(ctx context.Context, pending []string) bootTools {
	gates := bootTools{}
	groups := map[string][]string{}
	for _, id := range pending {
		if _, live := d.mgr.Get(id); live {
			continue
		}
		s, err := store.GetSession(ctx, d.store.DB(), id)
		if err != nil || !s.Owned || s.ArchivedAt != 0 {
			continue
		}
		switch s.Agent {
		case agents.AgentCodex, agents.AgentClaude:
			groups[s.Agent] = append(groups[s.Agent], id)
		}
	}
	for kind, ids := range groups {
		done := make(chan struct{})
		for _, id := range ids {
			gates[id] = done
		}
		d.goBg(func() {
			defer close(done)
			report := func(state string) {
				path := filepath.Join(d.opt.DataDir, "boot-"+kind+".json")
				data, _ := json.Marshal(map[string]any{"pid": os.Getpid(), "sessions": ids, "state": state})
				if err := os.WriteFile(path, data, 0600); err != nil {
					d.log.Warn("cannot publish CLI status", "agent", kind, "err", err)
				}
			}
			report("checking")
			timeout, cancel := context.WithTimeout(ctx, 90*time.Second)
			defer cancel()
			bin := d.mgr.AgentBinary(kind)
			state, err := checkBootTool(timeout, kind, func(ctx context.Context, arg string) (string, error) {
				if !filepath.IsAbs(bin) || !strings.EqualFold(filepath.Ext(bin), ".exe") {
					return "", fmt.Errorf("native executable unavailable")
				}
				cmd := exec.CommandContext(ctx, bin, arg)
				cmd.Dir = filepath.Dir(bin)
				cmd.WaitDelay = 2 * time.Second
				hideBootTool(cmd)
				out, err := cmd.CombinedOutput()
				return strings.TrimSpace(string(out)), err
			}, latestCodex, report)
			if err != nil {
				d.log.Warn("CLI preflight failed; restoring with installed version", "agent", kind, "state", state, "err", err)
			}
			report(state)
		})
	}
	return gates
}

func latestCodex(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://releases.openai.com/codex/channels/latest", nil)
	if err != nil {
		return "", err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", fmt.Errorf("release manifest HTTP %d", resp.StatusCode)
	}
	var release struct {
		Tag string `json:"tag_name"`
	}
	if err = json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&release); err != nil {
		return "", err
	}
	return strings.TrimPrefix(release.Tag, "rust-"), nil
}

var stableToolVersion = regexp.MustCompile(`^v[0-9]+\.[0-9]+\.[0-9]+$`)

func checkBootTool(ctx context.Context, kind string, run func(context.Context, string) (string, error), latest func(context.Context) (string, error), report func(string)) (string, error) {
	version := func() (string, error) {
		out, err := run(ctx, "--version")
		if err != nil {
			return "", err
		}
		for _, part := range strings.Fields(out) {
			v := "v" + strings.TrimPrefix(part, "v")
			if stableToolVersion.MatchString(v) {
				return v, nil
			}
		}
		return "", fmt.Errorf("invalid CLI version")
	}
	before, err := version()
	if err != nil {
		return "missing", err
	}
	var target string
	if kind == agents.AgentCodex {
		target, err = latest(ctx)
		if err != nil {
			return "offline", err
		}
		if !stableToolVersion.MatchString(target) {
			return "offline", fmt.Errorf("invalid release tag")
		}
		if !update.Newer(before, target) {
			return "ready", nil
		}
		report("updating")
	}
	// Claude update checks its own configured channel and skips current versions.
	if _, err = run(ctx, "update"); err != nil {
		return "failed", err
	}
	after, err := version()
	if err != nil {
		return "missing", err
	}
	if update.Newer(after, before) || (target != "" && update.Newer(after, target)) {
		return "failed", fmt.Errorf("installed version %s after update from %s", after, before)
	}
	return "ready", nil
}
