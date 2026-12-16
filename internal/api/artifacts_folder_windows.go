package api

import (
	"fmt"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	artifactShell32    = windows.NewLazySystemDLL("shell32.dll")
	parseArtifactPath  = artifactShell32.NewProc("SHParseDisplayName")
	selectArtifactItem = artifactShell32.NewProc("SHOpenFolderAndSelectItems")
	artifactOle32      = windows.NewLazySystemDLL("ole32.dll")
	initArtifactCOM    = artifactOle32.NewProc("CoInitializeEx")
	uninitArtifactCOM  = artifactOle32.NewProc("CoUninitialize")
	freeArtifactItem   = artifactOle32.NewProc("CoTaskMemFree")
)

// Use the shell's item ID instead of handing the path to Explorer's command
// line. With a single full item ID, Explorer opens its folder and selects it.
func revealArtifact(path string) error {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}

	// COM is initialized on the calling thread, not the goroutine.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	const apartmentThreaded = 2
	result, _, _ := initArtifactCOM.Call(0, apartmentThreaded)
	if int32(result) < 0 {
		return fmt.Errorf("initialize Explorer: HRESULT 0x%08x", uint32(result))
	}
	defer uninitArtifactCOM.Call()

	var item uintptr
	result, _, _ = parseArtifactPath.Call(uintptr(unsafe.Pointer(name)), 0, uintptr(unsafe.Pointer(&item)), 0, 0)
	if int32(result) < 0 {
		return fmt.Errorf("find the file in Explorer: HRESULT 0x%08x", uint32(result))
	}
	defer freeArtifactItem.Call(item)

	result, _, _ = selectArtifactItem.Call(item, 0, 0, 0)
	if int32(result) < 0 {
		return fmt.Errorf("show the file in Explorer: HRESULT 0x%08x", uint32(result))
	}
	return nil
}
