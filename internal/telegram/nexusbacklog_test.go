package telegram

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/dspv/caprock/internal/store"
)

func TestNexusBacklogKeepsDuplicateIDAcrossMachinesAndRestart(t *testing.T) {
	b := pairedAlfred(t)
	dir := filepath.Dir(b.Store.path)
	db, err := store.Open(t.Context(), filepath.Join(dir, "caprock.db"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := b.Store.OpenNexus(t.Context(), db.DB()); err != nil {
		t.Fatal(err)
	}
	hub := func(machine string) HubClient {
		return HubClient{Do: func(r *http.Request) (*http.Response, error) {
			w := httptest.NewRecorder()
			ServeHub(b, Sender{ID: machine, Key: machine}, w, r)
			return w.Result(), nil
		}}
	}
	add := func(machine, project, title, detail string) NexusBacklogAdd {
		t.Helper()
		result, err := hub(machine).AddNexusBacklog(t.Context(), NexusBacklogInput{
			Project: project, Title: title, Detail: detail,
		})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	first := add("test-host", "DECA", "Export task history", "Include artifacts")
	if !first.Created || first.Item.ID != "BL-1" {
		t.Fatalf("first entry = %+v", first)
	}
	duplicate := add("laptop", " deca ", "Export   TASK-history!", "second wording")
	if duplicate.Created || duplicate.Item != first.Item {
		t.Fatalf("cross-machine duplicate = %+v, wanted %+v", duplicate, first.Item)
	}
	other := add("laptop", "Camera", "Export task history", "Review before deciding")
	if !other.Created || other.Item.ID == first.Item.ID {
		t.Fatalf("separate project entry = %+v", other)
	}
	b.Store = OpenStore(dir)
	if err := b.Store.OpenNexus(t.Context(), db.DB()); err != nil {
		t.Fatal(err)
	}
	client := hub("test-host")
	recent, err := client.NexusBacklog(t.Context(), NexusBacklogFilter{Limit: 1})
	if err != nil || len(recent.Items) != 1 || recent.Items[0] != other.Item || recent.NextBefore <= 0 {
		t.Fatalf("first page = %+v, %v", recent, err)
	}
	previous, err := client.NexusBacklog(t.Context(), NexusBacklogFilter{Before: recent.NextBefore, Limit: 1})
	if err != nil || len(previous.Items) != 1 || previous.Items[0] != first.Item || previous.NextBefore != 0 {
		t.Fatalf("second page = %+v, %v", previous, err)
	}
	for _, query := range []string{"history artifacts", first.Item.ID} {
		filtered, err := client.NexusBacklog(t.Context(), NexusBacklogFilter{Query: query})
		if err != nil || len(filtered.Items) != 1 || filtered.Items[0] != first.Item {
			t.Fatalf("search %q = %+v, %v", query, filtered, err)
		}
	}
	if _, err := hub("").NexusBacklog(t.Context(), NexusBacklogFilter{}); err == nil {
		t.Fatal("unnamed caller read private backlog")
	}
	if err := b.Store.Update(func(s *State) { s.PairedAt++ }); err != nil {
		t.Fatal(err)
	}
	repaired, err := client.NexusBacklog(t.Context(), NexusBacklogFilter{})
	if err != nil || len(repaired.Items) != 0 {
		t.Fatalf("new pairing inherited old owner's backlog: %+v, %v", repaired, err)
	}
}
