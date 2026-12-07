//go:build windows

package daemon

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// THE OWNER LINK ON WINDOWS. os/exec hands a Windows child nothing past stdio
// (there is no ExtraFiles), so owner_unix.go's socketpair has no way over.
// Instead the app makes a named pipe for this daemon alone — a random name, one
// instance, no remote clients, and a DACL that lets only the current user open
// it — and names it in COOKREWD_OWNER_PIPE; entry.ts connects to it where it
// would have read fd 3. The leash is still stdin.
//
// The daemon also lives in a job object that kills everything in it when its
// last handle closes (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE). Only this app holds
// that handle, so when the app goes — it quits, crashes or is killed — the
// daemon goes, and so do the Chrome, the ConPTY hosts and the shells it started:
// they were born in the job. The process is created suspended and joins the job
// before its first instruction, so nothing it starts is born outside. When the
// daemon ends on its own the job is closed too, and what it left running ends.

// pipeBuffer is the pipe's buffer each way, and how much the app's end keeps of
// its writes until the daemon has connected (a socketpair buffers as much: the
// app writes before the daemon has read a line, and must not block on it).
const pipeBuffer = 64 << 10

// errOwnerPipeClosed is a read or write on an owner pipe the app has let go.
var errOwnerPipeClosed = errors.New("daemon: the owner pipe is closed")

type pipeEnd struct {
	*pipeConn
	job windows.Handle
}

func newOwnerEnd() (ownerEnd, error) {
	job, err := killOnCloseJob()
	if err != nil {
		return nil, err
	}
	p, err := listenOwnerPipe()
	if err != nil {
		windows.CloseHandle(job)
		return nil, err
	}
	return &pipeEnd{pipeConn: p, job: job}, nil
}

func (e *pipeEnd) env() []string { return []string{"COOKREWD_OWNER_PIPE=" + e.name} }

func (e *pipeEnd) prepare(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	// Suspended until it is in the job; and no console window: a GUI app has
	// no console for a console program to share, and Windows would open one.
	cmd.SysProcAttr.CreationFlags |= windows.CREATE_SUSPENDED | windows.CREATE_NO_WINDOW
	// No 8.3 short names in its temp folder: fs.watch would abort it (longpath_windows.go).
	longTemp(cmd.Env)
}

func (e *pipeEnd) started(cmd *exec.Cmd) (io.ReadWriteCloser, error) {
	pid := uint32(cmd.Process.Pid)
	joined := joinJob(e.job, pid)
	if err := resumeProcess(pid); err != nil {
		e.pipeConn.abort()
		return nil, fmt.Errorf("daemon: could not resume cookrewd: %w", err)
	}
	if joined != nil {
		// It runs, outside the job: a crash of the app would leave it behind. Said, not fatal.
		log.Printf("daemon: cookrewd is not in the app's job (%v): it would outlive a crash of the app", joined)
	}
	go e.pipeConn.accept()
	return e.pipeConn, nil
}

func (e *pipeEnd) abort() {
	e.pipeConn.abort()
	windows.CloseHandle(e.job)
}

// exited closes the job: whatever the daemon left running ends with it.
func (e *pipeEnd) exited() { windows.CloseHandle(e.job) }

// killOnCloseJob is a job object whose processes die when its last handle closes.
func killOnCloseJob() (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, fmt.Errorf("daemon: job object: %w", err)
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{
		BasicLimitInformation: windows.JOBOBJECT_BASIC_LIMIT_INFORMATION{LimitFlags: windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE},
	}
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		windows.CloseHandle(job)
		return 0, fmt.Errorf("daemon: job object limits: %w", err)
	}
	return job, nil
}

// joinJob puts the process pid in job.
func joinJob(job windows.Handle, pid uint32) error {
	h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, pid)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	return windows.AssignProcessToJobObject(job, h)
}

// resumeProcess resumes the threads of a process created suspended (os/exec
// keeps no handle to its first thread, so they are found by a snapshot).
func resumeProcess(pid uint32) error {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPTHREAD, 0)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(snap)
	te := windows.ThreadEntry32{Size: uint32(unsafe.Sizeof(windows.ThreadEntry32{}))}
	resumed := 0
	for err = windows.Thread32First(snap, &te); err == nil; err = windows.Thread32Next(snap, &te) {
		if te.OwnerProcessID != pid {
			continue
		}
		th, err := windows.OpenThread(windows.THREAD_SUSPEND_RESUME, false, te.ThreadID)
		if err != nil {
			return err
		}
		_, err = windows.ResumeThread(th)
		windows.CloseHandle(th)
		if err != nil {
			return err
		}
		resumed++
	}
	if resumed == 0 {
		return fmt.Errorf("no thread of process %d to resume", pid)
	}
	return nil
}

// currentUserOnly is a security descriptor that lets only the user this app
// runs as open the object (protected: nothing is inherited into it).
func currentUserOnly() (*windows.SecurityAttributes, error) {
	u, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, err
	}
	sd, err := windows.SecurityDescriptorFromString("D:P(A;;GA;;;" + u.User.Sid.String() + ")")
	if err != nil {
		return nil, err
	}
	return &windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}, nil
}

// pipeConn is the app's end of the owner pipe: listening until the daemon
// connects, then the connected pipe (an overlapped handle, which os.NewFile
// puts on the runtime's I/O completion port).
type pipeConn struct {
	name   string
	h      windows.Handle
	ov     *windows.Overlapped // ConnectNamedPipe's: alive until that I/O is over
	cancel windows.Handle      // set when the app lets go before the daemon connects

	wmu sync.Mutex // one write at a time, as the lines must not interleave

	mu        sync.Mutex
	listening bool          // ov.HEvent and cancel are open (Close sets cancel only then)
	ready     chan struct{} // closed once connected, or given up
	f         *os.File
	err       error
	early     []byte // what was written before the daemon connected
	flushing  bool   // early is being written: later writes wait for ready
	closed    bool
}

func listenOwnerPipe() (*pipeConn, error) {
	var rnd [16]byte
	if _, err := rand.Read(rnd[:]); err != nil {
		return nil, err
	}
	name := `\\.\pipe\cookrewd-owner-` + hex.EncodeToString(rnd[:])
	sa, err := currentUserOnly()
	if err != nil {
		return nil, fmt.Errorf("daemon: owner pipe's security: %w", err)
	}
	wname, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateNamedPipe(wname,
		windows.PIPE_ACCESS_DUPLEX|windows.FILE_FLAG_OVERLAPPED|windows.FILE_FLAG_FIRST_PIPE_INSTANCE,
		windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT|windows.PIPE_REJECT_REMOTE_CLIENTS,
		1, pipeBuffer, pipeBuffer, 0, sa)
	if err != nil {
		return nil, fmt.Errorf("daemon: owner pipe: %w", err)
	}
	connected, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		windows.CloseHandle(h)
		return nil, err
	}
	cancel, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		windows.CloseHandle(connected)
		windows.CloseHandle(h)
		return nil, err
	}
	p := &pipeConn{name: name, h: h, ov: &windows.Overlapped{HEvent: connected}, cancel: cancel, listening: true, ready: make(chan struct{})}
	switch err := windows.ConnectNamedPipe(h, p.ov); err {
	case windows.ERROR_IO_PENDING:
	case nil, windows.ERROR_PIPE_CONNECTED:
		// Connected already (no event is set for it): as good as signalled.
		windows.SetEvent(connected)
	default:
		windows.CloseHandle(cancel)
		windows.CloseHandle(connected)
		windows.CloseHandle(h)
		return nil, fmt.Errorf("daemon: owner pipe: %w", err)
	}
	return p, nil
}

// accept waits for the daemon to connect, or for the app to let go, and
// makes the pipe the link's from then on.
func (p *pipeConn) accept() {
	err := errOwnerPipeClosed
	if ev, werr := windows.WaitForMultipleObjects([]windows.Handle{p.ov.HEvent, p.cancel}, false, windows.INFINITE); werr != nil {
		err = werr
	} else if ev == windows.WAIT_OBJECT_0 {
		var n uint32
		err = windows.GetOverlappedResult(p.h, p.ov, &n, false)
		if err == windows.ERROR_PIPE_CONNECTED {
			err = nil
		}
	}
	if err != nil {
		p.stopListening()
		p.give(nil, err)
		return
	}
	p.endListening()
	f := os.NewFile(uintptr(p.h), p.name)
	p.mu.Lock()
	early := p.early
	p.early, p.flushing = nil, true
	p.mu.Unlock()
	if len(early) > 0 {
		if _, werr := f.Write(early); werr != nil {
			f.Close()
			p.give(nil, werr)
			return
		}
	}
	p.give(f, nil)
}

// stopListening ends a ConnectNamedPipe still pending, waits until the system
// is done with its OVERLAPPED, and closes the pipe.
func (p *pipeConn) stopListening() {
	windows.CancelIoEx(p.h, p.ov)
	var n uint32
	windows.GetOverlappedResult(p.h, p.ov, &n, true)
	p.endListening()
	windows.CloseHandle(p.h)
}

// endListening closes the waiting's two events, under mu: Close sets cancel
// only while it is open, so a handle number Windows has given out again is
// never set.
func (p *pipeConn) endListening() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.listening {
		return
	}
	p.listening = false
	windows.CloseHandle(p.ov.HEvent)
	windows.CloseHandle(p.cancel)
}

// abort is Close for a pipe whose accept never ran: the daemon did not start.
func (p *pipeConn) abort() {
	p.mu.Lock()
	p.closed = true
	p.mu.Unlock()
	p.stopListening()
	p.give(nil, errOwnerPipeClosed)
}

// give settles what the link reads and writes from now on.
func (p *pipeConn) give(f *os.File, err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	select {
	case <-p.ready:
		return
	default:
	}
	if f != nil && p.closed {
		f.Close()
		f, err = nil, errOwnerPipeClosed
	}
	p.f, p.err, p.early = f, err, nil
	close(p.ready)
}

// settled is the pipe once ready: f, or why there is none.
func (p *pipeConn) settled() (*os.File, error) {
	<-p.ready
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.f, p.err
}

func (p *pipeConn) Read(b []byte) (int, error) {
	f, err := p.settled()
	if f == nil {
		return 0, err
	}
	return f.Read(b)
}

func (p *pipeConn) Write(b []byte) (int, error) {
	p.wmu.Lock()
	defer p.wmu.Unlock()
	p.mu.Lock()
	select {
	case <-p.ready:
	default:
		if !p.flushing && !p.closed && len(p.early)+len(b) <= pipeBuffer {
			p.early = append(p.early, b...)
			p.mu.Unlock()
			return len(b), nil
		}
	}
	p.mu.Unlock()
	f, err := p.settled()
	if f == nil {
		return 0, err
	}
	return f.Write(b)
}

// Close lets go: a pipe still listening stops (accept closes it), a connected one closes.
func (p *pipeConn) Close() error {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return nil
	}
	p.closed = true
	f := p.f
	if p.listening {
		windows.SetEvent(p.cancel)
	}
	p.mu.Unlock()
	if f != nil {
		return f.Close()
	}
	return nil
}
