package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
)

// fileKV is a key-value store as one JSON file: the phone console's Kept and
// Pending (console_mobile.go), the desktop's kept.json (main.go).
type fileKV struct {
	mu   sync.Mutex
	file string
	held map[string]string
}

func (k *fileKV) load() map[string]string {
	if k.held != nil {
		return k.held
	}
	k.held = map[string]string{}
	if raw, err := os.ReadFile(k.file); err == nil {
		_ = json.Unmarshal(raw, &k.held)
	}
	return k.held
}

func (k *fileKV) Get(key string) (string, bool) {
	k.mu.Lock()
	defer k.mu.Unlock()
	v, ok := k.load()[key]
	return v, ok
}

func (k *fileKV) Set(key, value string) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.load()[key] = value
	raw, err := json.Marshal(k.held)
	if err != nil {
		return err
	}
	_ = os.MkdirAll(filepath.Dir(k.file), 0o700)
	tmp := k.file + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, k.file)
}

func (k *fileKV) Remove(key string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	delete(k.load(), key)
	raw, err := json.Marshal(k.held)
	if err == nil {
		_ = os.WriteFile(k.file, raw, 0o600)
	}
}

func (k *fileKV) Keys() []string {
	k.mu.Lock()
	defer k.mu.Unlock()
	held := k.load()
	out := make([]string, 0, len(held))
	for key := range held {
		out = append(out, key)
	}
	return out
}
