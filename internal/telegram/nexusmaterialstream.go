package telegram

import (
	"context"
	"crypto/rand"
	"io"
	"net/http"
	"os"
	"strconv"
)

type nexusMaterialStream struct {
	file    *os.File
	size    int64
	machine string
	target  *PrivateTarget
}

func (b *Bridge) saveLocalBotMaterial(ctx context.Context, machine string, target *PrivateTarget, req NexusMaterialSave, fileID string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, localMaterialTimeout)
	defer cancel()
	file, size, err := b.client(target.token).openLocalBotFile(ctx, fileID, maxLocalMaterialBytes)
	if err != nil {
		return "", err
	}
	defer file.Close()
	current := func() bool { return b.projectDestinationCurrent(target) }
	if !current() {
		return "", ErrNexusMaterialUnknown
	}
	req.Size = size
	if machine == "" {
		return b.saveNexusMaterialFrom(ctx, req, io.NewSectionReader(file, 0, size), size, current)
	}
	if b.NexusMaterialForward == nil {
		return "", errNexusMaterialSave
	}
	req.Transfer = rand.Text()
	b.nexusMaterialStreams.Store(req.Transfer, nexusMaterialStream{file: file, size: size, machine: machine, target: target})
	defer b.nexusMaterialStreams.Delete(req.Transfer)
	return b.NexusMaterialForward(ctx, machine, req)
}

func (b *Bridge) serveNexusMaterialStream(sender Sender, w http.ResponseWriter, r *http.Request, transfer string) {
	value, ok := b.nexusMaterialStreams.Load(transfer)
	if !ok {
		hubFail(w, ErrNexusMaterialUnknown)
		return
	}
	stream := value.(nexusMaterialStream)
	if sender.Key == "" || sender.Key != stream.machine || !b.projectDestinationCurrent(stream.target) {
		hubFail(w, ErrNexusMaterialUnknown)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(stream.size, 10))
	_, _ = io.Copy(w, io.NewSectionReader(stream.file, 0, stream.size))
}
