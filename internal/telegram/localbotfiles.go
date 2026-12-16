package telegram

import (
	"context"
	"errors"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"time"
)

const localMaterialTimeout = 30 * time.Minute
const maxLocalMaterialBytes = 4 << 30

// Local Bot API in --local mode returns a file on the same host. Only a
// loopback Bot API may give us such paths, always confined to its state root.
func (c *Client) openLocalBotFile(ctx context.Context, id string, limit int64) (*os.File, int64, error) {
	base, err := url.Parse(c.base())
	if err != nil || base.User != nil || (base.Scheme != "http" && base.Scheme != "https") {
		return nil, 0, errors.New("invalid local Telegram Bot API address")
	}
	ip, err := netip.ParseAddr(base.Hostname())
	if err != nil || !ip.IsLoopback() || !filepath.IsAbs(c.LocalFilesRoot) {
		return nil, 0, errors.New("local Telegram Bot API requires a loopback address and file root")
	}
	var result struct {
		Path string `json:"file_path"`
		Size int64  `json:"file_size"`
	}
	if err := c.call(ctx, "getFile", map[string]string{"file_id": id}, &result, localMaterialTimeout); err != nil {
		return nil, 0, err
	}
	if result.Size > limit {
		return nil, 0, errTooLarge
	}
	if !filepath.IsAbs(result.Path) {
		return nil, 0, errors.New("local Telegram file path is unavailable")
	}
	name, err := filepath.Rel(c.LocalFilesRoot, result.Path)
	if err != nil || !filepath.IsLocal(name) || name == "." {
		return nil, 0, errors.New("Telegram file is outside the configured local root")
	}
	root, err := os.OpenRoot(c.LocalFilesRoot)
	if err != nil {
		return nil, 0, errors.New("could not open the local Bot API file root")
	}
	defer root.Close()
	file, err := root.Open(name)
	if err != nil {
		return nil, 0, errors.New("could not open the local Telegram file")
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || (result.Size > 0 && result.Size != info.Size()) {
		_ = file.Close()
		return nil, 0, errors.New("the local Telegram file is incomplete or unavailable")
	}
	if info.Size() > limit {
		_ = file.Close()
		return nil, 0, errTooLarge
	}
	return file, info.Size(), nil
}
