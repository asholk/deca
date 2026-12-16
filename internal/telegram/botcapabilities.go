package telegram

import "context"

// BotFullInfo is the result of getMe. Optional feature flags are nil when
// Telegram omitted them, which is distinct from an explicit false.
type BotFullInfo struct {
	User
	ActiveUsernames            []string `json:"active_usernames,omitempty"`
	CanJoinGroups              bool     `json:"can_join_groups"`
	CanReadAllGroupMessages    bool     `json:"can_read_all_group_messages"`
	SupportsGuestQueries       *bool    `json:"supports_guest_queries,omitempty"`
	SupportsInlineQueries      bool     `json:"supports_inline_queries"`
	InlineQueryPlaceholder     string   `json:"inline_query_placeholder,omitempty"`
	NeedsInlineQueryLocation   *bool    `json:"needs_inline_query_location,omitempty"`
	CanConnectToBusiness       bool     `json:"can_connect_to_business"`
	HasTopicsEnabled           *bool    `json:"has_topics_enabled,omitempty"`
	AllowsUsersToCreateTopics  *bool    `json:"allows_users_to_create_topics,omitempty"`
	HasTopicSidebar            *bool    `json:"has_topic_sidebar,omitempty"`
	CanManageBots              *bool    `json:"can_manage_bots,omitempty"`
	SupportsJoinRequestQueries *bool    `json:"supports_join_request_queries,omitempty"`
}

type BotCapabilities struct {
	CatalogVersion     string       `json:"catalog_version"`
	Bot                BotFullInfo  `json:"bot"`
	Paired             bool         `json:"paired"`
	BridgePolling      bool         `json:"bridge_polling"`
	BridgeUpdateKinds  []UpdateKind `json:"bridge_update_kinds"`
	WebhookConfigured  bool         `json:"webhook_configured"`
	PendingUpdateCount int          `json:"pending_update_count"`
}

// BotCapabilities reads identity and delivery status without altering the
// webhook or running a second poller. A webhook URL may contain a secret.
func (b *Bridge) BotCapabilities(ctx context.Context) (BotCapabilities, error) {
	token, chat := b.Host.Bot()
	if token == "" || b.routing() {
		return BotCapabilities{}, ErrNotHolder
	}
	c := b.client(token)
	var bot BotFullInfo
	if err := c.Call(ctx, "getMe", nil, &bot); err != nil {
		return BotCapabilities{}, err
	}
	var webhook struct {
		URL          string `json:"url"`
		PendingCount int    `json:"pending_update_count"`
	}
	if err := c.Call(ctx, "getWebhookInfo", nil, &webhook); err != nil {
		return BotCapabilities{}, err
	}
	b.mu.Lock()
	polling := b.polling
	b.mu.Unlock()
	return BotCapabilities{
		CatalogVersion: botAPICatalog.Version, Bot: bot, Paired: chat != "",
		BridgePolling: polling, BridgeUpdateKinds: bridgeUpdateKinds(),
		WebhookConfigured: webhook.URL != "", PendingUpdateCount: webhook.PendingCount,
	}, nil
}
