package daemon

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"github.com/dspv/caprock/internal/store"
)

const decaBootInventory = "deca_boot_inventory"

type bootInventory struct {
	Boot    int64    `json:"boot"`
	Saved   int64    `json:"saved"`
	Open    []string `json:"open"`
	Pending []string `json:"pending,omitempty"`
}

func (i *bootInventory) start(boot time.Time) {
	if i.Boot != 0 && boot.Sub(time.UnixMilli(i.Boot)) > 3*time.Second && boot.UnixMilli() > i.Saved {
		i.Pending = append(i.Pending, i.Open...)
		slices.Sort(i.Pending)
		i.Pending = slices.Compact(i.Pending)
	}
	i.Boot = boot.UnixMilli()
}

// recoverDECAOnBoot records the DECA-owned terminals on this Windows boot.
// An OS restart can kill their holders too. Continue the same conversations
// from disk, including unused slots, once the new daemon is ready.
func (d *Daemon) recoverDECAOnBoot(ctx context.Context) {
	boot := store.BootTime()
	if boot.IsZero() {
		return
	}
	var inventory bootInventory
	saved, err := d.store.GetMeta(ctx, decaBootInventory)
	if err != nil {
		d.log.Warn("could not read DECA boot inventory", "err", err)
		return
	}
	if saved != "" && json.Unmarshal([]byte(saved), &inventory) != nil {
		d.log.Warn("could not decode DECA boot inventory")
		return
	}
	inventory.start(boot)
	write := func() bool {
		// Windows can close terminal holders before it closes the daemon.
		if ctx.Err() != nil || bootSessionShuttingDown() {
			return false
		}
		inventory.Open = d.mgr.OwnedRunning()
		slices.Sort(inventory.Open)
		out, _ := json.Marshal(inventory)
		if string(out) == saved {
			return true
		}
		inventory.Saved = time.Now().UnixMilli()
		out, _ = json.Marshal(inventory)
		if err := d.store.SetMeta(ctx, decaBootInventory, string(out)); err != nil {
			d.log.Warn("could not checkpoint DECA boot inventory", "err", err)
			return false
		}
		saved = string(out)
		return true
	}
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	retryAfter := make(map[string]time.Time)
	const stableFor = 30 * time.Second
	var prepared bool
	var updates bootTools
	for ctx.Err() == nil {
		if !write() {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				continue
			}
		}
		if !prepared {
			prepared = true
			updates = d.prepareBootTools(ctx, inventory.Pending)
		}
		if len(inventory.Pending) > 0 {
			pending := inventory.Pending[:0]
			now := time.Now()
			launches := 0
			for _, id := range inventory.Pending {
				if ctx.Err() != nil {
					return
				}
				if agent, ok := d.mgr.Get(id); ok {
					// Windows agent startup can fail after a PTY has already
					// appeared. Give the CLI time to finish initialization.
					if now.Sub(agent.StartedAt) < stableFor {
						pending = append(pending, id)
					} else {
						delete(retryAfter, id)
					}
					continue
				}
				if exit, ok := d.mgr.Exit(id); ok && exit.Stopped {
					delete(retryAfter, id)
					continue
				}
				pending = append(pending, id)
				// Avoid starting every agent concurrently during Windows login.
				if launches >= 2 || now.Before(retryAfter[id]) || updates.waiting(id) {
					continue
				}
				launches++
				retryAfter[id] = now.Add(stableFor)
				if _, err := d.api.RestoreOwnedAtBoot(ctx, id); err != nil && ctx.Err() == nil {
					d.log.Warn("could not continue a DECA session after boot", "session_id", id, "err", err)
				}
			}
			inventory.Pending = pending
			write()
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
