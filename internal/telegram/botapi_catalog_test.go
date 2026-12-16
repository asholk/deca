package telegram

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

// TestBotAPIMethodMatrix exercises every officially documented path and
// transport against a local server. Telegram validates the method semantics.
func TestBotAPIMethodMatrix(t *testing.T) {
	if botAPICatalog.Version != "10.5" || len(botAPICatalog.Methods) != 194 {
		t.Fatalf("unexpected official snapshot: %s (%d methods)", botAPICatalog.Version, len(botAPICatalog.Methods))
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method := strings.TrimPrefix(r.URL.Path, "/botfake/")
		if _, ok := botAPICatalog.Methods[method]; !ok || r.Method != http.MethodPost {
			t.Errorf("unexpected upstream call: %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("Content-Type") == "application/json" {
			var fields struct {
				IDs []int64 `json:"ids"`
			}
			if err := json.NewDecoder(r.Body).Decode(&fields); err != nil || !slices.Equal(fields.IDs, []int64{9007199254740991}) {
				t.Errorf("%s JSON body: %+v, %v", method, fields, err)
			}
		} else {
			if err := r.ParseMultipartForm(4096); err != nil {
				t.Errorf("%s multipart body: %v", method, err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if r.FormValue("ids") != "[9007199254740991]" || r.FormValue("text") != "quoted \"text\"" || r.FormValue("flag") != "false" ||
				r.FormValue("media") != `[{"media":"attach://asset"},{"media":"attach://second"}]` {
				t.Errorf("%s encoded form fields: %v", method, r.Form)
			}
			for _, key := range []string{"asset", "second"} {
				file, header, err := r.FormFile(key)
				if err != nil {
					t.Errorf("%s upload: %v", method, err)
					continue
				}
				data, err := io.ReadAll(file)
				_ = file.Close()
				if err != nil || string(data) != key || header.Filename != key+".png" {
					t.Errorf("%s upload contents: %q, %v", method, data, err)
				}
			}
		}
		_, _ = fmt.Fprintf(w, `{"ok":true,"result":{"method":%q,"id":9007199254740991}}`, method)
	}))
	defer srv.Close()
	client := &Client{Token: "fake", Base: srv.URL}
	var jsonOnly, either, multipartOnly int
	for method, spec := range botAPICatalog.Methods {
		var required bool
		for _, cardinality := range spec.UploadFields {
			required = required || cardinality == "required"
		}
		switch {
		case required:
			multipartOnly++
		case len(spec.UploadFields) == 0:
			jsonOnly++
		default:
			either++
		}
		t.Run(method, func(t *testing.T) {
			var result json.RawMessage
			want := fmt.Sprintf(`{"method":%q,"id":9007199254740991}`, method)
			params := map[string]any{"ids": []int64{9007199254740991}}
			err := client.Call(t.Context(), method, params, &result)
			if required {
				if err == nil {
					t.Fatal("JSON accepted for a method requiring file bytes")
				}
			} else if err != nil || string(result) != want {
				t.Fatalf("JSON result %s, %v", result, err)
			}
			params["text"], params["flag"] = `quoted "text"`, false
			params["media"] = json.RawMessage(`[{"media":"attach://asset"},{"media":"attach://second"}]`)
			files := []Upload{
				{Field: "asset", Name: "asset.png", Data: strings.NewReader("asset")},
				{Field: "second", Name: "second.png", Data: strings.NewReader("second")},
			}
			err = client.CallMultipart(t.Context(), method, params, files, 16, &result)
			if len(spec.UploadFields) == 0 {
				if err == nil {
					t.Fatal("file bytes accepted for a method with no upload field")
				}
			} else if err != nil || string(result) != want {
				t.Fatalf("multipart result %s, %v", result, err)
			}
		})
	}
	if jsonOnly != 162 || either != 26 || multipartOnly != 6 {
		t.Fatalf("official encoding counts: %d JSON, %d either, %d multipart", jsonOnly, either, multipartOnly)
	}
}

func TestBotAPIUpdateMatrix(t *testing.T) {
	kinds := BotAPIUpdateKinds()
	if len(kinds) != 29 {
		t.Fatalf("%d official update types", len(kinds))
	}
	const payload = `{"future_field":{"id":9007199254740991,"value":["new",true]}}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var params struct {
			Kinds  []UpdateKind `json:"allowed_updates"`
			Offset int64        `json:"offset"`
		}
		if err := json.NewDecoder(r.Body).Decode(&params); err != nil || !slices.Equal(kinds, params.Kinds) || params.Offset != 80 {
			t.Errorf("getUpdates arguments: %+v, %v", params, err)
		}
		_, _ = io.WriteString(w, `{"ok":true,"result":[`)
		for i, kind := range append(kinds, "future_update") {
			if i > 0 {
				_, _ = io.WriteString(w, ",")
			}
			_, _ = fmt.Fprintf(w, `{"update_id":%d,%q:%s}`, 80+i, kind, payload)
		}
		_, _ = io.WriteString(w, `,{"update_id":110,"message":{},"callback_query":{}}]}`)
	}))
	defer srv.Close()
	client := &Client{Token: "fake", Base: srv.URL}
	updates, err := client.GetUpdates(t.Context(), 80, 0)
	if err != nil || len(updates) != len(kinds)+2 {
		t.Fatalf("received %d updates: %v", len(updates), err)
	}
	for i, kind := range append(kinds, "future_update") {
		u := updates[i]
		if u.UpdateID != int64(80+i) || u.Kind != kind || string(u.Payload) != payload {
			t.Fatalf("update %q: %+v", kind, u)
		}
		if (u.Message != nil) != (kind == UpdateMessage) || (u.CallbackQuery != nil) != (kind == UpdateCallbackQuery) {
			t.Fatalf("typed payload dispatched for %q: %+v", kind, u)
		}
	}
	if u := updates[len(updates)-1]; u.UpdateID != 110 || u.Message != nil || u.CallbackQuery != nil {
		t.Fatalf("ambiguous payload was dispatchable: %+v", u)
	}
}
