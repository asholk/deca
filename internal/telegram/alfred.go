package telegram

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"strings"
	"time"
)

//go:embed alfred-copy.json
var alfredCopy []byte

// EnableAlfred uses the holder's existing database for bot copy. Replace
// retired Russian variants only when the stored text matches the old default.
func (b *Bridge) EnableAlfred(ctx context.Context, db *sql.DB) error {
	b.Alfred = true
	var lines struct {
		Lead            map[string][]string
		Events          map[string]map[string][]string
		Plain           map[string]map[string][]string
		PreviousRussian map[string]map[int]*string `json:"previous_russian"`
	}
	if err := json.Unmarshal(alfredCopy, &lines); err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, `
		INSERT INTO telegram_alfred_copy(event, language, variant, body) VALUES(?, ?, ?, ?)
		ON CONFLICT(event, language, variant) DO UPDATE SET body = excluded.body
		WHERE telegram_alfred_copy.body = ?`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for event, options := range lines.Events {
		for lang, endings := range options {
			for i, lead := range lines.Lead[lang] {
				for j, ending := range endings {
					if _, err := stmt.ExecContext(ctx, event, lang, i*len(endings)+j, lead+" "+ending, nil); err != nil {
						return err
					}
				}
			}
		}
	}
	for event, options := range lines.Plain {
		for lang, variants := range options {
			for variant, line := range variants {
				var previous *string
				if lang == "ru" {
					previous = lines.PreviousRussian[event][variant]
				}
				if _, err := stmt.ExecContext(ctx, event, lang, variant, line, previous); err != nil {
					return err
				}
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	b.alfredDB = db
	return nil
}

const alfredTopicAccepted = "topic.task_delivered"

func (b *Bridge) topicConfirmation(ctx context.Context, queued int64, err error) string {
	if err != nil {
		return b.tr("Sir, the manager could not receive the task.")
	}
	if queued != 0 {
		return b.tr("Sir, task queued.")
	}
	if b.alfredDB != nil {
		lang := "en"
		if b.Language == "ru" {
			lang = "ru"
		}
		ctx, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		var line string
		if b.alfredDB.QueryRowContext(ctx, `SELECT body FROM telegram_alfred_copy
			WHERE event = ? AND language = ? ORDER BY RANDOM() LIMIT 1`, alfredTopicAccepted, lang).Scan(&line) == nil {
			if line = strings.Join(strings.Fields(line), " "); line != "" {
				return line
			}
		}
	}
	return b.tr("Sir, task passed on.")
}

func (b *Bridge) alfredName() string {
	if b.Language == "ru" {
		return "\u0410\u043b\u044c\u0444\u0440\u0435\u0434"
	}
	return "Alfred"
}

func (b *Bridge) technicalLine(event string) string {
	text := b.tr(event)
	if !b.Alfred {
		return text
	}
	lang := "en"
	if b.Language == "ru" {
		lang = "ru"
	}
	var line string
	if b.alfredDB != nil {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if err := b.alfredDB.QueryRowContext(ctx, `
			SELECT body FROM telegram_alfred_copy WHERE language = ? AND
			event = CASE WHEN EXISTS (
				SELECT 1 FROM telegram_alfred_copy WHERE event = ? AND language = ?
			) THEN ? ELSE '*' END ORDER BY RANDOM() LIMIT 1`, lang, event, lang, event).Scan(&line); err == nil {
			return strings.ReplaceAll(line, "{message}", text)
		}
	}
	if lang == "ru" {
		return "\u0421\u044d\u0440. " + text
	}
	return "Sir. " + text
}

func (b *Bridge) technical(event string) string {
	line := b.technicalLine(event)
	if b.Alfred {
		return b.alfredName() + "\n" + line
	}
	return line
}

func (b *Bridge) signTechnicalHTML(markup string) string {
	if b.Alfred {
		return "<b>" + b.alfredName() + "</b>\n" + markup
	}
	return markup
}

func (b *Bridge) technicalCard(event string) string {
	return b.signTechnicalHTML(Escape(b.technicalLine(event)))
}
