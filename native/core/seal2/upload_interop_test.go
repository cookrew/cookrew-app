package seal2

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"testing"
	"time"
)

// slowReader hands a body out in small reads, as a file or a socket does.
type slowReader struct {
	data []byte
	at   int
}

func (r *slowReader) Read(p []byte) (int, error) {
	if r.at >= len(r.data) {
		return 0, io.EOF
	}
	n := copy(p[:min(len(p), 70_001)], r.data[r.at:])
	r.at += n
	return n, nil
}

// A FILE GOES UP WHOLE. The console read a sealed request's body up to 8 MB and
// sent that: a bigger file arrived as its first 8 MB with nothing to say so, and
// was kept as an artifact of that shorter hash. The body is read as it is sent.
func TestAFileBodyPastEightMegabytesArrivesWhole(t *testing.T) {
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(0x40 + i)
	}
	base := startFakeMac(t, map[string]any{
		"code": base64.RawURLEncoding.EncodeToString(code), "machineId": "11111111-2222-8333-8444-555555555555",
		"grant": "g", "fleet": map[string]any{}, "gauges": map[string]any{},
	})
	k := Carrier{URL: func(p string) string { return base + p }, Do: relayed, RetryEvery: 100 * time.Millisecond}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	started, err := Handshake(ctx, k, code)
	if err != nil {
		t.Fatal(err)
	}
	link := RunLink(k, started, nil)
	defer link.Close()

	file := make([]byte, 12<<20+12345)
	for i := range file {
		file[i] = byte(i*31 + i>>11)
	}
	want := sha256.Sum256(file)
	res, err := link.Conn.FetchFrom(ctx, "POST", "/api/artifacts/file?name=big.bin",
		map[string]string{"content-type": "application/octet-stream"}, &slowReader{data: file})
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	var got struct {
		Size int
		Hash string
	}
	if res.Status != 200 || json.Unmarshal(body, &got) != nil {
		t.Fatalf("answer %d %s", res.Status, body)
	}
	if got.Size != len(file) || got.Hash != hex.EncodeToString(want[:]) {
		t.Fatalf("arrived %d bytes (%s), sent %d (%s)", got.Size, got.Hash, len(file), hex.EncodeToString(want[:]))
	}
}
