package telegram

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	NexusBacklogPath    = "/v1/telegram/nexus/backlog"
	HubNexusBacklogPath = "/v1/telegram/hub/nexus/backlog"
	MaxNexusBacklogBody = 16 << 10
)

var ErrNexusBacklogInput = errors.New("invalid Nexus backlog input")

type NexusBacklogInput struct {
	Title   string `json:"title"`
	Project string `json:"project,omitempty"`
	Detail  string `json:"detail,omitempty"`
}

type NexusBacklogItem struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Project   string `json:"project,omitempty"`
	Detail    string `json:"detail,omitempty"`
	CreatedAt int64  `json:"created_at"`
}

type NexusBacklogFilter struct {
	Query  string
	Before int64
	Limit  int
}

type NexusBacklogPage struct {
	Items      []NexusBacklogItem `json:"items"`
	NextBefore int64              `json:"next_before,omitempty"`
}

type NexusBacklogAdd struct {
	Item    NexusBacklogItem `json:"item"`
	Created bool             `json:"created"`
}

func ParseNexusBacklogFilter(values url.Values) (NexusBacklogFilter, error) {
	filter := NexusBacklogFilter{Query: values.Get("query")}
	if value := values.Get("before"); value != "" {
		n, err := strconv.ParseInt(value, 10, 64)
		if err != nil || n <= 0 {
			return filter, fmt.Errorf("%w: before must be a positive cursor", ErrNexusBacklogInput)
		}
		filter.Before = n
	}
	if value := values.Get("limit"); value != "" {
		n, err := strconv.Atoi(value)
		if err != nil || n < 1 || n > 200 {
			return filter, fmt.Errorf("%w: limit must be between 1 and 200", ErrNexusBacklogInput)
		}
		filter.Limit = n
	}
	return filter, nil
}

func (f NexusBacklogFilter) Values() url.Values {
	values := make(url.Values)
	if f.Query != "" {
		values.Set("query", f.Query)
	}
	if f.Before != 0 {
		values.Set("before", strconv.FormatInt(f.Before, 10))
	}
	if f.Limit != 0 {
		values.Set("limit", strconv.Itoa(f.Limit))
	}
	return values
}

// Only an active paired holder has a backlog. The encrypted hub identifies
// computers independently of any project title or entry ID they supply.
func (b *Bridge) NexusBacklog(ctx context.Context, filter NexusBacklogFilter) (NexusBacklogPage, error) {
	_, owner, _, err := b.nexusOwner()
	if err != nil {
		return NexusBacklogPage{}, err
	}
	return b.listNexusBacklog(ctx, owner, filter)
}

func backlogText(text string) string {
	normalized := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r) {
			return unicode.ToLower(r)
		}
		return ' '
	}, text)
	return strings.Join(strings.Fields(normalized), " ")
}

func backlogID(id int64) string { return "BL-" + strconv.FormatInt(id, 10) }

func scanBacklogItem(row interface{ Scan(...any) error }) (NexusBacklogItem, int64, error) {
	var item NexusBacklogItem
	var id int64
	err := row.Scan(&id, &item.Title, &item.Project, &item.Detail, &item.CreatedAt)
	if err == nil {
		item.ID = backlogID(id)
	}
	return item, id, err
}

func (b *Bridge) listNexusBacklog(ctx context.Context, owner string, filter NexusBacklogFilter) (NexusBacklogPage, error) {
	db := b.Store.nexusDB()
	if db == nil {
		return NexusBacklogPage{}, errors.New("Nexus backlog store is unavailable")
	}
	page := NexusBacklogPage{Items: []NexusBacklogItem{}}
	if filter.Before < 0 || filter.Limit < 0 || filter.Limit > 200 || len(filter.Query) > 1024 {
		return page, ErrNexusBacklogInput
	}
	limit := filter.Limit
	if limit == 0 {
		limit = 100
	}
	query := strings.TrimSpace(filter.Query)
	sqlText := "SELECT id, title, project, detail, created_at FROM telegram_nexus_backlog WHERE owner = ?"
	args := []any{owner}
	if filter.Before != 0 {
		sqlText += " AND id < ?"
		args = append(args, filter.Before)
	}
	if suffix, hasID := strings.CutPrefix(strings.ToUpper(query), "BL-"); hasID {
		if id, err := strconv.ParseInt(suffix, 10, 64); err == nil && id > 0 {
			sqlText += " AND id = ?"
			args = append(args, id)
			query = ""
		}
	}
	for _, word := range strings.Fields(backlogText(query)) {
		sqlText += " AND instr(search_text, ?) > 0"
		args = append(args, word)
	}
	sqlText += " ORDER BY id DESC LIMIT ?"
	args = append(args, limit+1)
	rows, err := db.QueryContext(ctx, sqlText, args...)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	var previous int64
	var pageBytes int
	for rows.Next() {
		item, id, err := scanBacklogItem(rows)
		if err != nil {
			return page, err
		}
		encoded, err := json.Marshal(item)
		if err != nil {
			return page, err
		}
		// Keep every page below the encrypted hub's response read limit.
		if len(page.Items) == limit || pageBytes+len(encoded) >= 768<<10 {
			page.NextBefore = previous
			break
		}
		page.Items = append(page.Items, item)
		pageBytes += len(encoded) + 1
		previous = id
	}
	return page, rows.Err()
}

func (b *Bridge) AddNexusBacklog(ctx context.Context, input NexusBacklogInput) (NexusBacklogAdd, error) {
	_, owner, _, err := b.nexusOwner()
	if err != nil {
		return NexusBacklogAdd{}, err
	}
	db := b.Store.nexusDB()
	if db == nil {
		return NexusBacklogAdd{}, errors.New("Nexus backlog store is unavailable")
	}
	input.Title = strings.Join(strings.Fields(input.Title), " ")
	input.Project = strings.Join(strings.Fields(input.Project), " ")
	input.Detail = strings.TrimSpace(input.Detail)
	title := backlogText(input.Title)
	project := backlogText(input.Project)
	if title == "" || utf8.RuneCountInString(input.Title) > 160 || utf8.RuneCountInString(input.Project) > 128 ||
		utf8.RuneCountInString(input.Detail) > 3000 {
		return NexusBacklogAdd{}, fmt.Errorf("%w: use a title of 1–160 characters, project up to 128 and details up to 3000", ErrNexusBacklogInput)
	}
	search := strings.Join([]string{title, project, backlogText(input.Detail)}, " ")
	item, _, err := scanBacklogItem(db.QueryRowContext(ctx, `
		INSERT INTO telegram_nexus_backlog (owner, project, project_key, title, title_key, detail, search_text, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (owner, project_key, title_key) DO NOTHING
		RETURNING id, title, project, detail, created_at`,
		owner, input.Project, project, input.Title, title, input.Detail, search, b.now().UnixMilli()))
	if errors.Is(err, sql.ErrNoRows) {
		item, _, err = scanBacklogItem(db.QueryRowContext(ctx, `
			SELECT id, title, project, detail, created_at FROM telegram_nexus_backlog
			WHERE owner = ? AND project_key = ? AND title_key = ?`, owner, project, title))
		return NexusBacklogAdd{Item: item}, err
	}
	return NexusBacklogAdd{Item: item, Created: err == nil}, err
}

func DecodeNexusBacklogInput(w http.ResponseWriter, r *http.Request) (NexusBacklogInput, error) {
	var input NexusBacklogInput
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, MaxNexusBacklogBody))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		return input, ErrNexusBacklogInput
	}
	var extra json.RawMessage
	if err := decoder.Decode(&extra); err != io.EOF {
		return input, ErrNexusBacklogInput
	}
	return input, nil
}

func serveHubNexusBacklog(b *Bridge, w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		filter, err := ParseNexusBacklogFilter(r.URL.Query())
		if err != nil {
			hubFail(w, err)
			return
		}
		page, err := b.NexusBacklog(r.Context(), filter)
		hubMiniAnswer(w, err, page)
		return
	}
	input, err := DecodeNexusBacklogInput(w, r)
	if err != nil {
		hubFail(w, err)
		return
	}
	result, err := b.AddNexusBacklog(r.Context(), input)
	hubMiniAnswer(w, err, result)
}

func (c HubClient) NexusBacklog(ctx context.Context, filter NexusBacklogFilter) (NexusBacklogPage, error) {
	var page NexusBacklogPage
	path := HubNexusBacklogPath
	if query := filter.Values().Encode(); query != "" {
		path += "?" + query
	}
	err := c.call(ctx, http.MethodGet, path, nil, &page)
	return page, err
}

func (c HubClient) AddNexusBacklog(ctx context.Context, input NexusBacklogInput) (NexusBacklogAdd, error) {
	var result NexusBacklogAdd
	err := c.call(ctx, http.MethodPost, HubNexusBacklogPath, input, &result)
	return result, err
}
