package daemon

import (
	"reflect"
	"testing"
)

func TestTelegramFinalPathsFindsOutputsAndLocalLinks(t *testing.T) {
	text := `:codex-file-citation{path="report.pdf" purpose="output"}
[PNG](<output/new image.png>)
[Website](https://example.test/a.png)
:codex-file-citation{path="internal.txt" purpose="reference"}`
	if got := telegramFinalPaths(text); !reflect.DeepEqual(got, []string{"report.pdf", "output/new image.png"}) {
		t.Fatalf("files %q", got)
	}
}
