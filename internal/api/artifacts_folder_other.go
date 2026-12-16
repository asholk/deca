//go:build !windows

package api

import "path/filepath"

func revealArtifact(path string) error {
	return openWithSystem(filepath.Dir(path))
}
