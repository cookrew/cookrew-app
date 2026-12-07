//go:build windows

package daemon

import (
	"fmt"
	"regexp"

	"golang.org/x/sys/windows"
)

// cliPipe is the shape of the CLI's pipe (src/main/cli-transport.ts · cliPipeName):
// nothing else is narrowed on the daemon's word.
var cliPipe = regexp.MustCompile(`^\\\\\.\\pipe\\cookrew-cli-[0-9a-f]{16}$`)

// NarrowPipe makes the named pipe name this user's alone: a protected DACL with
// one ACE, the user's, as the owner pipe has (owner_windows.go). libuv creates a
// pipe with Windows' default security, which lets Everyone open it to read, and
// has no way to say otherwise; the pipe's DACL is the pipe's, not an instance's,
// so it holds for every instance made after. Only a Cookrew CLI pipe, and only
// one served by server (the daemon's pid; 0: any), is narrowed.
func NarrowPipe(name string, server int) error {
	if !cliPipe.MatchString(name) {
		return fmt.Errorf("daemon: %q is not a Cookrew CLI pipe", name)
	}
	w, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return err
	}
	h, err := windows.CreateFile(w, windows.READ_CONTROL|windows.WRITE_DAC, 0, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		return fmt.Errorf("daemon: opening %s: %w", name, err)
	}
	defer windows.CloseHandle(h)
	var pid uint32
	if err := windows.GetNamedPipeServerProcessId(h, &pid); err != nil {
		return fmt.Errorf("daemon: who serves %s: %w", name, err)
	}
	if server > 0 && int(pid) != server {
		return fmt.Errorf("daemon: %s is served by process %d, not by the daemon (%d)", name, pid, server)
	}
	sa, err := currentUserOnly()
	if err != nil {
		return err
	}
	dacl, _, err := sa.SecurityDescriptor.DACL()
	if err != nil {
		return err
	}
	if err := windows.SetSecurityInfo(h, windows.SE_KERNEL_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil); err != nil {
		return fmt.Errorf("daemon: narrowing %s: %w", name, err)
	}
	return nil
}
