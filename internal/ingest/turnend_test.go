package ingest

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/dspv/caprock/internal/event"
	"github.com/dspv/caprock/internal/store"
)

func responseLine(uuid, parent, id, reason, content string) string {
	return transcriptLine("assistant", uuid, parent, fmt.Sprintf(
		`"message":{"id":%q,"model":"claude-opus-5","stop_reason":%q,"content":%s}`, id, reason, content))
}

func transcriptLine(kind, uuid, parent, fields string) string {
	return fmt.Sprintf(`{"type":%q,"uuid":%q,"parentUuid":%q,"sessionId":%q,"timestamp":"2026-08-18T10:00:11.100Z",%s}`+"\n",
		kind, uuid, parent, oversizeSession, fields)
}

func durationLine(uuid, parent string) string {
	return transcriptLine("system", uuid, parent, `"subtype":"turn_duration","durationMs":11000`)
}

func completedResponses(t *testing.T, tl *Tailer) []event.Event {
	t.Helper()
	rows, err := store.LastEventsFiltered(context.Background(), tl.Store.DB(), oversizeSession, 20, store.EventFilter{
		Kinds: []string{string(event.KindTurnEnd)},
	})
	if err != nil {
		t.Fatal(err)
	}
	return rows
}

func TestTurnEndWaitsForFinalResponseAcrossReadsAndRestart(t *testing.T) {
	for _, restart := range []bool{false, true} {
		t.Run(fmt.Sprintf("restart=%t", restart), func(t *testing.T) {
			ctx := context.Background()
			tl, path := oversizeTailer(t)
			prompt := transcriptLine("user", "user", "", `"message":{"content":"Please do the work"}`)
			progress := responseLine("progress", "user", "tool-message", "tool_use", `[{"type":"text","text":"Work in progress"}]`)
			provisional := responseLine("provisional", "progress", "first-end", "end_turn", `[{"type":"text","text":"I might be done"}]`)
			continued := transcriptLine("user", "continued", "provisional", `"isMeta":true,"message":{"content":"Stop hook asks to keep working"}`)
			firstBlock := responseLine("first-block", "continued", "last-message", "", `[{"type":"text","text":"  First paragraph"}]`)
			appendTo(t, path, prompt+progress+provisional+continued+firstBlock)
			tl.pass(ctx, false)
			if ends := completedResponses(t, tl); len(ends) != 0 {
				t.Fatalf("unfinished turn became %#v", ends)
			}
			fresh := func() {
				if restart {
					tl = New(tl.Root, tl.Recorder, tl.Store, nil)
					if err := tl.discover(nil); err != nil {
						t.Fatal(err)
					}
					tl.pass(ctx, false) // no bytes have been appended yet
				}
			}
			fresh()
			appendTo(t, path, responseLine("last-block", "first-block", "last-message", "end_turn",
				`[{"type":"thinking","thinking":"Private"},{"type":"text","text":"Second paragraph"}]`)+
				transcriptLine("system", "summary", "last-block", `"subtype":"stop_hook_summary"`))
			tl.pass(ctx, false)
			if ends := completedResponses(t, tl); len(ends) != 0 {
				t.Fatalf("Stop hook summary became %#v", ends)
			}
			fresh()
			end := durationLine("duration", "summary")
			appendTo(t, path, end+end)
			tl.pass(ctx, false)
			ends := completedResponses(t, tl)
			if len(ends) != 1 || ends[0].Key != "turn-end:duration" || ends[0].Source != event.SourceTranscript || ends[0].Subagent() {
				t.Fatalf("turn ends = %#v", ends)
			}
			if text, known := ends[0].FinalAnswer(); !known || text != "  First paragraph\nSecond paragraph" {
				t.Fatalf("answer = %q, known = %v", text, known)
			}
		})
	}
}

func TestTurnEndIgnoresUnconfirmedResponsesAndPreservesKnownEmpty(t *testing.T) {
	tl, path := oversizeTailer(t)
	appendTo(t, path,
		responseLine("interrupted", "", "interrupted", "end_turn", `[{"type":"text","text":"Interrupted response"}]`)+
			transcriptLine("user", "interrupt", "interrupted", `"message":{"content":"[Request interrupted by user]"}`)+
			durationLine("interrupted-duration", "interrupt")+
			transcriptLine("assistant", "synthetic", "", `"message":{"model":"<synthetic>","id":"synthetic","stop_reason":"end_turn","content":[{"type":"text","text":"Notice"}]}`)+
			durationLine("synthetic-duration", "synthetic")+
			transcriptLine("assistant", "side", "", `"isSidechain":true,"message":{"model":"claude-opus-5","id":"side","stop_reason":"end_turn","content":[{"type":"text","text":"Subagent only"}]}`)+
			transcriptLine("system", "side-duration", "side", `"subtype":"turn_duration","agentId":"subagent"}`)+
			durationLine("orphan-duration", "side")+
			responseLine("empty", "", "empty", "end_turn", `[{"type":"thinking","thinking":"Private"}]`)+
			durationLine("empty-duration", "empty"))
	tl.pass(context.Background(), false)
	ends := completedResponses(t, tl)
	if len(ends) != 1 || ends[0].Key != "turn-end:empty-duration" {
		t.Fatalf("turn ends = %#v", ends)
	}
	if text, known := ends[0].FinalAnswer(); !known || text != "" {
		t.Fatalf("answer = %q, known = %v", text, known)
	}
}

func TestTurnEndFromCleanStopHookWithoutDuration(t *testing.T) {
	ctx := context.Background()
	tl, path := oversizeTailer(t)
	want := strings.Repeat("long reply\n", MaxAssistantText/len("long reply\n")+1) + "Final line"
	appendTo(t, path,
		responseLine("answer", "", "message", "end_turn", fmt.Sprintf(`[{"type":"text","text":%q}]`, want))+
			transcriptLine("attachment", "snapshot", "answer", `"attachment":{"type":"prompt_snapshot"}`)+
			transcriptLine("system", "summary", "snapshot", `"subtype":"stop_hook_summary","preventedContinuation":false,"hookErrors":[],"hookAdditionalContext":[],"stopReason":""`))
	tl.pass(ctx, false)
	ends := completedResponses(t, tl)
	if len(ends) != 1 || ends[0].Key != "turn-end:summary" {
		t.Fatalf("turn ends = %#v", ends)
	}
	if text, known := ends[0].FinalAnswer(); !known || text != want {
		t.Fatalf("answer changed, got %d bytes, want %d, known = %v", len(text), len(want), known)
	}
	appendTo(t, path, durationLine("duration", "summary"))
	tl.pass(ctx, false)
	if ends := completedResponses(t, tl); len(ends) != 1 || ends[0].Key != "turn-end:summary" {
		t.Fatalf("turn duration duplicated %#v", ends)
	}
}

func TestTurnEndWaitsWhenStopHookCanContinue(t *testing.T) {
	for name, fields := range map[string]string{
		"block":      `"preventedContinuation":false,"hookErrors":["Run the tests"],"hookAdditionalContext":[]`,
		"context":    `"preventedContinuation":false,"hookErrors":[],"hookAdditionalContext":["Run the tests"]`,
		"forced":     `"preventedContinuation":true,"hookErrors":[],"hookAdditionalContext":[],"stopReason":"Stop now"`,
		"incomplete": `"preventedContinuation":false`,
	} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			tl, path := oversizeTailer(t)
			appendTo(t, path,
				responseLine("provisional", "", "message", "end_turn", `[{"type":"text","text":"Provisional"}]`)+
					transcriptLine("system", "summary", "provisional", `"subtype":"stop_hook_summary",`+fields))
			tl.pass(ctx, false)
			if ends := completedResponses(t, tl); len(ends) != 0 {
				t.Fatalf("uncertain hook outcome completed %#v", ends)
			}
			appendTo(t, path,
				transcriptLine("user", "feedback", "summary", `"isMeta":true,"message":{"content":"Run the tests"}`)+
					responseLine("final", "feedback", "new-message", "end_turn", `[{"type":"text","text":"Final"}]`)+
					durationLine("duration", "final"))
			tl.pass(ctx, false)
			ends := completedResponses(t, tl)
			if len(ends) != 1 || ends[0].Key != "turn-end:duration" {
				t.Fatalf("turn ends = %#v", ends)
			}
			if text, known := ends[0].FinalAnswer(); !known || text != "Final" {
				t.Fatalf("answer = %q, known = %v", text, known)
			}
		})
	}
}
