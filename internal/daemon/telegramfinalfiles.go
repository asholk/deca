package daemon

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"regexp"
	"slices"
	"strings"

	"github.com/dspv/caprock/internal/api"
	"github.com/dspv/caprock/internal/store"
	"github.com/dspv/caprock/internal/telegram"
)

type localTelegramOutbox struct {
	telegram.HubMessage
	Files *telegram.FinalFileBatch `json:"local_files,omitempty"`
}

var finalCitation = regexp.MustCompile(`:codex-file-citation\{[^\r\n}]{1,1000}\}`)
var finalOutputPath = regexp.MustCompile(`\bpath="([^"\r\n]+)"`)
var finalFileLink = regexp.MustCompile(`\[[^\]\r\n]+\]\((<[^>\r\n]+>|[^()\r\n]+)\)`)

func telegramFinalPaths(text string) []string {
	var paths []string
	add := func(path string) {
		path = strings.TrimSpace(strings.Trim(path, "<>"))
		if len(paths) >= 8 || path == "" || slices.Contains(paths, path) || !api.TelegramOutputFileType(path) {
			return
		}
		paths = append(paths, path)
	}
	for _, mark := range finalCitation.FindAllString(text, -1) {
		if !strings.Contains(mark, `purpose="output"`) {
			continue
		}
		if part := finalOutputPath.FindStringSubmatch(mark); part != nil {
			add(part[1])
		}
	}
	for _, link := range finalFileLink.FindAllStringSubmatch(text, -1) {
		add(link[1])
	}
	return paths
}

func (d *Daemon) sendRelayFinalFiles(ctx context.Context, holder, final string, batch *telegram.FinalFileBatch) error {
	return d.withFinalFiles(ctx, batch.Session, batch.Paths, func(name string, file *os.File, index int) error {
		sum := sha256.Sum256(fmt.Appendf(nil, "%s:%d", final, index))
		qctx, cancel := context.WithTimeout(ctx, telegram.DocumentUploadTimeout)
		defer cancel()
		_, err := d.tg.RelayFinalDocument(qctx, d.hubClient(holder), holder, batch.Session, final, fmt.Sprintf("%x", sum[:12]), name, file)
		if telegram.Refused(err) || telegram.NotHolder(err) {
			return nil
		}
		return err
	})
}

func (d *Daemon) sendLocalFinalFiles(ctx context.Context, target *telegram.PrivateTarget, final int64, session string, paths []string) {
	qctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), telegram.DocumentUploadTimeout)
	defer cancel()
	if err := d.withFinalFiles(qctx, session, paths, func(name string, file *os.File, _ int) error {
		_, err := d.tg.SendFinalDocument(qctx, *target, final, name, file)
		return err
	}); err != nil {
		d.log.Warn("telegram: final attachment could not be delivered", "session_id", session)
	}
}

func (d *Daemon) withFinalFiles(ctx context.Context, session string, paths []string, send func(string, *os.File, int) error) error {
	sess, err := store.GetSession(ctx, d.store.DB(), session)
	if err != nil {
		return nil
	}
	for i, path := range paths[:min(len(paths), 8)] {
		if err := ctx.Err(); err != nil {
			return err
		}
		file, name, err := api.OpenTelegramOutputFile(sess.Cwd, path)
		if err != nil {
			continue
		}
		err = send(name, file, i)
		_ = file.Close()
		if err != nil {
			return err
		}
	}
	return nil
}
