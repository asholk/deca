package telegram

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"maps"
	"slices"
	"time"
)

type alfredAlbumKey struct {
	owner string
	chat  string
	id    string
}

func (k alfredAlbumKey) requestID() string {
	digest := sha256.Sum256([]byte("alfred-album\x00" + k.owner + "\x00" + k.chat + "\x00" + k.id))
	return hex.EncodeToString(digest[:12])
}

type alfredAlbum struct {
	target    PrivateTarget
	machine   string
	parts     map[int64]*Message
	reference []fwdItem
	timer     *time.Timer
	revision  int
	finished  time.Time
	tooLarge  bool
}

func (a *alfredAlbum) add(m *Message) bool {
	if _, exists := a.parts[m.MessageID]; exists {
		return false
	}
	if len(a.parts) >= miniDraftItemMax {
		a.tooLarge = true
		return false
	}
	a.parts[m.MessageID] = m
	return true
}

func (b *Bridge) collectAlfredAlbum(ctx context.Context, target PrivateTarget, owner string, m *Message) {
	b.alfredInputMu.Lock()
	defer b.alfredInputMu.Unlock()
	if ctx.Err() != nil || !b.alfredDraftCurrent(&alfredDraft{target: target, owner: owner}) {
		return
	}
	key := alfredAlbumKey{owner: owner, chat: target.chat, id: m.MediaGroupID}
	if alfredAlbumClaimed(b.Store.Get(), key.requestID()) {
		return
	}
	b.pruneAlfredAlbums(target.at, owner)
	album := b.alfredAlbums[key]
	if album == nil {
		album = &alfredAlbum{target: target, machine: b.alfredInputMachine(), parts: make(map[int64]*Message)}
		if b.alfredAlbums == nil {
			b.alfredAlbums = make(map[alfredAlbumKey]*alfredAlbum)
		}
		b.alfredAlbums[key] = album
	}
	if !album.finished.IsZero() || !album.add(m) {
		return
	}
	if album.timer != nil {
		album.timer.Stop()
	}
	album.revision++
	revision := album.revision
	album.timer = time.AfterFunc(b.burstWait(), func() {
		b.flushAlfredAlbum(ctx, key, album, revision)
	})
}

func (b *Bridge) pruneAlfredAlbums(now time.Time, owner string) {
	const retainedAlbumsMax = 64
	var finished int
	var oldest alfredAlbumKey
	var oldestAt time.Time
	for key, album := range b.alfredAlbums {
		if key.owner != owner || (!album.finished.IsZero() && now.Sub(album.finished) >= confirmFor) {
			if album.timer != nil {
				album.timer.Stop()
			}
			delete(b.alfredAlbums, key)
			continue
		}
		if !album.finished.IsZero() {
			finished++
			if oldestAt.IsZero() || album.finished.Before(oldestAt) {
				oldest, oldestAt = key, album.finished
			}
		}
	}
	if finished >= retainedAlbumsMax {
		delete(b.alfredAlbums, oldest)
	}
}

func (b *Bridge) flushAlfredAlbum(ctx context.Context, key alfredAlbumKey, album *alfredAlbum, revision int) {
	b.alfredInputMu.Lock()
	defer b.alfredInputMu.Unlock()
	if b.alfredAlbums[key] != album || album.revision != revision || !album.finished.IsZero() {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	b.finishAlfredAlbum(ctx, key, album, "")
}

// handleAlfredAlbum replays the members of a recovered album as one request.
func (b *Bridge) handleAlfredAlbum(ctx context.Context, messages []*Message, requestID string) bool {
	if !b.historyOnly() || len(messages) == 0 || requestID == "" {
		return false
	}
	target, owner, ok := b.alfredInputTarget(messages[0])
	if !ok || messages[0].MediaGroupID == "" || !b.gate(messages[0]) {
		return false
	}
	key := alfredAlbumKey{owner: owner, chat: target.chat, id: messages[0].MediaGroupID}
	album := &alfredAlbum{target: target, parts: make(map[int64]*Message)}
	for _, m := range messages {
		partTarget, partOwner, ok := b.alfredInputTarget(m)
		if !ok || partOwner != key.owner || partTarget.chat != key.chat || m.MediaGroupID != key.id {
			return false
		}
		album.add(m)
	}
	b.alfredInputMu.Lock()
	defer b.alfredInputMu.Unlock()
	album.machine = b.alfredInputMachine()
	if canonical := key.requestID(); canonical != requestID {
		state := b.Store.Get()
		if alias := state.AlfredAlbumAliases[canonical]; alias != "" && alias != requestID {
			return true
		}
		if _, handled := state.AlfredRequests[canonical]; handled {
			return true
		}
		var current bool
		err := b.Store.Update(func(s *State) {
			if target.chat != s.ChatID || owner != miniCacheOwner(target.token, target.chat, s.PairedAt) {
				return
			}
			next := maps.Clone(s.AlfredAlbumAliases)
			if next == nil {
				next = make(map[string]string)
			}
			next[canonical] = requestID
			s.AlfredAlbumAliases, current = next, true
		})
		if err != nil || !current {
			b.alfredReply(target, b.tr("Alfred could not save the task."), nil)
			return false
		}
	}
	return b.finishAlfredAlbum(ctx, key, album, requestID)
}

func alfredAlbumClaimed(state State, id string) bool {
	_, exists := state.AlfredRequests[id]
	return exists || state.AlfredAlbumAliases[id] != ""
}

func (b *Bridge) finishAlfredAlbum(ctx context.Context, key alfredAlbumKey, album *alfredAlbum, recoveryID string) bool {
	if album.timer != nil {
		album.timer.Stop()
		album.timer = nil
	}
	album.finished = b.now()
	target := album.target
	if ctx.Err() != nil || !b.alfredDraftCurrent(&alfredDraft{target: target, owner: key.owner}) ||
		album.machine != b.alfredInputMachine() {
		album.parts = nil
		return false
	}
	ids := slices.Sorted(maps.Keys(album.parts))
	target.messageID = ids[0]
	if album.tooLarge {
		album.parts = nil
		b.alfredReply(target, b.tr(alfredInputTooLarge), nil)
		return false
	}
	var items []fwdItem
	var reply *Message
	type captionKey struct {
		text   string
		shared bool
	}
	captions := make(map[captionKey]bool)
	for _, id := range ids {
		m := album.parts[id]
		if reply == nil && m.ReplyTo != nil {
			reply = m
		}
		item := alfredItemOf(m)
		if item.text != "" {
			caption := captionKey{text: item.text, shared: item.alfredContext != ""}
			if captions[caption] {
				item.text = ""
			}
			captions[caption] = true
		}
		if item.kind != "" || item.text != "" || item.alfredContext != "" {
			items = append(items, item)
		}
	}
	for _, item := range items {
		if item.alfredContext != "" {
			album.reference = append(album.reference, item)
		}
	}
	if len(album.reference) == 0 {
		album.parts = nil
	} else {
		for id := range album.parts {
			album.parts[id] = nil
		}
	}
	if len(album.reference) != 0 && recoveryID != "" {
		b.pruneAlfredAlbums(target.at, key.owner)
		if b.alfredAlbums == nil {
			b.alfredAlbums = make(map[alfredAlbumKey]*alfredAlbum)
		}
		if b.alfredAlbums[key] == nil {
			b.alfredAlbums[key] = album
		}
	}
	requestID := recoveryID
	if requestID == "" {
		requestID = key.requestID()
	}
	return b.dispatchAlfredItems(ctx, target, key.owner, requestID, recoveryID, album.machine, items, reply, false, nil)
}

func (b *Bridge) cancelAlfredAlbums(owner string) {
	for key, album := range b.alfredAlbums {
		if key.owner == owner && album.timer != nil {
			album.timer.Stop()
			album.timer = nil
			album.parts = nil
			album.finished = b.now()
		}
	}
}
