package telegram

import (
	"bytes"
	"context"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"strconv"
)

// MaxChatPhotoBytes is Caprock's request limit for one group avatar.
const MaxChatPhotoBytes = 10 << 20

var (
	ErrNexusChat        = errors.New("telegram: choose a group linked by this bot's paired owner")
	ErrChatPhotoDenied  = errors.New("telegram: the bot and its paired owner must be group administrators who can change chat info")
	ErrInvalidChatPhoto = errors.New("telegram: upload one PNG or JPEG up to 10 MiB")
)

type chatPhotoMember struct {
	Status        string `json:"status"`
	CanChangeInfo bool   `json:"can_change_info"`
}

func (m chatPhotoMember) canChange() bool {
	return m.Status == "creator" || m.Status == "administrator" && m.CanChangeInfo
}

// NexusPhotoAccess reports the live chat rights that govern setChatPhoto.
// Owner is omitted if the bot lacks the administrator access needed to
// reliably query another member.
type NexusPhotoAccess struct {
	ChatID             int64  `json:"chat_id,string"`
	Username           string `json:"bot_username"`
	BotStatus          string `json:"bot_status"`
	OwnerStatus        string `json:"owner_status,omitempty"`
	BotCanChangeInfo   bool   `json:"bot_can_change_info"`
	OwnerCanChangeInfo bool   `json:"owner_can_change_info"`
	CanSetPhoto        bool   `json:"can_set_chat_photo"`
	MaxBytes           int    `json:"max_bytes"`
}

func (b *Bridge) nexusPhotoClient(machine string, chatID int64) (*Client, int64, string, error) {
	token, owner, st, err := b.nexusOwner()
	if err != nil {
		return nil, 0, "", err
	}
	ownerID, err := strconv.ParseInt(st.ChatID, 10, 64)
	if err == nil && ownerID > 0 && chatID < 0 {
		for _, topic := range st.Projects {
			if topic.Chat == chatID && topic.Owner == owner && topic.Binding != "" &&
				(machine == "" || topic.ManagerMachine == machine) {
				return b.client(token), ownerID, owner, nil
			}
		}
	}
	return nil, 0, "", ErrNexusChat
}

func (b *Bridge) NexusChatPhotoAccess(ctx context.Context, machine string, chatID int64) (NexusPhotoAccess, error) {
	c, owner, _, err := b.nexusPhotoClient(machine, chatID)
	if err != nil {
		return NexusPhotoAccess{}, err
	}
	return c.nexusPhotoAccess(ctx, chatID, owner)
}

func (c *Client) nexusPhotoAccess(ctx context.Context, chatID, owner int64) (NexusPhotoAccess, error) {
	bot, err := c.GetMe(ctx)
	if err != nil {
		return NexusPhotoAccess{}, err
	}
	member := func(user int64) (chatPhotoMember, error) {
		var result chatPhotoMember
		err := c.Call(ctx, "getChatMember", struct {
			Chat int64 `json:"chat_id"`
			User int64 `json:"user_id"`
		}{chatID, user}, &result)
		return result, err
	}
	botMember, err := member(bot.ID)
	if err != nil {
		return NexusPhotoAccess{}, err
	}
	access := NexusPhotoAccess{ChatID: chatID, Username: bot.Username, BotStatus: botMember.Status,
		BotCanChangeInfo: botMember.canChange(), MaxBytes: MaxChatPhotoBytes}
	if botMember.Status != "administrator" && botMember.Status != "creator" {
		return access, nil
	}
	ownerMember, err := member(owner)
	if err != nil {
		return NexusPhotoAccess{}, err
	}
	access.OwnerStatus = ownerMember.Status
	access.OwnerCanChangeInfo = ownerMember.canChange()
	access.CanSetPhoto = access.BotCanChangeInfo && access.OwnerCanChangeInfo
	return access, nil
}

func (b *Bridge) SetNexusChatPhoto(ctx context.Context, machine string, chatID int64, photo []byte) error {
	if len(photo) == 0 || len(photo) > MaxChatPhotoBytes {
		return ErrInvalidChatPhoto
	}
	_, format, err := image.DecodeConfig(bytes.NewReader(photo))
	if err != nil || format != "png" && format != "jpeg" {
		return ErrInvalidChatPhoto
	}
	c, owner, pairing, err := b.nexusPhotoClient(machine, chatID)
	if err != nil {
		return err
	}
	access, err := c.nexusPhotoAccess(ctx, chatID, owner)
	if err != nil {
		return err
	}
	if !access.CanSetPhoto {
		return ErrChatPhotoDenied
	}
	_, _, currentPairing, err := b.nexusPhotoClient(machine, chatID)
	if err != nil || currentPairing != pairing {
		return ErrNexusChat
	}
	return c.SetChatPhoto(ctx, chatID, "avatar."+format, photo)
}
