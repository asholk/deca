package ingest

import (
	"bufio"
	"cmp"
	"context"
	"io"
	"strings"
	"time"

	"github.com/dspv/caprock/internal/event"
)

const subtypeTurnDuration = "turn_duration"

// finalResponse holds the most recent main-thread API response. Claude writes
// its content blocks as separate records with a shared message ID. The API can
// end a response while a Stop hook continues the turn. A turn duration or a
// resolved Stop hook that supplied no feedback confirms the final response.
type finalResponse struct {
	sessionID  string
	messageID  string
	stopReason string
	textBlocks []string // append-only so a batch can restore its earlier slice on retry
	leafUUID   string
}

func (l *Line) mainThread() bool { return !l.IsSidechain && l.AgentID == "" }

func (l *Line) responseID() string {
	if l.Type != "assistant" || l.Message == nil || l.Message.Model == "<synthetic>" {
		return ""
	}
	return cmp.Or(l.Message.ID, l.UUID)
}

func (r *finalResponse) advance(l *Line, fallbackTs time.Time) (event.Event, bool) {
	if !l.mainThread() {
		return event.Event{}, false
	}
	if r.sessionID != l.SessionID {
		*r = finalResponse{}
	}
	switch l.Type {
	case "assistant":
		id := l.responseID()
		if id == "" {
			*r = finalResponse{}
			break
		}
		if r.messageID != id || !r.parentMatches(l) {
			*r = finalResponse{sessionID: l.SessionID, messageID: id}
		}
		r.leafUUID = l.UUID
		if l.Message.StopReason != "" {
			r.stopReason = l.Message.StopReason
		}
		for _, block := range l.blocks() {
			if block.Type == "text" && block.Text != "" {
				r.textBlocks = append(r.textBlocks, block.Text)
			}
		}
	case "user":
		// Tool results, an interrupt marker, or the next user prompt all
		// move the turn past this response. A Stop hook can inject a user
		// record when it asks Claude to keep working.
		*r = finalResponse{}
	case TypeAttachment:
		if l.isPromptSnapshot() && r.messageID != "" && r.parentMatches(l) {
			r.leafUUID = cmp.Or(l.UUID, r.leafUUID)
		}
	case "system":
		switch l.Subtype {
		case SubtypeCompactBoundary:
			*r = finalResponse{}
		case subtypeTurnDuration:
			return r.finish(l, fallbackTs)
		case "stop_hook_summary":
			if r.messageID != "" && r.parentMatches(l) {
				if l.cleanStopHook() && r.stopReason == "end_turn" && l.UUID != "" && l.ParentUUID != "" {
					return r.finish(l, fallbackTs)
				}
				r.leafUUID = cmp.Or(l.UUID, r.leafUUID)
			} else {
				*r = finalResponse{}
			}
		}
	}
	return event.Event{}, false
}

// Versions and launch modes can omit turn_duration. A completed Stop hook
// without feedback is sufficient, but a Stop hook's block or additional
// context can keep the turn running after an API end_turn. Require the actual
// outcome fields to distinguish this from a summary in an unknown shape.
func (l *Line) cleanStopHook() bool {
	return l.PreventedContinuation != nil && !*l.PreventedContinuation && l.StopReason == "" &&
		l.HookErrors != nil && len(l.HookErrors) == 0 && l.HookAdditionalContext != nil && len(l.HookAdditionalContext) == 0
}

func (r *finalResponse) finish(l *Line, fallbackTs time.Time) (event.Event, bool) {
	answer := *r
	*r = finalResponse{}
	if answer.stopReason != "end_turn" || l.UUID == "" || !answer.parentMatches(l) {
		return event.Event{}, false
	}
	payload := map[string]any{
		"last_assistant_message": strings.Join(answer.textBlocks, "\n"), "final_answer_known": true,
		"session_id": l.SessionID, "_from": "transcript",
	}
	if l.Subtype == subtypeTurnDuration {
		payload["duration_ms"] = nonNegative(l.DurationMs)
	}
	return event.Event{
		SessionID: l.SessionID, Source: event.SourceTranscript, Kind: event.KindTurnEnd,
		Ts: l.Ts(fallbackTs), Key: "turn-end:" + l.UUID, MsgID: answer.messageID,
		Payload: mustJSON(payload),
	}, true
}

func (r finalResponse) parentMatches(l *Line) bool {
	return r.leafUUID == "" || l.ParentUUID == "" || l.ParentUUID == r.leafUUID
}

// recoverFinalResponse reconstructs only the tailer's pending response after a
// restart. A user line, previous duration, or earlier API response makes the
// state independent of earlier history. Start close to the offset and widen the
// scan only when that suffix could start midway through the latest response.
func recoverFinalResponse(ctx context.Context, file io.ReaderAt, offset int64, maxLine int) finalResponse {
	for window := int64(32 << 10); ctx.Err() == nil; window *= 2 {
		start := max(int64(0), offset-window)
		reader := bufio.NewReaderSize(io.NewSectionReader(file, start, offset-start), 32<<10)
		if start != 0 {
			// The suffix can start inside a JSON record. Its remainder has
			// no effect until the window includes the entire record.
			skipRecord(ctx, reader)
		}
		var response finalResponse
		complete := start == 0
		for ctx.Err() == nil {
			raw, _, over, err := readRecord(ctx, reader, maxLine)
			if err != nil {
				break
			}
			if over {
				response, complete = finalResponse{}, true
				continue
			}
			line, err := ParseLine(raw)
			if err != nil || !line.mainThread() {
				continue
			}
			switch line.Type {
			case "user":
				complete = true
			case "system":
				complete = complete || line.Subtype == subtypeTurnDuration || line.Subtype == SubtypeCompactBoundary
			case "assistant":
				id := line.responseID()
				complete = complete || id == "" || response.messageID != "" && response.messageID != id
			}
			_, finished := response.advance(line, time.Time{})
			complete = complete || finished
		}
		if complete {
			return response
		}
	}
	return finalResponse{}
}
