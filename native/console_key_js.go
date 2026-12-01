//go:build js

package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"syscall/js"

	"github.com/cookrew/cookrew-app/native/core/console"
)

const (
	keyDB    = "cookrew-device"
	keyStore = "keys"
	keyEntry = "device"
)

// webDevice is a key no script can take away: the page asks it to sign.
type webDevice struct {
	private js.Value
	payload console.DevicePayload
}

func (d *webDevice) Payload() console.DevicePayload { return d.payload }

func (d *webDevice) Sign(message []byte) ([]byte, error) {
	alg := js.Global().Get("Object").New()
	if d.private.Get("algorithm").Get("name").String() == "Ed25519" {
		alg.Set("name", "Ed25519")
	} else {
		alg.Set("name", "ECDSA")
		alg.Set("hash", "SHA-256")
	}
	sig, err := await(js.Global().Get("crypto").Get("subtle").Call("sign", alg, d.private, jsBytes(message)))
	if err != nil {
		return nil, err
	}
	return bytesOf(sig), nil
}

// webDevices is device-key.ts · browserDeviceStore.
type webDevices struct{}

func openKeys() (js.Value, error) {
	idb := js.Global().Get("indexedDB")
	if !idb.Truthy() {
		return js.Undefined(), errors.New("no indexeddb")
	}
	req := idb.Call("open", keyDB, 1)
	upgrade := js.FuncOf(func(js.Value, []js.Value) any {
		req.Get("result").Call("createObjectStore", keyStore)
		return nil
	})
	defer upgrade.Release()
	req.Set("onupgradeneeded", upgrade)
	return request(req)
}

// fromStored is account-device.ts · deviceFromStored.
func fromStored(v js.Value) *webDevice {
	if !v.Truthy() || v.Get("id").Type() != js.TypeString || !v.Get("jwk").Truthy() {
		return nil
	}
	pair := v.Get("pair")
	if !pair.Truthy() || !pair.Get("privateKey").Truthy() || pair.Get("privateKey").Get("algorithm").IsUndefined() {
		return nil
	}
	var jwk map[string]string
	if json.Unmarshal([]byte(js.Global().Get("JSON").Call("stringify", v.Get("jwk")).String()), &jwk) != nil {
		return nil
	}
	name := "This browser"
	if v.Get("name").Type() == js.TypeString {
		name = v.Get("name").String()
	}
	kind := "browser"
	if v.Get("kind").Type() == js.TypeString && v.Get("kind").String() == "phone" {
		kind = "phone"
	}
	clean := map[string]string{"kty": jwk["kty"], "crv": jwk["crv"], "x": jwk["x"]}
	if jwk["y"] != "" {
		clean["y"] = jwk["y"]
	}
	return &webDevice{pair.Get("privateKey"), console.DevicePayload{ID: v.Get("id").String(), Kind: kind, Name: name, JWK: clean}}
}

func (webDevices) Load() (console.Device, error) {
	db, err := openKeys()
	if err != nil {
		return nil, err
	}
	defer db.Call("close")
	got, err := request(db.Call("transaction", keyStore, "readonly").Call("objectStore", keyStore).Call("get", keyEntry))
	if err != nil {
		return nil, err
	}
	if d := fromStored(got); d != nil {
		return d, nil
	}
	return nil, nil
}

// Mint is mintDeviceKey + claim: a usable key kept already is the one answered.
func (w webDevices) Mint(kind, name string) (console.Device, error) {
	alg := js.Global().Get("Object").New()
	alg.Set("name", "ECDSA")
	alg.Set("namedCurve", "P-256")
	uses := js.Global().Get("Array").New("sign", "verify")
	subtle := js.Global().Get("crypto").Get("subtle")
	made, err := await(subtle.Call("generateKey", alg, false, uses))
	if err != nil {
		return nil, err
	}
	open, err := await(subtle.Call("exportKey", "jwk", made.Get("publicKey")))
	if err != nil {
		return nil, err
	}
	jwk := map[string]string{"kty": open.Get("kty").String(), "crv": open.Get("crv").String(), "x": open.Get("x").String(), "y": open.Get("y").String()}
	id, err := console.DeviceIDFrom(jwk)
	if err != nil {
		return nil, err
	}
	stored := js.Global().Get("Object").New()
	stored.Set("id", id)
	stored.Set("kind", kind)
	stored.Set("name", name)
	jv := js.Global().Get("Object").New()
	for k, v := range jwk {
		jv.Set(k, v)
	}
	stored.Set("jwk", jv)
	pair := js.Global().Get("Object").New()
	pair.Set("privateKey", made.Get("privateKey"))
	pair.Set("publicKey", made.Get("publicKey"))
	stored.Set("pair", pair)
	db, err := openKeys()
	if err != nil {
		return nil, err
	}
	defer db.Call("close")
	// Read and write in the one transaction: no other page's write can come between them.
	store := db.Call("transaction", keyStore, "readwrite").Call("objectStore", keyStore)
	held, err := request(store.Call("get", keyEntry))
	if err == nil {
		if d := fromStored(held); d != nil {
			return d, nil
		}
	}
	if _, err := request(store.Call("put", stored, keyEntry)); err != nil {
		return nil, err
	}
	return fromStored(stored), nil
}

func (webDevices) Clear() error {
	db, err := openKeys()
	if err != nil {
		return err
	}
	defer db.Call("close")
	_, err = request(db.Call("transaction", keyStore, "readwrite").Call("objectStore", keyStore).Call("delete", keyEntry))
	return err
}

func unb64u(s string) []byte {
	b, _ := base64.RawURLEncoding.DecodeString(s)
	return b
}

// webPasskey is navigator.credentials.get for the registry's challenge (account-pair-client.ts · passkeyBody).
func webPasskey() console.Passkey {
	creds := js.Global().Get("navigator").Get("credentials")
	if !creds.Truthy() || js.Global().Get("PublicKeyCredential").Type() != js.TypeFunction {
		return nil
	}
	return func(_ context.Context, options json.RawMessage) (map[string]any, bool, error) {
		var o struct {
			Challenge        string `json:"challenge"`
			RPID             string `json:"rpId"`
			Timeout          int    `json:"timeout"`
			AllowCredentials []struct {
				ID string `json:"id"`
			} `json:"allowCredentials"`
		}
		if json.Unmarshal(options, &o) != nil {
			return nil, false, errors.New("unreadable")
		}
		pk := js.Global().Get("Object").New()
		pk.Set("challenge", jsBytes(unb64u(o.Challenge)))
		pk.Set("rpId", o.RPID)
		pk.Set("timeout", o.Timeout)
		pk.Set("userVerification", "required")
		allow := js.Global().Get("Array").New()
		for _, c := range o.AllowCredentials {
			one := js.Global().Get("Object").New()
			one.Set("type", "public-key")
			one.Set("id", jsBytes(unb64u(c.ID)))
			allow.Call("push", one)
		}
		pk.Set("allowCredentials", allow)
		req := js.Global().Get("Object").New()
		req.Set("publicKey", pk)
		got, err := await(creds.Call("get", req))
		if err != nil || !got.Truthy() || !got.Get("response").Get("authenticatorData").Truthy() {
			return nil, true, nil
		}
		r := got.Get("response")
		b := func(name string) string { return base64.RawURLEncoding.EncodeToString(bytesOf(r.Get(name))) }
		return map[string]any{"id": got.Get("id").String(), "response": map[string]string{
			"clientDataJSON": b("clientDataJSON"), "authenticatorData": b("authenticatorData"), "signature": b("signature")}}, false, nil
	}
}
