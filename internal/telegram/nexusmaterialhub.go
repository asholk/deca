package telegram

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strconv"
)

func (b *Bridge) serveHubNexusMaterials(sender Sender, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if r.URL.Path == HubNexusMaterialSavePath {
		if !b.acceptsMini(sender) {
			hubFail(w, errMiniPeer)
			return
		}
		var req NexusMaterialSave
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, MaxHubDocumentBytes)).Decode(&req); err != nil {
			hubFail(w, ErrNexusMaterialInput)
			return
		}
		name, err := b.hubSaveNexusMaterial(ctx, sender, req)
		hubMiniAnswer(w, err, map[string]string{"path": name})
		return
	}
	if r.Method == http.MethodGet {
		if transfer := r.URL.Query().Get("transfer"); transfer != "" {
			b.serveNexusMaterialStream(sender, w, r, transfer)
			return
		}
		session, before, err := ParseNexusMaterialsQuery(r.URL.Query())
		if err != nil {
			hubFail(w, err)
			return
		}
		page, err := b.NexusMaterials(ctx, sender.Key, session, before)
		hubMiniAnswer(w, err, page)
		return
	}
	var req NexusMaterialRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxHubBody)).Decode(&req); err != nil {
		hubFail(w, ErrNexusMaterialInput)
		return
	}
	result, err := b.RestoreNexusMaterial(ctx, sender.Key, req)
	hubMiniAnswer(w, err, result)
}

func (c HubClient) OpenNexusMaterial(ctx context.Context, transfer string) (io.ReadCloser, error) {
	return c.readMini(ctx, HubNexusMaterialsPath, url.Values{"transfer": {transfer}})
}

func (c HubClient) NexusMaterials(ctx context.Context, session string, before int64) (NexusMaterialsPage, error) {
	query := url.Values{"session": {session}}
	if before > 0 {
		query.Set("before", strconv.FormatInt(before, 10))
	}
	var page NexusMaterialsPage
	err := c.call(ctx, http.MethodGet, HubNexusMaterialsPath+"?"+query.Encode(), nil, &page)
	return page, err
}

func (c HubClient) RestoreNexusMaterial(ctx context.Context, req NexusMaterialRequest) (NexusMaterial, error) {
	var material NexusMaterial
	err := c.call(ctx, http.MethodPost, HubNexusMaterialsPath, req, &material)
	return material, err
}

func (c HubClient) SaveNexusMaterial(ctx context.Context, req NexusMaterialSave) (string, error) {
	var result struct{ Path string }
	err := c.call(ctx, http.MethodPost, HubNexusMaterialSavePath, req, &result)
	return result.Path, err
}
