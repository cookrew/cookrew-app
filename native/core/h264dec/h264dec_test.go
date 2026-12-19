package h264dec

import (
	"bytes"
	"testing"
)

func TestNALsSplitsAnnexB(t *testing.T) {
	au := []byte{0, 0, 0, 1, 0x67, 1, 2, 0, 0, 1, 0x68, 3, 0, 0, 0, 1, 0x65, 4, 5, 0}
	got := NALs(au)
	want := [][]byte{{0x67, 1, 2}, {0x68, 3}, {0x65, 4, 5, 0}}
	if len(got) != len(want) {
		t.Fatalf("NALs = %v", got)
	}
	for i := range want {
		if !bytes.Equal(got[i], want[i]) {
			t.Fatalf("NAL %d = % x, want % x", i, got[i], want[i])
		}
	}
	if NALs([]byte{1, 2, 3}) != nil {
		t.Fatal("no start code is no NAL")
	}
}
