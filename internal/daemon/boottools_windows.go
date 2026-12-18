package daemon

import (
	"os/exec"
	"syscall"
)

func hideBootTool(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}
