//go:build !windows

package daemon

import "os/exec"

func hideBootTool(*exec.Cmd) {}
