package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand/v2"
	"os/exec"
	"strings"
	"testing"
)

func TestQRMatchesRenderer(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	r := rand.New(rand.NewPCG(7, 1))
	alpha := "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123456789/:.?=&-_é漢🍳"
	runes := []rune(alpha)
	qs := []string{"", "https://console.cookrew.dev/d/0f3c9a1e-77b2-4c55-9d0e-3a1f2b6c8d90", "http://192.168.1.20:8640/pair?token=abc"}
	for i := 0; i < 300; i++ {
		var b strings.Builder
		for n := r.IntN(300); n > 0; n-- {
			b.WriteRune(runes[r.IntN(len(runes))])
		}
		qs = append(qs, b.String())
	}
	var in bytes.Buffer
	for _, q := range qs {
		b, _ := json.Marshal(q)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/qr.mjs")
	cmd.Stdin = &in
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(nil, 1<<20)
	n := 0
	for i := 0; sc.Scan(); i++ {
		var want []string
		json.Unmarshal(sc.Bytes(), &want)
		var got []string
		for _, row := range qrMatrix(qs[i]) {
			var s strings.Builder
			for _, d := range row {
				s.WriteByte("01"[map[bool]int{false: 0, true: 1}[d]])
			}
			got = append(got, s.String())
		}
		if strings.Join(got, "\n") != strings.Join(want, "\n") {
			t.Fatalf("%d %q (%d bytes): differs\n got %d rows\nwant %d rows", i, qs[i], len(qs[i]), len(got), len(want))
		}
		n++
	}
	if n != len(qs) {
		t.Fatalf("oracle answered %d of %d", n, len(qs))
	}
}
