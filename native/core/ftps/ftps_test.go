package ftps

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"io"
	"math/big"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// pipeLine is one end of an in-memory stream, standing in for a sealed one.
type pipeLine struct{ net.Conn }

func (p pipeLine) CloseWrite() error { return p.Conn.Close() }
func (p pipeLine) Abort(int, string) { _ = p.Conn.Close() }

func selfSigned(t *testing.T) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "localhost"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
}

func fieldsMap(f [][2]string) map[string]string {
	m := map[string]string{}
	for _, kv := range f {
		m[kv[0]] = kv[1]
	}
	return m
}

// door is the far end, in the shape of ftp-tunnel.ts + ftp-server.ts: a control
// stream logs in with the forward's own secret; a data stream names a port.
type door struct {
	t       *testing.T
	cert    tls.Certificate
	files   map[string][]byte
	token   string
	secret  string
	data    chan net.Conn
	refused string
}

func (d *door) open(_ context.Context, fields [][2]string) (Line, error) {
	f := fieldsMap(fields)
	if f["token"] != d.token {
		d.refused = "not a paired phone"
		return nil, errRefused
	}
	here, there := net.Pipe()
	switch f["role"] {
	case "control":
		d.secret = f["secret"]
		if f["ports"] == "" || len(d.secret) < 24 {
			return nil, errRefused
		}
		go d.control(there)
	case "data":
		d.data <- there
	default:
		return nil, errRefused
	}
	return pipeLine{here}, nil
}

var errRefused = &refusal{}

type refusal struct{}

func (*refusal) Error() string { return "refused" }

func (d *door) control(raw net.Conn) {
	defer raw.Close()
	say := func(w net.Conn, s string) { _, _ = w.Write([]byte(s + "\r\n")) }
	r := bufio.NewReader(raw)
	say(raw, "220 Cookrew FTP. TLS only: AUTH TLS first.")
	if line, _ := r.ReadString('\n'); !strings.HasPrefix(line, "AUTH TLS") {
		say(raw, "530 TLS first")
		return
	}
	say(raw, "234 TLS now.")
	cfg := &tls.Config{Certificates: []tls.Certificate{d.cert}}
	sec := tls.Server(raw, cfg)
	sr := bufio.NewReader(sec)
	for {
		line, err := sr.ReadString('\n')
		if err != nil {
			return
		}
		verb, arg, _ := strings.Cut(strings.TrimRight(line, "\r\n"), " ")
		switch verb {
		case "USER":
			say(sec, "331 Password.")
		case "PASS":
			if arg != d.secret {
				say(sec, "530 Not logged in.")
				continue
			}
			say(sec, "230 In.")
		case "PBSZ", "PROT", "TYPE":
			say(sec, "200 OK.")
		case "EPSV":
			say(sec, "229 Entering Extended Passive Mode (|||41001|).")
		case "RETR":
			body, ok := d.files[arg]
			if !ok {
				say(sec, "550 No such file.")
				continue
			}
			say(sec, "150-Opening.")
			say(sec, "150 Opening.")
			dataRaw := <-d.data
			dsec := tls.Server(dataRaw, cfg)
			_, _ = dsec.Write(body)
			_ = dsec.Close()
			say(sec, "226 Done.")
		case "QUIT":
			say(sec, "221 Bye.")
			return
		}
	}
}

func newDoor(t *testing.T, token string) *door {
	return &door{t: t, cert: selfSigned(t), token: token, data: make(chan net.Conn, 1), files: map[string][]byte{}}
}

func TestGetFetchesAFileOverTheSealedDoor(t *testing.T) {
	d := newDoor(t, "pairing-token")
	page := bytes.Repeat([]byte("<p>rover</p>"), 20000) // ~240 KB: more than one TLS record
	d.files["/w-1/rover-composer-v2.html"] = page
	var got bytes.Buffer
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := Get(ctx, d.open, "pairing-token", "/w-1/rover-composer-v2.html", &got); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got.Bytes(), page) {
		t.Fatalf("got %d bytes, want %d", got.Len(), len(page))
	}
}

func TestGetSaysWhatTheDoorRefused(t *testing.T) {
	d := newDoor(t, "pairing-token")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := Get(ctx, d.open, "a-guess", "/w-1/x.html", &bytes.Buffer{}); err == nil || d.refused == "" {
		t.Fatalf("a wrong credential was not refused: %v", err)
	}
	if err := Get(ctx, d.open, "pairing-token", "/w-1/missing.html", &bytes.Buffer{}); err == nil || !strings.Contains(err.Error(), "550") {
		t.Fatalf("a missing file did not say the door's 550: %v", err)
	}
}

func TestEPSVPort(t *testing.T) {
	if p, err := epsvPort("Entering Extended Passive Mode (|||41002|)."); err != nil || p != 41002 {
		t.Fatalf("%d %v", p, err)
	}
	if _, err := epsvPort("Entering Passive Mode (127,0,0,1,1,2)"); err == nil {
		t.Fatal("a PASV reply read as EPSV")
	}
}

// farLine is a far end that says what the test gives it and never closes its side: reads end only with Abort.
type farLine struct {
	say    io.Reader
	taken  atomic.Int64
	ended  chan struct{}
	once   sync.Once
	reason atomic.Value
}

func newFarLine(say io.Reader) *farLine { return &farLine{say: say, ended: make(chan struct{})} }

func (f *farLine) Read(p []byte) (int, error) {
	n, err := f.say.Read(p)
	f.taken.Add(int64(n))
	if err == nil {
		return n, nil
	}
	<-f.ended
	return 0, errors.New("the stream was ended")
}
func (f *farLine) Write(p []byte) (int, error) { return len(p), nil }
func (f *farLine) CloseWrite() error           { return nil }
func (f *farLine) Abort(_ int, reason string) {
	f.once.Do(func() { f.reason.Store(reason); close(f.ended) })
}

type letters struct{}

func (letters) Read(p []byte) (int, error) {
	for i := range p {
		p[i] = 'a'
	}
	return len(p), nil
}

// A reply is read up to a bound, all its lines, and past it the fetch ends in words and so does its line.
func TestAReplyIsReadUpToABound(t *testing.T) {
	middle := "220-" + strings.Repeat("a", 60) + "\r\n"
	for name, say := range map[string]io.Reader{
		"one line with no end": io.LimitReader(letters{}, 8<<20),
		"lines with no last":   strings.NewReader(strings.Repeat(middle, 8<<20/len(middle))),
	} {
		far := newFarLine(say)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		err := Get(ctx, func(context.Context, [][2]string) (Line, error) { return far, nil }, "", "/x", io.Discard)
		cancel()
		if !errors.Is(err, errReplyTooLong) {
			t.Errorf("%s: %v", name, err)
		}
		if taken := far.taken.Load(); taken > 4*replyMax {
			t.Errorf("%s: %d bytes taken", name, taken)
		}
		if far.reason.Load() == nil {
			t.Errorf("%s: its line was left open", name)
		}
	}
	// One inside it is read whole.
	long := "530-" + strings.Repeat("b", 1000) + "\r\n530 " + strings.Repeat("c", replyMax-1100) + "\r\n"
	s := newSession(newFarLine(strings.NewReader(long)))
	if _, err := s.expect("greeting", 220); err == nil || !strings.HasSuffix(err.Error(), "ccc") || errors.Is(err, errReplyTooLong) {
		t.Errorf("a reply inside the bound: %.80v", err)
	}
}

// A fetch whose time is up ends, on a far end that neither speaks nor closes.
func TestAFetchEndsWithItsTime(t *testing.T) {
	far := newFarLine(strings.NewReader(""))
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		done <- Get(ctx, func(context.Context, [][2]string) (Line, error) { return far, nil }, "", "/x", io.Discard)
	}()
	select {
	case err := <-done:
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("ended with %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("still waiting three seconds after its time was up")
	}
}
