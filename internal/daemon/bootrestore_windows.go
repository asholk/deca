//go:build windows

package daemon

import "golang.org/x/sys/windows"

var bootSystemMetrics = windows.NewLazySystemDLL("user32.dll").NewProc("GetSystemMetrics")

func bootSessionShuttingDown() bool {
	const smShuttingDown = 0x2000
	value, _, _ := bootSystemMetrics.Call(smShuttingDown)
	return value != 0
}
