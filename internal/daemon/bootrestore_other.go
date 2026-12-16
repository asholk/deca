//go:build !windows

package daemon

func bootSessionShuttingDown() bool { return false }
