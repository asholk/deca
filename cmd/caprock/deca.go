package main

import (
	"encoding/json"
	"fmt"
	"io"

	"github.com/spf13/cobra"

	"github.com/dspv/caprock/internal/mcp"
)

func decaContextCmd() *cobra.Command {
	var options mcp.DECAContextOptions
	cmd := &cobra.Command{
		Use: "context", Short: "Read a fresh snapshot of sessions, projects and Telegram", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return json.NewEncoder(cmd.OutOrStdout()).Encode(mcp.DECAContext(cmd.Context(), mcp.DECAClient(), options))
		},
	}
	cmd.Flags().StringVar(&options.Query, "query", "", "search the recorded state")
	cmd.Flags().IntVar(&options.Limit, "limit", 0, "rows per section (default 12, at most 50)")
	cmd.Flags().BoolVar(&options.IncludeEnded, "include-ended", false, "include ended sessions")
	return cmd
}

func decaPromptHookCmd() *cobra.Command {
	return &cobra.Command{
		Use: "prompt-context", Short: "Print UserPromptSubmit context for Codex and Claude Code", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return json.NewEncoder(cmd.OutOrStdout()).Encode(map[string]any{
				"hookSpecificOutput": map[string]string{
					"hookEventName":     "UserPromptSubmit",
					"additionalContext": mcp.DECAPromptContext(cmd.Context(), mcp.DECAClient()),
				},
			})
		},
	}
}

// decaOperationCmd executes an explicit typed request supplied by a local
// caller. The prompt hook never calls this entry point.
func decaOperationCmd() *cobra.Command {
	return &cobra.Command{
		Use: "operation <name>", Short: "Apply an explicit DECA operation with JSON arguments on stdin", Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			for _, tool := range mcp.DECATools(mcp.DECAClient()) {
				if tool.Name != args[0] || !tool.Writes {
					continue
				}
				body, err := io.ReadAll(io.LimitReader(cmd.InOrStdin(), 65537))
				if err != nil {
					return err
				}
				if len(body) > 65536 {
					return fmt.Errorf("operation arguments exceed 65536 bytes")
				}
				out, err := tool.Call(cmd.Context(), body)
				if err != nil {
					return err
				}
				return json.NewEncoder(cmd.OutOrStdout()).Encode(out)
			}
			return fmt.Errorf("unknown DECA operation %q", args[0])
		},
	}
}
