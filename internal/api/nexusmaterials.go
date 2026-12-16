package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/dspv/caprock/internal/telegram"
)

func (s *Server) handleNexusMaterials(w http.ResponseWriter, r *http.Request) {
	if !s.telegramRuntimeOwner(r) {
		s.failCode(w, http.StatusForbidden, errors.New("Nexus materials require the local owner's runtime credential"))
		return
	}
	controller, ok := s.d.TelegramVia.(interface {
		NexusMaterials(context.Context, string, int64) (telegram.NexusMaterialsPage, error)
		RestoreNexusMaterial(context.Context, telegram.NexusMaterialRequest) (telegram.NexusMaterial, error)
	})
	if !ok {
		s.failCode(w, http.StatusNotImplemented, errors.New("Nexus materials are unavailable"))
		return
	}
	if r.Method == http.MethodGet {
		session, before, err := telegram.ParseNexusMaterialsQuery(r.URL.Query())
		if err != nil {
			s.failNexusMaterials(w, err)
			return
		}
		page, err := controller.NexusMaterials(r.Context(), session, before)
		if err != nil {
			s.failNexusMaterials(w, err)
			return
		}
		writeJSON(w, http.StatusOK, page)
		return
	}
	var req telegram.NexusMaterialRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		s.failNexusMaterials(w, telegram.ErrNexusMaterialInput)
		return
	}
	result, err := controller.RestoreNexusMaterial(r.Context(), req)
	if err != nil {
		s.failNexusMaterials(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) failNexusMaterials(w http.ResponseWriter, err error) {
	code := http.StatusBadGateway
	var hub *telegram.HubError
	switch {
	case errors.As(err, &hub) && (hub.Status == http.StatusBadRequest || hub.Status == http.StatusForbidden || hub.Status == http.StatusNotFound || hub.Status == http.StatusConflict):
		code = hub.Status
	case errors.Is(err, telegram.ErrNexusMaterialInput):
		code = http.StatusBadRequest
	case errors.Is(err, telegram.ErrNexusMaterialUnknown):
		code = http.StatusNotFound
	case errors.Is(err, telegram.ErrNotHolder):
		code = http.StatusConflict
	}
	s.failCode(w, code, err)
}
