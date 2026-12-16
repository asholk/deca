package telegram

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/dspv/caprock/internal/store"
)

func TestAlfredStoresDistinctTechnicalAndTopicReplies(t *testing.T) {
	dir := t.TempDir()
	state, err := store.Open(t.Context(), filepath.Join(dir, "caprock.db"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer state.Close()
	b := New(mediaTestHost{}, dir, nil)
	b.Language = "ru"
	for range 2 {
		if err := b.EnableAlfred(t.Context(), state.DB()); err != nil {
			t.Fatal(err)
		}
	}
	var invalid int
	err = state.DB().QueryRowContext(t.Context(), `
		SELECT count(*) FROM (SELECT event, language FROM telegram_alfred_copy
		GROUP BY event, language HAVING count(*) <> CASE WHEN event IN (?, ?, ?) THEN 50 ELSE 25 END
		OR count(DISTINCT body) <> count(*))`, alfredTopicAccepted, "alfred.computer_offline", alfredThinkingEvent).Scan(&invalid)
	if err != nil || invalid != 0 {
		t.Fatalf("invalid Alfred reply groups: %d, %v", invalid, err)
	}
	var entries int
	if err := state.DB().QueryRowContext(t.Context(), `SELECT count(*) FROM telegram_alfred_copy`).Scan(&entries); err != nil || entries == 0 {
		t.Fatalf("missing Alfred catalogue: %d, %v", entries, err)
	}
	replies := make(map[string]bool)
	for range 15 {
		reply := b.technical("Choose a session to send a task.")
		if !strings.HasPrefix(reply, b.alfredName()+"\n") || !strings.Contains(reply, "\u0441\u044d\u0440") && !strings.Contains(reply, "\u0421\u044d\u0440") {
			t.Fatalf("unsigned or generic reply: %q", reply)
		}
		replies[reply] = true
	}
	if len(replies) < 2 {
		t.Fatal("the catalogue returned the same reply every time")
	}
	if _, err := state.DB().ExecContext(t.Context(), `UPDATE telegram_alfred_copy SET body = 'SQL-only confirmation.' WHERE event = ? AND language = 'ru'`, alfredTopicAccepted); err != nil {
		t.Fatal(err)
	}
	if got := b.topicConfirmation(t.Context(), 0, nil); got != "SQL-only confirmation." {
		t.Fatalf("topic confirmation did not read SQL: %q", got)
	}
}

func TestAlfredReplacesLegacyRussianCopyAndPreservesEdits(t *testing.T) {
	dir := t.TempDir()
	state, err := store.Open(t.Context(), filepath.Join(dir, "caprock.db"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer state.Close()

	const event = "alfred.task_queued"
	const previous = "\u041f\u0440\u0438\u043d\u044f\u043b\u0430, \u0441\u044d\u0440. \u041f\u043e\u0441\u0442\u0430\u0432\u0438\u043b\u0430 \u0437\u0430\u0434\u0430\u0447\u0443 \u0432 \u043e\u0447\u0435\u0440\u0435\u0434\u044c."
	const updated = "\u041f\u0440\u0438\u043d\u044f\u043b, \u0441\u044d\u0440. \u041f\u043e\u0441\u0442\u0430\u0432\u0438\u043b \u0437\u0430\u0434\u0430\u0447\u0443 \u0432 \u043e\u0447\u0435\u0440\u0435\u0434\u044c."
	const customized = "Custom confirmation."
	if _, err := state.DB().ExecContext(t.Context(), `
		INSERT INTO telegram_alfred_copy(event, language, variant, body)
		VALUES (?, 'ru', 0, ?), (?, 'ru', 1, ?)`, event, previous, event, customized); err != nil {
		t.Fatal(err)
	}
	b := New(mediaTestHost{}, dir, nil)
	b.Language = "ru"
	if err := b.EnableAlfred(t.Context(), state.DB()); err != nil {
		t.Fatal(err)
	}
	for variant, want := range []string{updated, customized} {
		var got string
		err := state.DB().QueryRowContext(t.Context(), `
			SELECT body FROM telegram_alfred_copy WHERE event = ? AND language = 'ru' AND variant = ?`, event, variant).Scan(&got)
		if err != nil || got != want {
			t.Errorf("variant %d = %q, %v; want %q", variant, got, err, want)
		}
	}
}

func TestMiniRichReplyFormatsTextWithoutInterpretingAgentHTML(t *testing.T) {
	got := miniRichReply("Session <name>", "## Checks\n- **Passed**\n- `report.txt`\n\n```sh\n<img src=x>\n```")
	want := "<h3>Session &lt;name&gt;</h3><h4>Checks</h4><ul><li><b>Passed</b></li><li><code>report.txt</code></li></ul><pre>&lt;img src=x&gt;\n</pre>"
	if got != want {
		t.Fatalf("formatted reply = %q; want %q", got, want)
	}
}
