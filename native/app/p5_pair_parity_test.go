package app

import (
	"image"
	"math"
	"testing"
)

// One pair code in the New device dialog (NewDeviceSheet.tsx · PairCodePane.tsx)
// against the merged renderer (parity/ref-p5-shots.mjs · pair-*): signed in on
// the devices stop, the code with five minutes left.
//
//	go test ./app -run P5PairParity -v
func TestP5PairParity(t *testing.T) {
	phone := &p5PhoneWords{DeviceID: "p9", Name: strp("Pixel 9"), Words: []string{"amber", "canyon", "lantern", "meadow", "quartz", "harbor"}}
	code := func(kind, c string) *p5Pairing {
		return &p5Pairing{kind: kind, code: c, expiresAt: p5FiveMinutes(), after: "waiting", polling: true}
	}
	cases := []struct {
		name string
		d    *newDeviceSheet
		top  float64 // the dialog's top in the reference (its height is the drawing's)
		h    float64
	}{
		{"pair-ask", &newDeviceSheet{choice: "phone", needsPassword: true}, 190.8, 378.4},
		{"pair-computer", &newDeviceSheet{pairing: code("computer", "KQ7M2XPD")}, 270.2, 219.6},
		{"pair-phone", &newDeviceSheet{pairing: code("phone", "PH4N-3C0D")}, 278.6, 202.8},
		{"pair-watch", &newDeviceSheet{pairing: code("watch", "wq7m2xpd")}, 278.6, 202.8},
		{"pair-words", &newDeviceSheet{pairing: &p5Pairing{kind: "phone", code: "PH4N3C0D", expiresAt: p5FiveMinutes(), after: "phone-words", row: phone}}, 248.6, 262.8},
		{"pair-joined", &newDeviceSheet{pairing: &p5Pairing{kind: "computer", expiresAt: p5FiveMinutes(), after: "done", line: p5PairJoined("Denis’s MacBook")}}, 315.6, 128.8},
		{"pair-stranger", &newDeviceSheet{pairing: &p5Pairing{kind: "phone", expiresAt: p5FiveMinutes(), after: "problem", line: p5PairDroppedJoined("Pixel 9"),
			stranger: &struct{ id, name string }{"p9", "Pixel 9"}}}, 266.2, 227.6},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s := p5WatchStore(t, nil)
			s.stop = StopDevices
			s.account.status.Username = "fixture"
			s.teams.device = c.d
			// The dialog and its 4/4 shadow, 6 round.
			top := int(math.Floor(c.top)) - 6
			p5Shot(t, c.name, s, 1180, 760, image.Rect(354, top, 830, int(math.Ceil(c.top+c.h))+10), 4.5, 0.06)
		})
	}
}
