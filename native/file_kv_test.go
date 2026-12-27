package main

import (
	"bytes"
	"log"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A removal leaves the file whole and says so when it could not be written; the key is never named.
func TestARemovalIsWrittenOrSaid(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "Cookrew")
	file := filepath.Join(dir, "kept.json")
	kv := &fileKV{file: file}
	for _, key := range []string{"cr_token:one", "other"} {
		if err := kv.Set(key, "secret"); err != nil {
			t.Fatal(err)
		}
	}
	var said bytes.Buffer
	log.SetOutput(&said)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })

	kv.Remove("cr_token:one")
	if raw, _ := os.ReadFile(file); string(raw) != `{"other":"secret"}` || said.Len() != 0 {
		t.Fatalf("the file holds %s, said %q", raw, said.String())
	}
	before, _ := os.Stat(file)
	kv.Remove("never there")
	if after, err := os.Stat(file); err != nil || !os.SameFile(before, after) {
		t.Fatalf("removing nothing wrote the file (%v)", err)
	}

	// Where the write cannot go a folder stands: the old file is whole, not cut to nothing.
	if err := os.MkdirAll(filepath.Join(file+".tmp", "x"), 0o700); err != nil {
		t.Fatal(err)
	}
	kv.Remove("other")
	if raw, _ := os.ReadFile(file); string(raw) != `{"other":"secret"}` {
		t.Fatalf("a write that failed left %q", raw)
	}
	if words := said.String(); !strings.Contains(words, "still on the disk") || strings.Contains(words, "other") || strings.Contains(words, "secret") || strings.Contains(words, dir) {
		t.Fatalf("said %q", words)
	}
}
