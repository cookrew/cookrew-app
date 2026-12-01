package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

const (
	accountProfile  = "Profile"
	accountDevices  = "Devices"
	accountSeats    = "Seats & Teams"
	accountRequests = "Requests"
)

type accountModel struct {
	status              source.AccountStatus
	avatar, sheetAvatar accountAvatar
	read                bool
	problem             string
	revision            uint64
	sheet               *accountSheet
	face                source.AccountFace
	toasts              []accountToast
}

type accountToast struct {
	Sentence string
	expires  time.Time
}

func (s *Store) addAccountToast(payload json.RawMessage) {
	var toast accountToast
	if json.Unmarshal(payload, &toast) != nil || toast.Sentence == "" {
		return
	}
	toast.expires = time.Now().Add(6 * time.Second)
	a := &s.account
	a.toasts = append([]accountToast{toast}, a.toasts...)
	a.toasts = a.toasts[:min(3, len(a.toasts))]
}

type accountSheet struct {
	tab, mode, problem, notice              string
	busy, loaded, browser                   bool
	loadRev                                 uint64
	profile                                 accountProfileData
	providers                               []accountProvider
	providerNaming                          bool
	admitted                                []accountAdmitted
	joinCode                                accountJoinCode
	seats                                   accountSeatData
	requests                                accountQueue
	username, password, code, displayName   string
	proof, confirm, operation, target, slug string
	grantNames                              map[string]*string
	matches                                 map[string]*string
}

type accountProfileData struct {
	source.AccountFace
	Email *struct{ Address string }
	Links []struct {
		Provider, Login string
		Paused          bool
	}
	Devices []struct {
		ID, Name, Kind string
		Current        bool
	}
}

type accountAdmitted struct{ DeviceID, Name string }
type accountJoinCode struct {
	Code, URL string
	ExpiresAt int64
}
type accountProvider struct{ ID, Label string }
type accountSeatData struct {
	Serving []struct {
		Slug, Title, Team, Access, PriceUSD, Error string
		Seats                                      []accountSeat
	}
	Held []struct{ Seat accountSeat }
}
type accountSeat struct {
	ID, Team, Account, Source string
	ExpiresAt                 int64
}
type accountQueue struct {
	Pending []struct {
		ID, Device, Address, State string
		ExpiresAt                  int64
	}
	Answered []struct{ ID, Subject, Outcome string }
}

type accountReply struct {
	OK              *bool
	Value           json.RawMessage
	Reason, Message string
	Suggest         string
	TriesLeft       *int
}

func (r accountReply) err() error {
	if r.OK == nil {
		return errors.New("The desktop returned an invalid account response.")
	}
	if *r.OK {
		return nil
	}
	if r.TriesLeft != nil {
		return fmt.Errorf("The numbers did not match. Attempts left: %d", *r.TriesLeft)
	}
	if r.Message != "" {
		return errors.New(r.Message)
	}
	switch r.Reason {
	case "second_factor":
		return errors.New("This sign-in needs another verification step. Continue in your browser.")
	case "unsupported":
		return errors.New("The registry does not support this action.")
	case "bad_credentials":
		return errors.New("Check your username and password and try again.")
	case "session-expired":
		return errors.New("Your session expired. Sign in again to continue.")
	case "locked":
		return errors.New("Unlock this desktop first.")
	}
	if r.Reason == "" {
		return errors.New("The account action failed.")
	}
	return fmt.Errorf("The account action failed (%s).", strings.ReplaceAll(r.Reason, "_", " "))
}

func accountRead[T any](ctx context.Context, owner source.AccountOwner, channel string, wrapped bool) (T, error) {
	var result T
	data, err := owner.AccountCall(ctx, channel)
	if err != nil {
		return result, err
	}
	if wrapped {
		var reply accountReply
		if err := json.Unmarshal(data, &reply); err != nil {
			return result, err
		}
		if err := reply.err(); err != nil {
			return result, err
		}
		data = reply.Value
	}
	return result, json.Unmarshal(data, &result)
}

func (s *Store) refreshAccount() {
	reader, ok := s.src.(source.AccountReader)
	if !ok {
		return
	}
	a := &s.account
	a.revision++
	rev := a.revision
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 12*time.Second)
		defer cancel()
		status, err := reader.AccountStatus(ctx)
		s.update(func() {
			if rev != a.revision || s.ctx.Err() != nil {
				return
			}
			if err != nil {
				a.problem = "Could not read the account from this desktop."
				return
			}
			if a.status.Username != status.Username {
				a.face = source.AccountFace{}
			}
			if !a.read || a.status.Username != status.Username || a.status.Locked != status.Locked || a.status.SessionExpired != status.SessionExpired || string(a.status.RegistryMismatch) != string(status.RegistryMismatch) {
				if p := a.sheet; p != nil {
					a.sheet = newAccountSheet()
					if !a.read || (a.status.Username != "" && a.status.Username == status.Username) {
						a.sheet.tab = p.tab
					}
					if status.Legacy != nil && status.Username == "" {
						a.sheet.mode = "Set a password"
					}
				}
			}
			a.status, a.read, a.problem = status, true, ""
			s.loadAccountTab()
		})
	}()
}

func newAccountSheet() *accountSheet {
	return &accountSheet{tab: accountProfile, mode: "Sign in", grantNames: map[string]*string{}, matches: map[string]*string{}}
}

func (s *Store) openAccount() { s.openAccountTab(accountProfile) }

func (s *Store) openAccountTab(tab string) {
	s.moreOpen = false
	s.account.sheet = newAccountSheet()
	s.account.sheet.tab = tab
	if s.account.status.Legacy != nil && s.account.status.Username == "" {
		s.account.sheet.mode = "Set a password"
	}
	s.refreshAccount()
}

func (s *Store) loadAccountTab() {
	owner, ok := s.src.(source.AccountOwner)
	a := &s.account
	p := a.sheet
	if !ok || p == nil || p.busy || !a.read || a.status.Locked || a.status.SessionExpired || accountRegistryMismatch(a.status) {
		return
	}
	tab := p.tab
	if a.status.Username == "" {
		tab = "Sign in"
	}
	p.loadRev++
	rev := p.loadRev
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		var apply func()
		var err error
		switch tab {
		case "Sign in":
			var offers []accountProvider
			offers, err = accountRead[[]accountProvider](ctx, owner, "oauthProviders", false)
			apply = func() { p.providers = offers }
		case accountProfile, accountDevices:
			var profile accountProfileData
			profile, err = accountRead[accountProfileData](ctx, owner, "profile", true)
			var offers []accountProvider
			var admitted []accountAdmitted
			if err == nil && tab == accountDevices {
				admitted, _ = accountRead[[]accountAdmitted](ctx, owner, "admittedDevices", false)
			}
			if err == nil && tab == accountProfile {
				offers, _ = accountRead[[]accountProvider](ctx, owner, "oauthProviders", false)
			}
			apply = func() {
				if p.displayName == p.profile.DisplayName {
					p.displayName = profile.DisplayName
				}
				p.profile, p.providers, p.admitted = profile, offers, admitted
				if profile.Username == a.status.Username {
					a.face = profile.AccountFace
				}
			}
		case "Workspaces":
			apply = func() {}
		case accountSeats:
			var seats accountSeatData
			seats, err = accountRead[accountSeatData](ctx, owner, "seats", true)
			apply = func() { p.seats = seats }
		case accountRequests:
			var requests accountQueue
			requests, err = accountRead[accountQueue](ctx, owner, "requests", false)
			apply = func() { p.requests = requests }
		}
		s.update(func() {
			if a.sheet != p || p.loadRev != rev || s.ctx.Err() != nil {
				return
			}
			if err != nil {
				if tab != "Sign in" {
					p.problem = err.Error()
				}
				return
			}
			apply()
			p.loaded = true
		})
	}()
}

func accountRegistryMismatch(status source.AccountStatus) bool {
	return len(status.RegistryMismatch) > 0 && string(status.RegistryMismatch) != "null"
}

func (s *Store) accountAction(channel string, browser bool, args ...any) {
	owner, ok := s.src.(source.AccountOwner)
	p := s.account.sheet
	if !ok || p == nil || p.busy {
		return
	}
	p.busy, p.browser, p.problem, p.notice = true, browser, "", ""
	p.loadRev++
	p.password, p.proof = "", ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 8*time.Minute)
		defer cancel()
		var reply accountReply
		data, err := owner.AccountCall(ctx, channel, args...)
		if err == nil {
			switch channel {
			case "workspacesReachable":
				var status source.AccountStatus
				err = json.Unmarshal(data, &status)
			case "forgetAdmitted":
				var forgotten bool
				err = json.Unmarshal(data, &forgotten)
				if err == nil && !forgotten {
					err = errors.New("This phone is already disconnected.")
				}
			default:
				err = json.Unmarshal(data, &reply)
				if err == nil && channel == "browserSignIn" && reply.Reason == "unsupported" {
					if provider, _ := args[0].(string); provider == "github" || provider == "google" {
						data, err = owner.AccountCall(ctx, "oauthStart", provider)
						if err == nil {
							reply = accountReply{}
							err = json.Unmarshal(data, &reply)
						}
					}
				}
				if err == nil {
					err = reply.err()
				}
			}
		}
		s.update(func() {
			if s.account.sheet != p || s.ctx.Err() != nil {
				return
			}
			p.busy, p.browser = false, false
			if reply.Reason == "new_identity" {
				p.providerNaming, p.username = true, reply.Suggest
				return
			}
			if err != nil {
				if reply.Reason != "cancelled" {
					p.problem = err.Error()
				}
				return
			}
			if channel == "joinCode" {
				if err := json.Unmarshal(reply.Value, &p.joinCode); err != nil {
					p.problem = "Could not read the sign-in code."
				}
				return
			}
			p.operation, p.target, p.confirm, p.code = "", "", "", ""
			switch channel {
			case "grantSeat":
				delete(p.grantNames, args[0].(map[string]string)["slug"])
				p.loaded = false
			case "decideRequest", "endSeat", "revoke", "forgetAdmitted":
				if channel == "decideRequest" {
					delete(p.matches, args[0].(map[string]string)["id"])
				}
				p.loaded = false
			case "delete", "signOut", "browserResume", "browserSignIn", "join", "signIn", "claim", "migrate", "oauthClaim":
				s.account.read = false
			}
			p.notice = "Saved."
			if channel == "setProfile" {
				var profile accountProfileData
				if json.Unmarshal(reply.Value, &profile) == nil {
					p.profile, p.displayName = profile, profile.DisplayName
					s.account.face = profile.AccountFace
				}
			}
			s.refreshAccount()
		})
	}()
}

func (s *Store) cancelAccountBrowser() {
	owner, ok := s.src.(source.AccountOwner)
	if !ok {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 5*time.Second)
		defer cancel()
		_, _ = owner.AccountCall(ctx, "oauthCancel")
	}()
}
