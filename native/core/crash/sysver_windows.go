//go:build windows

package crash

import (
	"fmt"
	"syscall"
	"unsafe"
)

// osVersionInfoEx is OSVERSIONINFOEXW.
type osVersionInfoEx struct {
	size                    uint32
	major, minor, build     uint32
	platformID              uint32
	csdVersion              [128]uint16
	servicePackMajor, spMin uint16
	suiteMask               uint16
	productType, reserved   byte
}

var procRtlGetVersion = syscall.NewLazyDLL("ntdll.dll").NewProc("RtlGetVersion")

// systemVersion is Windows' version as the kernel says it ("10.0.22631"):
// RtlGetVersion, which no compatibility shim lowers, unlike GetVersionEx. Windows
// 11 reports 10.0 too; its build (22000 and later) is what tells them apart.
func systemVersion() string {
	if procRtlGetVersion.Find() != nil {
		return ""
	}
	info := osVersionInfoEx{}
	info.size = uint32(unsafe.Sizeof(info))
	if status, _, _ := procRtlGetVersion.Call(uintptr(unsafe.Pointer(&info))); status != 0 {
		return ""
	}
	return fmt.Sprintf("%d.%d.%d", info.major, info.minor, info.build)
}
