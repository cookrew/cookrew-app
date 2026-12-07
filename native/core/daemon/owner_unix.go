//go:build !js && !windows

package daemon

import (
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"syscall"
)

// THE OWNER LINK ON macOS AND LINUX: a socketpair, the daemon's end handed over
// as fd 3 (COOKREWD_OWNER_FD; entry.ts reads it as a net.Socket).

type socketEnd struct{ ours, theirs *os.File }

func newOwnerEnd() (ownerEnd, error) {
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
	if err != nil {
		return nil, fmt.Errorf("daemon: socketpair: %w", err)
	}
	return &socketEnd{
		ours:   os.NewFile(uintptr(fds[0]), "owner-link"),
		theirs: os.NewFile(uintptr(fds[1]), "owner-link-daemon"),
	}, nil
}

func (s *socketEnd) env() []string { return []string{"COOKREWD_OWNER_FD=3"} }

func (s *socketEnd) prepare(cmd *exec.Cmd) { cmd.ExtraFiles = []*os.File{s.theirs} } // fd 3

func (s *socketEnd) started(cmd *exec.Cmd) (io.ReadWriteCloser, error) {
	s.theirs.Close()
	conn, err := net.FileConn(s.ours)
	s.ours.Close() // FileConn dup'd it
	return conn, err
}

func (s *socketEnd) abort() {
	s.ours.Close()
	s.theirs.Close()
}

func (s *socketEnd) exited() {}
