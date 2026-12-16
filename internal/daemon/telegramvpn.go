package daemon

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

type vpnBuffer struct {
	bytes.Buffer
	overflow bool
}

func (b *vpnBuffer) Write(p []byte) (int, error) {
	n := len(p)
	if n > 4096-b.Len() {
		b.overflow = true
		return n, nil
	}
	return b.Buffer.Write(p)
}

func issueTelegramVPN(ctx context.Context, id int64) (string, error) {
	if id <= 0 {
		return "", errors.New("invalid request ID")
	}
	request := strconv.FormatInt(id, 10)
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		local, root := os.Getenv("LOCALAPPDATA"), os.Getenv("SystemRoot")
		if !filepath.IsAbs(local) || !filepath.IsAbs(root) {
			return "", errors.New("issuer not configured")
		}
		script := filepath.Join(local, "DECA", "vpn-keys", "issue-vpn.ps1")
		ps := filepath.Join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
		cmd = exec.CommandContext(ctx, ps, "-NoLogo", "-NoProfile", "-NonInteractive", "-File", script, "-RequestId", request)
	case "linux":
		cmd = exec.CommandContext(ctx, "/opt/caprock-prostora/bin/issue-vpn", request)
	default:
		return "", errors.New("issuer unsupported on this operating system")
	}
	return readTelegramVPNProfile(cmd)
}

func readTelegramVPNPrimary(ctx context.Context) (string, error) {
	if runtime.GOOS != "linux" {
		return "", errors.New("VPN primary profile unsupported")
	}
	return readTelegramVPNProfile(exec.CommandContext(ctx, "/opt/caprock-prostora/bin/issue-vpn", "primary"))
}

func readTelegramVPNPort(ctx context.Context, port int) (string, error) {
	if runtime.GOOS != "linux" || port < 18441 || port > 18448 {
		return "", errors.New("VPN port lookup unsupported")
	}
	return readTelegramVPNProfile(exec.CommandContext(ctx, "/opt/caprock-prostora/bin/issue-vpn", "port:"+strconv.Itoa(port)))
}

func readTelegramVPNProfile(cmd *exec.Cmd) (string, error) {
	// Ignore stderr entirely; neither failures nor subprocess output are logged.
	var out vpnBuffer
	cmd.Stdout = &out
	cmd.WaitDelay = 2 * time.Second
	if err := cmd.Run(); err != nil || out.overflow {
		return "", errors.New("issuer failed")
	}
	return strings.TrimSpace(out.String()), nil
}
