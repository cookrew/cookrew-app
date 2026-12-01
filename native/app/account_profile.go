package app

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"io"
	"os"
	"time"

	"github.com/egoist/mygo/ui"
	"golang.org/x/image/draw"
)

func (s *Store) accountProfileView(c *ui.Context, k Ink, w float32) {
	p, status := s.account.sheet, s.account.status
	s.accountIdentity(c, k, p.profile.AccountFace)
	accountField(c, k, "display", "Display name", &p.displayName, false, p.busy).FillWidth()
	ui.Row(c).Gap(8).Wrap().Children(func() {
		routeBtn(c, k, "Save profile", true, p.busy || p.displayName == p.profile.DisplayName, func() {
			s.accountAction("setProfile", false, map[string]string{"displayName": p.displayName})
		})
		if s.PickAccountAvatar != nil {
			routeBtn(c, k, "Choose avatar", false, p.busy, s.chooseAccountAvatar)
		}
		if p.profile.Avatar != "" {
			routeBtn(c, k, "Remove avatar", false, p.busy, func() {
				s.accountAction("setProfile", false, map[string]any{"avatar": nil})
			})
		}
	})
	if p.profile.Email != nil {
		accountText(c, k, "Verified email · "+p.profile.Email.Address, w)
	}
	for _, provider := range p.providers {
		label, action := "Link "+provider.Label, "browserLink"
		for _, link := range p.profile.Links {
			if link.Provider == provider.ID {
				if link.Login != "" {
					accountText(c, k, provider.Label+" · "+link.Login, w)
				}
				if link.Paused {
					accountText(c, k, provider.Label+" sign-in is paused.", w)
				}
				label, action = "Unlink "+provider.Label, "oauthUnlink"
				break
			}
		}
		routeBtn(c, k, label, false, p.busy, func() { p.startOperation(action, provider.ID) })
	}
	ui.Box(c).FillWidth().Height(1).Background(k.Hair2)
	ui.Row(c).Gap(8).Wrap().Children(func() {
		routeBtn(c, k, "Sign out of this desktop", false, p.busy, func() { p.startOperation("signOut", "") })
		routeBtn(c, k, "Delete account", false, p.busy, func() { p.startOperation("delete", "") })
	})
	if p.operation == "delete" {
		accountText(c, k, "This permanently deletes @"+status.Username+" and signs out every device. Type the username to confirm.", w)
		accountField(c, k, "delete-confirm", "Confirm username", &p.confirm, false, p.busy).FillWidth()
	}
	s.accountProof(c, k, w)
}

func (p *accountSheet) startOperation(operation, target string) {
	p.operation, p.target, p.proof, p.confirm, p.problem, p.notice = operation, target, "", "", "", ""
}

func (s *Store) accountProof(c *ui.Context, k Ink, w float32) {
	p, status := s.account.sheet, s.account.status
	if p.operation == "" {
		return
	}
	label := map[string]string{
		"delete": "Permanently delete account", "signOut": "Confirm sign-out", "revoke": "Revoke this device",
		"joinCode": "Create a sign-in code", "browserLink": "Confirm link", "oauthUnlink": "Confirm unlink",
	}[p.operation]
	if p.operation == "joinCode" && p.joinCode.Code != "" {
		if time.Now().UnixMilli() >= p.joinCode.ExpiresAt {
			accountText(c, k, "This code expired. Create a new one to join a device.", w)
		} else {
			accountText(c, k, "Sign-in code · "+p.joinCode.Code, w)
			accountText(c, k, "Use this code once before "+time.UnixMilli(p.joinCode.ExpiresAt).Format("15:04")+".", w)
			if m := qrMatrix(p.joinCode.URL); p.joinCode.URL != "" && m != nil {
				if svg, err := ui.ParseSVG([]byte(qrSVG(m))); err == nil {
					ui.Image(c, svg).Size(156, 156).Label("Sign-in QR code")
				}
			}
			routeBtn(c, k, "Copy code", false, false, func() { c.WriteClipboard(p.joinCode.Code) })
		}
		routeBtn(c, k, "Done", false, false, func() { p.joinCode = accountJoinCode{}; p.startOperation("", "") })
		return
	}
	if status.Passwordless {
		accountText(c, k, "Confirm with your linked provider to continue.", w)
	} else {
		accountField(c, k, "proof-"+p.operation, "Current password", &p.proof, true, p.busy).FillWidth()
	}
	ready := (status.Passwordless || p.proof != "") && (p.operation != "delete" || p.confirm == status.Username)
	ui.Row(c).Gap(8).Wrap().Children(func() {
		routeBtn(c, k, "Cancel", false, p.busy, func() { p.startOperation("", "") })
		routeBtn(c, k, label, true, !ready || p.busy, func() {
			var arg any = p.proof
			switch p.operation {
			case "delete":
				arg = map[string]string{"confirm": p.confirm, "password": p.proof}
			case "revoke":
				arg = map[string]string{"deviceId": p.target, "password": p.proof}
			case "browserLink", "oauthUnlink":
				arg = map[string]string{"provider": p.target, "current": p.proof}
			}
			s.accountAction(p.operation, status.Passwordless || p.operation == "browserLink", arg)
		})
	})
}

func (s *Store) accountDevicesView(c *ui.Context, k Ink, w float32) {
	p := s.account.sheet
	seen := make(map[string]bool, len(p.profile.Devices))
	for _, device := range p.profile.Devices {
		seen[device.ID] = true
		label := device.Name + " · " + device.Kind
		if device.Current {
			label += " · This device"
		}
		accountText(c, k, label, w)
		if !device.Current {
			routeBtn(c, k, "Revoke "+device.Name, false, p.busy, func() { p.startOperation("revoke", device.ID) })
		}
	}
	for _, device := range p.admitted {
		if seen[device.DeviceID] {
			continue
		}
		name := device.Name
		if name == "" {
			name = "Phone"
		}
		accountText(c, k, name+" · Paired with this desktop", w)
		routeBtn(c, k, "Forget "+name, false, p.busy, func() { p.startOperation("forgetAdmitted", device.DeviceID) })
	}
	if len(p.profile.Devices)+len(p.admitted) == 0 {
		accountText(c, k, "No devices listed.", w)
	}
	ui.Box(c).FillWidth().Height(1).Background(k.Hair2)
	ui.Row(c).Gap(8).Wrap().Children(func() {
		routeBtn(c, k, "Pair a phone", false, p.busy, s.openPairing)
		routeBtn(c, k, "Add a device by code", false, p.busy, func() { p.startOperation("joinCode", "") })
	})
	if p.operation == "forgetAdmitted" {
		accountText(c, k, "This phone will need to pair with this desktop again.", w)
		ui.Row(c).Gap(8).Children(func() {
			routeBtn(c, k, "Cancel", false, p.busy, func() { p.startOperation("", "") })
			routeBtn(c, k, "Forget phone", true, p.busy, func() { s.accountAction(p.operation, false, p.target) })
		})
		return
	}
	s.accountProof(c, k, w)
}

func (s *Store) chooseAccountAvatar() {
	p := s.account.sheet
	path, err := s.PickAccountAvatar()
	if err != nil {
		p.problem = "Could not open the file picker."
		return
	}
	if path == "" {
		return
	}
	data, err := readAccountAvatar(path)
	if err != nil {
		p.problem = err.Error()
		return
	}
	s.accountAction("setProfile", false, map[string]string{"avatar": data})
}

func readAccountAvatar(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", fmt.Errorf("Could not open the avatar file.")
	}
	defer file.Close()
	const maxBytes = 16 * 1024 * 1024
	data, err := io.ReadAll(io.LimitReader(file, maxBytes+1))
	if err != nil || len(data) > maxBytes {
		return "", fmt.Errorf("Choose an image smaller than 16 MB.")
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || int64(cfg.Width)*int64(cfg.Height) > 25_000_000 {
		return "", fmt.Errorf("Choose a PNG, JPEG, or GIF up to 25 megapixels.")
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return "", fmt.Errorf("Could not decode the avatar image.")
	}
	bounds := img.Bounds()
	crop := min(bounds.Dx(), bounds.Dy())
	from := bounds.Min.Add(image.Pt((bounds.Dx()-crop)/2, (bounds.Dy()-crop)/2))
	dest := image.NewRGBA(image.Rect(0, 0, 128, 128))
	draw.ApproxBiLinear.Scale(dest, dest.Bounds(), img, image.Rectangle{Min: from, Max: from.Add(image.Pt(crop, crop))}, draw.Src, nil)
	var out bytes.Buffer
	if err := jpeg.Encode(&out, dest, &jpeg.Options{Quality: 86}); err != nil {
		return "", fmt.Errorf("Could not encode the avatar image.")
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(out.Bytes()), nil
}
