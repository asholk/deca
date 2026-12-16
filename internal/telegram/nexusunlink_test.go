package telegram

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestNexusUnlinkOnlyCurrentTopicAndOwningMachine(t *testing.T) {
	b := pairedAlfred(t)
	_, owner, _, err := b.nexusOwner()
	if err != nil {
		t.Fatal(err)
	}
	const chat = int64(-100800)
	if err := b.Store.updateProjects(func(topics map[string]projectTopic) error {
		topics[topicKey(chat, 3)] = projectTopic{Chat: chat, Thread: 3, Owner: owner, Manager: "manager", Binding: "current", ManagerMachine: "test-host"}
		topics[topicKey(chat, 5)] = projectTopic{Chat: chat, Thread: 5, Owner: owner, Manager: "other", Binding: "other", ManagerMachine: "test-host"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	client := func(machine string) HubClient {
		return HubClient{Do: func(r *http.Request) (*http.Response, error) {
			w := httptest.NewRecorder()
			ServeHub(b, Sender{ID: "device", Key: machine}, w, r)
			return w.Result(), nil
		}}
	}
	req := NexusUnlink{Chat: chat, Thread: 3, Session: "manager", Binding: "current"}
	if err := client("other").UnlinkNexus(t.Context(), req); err == nil {
		t.Fatal("wrong machine unlinked the topic")
	}
	stale := req
	stale.Binding = "previous"
	if err := client("test-host").UnlinkNexus(t.Context(), stale); err == nil {
		t.Fatal("stale binding unlinked the topic")
	}
	if err := client("test-host").UnlinkNexus(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	topics, err := b.NexusTopics("test-host")
	if err != nil || len(topics) != 1 || topics[0].Thread != 5 {
		t.Fatalf("remaining topics: %+v, %v", topics, err)
	}
}
