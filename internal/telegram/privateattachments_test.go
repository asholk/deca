package telegram

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type privateAttachmentHost struct {
	alfredWorkerTestHost
	live   Live
	pastes int
}

func (h *privateAttachmentHost) Session(context.Context, string) (Live, bool) {
	return h.live, true
}

func (h *privateAttachmentHost) SaveFile(name, _ string, _ []byte) (string, error) {
	h.pastes++
	return filepath.Join("paste", name), nil
}

func TestPrivatePickerAttachmentsUseSelectedWorkspace(t *testing.T) {
	for _, remote := range []bool{false, true} {
		name := "local"
		if remote {
			name = "worker"
		}
		t.Run(name, func(t *testing.T) {
			cwd := t.TempDir()
			host := &privateAttachmentHost{live: Live{ID: "work", Owned: true, Alive: true, Cwd: cwd}}
			b := New(host, t.TempDir(), nil)
			b.PrivateAttachmentName = func(name, _ string) (string, error) { return name, nil }
			var received string
			b.ForwardMini = func(_ context.Context, id, text, request string) (int64, error) {
				if id != "work" {
					t.Fatalf("unexpected dispatch destination: %s", id)
				}
				received = text
				return 0, nil
			}
			req := MiniRequest{ID: newHubID(), Session: "work", Text: "Read the reports.", Files: []MiniFile{
				{Name: "report.pdf", Data: []byte("first report")},
				{Name: "report.pdf", Data: []byte("second report")},
			}}
			var err error
			if remote {
				b.Via = func() string { return "holder" }
				b.Route = func(HubMessage, func(error)) {}
				_, err = b.HubMiniPrompt(t.Context(), Sender{Key: "holder"}, req)
			} else {
				_, err = b.sendLocalMiniDraft(t.Context(), req, PrivateTarget{})
			}
			if err != nil {
				t.Fatal(err)
			}
			for i, ordinal := range []string{"1", "2"} {
				path := filepath.Join(cwd, "telegram-materials", "private-"+req.ID+"-"+ordinal, "file-report.pdf")
				data, err := os.ReadFile(path)
				if err != nil || string(data) != string(req.Files[i].Data) || !strings.Contains(received, quotePath(path)) {
					t.Fatalf("attachment %d: read error %v and dispatched prompt %q", i+1, err, received)
				}
			}
			if host.pastes != 0 {
				t.Fatalf("saved %d file(s) in the shared paste folder", host.pastes)
			}
		})
	}
}

func TestPrivateAlfredVoiceKeepsThePastePath(t *testing.T) {
	cwd := t.TempDir()
	host := &privateAttachmentHost{live: Live{ID: "alfred", Owned: true, Alive: true, Cwd: cwd}}
	b := New(host, t.TempDir(), nil)
	b.PrivateAttachmentName = func(name, _ string) (string, error) {
		t.Fatal("Alfred intake should use the existing paste route")
		return "", nil
	}
	req := MiniRequest{ID: newHubID(), Session: "alfred", AlfredPrivate: true,
		Text: "Use the attached voice note as my request.",
		File: &MiniFile{Name: "voice.ogg", MIME: "audio/ogg", Data: []byte("OGG")}}
	text, suffix, err := b.prepareMiniPrompt(req, host.live)
	path := quotePath(filepath.Join("paste", "voice.ogg"))
	if err != nil || host.pastes != 1 || !strings.Contains(text, req.Text) ||
		!strings.Contains(text, path) || !strings.Contains(suffix, path) {
		t.Fatalf("voice attachment: error %v, prompt %q, suffix %q", err, text, suffix)
	}
}
