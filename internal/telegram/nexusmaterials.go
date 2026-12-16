package telegram

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const (
	NexusMaterialsPath       = "/v1/telegram/nexus/materials"
	HubNexusMaterialsPath    = "/v1/telegram/hub/nexus/materials"
	HubNexusMaterialSavePath = "/v1/telegram/hub/nexus/materials/save"
	nexusMaterialsPageSize   = 100
)

var (
	ErrNexusMaterialInput   = errors.New("use a linked session and a valid Telegram message ID")
	ErrNexusMaterialUnknown = errors.New("no material recorded for that message in this session's linked topic")
	errNexusMaterialSave    = errors.New("could not save the Telegram material in the session workspace")
)

type NexusMaterial struct {
	MessageID int64  `json:"message_id"`
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	Path      string `json:"path,omitempty"`
}

type NexusMaterialsPage struct {
	Materials     []NexusMaterial `json:"materials"`
	NextBefore    int64           `json:"next_before,omitempty"`
	DownloadLimit int64           `json:"download_limit"`
}

type NexusMaterialRequest struct {
	Session   string `json:"session"`
	MessageID int64  `json:"message_id"`
}

type NexusMaterialSave struct {
	NexusMaterialRequest
	Binding  string `json:"binding"`
	Name     string `json:"name"`
	Data     []byte `json:"data"`
	Transfer string `json:"transfer,omitempty"`
	Size     int64  `json:"size,omitempty"`
}

func ParseNexusMaterialsQuery(query url.Values) (session string, before int64, err error) {
	session = query.Get("session")
	if raw := query.Get("before"); raw != "" {
		before, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || before <= 0 {
			return "", 0, ErrNexusMaterialInput
		}
	}
	if session == "" {
		return "", 0, ErrNexusMaterialInput
	}
	return session, before, nil
}

func (b *Bridge) nexusMaterialTopic(machine, session string) (*PrivateTarget, error) {
	if session == "" || len(session) > 160 {
		return nil, ErrNexusMaterialInput
	}
	token, owner, state, err := b.nexusOwner()
	if err != nil {
		return nil, err
	}
	for _, topic := range state.Projects {
		if topic.Owner == owner && topic.Manager == session && topic.ManagerMachine == machine && topic.Binding != "" {
			target := topic.target(token, state.ChatID, session, 0, b.now())
			if b.projectDestinationCurrent(target) {
				return target, nil
			}
			break
		}
	}
	return nil, ErrNexusMaterialUnknown
}

func (b *Bridge) NexusMaterials(ctx context.Context, machine, session string, before int64) (NexusMaterialsPage, error) {
	target, err := b.nexusMaterialTopic(machine, session)
	if err != nil {
		return NexusMaterialsPage{}, err
	}
	db := b.Store.nexusDB()
	if db == nil {
		return NexusMaterialsPage{}, errNexusMaterialSave
	}
	rows, err := db.QueryContext(ctx, `SELECT message_id, name, size, saved_path FROM telegram_nexus_materials
		WHERE binding = ? AND (? = 0 OR message_id < ?) ORDER BY message_id DESC LIMIT ?`,
		target.project.binding, before, before, nexusMaterialsPageSize+1)
	if err != nil {
		return NexusMaterialsPage{}, errNexusMaterialSave
	}
	defer rows.Close()
	page := NexusMaterialsPage{Materials: []NexusMaterial{}, DownloadLimit: b.materialDownloadLimit()}
	for rows.Next() {
		var material NexusMaterial
		if err := rows.Scan(&material.MessageID, &material.Name, &material.Size, &material.Path); err != nil {
			return NexusMaterialsPage{}, errNexusMaterialSave
		}
		if len(page.Materials) == nexusMaterialsPageSize {
			page.NextBefore = page.Materials[len(page.Materials)-1].MessageID
			break
		}
		page.Materials = append(page.Materials, material)
	}
	if rows.Err() != nil || !b.projectDestinationCurrent(target) {
		return NexusMaterialsPage{}, errNexusMaterialSave
	}
	return page, nil
}

func (b *Bridge) rememberNexusMaterial(ctx context.Context, target *PrivateTarget, item fwdItem) error {
	db := b.Store.nexusDB()
	if db == nil || !b.projectDestinationCurrent(target) {
		return errNexusMaterialSave
	}
	name := nexusMaterialName(item.file.FileName, item.kind)
	_, err := db.ExecContext(ctx, `INSERT INTO telegram_nexus_materials (binding, message_id, file_id, name, size)
		VALUES (?, ?, ?, ?, ?) ON CONFLICT(binding, message_id) DO NOTHING`,
		target.project.binding, target.messageID, item.file.FileID, name, item.file.FileSize)
	return err
}

func (b *Bridge) RestoreNexusMaterial(ctx context.Context, machine string, req NexusMaterialRequest) (NexusMaterial, error) {
	if req.MessageID <= 0 {
		return NexusMaterial{}, ErrNexusMaterialInput
	}
	target, err := b.nexusMaterialTopic(machine, req.Session)
	if err != nil {
		return NexusMaterial{}, err
	}
	db := b.Store.nexusDB()
	if db == nil {
		return NexusMaterial{}, errNexusMaterialSave
	}
	material := NexusMaterial{MessageID: req.MessageID}
	var fileID string
	if err := db.QueryRowContext(ctx, `SELECT file_id, name, size FROM telegram_nexus_materials WHERE binding = ? AND message_id = ?`,
		target.project.binding, req.MessageID).Scan(&fileID, &material.Name, &material.Size); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return NexusMaterial{}, ErrNexusMaterialUnknown
		}
		return NexusMaterial{}, errNexusMaterialSave
	}
	if material.Size > b.materialDownloadLimit() {
		return NexusMaterial{}, errors.New("the material exceeds the Telegram Bot API download limit")
	}
	save := NexusMaterialSave{NexusMaterialRequest: req, Binding: target.project.binding, Name: material.Name}
	if b.LocalFilesRoot != "" {
		material.Path, err = b.saveLocalBotMaterial(ctx, machine, target, save, fileID)
	} else {
		ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
		defer cancel()
		save.Data, err = b.client(target.token).Download(ctx, fileID, MaxDownload)
		if err != nil {
			return NexusMaterial{}, errors.New("could not download the recorded material from Telegram")
		}
		if !b.projectDestinationCurrent(target) {
			return NexusMaterial{}, ErrNexusMaterialUnknown
		}
		if machine == "" {
			material.Path, err = b.saveNexusMaterial(ctx, save)
		} else if b.NexusMaterialForward != nil {
			material.Path, err = b.NexusMaterialForward(ctx, machine, save)
		} else {
			err = errNexusMaterialSave
		}
	}
	if err != nil || material.Path != workspaceMaterialPath(nexusMaterialNamespace(save), material.Name) {
		return NexusMaterial{}, errNexusMaterialSave
	}
	if !b.projectDestinationCurrent(target) {
		return NexusMaterial{}, ErrNexusMaterialUnknown
	}
	_, err = db.ExecContext(ctx, `UPDATE telegram_nexus_materials SET saved_path = ? WHERE binding = ? AND message_id = ?`,
		material.Path, target.project.binding, material.MessageID)
	if err != nil {
		return NexusMaterial{}, errNexusMaterialSave
	}
	return material, nil
}

func (b *Bridge) materialDownloadLimit() int64 {
	if b.LocalFilesRoot != "" {
		return maxLocalMaterialBytes
	}
	return MaxDownload
}

func nexusMaterialName(raw, fallback string) string {
	if i := strings.LastIndexAny(raw, `/\`); i >= 0 {
		raw = raw[i+1:]
	}
	name := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r) || strings.ContainsRune(" ._-()", r) {
			return r
		}
		return '_'
	}, raw)
	name = strings.Trim(clipBytes(name, 100), ". ")
	if name == "" {
		return fallback
	}
	return name
}

func (b *Bridge) projectMaterialPrompt(ctx context.Context, project projectTopic, target *PrivateTarget) string {
	material, err := b.RestoreNexusMaterial(ctx, project.ManagerMachine,
		NexusMaterialRequest{Session: project.Manager, MessageID: target.messageID})
	if err != nil {
		b.Log.Warn("telegram: Nexus material download is pending", "message_id", target.messageID)
		return fmt.Sprintf("Telegram material #%d is recorded for this topic. If needed, use the DECA skill to download it again.", target.messageID)
	}
	return fmt.Sprintf("Telegram material #%d was saved in the project workspace at %q.", material.MessageID, material.Path)
}
