package service

import (
	"strings"
	"testing"

	"github.com/dspv/caprock/internal/config"
	"github.com/dspv/caprock/internal/version"
)

func TestDECAAutostartUsesItsOwnProfileAndName(t *testing.T) {
	old := version.Product
	version.Product = version.DECA
	t.Cleanup(func() { version.Product = old })
	t.Setenv(EnvLabel, "other.caprock")
	t.Setenv("DECA_SERVICE_LABEL", "CAPROCK")

	profile := t.TempDir()
	p, err := NewPlan("deca-daemon", profile, config.DECADefaultPort, "")
	if err != nil {
		t.Fatal(err)
	}
	if p.Label != decaLabel || p.DataDirEnv != config.EnvDECADataDir {
		t.Fatalf("shared autostart identity: %+v", p)
	}
	for _, content := range []string{renderPlist(p), renderStartupCmd(p), renderUnit(p)} {
		if !strings.Contains(content, config.EnvDECADataDir) || strings.Contains(content, config.EnvDataDir) {
			t.Errorf("service definition could use the wrong profile:\n%s", content)
		}
	}
}
