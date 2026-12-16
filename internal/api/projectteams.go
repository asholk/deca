package api

import (
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strings"
	"unicode/utf8"
)

var teamCodePattern = regexp.MustCompile(`^[A-Z][A-Z0-9-]{0,15}$`)

type projectTeam struct {
	Code string `json:"code"`
	Name string `json:"name"`
}

func (s *Server) handleProjectTeams(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if r.Method == http.MethodPost {
		var team projectTeam
		if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&team); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "send a team code and name"})
			return
		}
		team.Code = strings.ToUpper(strings.TrimSpace(team.Code))
		team.Name = strings.Join(strings.Fields(team.Name), " ")
		if !teamCodePattern.MatchString(team.Code) || team.Name == "" || utf8.RuneCountInString(team.Name) > 80 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "use a team code of up to 16 ASCII letters, digits or hyphens starting with a letter, and a name of up to 80 characters"})
			return
		}
		if _, err := s.d.Store.DB().ExecContext(ctx, `INSERT INTO project_teams(code, name) VALUES (?, ?) ON CONFLICT(code) DO NOTHING`, team.Code, team.Name); err != nil {
			s.fail(w, err)
			return
		}
	}
	rows, err := s.d.Store.DB().QueryContext(ctx, `SELECT code, name FROM project_teams ORDER BY name COLLATE NOCASE, code`)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer rows.Close()
	teams := []projectTeam{}
	for rows.Next() {
		var team projectTeam
		if err := rows.Scan(&team.Code, &team.Name); err != nil {
			s.fail(w, err)
			return
		}
		teams = append(teams, team)
	}
	if err := rows.Err(); err != nil {
		s.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"teams": teams})
}
