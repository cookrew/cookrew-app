// Package ftps fetches a file from a machine's FTP door (src/main/ftp/ftp-server.ts)
// over the account's sealed link: the same door `cookrew ftp` and Send… use,
// reached the way a phone reaches its Mac.
//
// The Mac's end is ftp-tunnel.ts · ftpTunnelHandler. One sealed stream of kind
// "ftp" carries the control line (role "control", with this fetch's own forward
// id, password and data ports), one more each transfer's data line (role "data",
// naming the port the server offered). No socket is opened on either end: the
// ports are only names the two ends agree on.
//
// FTPS is end to end inside the seal, as between two desktops: AUTH TLS, PROT P,
// EPSV, binary. The server's certificate is its own machine's, so it is not
// checked against a CA: what vouches for the far end is the sealed link under it
// (the Mac's connect code), as ftp-client.ts does without a pin.
package ftps

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/seal2"
)

// Kind is the sealed stream kind of the FTP door (ftp-tunnel.ts · FTP_SEAL_KIND).
const Kind = "ftp"

// Line is one sealed stream: read, write, close this end's writing, and end it both ways.
type Line interface {
	io.ReadWriter
	CloseWrite() error
	Abort(code int, reason string)
}

// replyMax is the most one reply may be, all its lines (ftp-client.ts · REPLY_MAX). The far end is a machine
// of the account, and may be broken or no longer the person's.
const replyMax = 4 * 1024

var errReplyTooLong = errors.New("the machine's reply is too long")

// Opener opens one sealed stream of kind "ftp" with these fields (in order) and
// returns it once the far end answered 200; anything else is an error.
type Opener func(ctx context.Context, fields [][2]string) (Line, error)

// dataPorts are the names this fetch gives its data lines (ftp-tunnel.ts · portsOf).
var dataPorts = []int{41001, 41002}

// Get fetches path from the door into w. token is the credential a phone shows
// for a connect-code session (ftp-tunnel.ts · codePeer); "" for a machine of the account.
func Get(ctx context.Context, open Opener, token, path string, w io.Writer) (err error) {
	forward, err := randomWord(12)
	if err != nil {
		return err
	}
	secret, err := randomWord(24)
	if err != nil {
		return err
	}
	common := [][2]string{{"forward", forward}}
	if token != "" {
		common = append(common, [2]string{"token", token})
	}
	ports := make([]string, len(dataPorts))
	for i, p := range dataPorts {
		ports[i] = strconv.Itoa(p)
	}
	control, err := open(ctx, append(append([][2]string{}, common...), [2]string{"role", "control"}, [2]string{"secret", secret}, [2]string{"ports", strings.Join(ports, ",")}))
	if err != nil {
		return fmt.Errorf("the FTP door did not open: %w", err)
	}
	cc := &conn{line: control}
	// Both ways, once it failed or the caller stopped: closing this end's writing leaves a read waiting on a
	// far end that does not close its own.
	lines := []Line{control}
	stop := context.AfterFunc(ctx, func() { control.Abort(seal2.AbortCancel, "the caller stopped") })
	defer func() {
		stop()
		for _, line := range lines {
			if err != nil {
				line.Abort(seal2.AbortCancel, "the fetch ended")
			} else {
				_ = line.CloseWrite()
			}
		}
		if err != nil && ctx.Err() != nil {
			err = ctx.Err()
		}
	}()

	s := newSession(cc)
	if _, err := s.expect("greeting", 220); err != nil {
		return err
	}
	if _, err := s.send("AUTH TLS", 234); err != nil {
		return err
	}
	secured := tls.Client(cc, tlsConfig())
	if err := secured.HandshakeContext(ctx); err != nil {
		return fmt.Errorf("FTP TLS: %w", err)
	}
	s = newSession(secured)
	for _, step := range []struct {
		line string
		ok   int
	}{{"USER cookrew", 331}, {"PASS " + secret, 230}, {"PBSZ 0", 200}, {"PROT P", 200}, {"TYPE I", 200}} {
		if _, err := s.send(step.line, step.ok); err != nil {
			return err
		}
	}
	epsv, err := s.send("EPSV", 229)
	if err != nil {
		return err
	}
	port, err := epsvPort(epsv)
	if err != nil {
		return err
	}
	data, err := open(ctx, append(append([][2]string{}, common...), [2]string{"role", "data"}, [2]string{"port", strconv.Itoa(port)}))
	if err != nil {
		return fmt.Errorf("the FTP data line did not open: %w", err)
	}
	dc := &conn{line: data}
	lines = append(lines, data)
	stopData := context.AfterFunc(ctx, func() { data.Abort(seal2.AbortCancel, "the caller stopped") })
	defer stopData()
	if _, err := s.send("RETR "+path, 125, 150); err != nil {
		return err
	}
	// The server waits for TLS on the data line only once it said 150 (ftp-server.ts · dataLine).
	dsecured := tls.Client(dc, tlsConfig())
	if err := dsecured.HandshakeContext(ctx); err != nil {
		return fmt.Errorf("FTP data TLS: %w", err)
	}
	if _, err := io.Copy(w, dsecured); err != nil && !errors.Is(err, io.EOF) {
		return fmt.Errorf("FTP RETR: %w", err)
	}
	if _, err := s.expect("RETR", 226, 250); err != nil {
		return err
	}
	_, _ = io.WriteString(s.w, "QUIT\r\n")
	return nil
}

func tlsConfig() *tls.Config {
	// The far end is vouched for by the sealed link under this TLS, not by a CA (package doc).
	return &tls.Config{InsecureSkipVerify: true, MinVersion: tls.VersionTLS12} //nolint:gosec
}

var epsvShape = regexp.MustCompile(`\(\|\|\|(\d+)\|\)`)

func epsvPort(text string) (int, error) {
	m := epsvShape.FindStringSubmatch(text)
	if m == nil {
		return 0, fmt.Errorf("FTP EPSV: %s", text)
	}
	port, err := strconv.Atoi(m[1])
	if err != nil || port <= 0 || port > 65535 {
		return 0, fmt.Errorf("FTP EPSV: %s", text)
	}
	return port, nil
}

func randomWord(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// session speaks the control line: a command, its reply.
type session struct {
	r *bufio.Reader
	w io.Writer
}

func newSession(line io.ReadWriter) *session {
	return &session{r: bufio.NewReaderSize(line, replyMax), w: line}
}

func (s *session) send(line string, ok ...int) (string, error) {
	if _, err := io.WriteString(s.w, line+"\r\n"); err != nil {
		return "", err
	}
	verb := line
	if strings.HasPrefix(line, "PASS ") {
		verb = "PASS"
	}
	return s.expect(verb, ok...)
}

// expect reads one reply (a multi-line one opens "ddd-" and ends "ddd ") and checks its code.
func (s *session) expect(what string, ok ...int) (string, error) {
	for size := 0; ; {
		read, err := s.r.ReadSlice('\n')
		if size += len(read); errors.Is(err, bufio.ErrBufferFull) || size > replyMax {
			return "", fmt.Errorf("FTP %s: %w", what, errReplyTooLong)
		}
		if err != nil {
			return "", fmt.Errorf("FTP %s: the line closed (%v)", what, err)
		}
		line := strings.TrimRight(string(read), "\r\n")
		if len(line) < 4 || line[3] != ' ' {
			continue // a reply's middle lines, or its opening "ddd-"
		}
		code, err := strconv.Atoi(line[:3])
		if err != nil {
			continue
		}
		for _, want := range ok {
			if code == want {
				return line[4:], nil
			}
		}
		return "", fmt.Errorf("FTP %s: %s", what, line)
	}
}

// conn is a sealed stream as a net.Conn for crypto/tls: deadlines are the
// caller's context (it ends the stream), not the conn's.
type conn struct{ line Line }

func (c *conn) Read(p []byte) (int, error)       { return c.line.Read(p) }
func (c *conn) Write(p []byte) (int, error)      { return c.line.Write(p) }
func (c *conn) Close() error                     { return c.line.CloseWrite() }
func (c *conn) LocalAddr() net.Addr              { return sealAddr{} }
func (c *conn) RemoteAddr() net.Addr             { return sealAddr{} }
func (c *conn) SetDeadline(time.Time) error      { return nil }
func (c *conn) SetReadDeadline(time.Time) error  { return nil }
func (c *conn) SetWriteDeadline(time.Time) error { return nil }

type sealAddr struct{}

func (sealAddr) Network() string { return "seal" }
func (sealAddr) String() string  { return "sealed" }
