package telegram

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
)

func nexusMaterialNamespace(req NexusMaterialSave) string {
	hash := sha256.Sum256([]byte(req.Binding))
	return fmt.Sprintf("%x-%d", hash[:8], req.MessageID)
}

func workspaceMaterialPath(namespace, name string) string {
	return path.Join("telegram-materials", namespace, "file-"+name)
}

func (b *Bridge) saveNexusMaterial(ctx context.Context, req NexusMaterialSave) (string, error) {
	if len(req.Data) > MaxDownload {
		return "", ErrNexusMaterialInput
	}
	return b.saveNexusMaterialFrom(ctx, req, bytes.NewReader(req.Data), int64(len(req.Data)), nil)
}

func (b *Bridge) saveNexusMaterialFrom(ctx context.Context, req NexusMaterialSave, data io.Reader, size int64, current func() bool) (string, error) {
	if req.MessageID <= 0 || req.Binding == "" || len(req.Binding) > 160 || req.Name == "" ||
		req.Name != nexusMaterialName(req.Name, "file") || size < 0 || size > maxLocalMaterialBytes {
		return "", ErrNexusMaterialInput
	}
	session, ok := b.Host.Session(ctx, req.Session)
	// The caller already proved the current topic binding. Its workspace
	// remains a valid destination while the bound terminal is stopped.
	if !ok || !session.Owned || !filepath.IsAbs(session.Cwd) || b.AlfredSession(req.Session) {
		return "", ErrNexusMaterialUnknown
	}
	return saveTelegramWorkspaceMaterialFrom(session.Cwd, nexusMaterialNamespace(req), req.Name, data, size, current)
}

func saveTelegramWorkspaceMaterial(cwd, namespace, name string, data []byte) (string, error) {
	if len(data) > MaxDownload {
		return "", ErrNexusMaterialInput
	}
	return saveTelegramWorkspaceMaterialFrom(cwd, namespace, name, bytes.NewReader(data), int64(len(data)), nil)
}

func saveTelegramWorkspaceMaterialFrom(cwd, namespace, name string, data io.Reader, size int64, current func() bool) (string, error) {
	if namespace == "" || len(namespace) > 96 || strings.Trim(namespace, "abcdefghijklmnopqrstuvwxyz0123456789-") != "" ||
		name == "" || name != nexusMaterialName(name, "file") || size < 0 || size > maxLocalMaterialBytes || !filepath.IsAbs(cwd) {
		return "", ErrNexusMaterialInput
	}
	result := workspaceMaterialPath(namespace, name)
	rel := filepath.FromSlash(result)
	root, err := os.OpenRoot(cwd)
	if err != nil {
		return "", errNexusMaterialSave
	}
	defer root.Close()
	if err := root.MkdirAll(filepath.Dir(rel), 0o700); err != nil {
		return "", errNexusMaterialSave
	}
	// An exclusive temporary file followed by a hard link gives an atomic
	// publication on both Windows and Unix without replacing an existing file.
	temp := filepath.Join(filepath.Dir(rel), ".download-"+rand.Text())
	file, err := root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", errNexusMaterialSave
	}
	defer root.Remove(temp)
	digest := sha256.New()
	written, writeErr := io.Copy(io.MultiWriter(file, digest), io.LimitReader(data, size+1))
	closeErr := file.Close()
	if writeErr != nil || closeErr != nil || written != size {
		return "", errNexusMaterialSave
	}
	if current != nil && !current() {
		return "", ErrNexusMaterialUnknown
	}
	if err := root.Link(temp, rel); err != nil {
		if !errors.Is(err, fs.ErrExist) || !nexusMaterialMatches(root, rel, size, digest.Sum(nil)) {
			return "", errNexusMaterialSave
		}
	}
	return result, nil
}

func nexusMaterialMatches(root *os.Root, name string, size int64, expected []byte) bool {
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() != size {
		return false
	}
	file, err := root.Open(name)
	if err != nil {
		return false
	}
	defer file.Close()
	digest := sha256.New()
	n, err := io.Copy(digest, io.LimitReader(file, size+1))
	return err == nil && n == size && bytes.Equal(digest.Sum(nil), expected)
}

func (b *Bridge) hubSaveNexusMaterial(ctx context.Context, sender Sender, req NexusMaterialSave) (string, error) {
	if !b.acceptsMini(sender) || b.NexusLookup == nil || req.Session == "" || req.Binding == "" {
		return "", errMiniPeer
	}
	current := func() bool {
		topic, ok := b.NexusLookup(ctx, req.Session)
		return ok && topic.Session == req.Session && topic.Binding == req.Binding
	}
	if !current() {
		return "", ErrNexusMaterialUnknown
	}
	if req.Transfer != "" {
		if b.NexusMaterialOpen == nil || len(req.Data) != 0 || len(req.Transfer) > 64 ||
			req.Size < 0 || req.Size > maxLocalMaterialBytes {
			return "", ErrNexusMaterialInput
		}
		data, err := b.NexusMaterialOpen(ctx, req.Transfer)
		if err != nil {
			return "", err
		}
		defer data.Close()
		return b.saveNexusMaterialFrom(ctx, req, data, req.Size, current)
	}
	return b.saveNexusMaterial(ctx, req)
}
