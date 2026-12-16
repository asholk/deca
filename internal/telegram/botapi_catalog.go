package telegram

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
)

//go:embed botapi_catalog.json
var botAPICatalogJSON []byte

type methodSpec struct {
	UploadFields map[string]string `json:"upload_fields"`
}

type apiCatalog struct {
	Version string                `json:"version"`
	Methods map[string]methodSpec `json:"methods"`
	Updates map[UpdateKind]string `json:"updates"`
}

var botAPICatalog = func() apiCatalog {
	var catalog apiCatalog
	if err := json.Unmarshal(botAPICatalogJSON, &catalog); err != nil {
		panic(err)
	}
	return catalog
}()

func checkMethod(method string, upload bool) error {
	spec, known := botAPICatalog.Methods[method]
	if !known {
		return errors.New("telegram: method is absent from the Bot API catalog")
	}
	if upload && len(spec.UploadFields) == 0 {
		return fmt.Errorf("telegram: %s has no documented file upload", method)
	}
	if !upload {
		for _, field := range spec.UploadFields {
			if field == "required" {
				return fmt.Errorf("telegram: %s requires multipart file upload", method)
			}
		}
	}
	return nil
}

// UpdateKind is the JSON field that identifies the payload of an Update.
type UpdateKind string

const (
	UpdateMessage       UpdateKind = "message"
	UpdateCallbackQuery UpdateKind = "callback_query"
)

// BotAPIUpdateKinds returns every update selector in the official catalog.
func BotAPIUpdateKinds() []UpdateKind {
	return slices.Sorted(maps.Keys(botAPICatalog.Updates))
}

func bridgeUpdateKinds() []UpdateKind {
	return []UpdateKind{UpdateMessage, UpdateCallbackQuery}
}
