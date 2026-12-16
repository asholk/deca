package daemon

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/dspv/caprock/internal/alerts"
	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/telegram"
)

// reconcileAlfredReplies runs on the same loop that drains the SQLite relay
// queue. The stored events and routes are authoritative even if the live feed
// missed a prompt or finish. Only a canonical boundary can supply an answer.
func (d *Daemon) reconcileAlfredReplies(ctx context.Context) {
	if d.tg == nil {
		return
	}
	d.recheckAlfredClosures(ctx)
	work := d.tg.PendingAlfredTurns()
	slices.SortFunc(work, func(a, b telegram.AlfredTurn) int {
		return cmp.Or(cmp.Compare(a.Requested, b.Requested), strings.Compare(a.Request, b.Request))
	})
	for _, request := range work {
		if err := d.reconcileAlfredReply(ctx, request); err != nil && ctx.Err() == nil {
			d.log.Warn("telegram: could not reconcile an Alfred reply", "session_id", request.Session, "err", err)
		}
	}
}

func (d *Daemon) reconcileAlfredReply(ctx context.Context, work telegram.AlfredTurn) error {
	if !work.Durable && work.Cutover == 0 {
		cutover, err := d.tg.AlfredDeliveryCutover(work, d.rec.Now().UnixMilli())
		if err != nil {
			return err
		}
		work.Cutover = cutover
	}
	prompt, text, boundary, err := findAlfredReply(ctx, d.store.DB(), work, d.alfredCodexTurn(ctx))
	if err != nil || prompt.ID == 0 {
		return err
	}
	if work.Prompt == 0 {
		bound, err := d.tg.BindAlfredPrompt(work.Session, work.Request, prompt.ID, prompt.Ts)
		if err != nil || !bound {
			return err
		}
	}
	if work.HandoverID != 0 {
		return d.reconcileAlfredHandover(ctx, work, prompt, boundary, text)
	}
	if work.FirstReply && !work.FirstReplyQueued {
		if err := d.queueAlfredFirstReply(ctx, work, prompt, boundary, text); err != nil {
			return err
		}
	}
	if boundary.ID == 0 {
		if work.Durable && work.Queued != 0 && !work.StartQueued {
			return d.queueAlfredStart(ctx, work, prompt.ID)
		}
		return nil
	}
	interrupted := alfredBoundaryInterrupted(boundary)
	text = strings.TrimSpace(text)
	if text != "" &&
		!(work.Rechecked && !work.Durable && d.newerAlfredRouteOwnsEnd(ctx, work, boundary)) {
		if err := d.queueAlfredReply(ctx, work, prompt, boundary, text); err != nil {
			return err
		}
	}
	if text == "" && work.Durable {
		if err := d.queueAlfredCompletion(ctx, work, interrupted); err != nil {
			return err
		}
	}
	return d.tg.CloseAlfredTurn(work, boundary.ID, interrupted)
}

func (d *Daemon) alfredFirstReply(ctx context.Context, prompt, boundary event.Event) (string, error) {
	if prompt.Source == event.SourceCodex {
		return d.alfredCodexFirstReply(ctx, prompt), nil
	}
	if prompt.Source == event.SourceHook || prompt.Source == event.SourceTranscript {
		return store.AlfredClaudeFirstReply(ctx, d.store.DB(), prompt, boundary)
	}
	return "", nil
}

func (d *Daemon) reconcileAlfredHandover(ctx context.Context, work telegram.AlfredTurn, prompt, boundary event.Event, final string) error {
	first, err := d.alfredFirstReply(ctx, prompt, boundary)
	if err != nil {
		return err
	}
	if strings.TrimSpace(first) == "" {
		first = final
	}
	if first = strings.TrimSpace(first); first != "" {
		id := telegram.AlfredHandoverReplyID(work.ParentRequest, work.HandoverID)
		message := telegram.HubMessage{ID: id, MiniRequest: work.ParentRequest, MiniHolder: work.Holder,
			AlfredHandoverID: work.HandoverID, AlfredHandoverSession: store.ClipRunes(d.nameOf(ctx, work.Session), 100),
			Text: store.ClipRunes(first, telegram.AlfredFirstReplyMax)}
		body, err := json.Marshal(message)
		if err != nil {
			return err
		}
		if err := store.PutAlfredFinalPart(ctx, d.store.DB(), id, d.rec.Now().UnixMilli(), body); err != nil {
			return err
		}
	} else if boundary.ID == 0 {
		return nil
	}
	return d.tg.CloseAlfredTurn(work, boundary.ID, boundary.ID != 0 && alfredBoundaryInterrupted(boundary))
}

func (d *Daemon) queueAlfredFirstReply(ctx context.Context, work telegram.AlfredTurn, prompt, boundary event.Event, final string) error {
	text, err := d.alfredFirstReply(ctx, prompt, boundary)
	if err != nil {
		return err
	}
	text = strings.TrimSpace(text)
	if text == "" || text == strings.TrimSpace(final) {
		return nil
	}
	id := telegram.AlfredAcceptancePrefix + work.Request
	message := telegram.HubMessage{ID: id, MiniRequest: work.Request, MiniHolder: work.Holder,
		AlfredFirstReply: true, Text: store.ClipRunes(text, telegram.AlfredFirstReplyMax)}
	body, err := json.Marshal(message)
	if err != nil {
		return err
	}
	if err := store.PutAlfredFinalPart(ctx, d.store.DB(), id, d.rec.Now().UnixMilli(), body); err != nil {
		return err
	}
	return d.tg.RecordAlfredFirstReplyQueued(work, prompt.ID)
}

func (d *Daemon) queueAlfredStart(ctx context.Context, work telegram.AlfredTurn, prompt int64) error {
	id := "delivered-" + work.Request
	message := telegram.HubMessage{ID: id, MiniRequest: work.Request, MiniHolder: work.Holder,
		NexusDelivered: true, Text: "Task delivered."}
	body, err := json.Marshal(message)
	if err != nil {
		return err
	}
	if err := store.PutAlfredFinalPart(ctx, d.store.DB(), id, d.rec.Now().UnixMilli(), body); err != nil {
		return err
	}
	return d.tg.RecordAlfredStartQueued(work, prompt)
}

func alfredBoundaryInterrupted(boundary event.Event) bool {
	var end struct {
		Interrupted bool `json:"interrupted"`
	}
	_ = json.Unmarshal(boundary.Payload, &end)
	return boundary.Kind != event.KindTurnEnd || end.Interrupted
}

func (d *Daemon) queueAlfredCompletion(ctx context.Context, work telegram.AlfredTurn, interrupted bool) error {
	id := telegram.AlfredFinalPrefix + work.Request + "-closed"
	message := telegram.HubMessage{ID: id, MiniRequest: work.Request, MiniHolder: work.Holder,
		AlfredCompleted: true, AlfredInterrupted: interrupted, Text: "Task completed without a reply."}
	if interrupted {
		message.Text = "Task stopped before it finished."
	}
	body, err := json.Marshal(message)
	if err != nil {
		return err
	}
	return d.store.WithTx(ctx, func(q store.Querier) error {
		return store.PutAlfredFinalPart(ctx, q, id, d.rec.Now().UnixMilli(), body)
	})
}

// A newer private request in the same native turn can already own this
// final. Migrating the old route must not resubmit it under the old wire ID.
func (d *Daemon) newerAlfredRouteOwnsEnd(ctx context.Context, legacy telegram.AlfredTurn, boundary event.Event) bool {
	for _, current := range d.tg.AlfredBoundaryTurns(legacy.Session, boundary.ID) {
		if current.HandoverID != 0 || !current.Durable || current.Holder != legacy.Holder || current.Prompt <= legacy.Prompt {
			continue
		}
		if current.Boundary == boundary.ID {
			return true
		}
		if _, _, end, err := findAlfredReply(ctx, d.store.DB(), current, d.alfredCodexTurn(ctx)); err == nil && end.ID == boundary.ID {
			return true
		}
	}
	return false
}

func (d *Daemon) queueAlfredReply(ctx context.Context, work telegram.AlfredTurn, prompt, boundary event.Event, answer string) error {
	// Use the original private reply's split when preserving legacy parts.
	const partRunes = telegram.MaxText/2 - 64
	paths := telegramFinalPaths(answer)
	runes := []rune(answer)
	legacyPrompt := prompt.ID
	if !work.Durable {
		latest, ok := d.telegramTurnPrompt(ctx, alerts.Alert{SessionID: work.Session, Trigger: boundary})
		if ok && (latest.ID == prompt.ID || alfredSameTurnPrompt(prompt, latest)) {
			legacyPrompt = latest.ID
		}
	}
	return d.store.WithTx(ctx, func(q store.Querier) error {
		now := time.Now().UnixMilli()
		for part, offset := 0, 0; offset < len(runes); part, offset = part+1, offset+partRunes {
			id := fmt.Sprintf("%s%s-%08d", telegram.AlfredFinalPrefix, work.Request, part)
			message := telegram.HubMessage{ID: id, MiniRequest: work.Request, MiniHolder: work.Holder}
			if !work.Durable {
				message.ID = finalDeliveryKey(work.Session, legacyPrompt, part)
				if boundary.Ts.UnixMilli() <= work.Cutover {
					if err := store.PromoteAlfredFinalPart(ctx, q, message.ID, id, work.Request, work.Holder); err != nil {
						return err
					}
					continue
				}
			}
			end := min(offset+partRunes, len(runes))
			message.Text = string(runes[offset:end])
			if strings.TrimSpace(message.Text) == "" {
				continue
			}
			part := localTelegramOutbox{HubMessage: message}
			if end == len(runes) && len(paths) != 0 {
				part.Files = &telegram.FinalFileBatch{Session: work.Session, Paths: paths}
			}
			body, err := json.Marshal(part)
			if err != nil {
				return err
			}
			if err := store.PutAlfredFinalPart(ctx, q, id, now, body); err != nil {
				return err
			}
		}
		return nil
	})
}

// alfredOwnsBoundary keeps a private finish out of the volatile Mini App,
// topic and general alert paths without taking unrelated later turns with it.
func (d *Daemon) alfredOwnsBoundary(ctx context.Context, boundary event.Event) bool {
	if d.tg == nil || boundary.Kind != event.KindTurnEnd || boundary.ID == 0 || boundary.Subagent() {
		return false
	}
	for _, work := range d.tg.AlfredBoundaryTurns(boundary.SessionID, boundary.ID) {
		if work.HandoverID != 0 {
			continue
		}
		if work.Boundary == boundary.ID {
			return true
		}
		if _, _, end, err := findAlfredReply(ctx, d.store.DB(), work, d.alfredCodexTurn(ctx)); err == nil && end.ID == boundary.ID {
			return true
		}
	}
	return false
}

func findAlfredReply(ctx context.Context, q store.Querier, work telegram.AlfredTurn, resolve ...func(event.Event) string) (event.Event, string, event.Event, error) {
	turnID := func(row event.Event) string { return payloadString(row.Payload, "turn_id") }
	if len(resolve) != 0 {
		turnID = resolve[0]
	}
	var prompt, none event.Event
	if work.Prompt == 0 && work.Typed == 0 && work.Queued != 0 {
		return prompt, "", none, nil // Still in the queue, without a prompt to reconcile.
	}
	at, after := work.Requested, int64(0)
	if work.Prompt > 0 {
		at, after = work.Started, work.Prompt-1 // Start at the exact persisted prompt.
	} else if work.Typed > 0 {
		at = work.Typed
	}
	for {
		const page = 100
		events, err := store.AlfredTurnEvents(ctx, q, work.Session, at, after, page)
		if err != nil {
			return none, "", none, err
		}
		for _, row := range events {
			at, after = row.Ts.UnixMilli(), row.ID
			if prompt.ID == 0 {
				if row.Kind == event.KindTurnUser && alfredMatchesPrompt(work, row) {
					prompt = row
				}
				continue
			}
			switch row.Kind {
			case event.KindContextClear:
				return prompt, "", row, nil
			case event.KindTurnUser:
				if alfredInterruptedPrompt(row) {
					return prompt, "", row, nil
				}
				if original, current := turnID(prompt), turnID(row); prompt.Source == event.SourceCodex && row.Source == event.SourceCodex {
					if original != "" && current != "" {
						if original != current {
							return prompt, "", row, nil
						}
						continue
					}
					if work.Rechecked {
						return prompt, "", none, nil // Wait for exact rollout evidence.
					}
				}
				if !alfredSameTurnPrompt(prompt, row) {
					return prompt, "", row, nil
				}
			case event.KindTurnEnd:
				text, known := row.FinalAnswer()
				if !known || row.Source != event.SourceCodex && row.Source != event.SourceTranscript {
					continue
				}
				promptTurn, endTurn := turnID(prompt), turnID(row)
				if work.Rechecked && (row.Source != event.SourceCodex || promptTurn == "" || endTurn == "") {
					continue // Reopened routes require a positively identified canonical completion.
				}
				if promptTurn != "" && endTurn != "" && promptTurn != endTurn {
					continue
				}
				return prompt, text, row, nil
			}
		}
		if len(events) < page {
			return prompt, "", none, nil
		}
	}
}

func alfredMatchesPrompt(work telegram.AlfredTurn, row event.Event) bool {
	if work.Prompt > 0 {
		return row.ID == work.Prompt
	}
	if request := payloadString(row.Payload, "telegram_request"); request != "" {
		return request == work.Request
	}
	if work.Digest == "" || row.Ts.After(time.UnixMilli(work.Typed).Add(viaWindow)) {
		return false
	}
	return telegram.AlfredPromptDigest(alfredPromptText(row)) == work.Digest
}

func alfredPromptText(row event.Event) string {
	if prompt := payloadString(row.Payload, "prompt"); prompt != "" {
		return prompt
	}
	return payloadString(row.Payload, "text")
}

func alfredInterruptedPrompt(row event.Event) bool {
	text := alfredPromptText(row)
	return text == "[Request interrupted by user]" || text == "[Request interrupted by user for tool use]"
}

func alfredSameTurnPrompt(original, row event.Event) bool {
	if alfredInterruptedPrompt(row) {
		return false
	}
	if request := payloadString(row.Payload, "telegram_request"); request != "" &&
		request == payloadString(original.Payload, "telegram_request") {
		return true
	}
	if turn := payloadString(original.Payload, "turn_id"); turn != "" {
		return turn == payloadString(row.Payload, "turn_id")
	}
	var input struct {
		Queued bool `json:"queued"`
	}
	_ = json.Unmarshal(row.Payload, &input)
	if input.Queued {
		return true // Claude accepted this as steering during the same turn.
	}
	if prompt := payloadString(original.Payload, "prompt_id"); prompt != "" {
		return prompt == payloadString(row.Payload, "prompt_id")
	}
	// Older Claude writers sometimes record a prompt once in each plane
	// without a shared id. The transcript's immediate echo is the same input.
	return original.Source == event.SourceHook && row.Source == event.SourceTranscript &&
		row.Ts.Sub(original.Ts) <= runSlack && sameWords(alfredPromptText(original)) == sameWords(alfredPromptText(row))
}
