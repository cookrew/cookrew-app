//go:build windows

package daemon

import (
	"path/filepath"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

// An isolated base is private as a profile folder is, whatever its parent lets
// in (the runners' D:\a\_temp lets Users in): the daemon keeps its secrets there.
func TestIsolatedBaseIsPrivate(t *testing.T) {
	parent := t.TempDir()
	base := filepath.Join(parent, "crw")
	if _, err := Isolated(base, parent, 18713); err != nil {
		t.Fatal(err)
	}
	u, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	trusted := map[string]bool{u.User.Sid.String(): true, "S-1-5-18": true, "S-1-5-32-544": true}
	for _, dir := range []string{base, filepath.Join(base, "home"), filepath.Join(base, "home", "AppData", "Roaming"), filepath.Join(base, "tmp")} {
		sd, err := windows.GetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			t.Fatal(err)
		}
		dacl, _, err := sd.DACL()
		if err != nil || dacl == nil {
			t.Fatalf("%s: no DACL (%v)", dir, err)
		}
		for i := uint16(0); i < dacl.AceCount; i++ {
			var ace *windows.ACCESS_ALLOWED_ACE
			if err := windows.GetAce(dacl, uint32(i), &ace); err != nil {
				t.Fatal(err)
			}
			sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
			if ace.Header.AceType == windows.ACCESS_ALLOWED_ACE_TYPE && !trusted[sid.String()] {
				t.Fatalf("%s lets %s in: %s", dir, sid, sd)
			}
		}
	}
}
