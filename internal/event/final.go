package event

import (
	"encoding/json"
	"strings"

	"github.com/dspv/caprock/internal/modelclass"
)

// RequestCompletion distinguishes a public, terminal answer from interim
// prose, questions, interrupted turns and child-agent output.
func (e Event) RequestCompletion() (string, bool) {
	if e.Kind != KindTurnEnd || e.Source == SourceImport || modelclass.IsInternal(e.Model) || e.Subagent() {
		return "", false
	}
	text, known := e.FinalAnswer()
	text = strings.TrimSpace(text)
	return text, known && text != ""
}

// FinalAnswer reads the completed turn's own answer. Known empty includes
// interrupted turns and prevents a caller from substituting progress prose.
func (e Event) FinalAnswer() (text string, known bool) {
	var payload struct {
		LastAssistantMessage string `json:"last_assistant_message"`
		FinalAnswerKnown     bool   `json:"final_answer_known"`
		Interrupted          bool   `json:"interrupted"`
	}
	if json.Unmarshal(e.Payload, &payload) != nil {
		return "", false
	}
	if payload.Interrupted {
		return "", true
	}
	return payload.LastAssistantMessage, payload.FinalAnswerKnown || strings.TrimSpace(payload.LastAssistantMessage) != ""
}
