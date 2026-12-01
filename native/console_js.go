//go:build js

package main

import (
	"errors"
	"syscall/js"

	"github.com/cookrew/cookrew-app/native/core/console"
)

// The browser's own parts for the console: its storage, its key (WebCrypto,
// non-extractable, in IndexedDB `cookrew-device`/`keys`/`device` like the React
// console's device-key.ts, so both pages are one device), its passkeys.

// await waits for a JS promise. Never call it on the JS event loop's own callback.
func await(p js.Value) (js.Value, error) {
	type result struct {
		v   js.Value
		err error
	}
	ch := make(chan result, 1)
	ok := js.FuncOf(func(_ js.Value, a []js.Value) any {
		v := js.Undefined()
		if len(a) > 0 {
			v = a[0]
		}
		ch <- result{v: v}
		return nil
	})
	fail := js.FuncOf(func(_ js.Value, a []js.Value) any {
		msg := "rejected"
		if len(a) > 0 && a[0].Truthy() {
			msg = a[0].Call("toString").String()
		}
		ch <- result{err: errors.New(msg)}
		return nil
	})
	defer ok.Release()
	defer fail.Release()
	p.Call("then", ok, fail)
	r := <-ch
	return r.v, r.err
}

// request waits for an IDBRequest.
func request(req js.Value) (js.Value, error) {
	ch := make(chan error, 1)
	ok := js.FuncOf(func(js.Value, []js.Value) any { ch <- nil; return nil })
	fail := js.FuncOf(func(js.Value, []js.Value) any { ch <- errors.New("indexeddb refused"); return nil })
	defer ok.Release()
	defer fail.Release()
	req.Set("onsuccess", ok)
	req.Set("onerror", fail)
	if err := <-ch; err != nil {
		return js.Undefined(), err
	}
	return req.Get("result"), nil
}

func bytesOf(v js.Value) []byte {
	u := js.Global().Get("Uint8Array").New(v)
	b := make([]byte, u.Get("length").Int())
	js.CopyBytesToGo(b, u)
	return b
}

func jsBytes(b []byte) js.Value {
	u := js.Global().Get("Uint8Array").New(len(b))
	js.CopyBytesToJS(u, b)
	return u
}

// storageKV is localStorage or sessionStorage; nil storage keeps nothing.
type storageKV struct{ s js.Value }

func browserStorage(name string) storageKV {
	defer func() { _ = recover() }()
	s := js.Global().Get(name)
	s.Call("getItem", "cr_token:")
	return storageKV{s}
}

func (k storageKV) Get(key string) (v string, ok bool) {
	defer func() {
		if recover() != nil {
			v, ok = "", false
		}
	}()
	if !k.s.Truthy() {
		return "", false
	}
	got := k.s.Call("getItem", key)
	if got.IsNull() {
		return "", false
	}
	return got.String(), true
}

func (k storageKV) Set(key, value string) (err error) {
	defer func() {
		if recover() != nil {
			err = errors.New("this browser keeps nothing for this page")
		}
	}()
	if !k.s.Truthy() {
		return errors.New("this browser keeps nothing for this page")
	}
	k.s.Call("setItem", key, value)
	return nil
}

func (k storageKV) Remove(key string) {
	defer func() { _ = recover() }()
	if k.s.Truthy() {
		k.s.Call("removeItem", key)
	}
}

func (k storageKV) Keys() []string {
	defer func() { _ = recover() }()
	var out []string
	if !k.s.Truthy() {
		return nil
	}
	for i := 0; i < k.s.Get("length").Int(); i++ {
		if key := k.s.Call("key", i); !key.IsNull() {
			out = append(out, key.String())
		}
	}
	return out
}

var _ console.KV = storageKV{}
