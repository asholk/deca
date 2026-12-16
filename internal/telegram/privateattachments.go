package telegram

import (
	"path/filepath"
	"strconv"
	"strings"
)

func (b *Bridge) savePrivateAttachment(dst Live, request string, number int, file MiniFile) (string, error) {
	if !dst.Owned || !dst.Alive || dst.Chat || dst.Cwd == "" || b.PrivateAttachmentName == nil {
		return b.Host.SaveFile(file.Name, file.MIME, file.Data)
	}
	name, err := b.PrivateAttachmentName(file.Name, file.MIME)
	if err != nil {
		return "", err
	}
	if len(file.Data) == 0 {
		return "", errHubBad("empty file")
	}
	// Each item gets its own directory, even when two documents have the same
	// name. A retry of the same accepted draft resolves to the same path.
	namespace := "private-" + strings.ToLower(request) + "-" + strconv.Itoa(number)
	relative, err := saveTelegramWorkspaceMaterial(dst.Cwd, namespace, name, file.Data)
	if err != nil {
		return "", err
	}
	return filepath.Join(dst.Cwd, filepath.FromSlash(relative)), nil
}
