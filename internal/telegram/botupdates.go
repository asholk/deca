package telegram

import "encoding/json"

// UnmarshalJSON retains the exact payload even for types the bridge does
// not dispatch or a newer Telegram server sends before the catalog updates.
// An ambiguous update advances the offset without dispatching a command.
func (u *Update) UnmarshalJSON(data []byte) error {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	*u = Update{}
	if id := fields["update_id"]; id != nil {
		if err := json.Unmarshal(id, &u.UpdateID); err != nil {
			return err
		}
	}
	delete(fields, "update_id")
	for name, raw := range fields {
		if string(raw) == "null" {
			delete(fields, name)
		}
	}
	if len(fields) != 1 {
		return nil
	}
	for name, raw := range fields {
		u.Kind, u.Payload = UpdateKind(name), raw
	}
	switch u.Kind {
	case UpdateMessage:
		var message Message
		if json.Unmarshal(u.Payload, &message) == nil {
			u.Message = &message
		}
	case UpdateCallbackQuery:
		var callback CallbackQuery
		if json.Unmarshal(u.Payload, &callback) == nil {
			u.CallbackQuery = &callback
		}
	}
	return nil
}
