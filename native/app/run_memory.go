package app

import "sync"

// RunMemory is what the app holds for one run and never writes anywhere: on the desktop,
// what it was told of another machine of the account to unlock it (its connect code, its
// unlock key as checked, a remembered password's box; unlock_kept.go). It is gone when the
// app ends, and when the account that reached those machines is no longer the one signed in.
type RunMemory struct {
	mu sync.Mutex
	m  map[string]string
}

// NewRunMemory is an empty memory.
func NewRunMemory() *RunMemory { return &RunMemory{} }

func (r *RunMemory) Get(key string) (string, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	v, ok := r.m[key]
	return v, ok
}

func (r *RunMemory) Set(key, value string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.m == nil {
		r.m = map[string]string{}
	}
	r.m[key] = value
	return nil
}

// Forget lets go of everything held.
func (r *RunMemory) Forget() {
	r.mu.Lock()
	r.m = nil
	r.mu.Unlock()
}
