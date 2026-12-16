package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/dspv/caprock/internal/telegram"
)

func nexusCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "nexus", Short: "Read and update the paired Nexus workspace"}
	cmd.AddCommand(nexusBacklogCmd())
	return cmd
}

func nexusBacklogCmd() *cobra.Command {
	cmd := &cobra.Command{Use: "backlog", Short: "Search the shared Nexus backlog and record ideas"}
	var filter telegram.NexusBacklogFilter
	list := &cobra.Command{
		Use: "list", Short: "List backlog entries as JSON", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			path := telegram.NexusBacklogPath
			if query := filter.Values().Encode(); query != "" {
				path += "?" + query
			}
			var page telegram.NexusBacklogPage
			if err := nexusRequest(cmd.Context(), http.MethodGet, path, nil, &page); err != nil {
				return err
			}
			return json.NewEncoder(cmd.OutOrStdout()).Encode(page)
		},
	}
	list.Flags().StringVar(&filter.Query, "query", "", "match words in the title, project or details, or an exact BL ID")
	list.Flags().IntVar(&filter.Limit, "limit", 0, "entries per page, up to 200")
	list.Flags().Int64Var(&filter.Before, "before", 0, "next_before cursor from the preceding page")

	var input telegram.NexusBacklogInput
	add := &cobra.Command{
		Use: "add <title>", Short: "Record an idea or return the existing entry's ID", Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			input.Title = args[0]
			var result telegram.NexusBacklogAdd
			if err := nexusRequest(cmd.Context(), http.MethodPost, telegram.NexusBacklogPath, input, &result); err != nil {
				return err
			}
			return json.NewEncoder(cmd.OutOrStdout()).Encode(result)
		},
	}
	add.Flags().StringVar(&input.Project, "project", "", "project this idea belongs to")
	add.Flags().StringVar(&input.Detail, "detail", "", "context for deciding whether to work on the idea later")
	cmd.AddCommand(list, add)
	return cmd
}

// nexusRequest uses the selected profile's loopback API and never forwards
// the runtime credential to a redirect or a configured HTTP proxy.
func nexusRequest(ctx context.Context, method, path string, body, result any) error {
	runtime, err := runningDaemon()
	if err != nil {
		return err
	}
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, fmt.Sprintf("http://127.0.0.1:%d%s", runtime.Port, path), reader)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+runtime.Token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{
		Transport: &http.Transport{},
		Timeout:   30 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	defer client.CloseIdleConnections()
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		var failure struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&failure)
		if failure.Error == "" {
			failure.Error = http.StatusText(res.StatusCode)
		}
		return fmt.Errorf("Nexus request failed (%d): %s", res.StatusCode, strings.TrimSpace(failure.Error))
	}
	bodyReader := io.LimitReader(res.Body, 1<<20)
	if result == nil {
		_, err := io.Copy(io.Discard, bodyReader)
		return err
	}
	return json.NewDecoder(bodyReader).Decode(result)
}
