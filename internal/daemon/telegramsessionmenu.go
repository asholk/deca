package daemon

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/dspv/caprock/internal/agents"
	"github.com/dspv/caprock/internal/api"
	"github.com/dspv/caprock/internal/codex"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/telegram"
)

var telegramSettingsMu sync.Mutex

var telegramModes = map[string]string{
	"default": "Подтверждать действия", "acceptEdits": "Разрешить правки в проекте",
	"plan": "Только чтение / план", "auto": "Авто", "bypassPermissions": "Без подтверждений", "dontAsk": "Без запросов",
}

func (a *agentAdapter) telegramSessionMenu(ctx context.Context, req telegram.SessionMenuRequest) (telegram.SessionMenuState, error) {
	if req.Action != "status" {
		telegramSettingsMu.Lock()
		defer telegramSettingsMu.Unlock()
	}
	state := telegram.SessionMenuState{Model: "По настройкам агента", Mode: "По настройкам агента"}
	if a.m == nil || a.d.queue == nil {
		return state, errors.New("agent controller unavailable")
	}
	ag, ok := a.m.Get(req.Session)
	if !ok || ag.Current() != req.Session || (ag.Kind != agents.AgentClaude && ag.Kind != agents.AgentCodex) {
		return state, errors.New("session is unavailable")
	}
	sess, err := store.GetSession(ctx, a.d.store.DB(), req.Session)
	if err != nil {
		return state, err
	}
	waiting, err := a.d.queue.waiting(ctx, ag)
	if err != nil {
		return state, err
	}
	if waiting == "" && ag.Kind == agents.AgentCodex && sess.Status == store.StatusActive {
		waiting = api.WaitingTurn
	}
	if waiting == "" && a.m.TerminalPrompt(req.Session) != "" {
		waiting = api.WaitingQuestion
	}
	if waiting == "" {
		if dialog, ok := a.m.TelegramDialog(req.Session); ok && len(dialog.Options) != 0 {
			waiting = api.WaitingPermission
		}
	}
	activeModel := sess.Model
	mode := ""
	switch ag.Kind {
	case agents.AgentClaude:
		state.Agent = "Claude Code"
		mode, _, _, _ = a.m.SessionMode(req.Session)
		if activeModel == "" {
			activeModel = agents.ReadLaunch(ag.Command).Model
		}
		state.Models = []telegram.SessionMenuChoice{{Value: "opus", Label: "Opus"}, {Value: "sonnet", Label: "Sonnet"}, {Value: "haiku", Label: "Haiku"}}
	case agents.AgentCodex:
		state.Agent = "Codex"
		switch {
		case strings.Contains(ag.Command, " --sandbox read-only --ask-for-approval on-request"):
			mode = "plan"
		case strings.Contains(ag.Command, " --sandbox workspace-write --ask-for-approval on-request"):
			mode = "acceptEdits"
		case strings.Contains(ag.Command, " --dangerously-bypass-approvals-and-sandbox"):
			mode = "bypassPermissions"
		}
		for _, model := range codex.ListedModels() {
			state.Models = append(state.Models, telegram.SessionMenuChoice{Value: model.ID, Label: model.Label})
		}
	}
	modeChoices := []string{"acceptEdits", "plan"}
	if ag.Kind == agents.AgentClaude {
		modeChoices = append([]string{"default"}, modeChoices...)
	}
	for _, value := range modeChoices {
		label := telegramModes[value]
		if ag.Kind == agents.AgentClaude && value == "plan" {
			label = "Сначала составить план"
		}
		if ag.Kind == agents.AgentCodex && value == "plan" {
			label = "Только чтение"
		}
		state.Modes = append(state.Modes, telegram.SessionMenuChoice{Value: value, Label: label})
	}
	if activeModel != "" {
		state.Model = activeModel
	}
	if label := telegramModes[mode]; label != "" {
		state.Mode = label
	}
	switch waiting {
	case api.WaitingPermission:
		state.Status = "Ждёт подтверждения"
	case api.WaitingQuestion:
		state.Status = "Ждёт ответа"
	case api.WaitingTurn:
		state.Status = "В работе"
	default:
		state.Status = "Готов к вводу"
	}
	if req.Action == "status" && req.Value == "" {
		return state, nil
	}
	if waiting != "" || a.m.TerminalPrompt(req.Session) != "" {
		return state, errors.New("session is waiting for its current action")
	}
	if _, found := a.m.TelegramDialog(req.Session); found {
		return state, errors.New("session has an open dialog")
	}
	switch req.Action {
	case "mode":
		if !menuHasChoice(state.Modes, req.Value) {
			return state, errors.New("invalid permission mode")
		}
		if mode == req.Value {
			return state, nil
		}
		if ag.Kind == agents.AgentClaude {
			v, err := a.SetPermissionMode(ctx, req.Session, req.Value, false)
			if err == nil {
				state.Mode = telegramModes[v.Mode]
			}
			return state, err
		}
	case "model":
		if !menuHasChoice(state.Models, req.Value) {
			return state, errors.New("invalid model")
		}
		if activeModel == req.Value {
			return state, nil
		}
	default:
		return state, errors.New("invalid menu action")
	}
	if !sess.HasTranscript || (ag.Kind == agents.AgentCodex && sess.NativeID == "") {
		return state, errors.New("session history is not available to resume")
	}
	// A model change keeps the current agent, sign-in and permission mode.
	// An explicit policy outside the known Codex presets must be handled
	// by that session's own launcher rather than quietly replaced here.
	if req.Action == "model" && ag.Kind == agents.AgentCodex &&
		(strings.Contains(ag.Command, " --sandbox ") || strings.Contains(ag.Command, " --ask-for-approval ")) &&
		mode != "plan" && mode != "acceptEdits" {
		return state, errors.New("custom Codex policy is not supported by this menu")
	}
	model, newMode := activeModel, mode
	if req.Action == "model" {
		model = req.Value
	} else {
		newMode = req.Value
	}
	start := map[string]any{"cwd": ag.Cwd, "resume": req.Session, "effort": sess.Effort, "subagent_model": sess.SubagentModel}
	a.m.SetRestarting(req.Session, true)
	defer time.AfterFunc(3*time.Second, func() { a.m.SetRestarting(req.Session, false) })
	cols, rows, err := a.m.StopForRestart(ctx, req.Session)
	if err != nil {
		return state, err
	}
	start["cols"], start["rows"] = cols, rows
	setLaunch := func(model, mode string) {
		if ag.Kind == agents.AgentClaude && mode == agents.ModeDefault {
			mode = "manual"
		}
		start["model"], start["permission_mode"] = model, mode
	}
	setLaunch(model, newMode)
	launchCtx := context.WithoutCancel(ctx)
	if _, _, err = a.Spawn(launchCtx, start); err != nil {
		setLaunch(activeModel, mode)
		_, _, _ = a.Spawn(launchCtx, start)
		return state, err
	}
	if req.Action == "model" {
		state.Model = model
	} else {
		state.Mode = telegramModes[newMode]
	}
	return state, nil
}

func menuHasChoice(choices []telegram.SessionMenuChoice, value string) bool {
	for _, choice := range choices {
		if choice.Value == value {
			return true
		}
	}
	return false
}
