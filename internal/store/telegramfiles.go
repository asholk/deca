package store

import "context"

// TelegramFile describes a file mentioned in a session. Its contents stay
// at the source until the owner requests a preview or download.
type TelegramFile struct {
	Ref, Name, MIME string
	Size            int64
}

func (s *Store) KeepTelegramFiles(ctx context.Context, session string, files []TelegramFile, replace bool) error {
	if len(files) == 0 && !replace {
		return nil
	}
	return s.WithTx(ctx, func(q Querier) error {
		if replace {
			if _, err := q.ExecContext(ctx, `DELETE FROM telegram_session_files WHERE session_id = ?`, session); err != nil {
				return err
			}
		}
		for _, file := range files {
			if _, err := q.ExecContext(ctx, `INSERT INTO telegram_session_files(session_id, ref, name, mime, size)
				VALUES (?, ?, ?, ?, ?) ON CONFLICT(session_id, ref) DO UPDATE SET name=excluded.name, mime=excluded.mime, size=excluded.size`,
				session, file.Ref, file.Name, file.MIME, file.Size); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) HasTelegramFile(ctx context.Context, session, ref string) bool {
	var found int
	return s.DB().QueryRowContext(ctx, `SELECT 1 FROM telegram_session_files WHERE session_id = ? AND ref = ?`, session, ref).Scan(&found) == nil
}
