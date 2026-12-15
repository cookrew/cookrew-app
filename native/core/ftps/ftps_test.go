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
	"math/big"
	"net"
	"strings"
	"testing"
	"time"
)

// pipeLine is one end of an in-memory stream, standing in for a sealed one.
type pipeLine struct{ net.Conn }

func (p pipeLine) CloseWrite() error { return p.Conn.Close() }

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
