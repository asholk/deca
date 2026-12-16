package telegram

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

type miniMediaCache struct {
	root string
	// Locks also keep a cleanup from deleting a file being staged.
	locks [32]sync.Mutex
}

type miniCacheSession struct {
	Owner    string
	Machine  string
	Session  string
	ClosedAt int64
}

func (c *miniMediaCache) init(dir string) {
	c.root = filepath.Join(dir, "telegram-mini-media")
}

func miniCacheOwner(token, chat string, pairedAt int64) string {
	if token == "" || chat == "" || pairedAt == 0 {
		return ""
	}
	key := sha256.Sum256([]byte("caprock.telegram.mini.cache.v1\x00" + token + "\x00" + chat + "\x00" +
		strconv.FormatInt(pairedAt, 10)))
	return hex.EncodeToString(key[:])
}

func (c *miniMediaCache) open(ctx context.Context, owner string, ticket miniTicket, fetch func(context.Context, string, string, string) (io.ReadCloser, error)) (*os.File, error) {
	if owner == "" {
		return nil, errors.New("no paired media owner")
	}
	key := sha256.Sum256([]byte(owner + "\x00" + ticket.Machine + "\x00" + ticket.Session))
	lock := &c.locks[int(key[0])%len(c.locks)]
	lock.Lock()
	defer lock.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	dir := filepath.Join(c.root, hex.EncodeToString(key[:]))
	name := sha256.Sum256([]byte(ticket.Path))
	cached := filepath.Join(dir, hex.EncodeToString(name[:]))
	if f, err := os.Open(cached); err == nil {
		return f, nil
	}
	stream, err := fetch(ctx, ticket.Machine, ticket.Session, ticket.Path)
	if err != nil {
		return nil, err
	}
	defer stream.Close()
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	state := filepath.Join(dir, "session.json")
	if _, err := os.Stat(state); errors.Is(err, os.ErrNotExist) {
		sess := miniCacheSession{Owner: owner, Machine: ticket.Machine, Session: ticket.Session, ClosedAt: ticket.ClosedAt}
		if err := writeMiniCacheState(dir, sess); err != nil {
			return nil, err
		}
	}
	tmp, err := os.CreateTemp(dir, "*.partial")
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmp.Name())
	n, err := io.Copy(tmp, io.LimitReader(stream, MiniMediaMaxBytes+1))
	closeErr := tmp.Close()
	if err := errors.Join(err, closeErr, ctx.Err()); err != nil {
		return nil, err
	}
	if n > MiniMediaMaxBytes {
		return nil, errors.New("invalid media size")
	}
	if err := os.Rename(tmp.Name(), cached); err != nil {
		return nil, err
	}
	return os.Open(cached)
}

func writeMiniCacheState(dir string, sess miniCacheSession) error {
	body, _ := json.Marshal(sess)
	next := filepath.Join(dir, "session.next")
	if err := os.WriteFile(next, body, 0600); err != nil {
		return err
	}
	return os.Rename(next, filepath.Join(dir, "session.json"))
}

func (b *Bridge) reapMiniMedia(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		b.sweepMiniMedia(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (b *Bridge) sweepMiniMedia(ctx context.Context) {
	c := &b.miniCache
	dirs, _ := os.ReadDir(c.root)
	token, chat := b.Host.Bot()
	state := b.Store.Get()
	owner := ""
	if chat == state.ChatID {
		owner = miniCacheOwner(token, chat, state.PairedAt)
	}
	for _, entry := range dirs {
		if ctx.Err() != nil {
			return
		}
		key, err := hex.DecodeString(entry.Name())
		if err != nil || len(key) != sha256.Size || !entry.IsDir() {
			continue
		}
		lock := &c.locks[int(key[0])%len(c.locks)]
		if !lock.TryLock() {
			continue
		}
		b.sweepMiniMediaSession(ctx, filepath.Join(c.root, entry.Name()), owner)
		lock.Unlock()
	}
}

func (b *Bridge) sweepMiniMediaSession(ctx context.Context, dir, owner string) {
	raw, err := os.ReadFile(filepath.Join(dir, "session.json"))
	if err != nil {
		return
	}
	var sess miniCacheSession
	if json.Unmarshal(raw, &sess) != nil {
		return
	}
	if sess.Owner != owner {
		_ = os.RemoveAll(dir)
		return
	}
	qctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	page, err := b.MiniHistory(qctx, sess.Machine, sess.Session, MiniStatusCursor)
	now := b.now()
	closedAt := sess.ClosedAt
	if err == nil {
		switch {
		case !page.Ended:
			closedAt = 0
		case page.ClosedAt > 0:
			closedAt = page.ClosedAt
		case closedAt == 0:
			closedAt = now.UnixMilli()
		}
	}
	if closedAt > 0 && now.Sub(time.UnixMilli(closedAt)) >= miniMediaKeep {
		_ = os.RemoveAll(dir)
		return
	}
	if closedAt != sess.ClosedAt {
		sess.ClosedAt = closedAt
		_ = writeMiniCacheState(dir, sess)
	}
}
