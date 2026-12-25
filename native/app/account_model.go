package app

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The account surface (account/AccountSurface.tsx): the avatar's status, the
// sheets it opens, and the toasts. The desktop reads and writes through the
// account:* channels (main/account-ipc.ts); the console only reads the
// public face at GET /api/account.

const (
	tabProfile    = "PROFILE"
	tabDevices    = "DEVICES"
	tabRequests   = "REQUESTS"
	tabWorkspaces = "WORKSPACES"
	tabSeats      = "SEATS & TEAMS"
	// The username check waits this long after the last key (AccountSheet.tsx, HandleCard.tsx).
	checkDebounce = 350 * time.Millisecond
)

// profileTabs is ProfileSheet.tsx · PROFILE_TABS.
var profileTabs = []string{tabProfile, tabDevices, tabRequests, tabSecurity, tabWorkspaces, tabSeats}

type accountModel struct {
	status              source.AccountStatus
	avatar, sheetAvatar accountAvatar
	read                bool
	problem             string
	revision            uint64
	sheet               *accountSheet
	face                source.AccountFace
	toasts              []accountToast
	// pageMissing is browser-auth-store.ts · missing: a registry said it has no page.
	pageMissing bool
	// asking is the first-run card's join half (FirstRunCard with accountAskView('join'));
	// joining is the code JoinCard spends.
	asking    bool
	joinTyped string
	join      *joinCard
	securityState
}

type joinCard struct {
	code, problem string
	busy          bool
}

type accountToast struct {
	Kind     string // revoked and not-me wear the rose edge (AccountToasts.tsx)
	Sentence string
	expires  time.Time
}

// accountSheet is AccountSheet.tsx (signed out) or ProfileSheet.tsx (signed in).
type accountSheet struct {
	tab, problem   string
	busy, loaded   bool
	loadRev        uint64
	profile        accountProfileData
	admitted       []accountAdmitted
	seats          accountSeatData
	requests       accountQueue
	editing        *string
	confirming     string // "self", a device id, or ""
	stepUp         string
	deleting       bool
	deleteTyped    string
	deletePassword string
	trip           bool // an act waits on a browser (a passwordless step-up)
	granting       string
	grantName      string
	matches        map[string]*string
	rowBusy        string
	rowNote        [2]string // id, sentence
	state          string    // signin, register, legacy
	username       string
	password       string
	confirm        string
	check          string
	checkRev       uint64
	crossed        [2]string // sentence, name
	tries          [2]any    // name, count
	page           bool
	onPage         string
	waiting        string // the provider a trip is out to
	providers      []accountProvider
	naming         *accountNaming
	ladder         string
	sheetSecurity
}

// accountNaming is HandleCard.tsx: a provider identity nobody has yet.
type accountNaming struct {
	Provider, Suggest string
	Email             *string
	Free              bool
	value, check      string
	checkRev          uint64
	busy              bool
	problem           string
}

type accountProfileData struct {
	source.AccountFace
	ClaimedAt int64
	Devices   []accountDevice
	// The sign-in links, and the email the account verified (LinkRows.tsx).
	Links []m17LinkedProvider `json:"links"`
	Email *m17VerifiedEmail   `json:"email"`
}

type accountDevice struct {
	ID, Kind, Name      string
	AddedAt, LastSeenAt int64
	Current             bool
}

type accountAdmitted struct {
	DeviceID, Name string
	LastSeenAt     int64
}

type accountProvider struct{ ID, Label string }

type accountSeatData struct {
	Serving []accountServing
	Held    []struct{ Seat accountSeat }
}

type accountServing struct {
	ServiceID, Slug, Title, Team, Access, PriceUSD, Error string
	Seats                                                 []accountSeat
}

type accountSeat struct {
	ID, Team, Account, Source, By string
	CreatedAt, ExpiresAt          int64
	EndedAt                       *int64
}

type accountQueue struct {
	Pending  []accountPending
	Answered []accountAnswered
}

type accountPending struct {
	ID, Device, Address, State string
	At, ExpiresAt              int64
}

type accountAnswered struct {
	ID, Subject, Outcome string
	At                   int64
}

// accountReply is an AccountResult (shared/account-v2.ts) with the extra
// fields its refusals carry.
type accountReply struct {
	OK              *bool
	Value           json.RawMessage
	Reason, Message string
	TriesLeft       *int
	// new_identity (ProviderSignInAnswer)
	Provider, Suggest string
	Free              bool
	Email             *string
	// second_factor (SignInAnswer)
	Step *secondFactorStep
}

func (r accountReply) ok() bool { return r.OK != nil && *r.OK }

var errNoAnswer = errors.New("the app got no reason back")

func readReply(data json.RawMessage, err error) (accountReply, error) {
	var r accountReply
	if err != nil {
		return r, err
	}
	if err := json.Unmarshal(data, &r); err != nil || r.OK == nil {
		return r, errNoAnswer
	}
	return r, nil
}

// accountCall runs one channel off the UI thread and hands its answer back on it.
func (s *Store) accountCall(channel string, args []any, then func([]byte, error)) {
	owner, ok := s.src.(source.AccountOwner)
	if !ok {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 8*time.Minute)
		defer cancel()
		data, err := owner.AccountCall(ctx, channel, args...)
		s.update(func() {
			if s.ctx.Err() == nil {
				then(data, err)
			}
		})
	}()
}

func accountRead[T any](ctx context.Context, owner source.AccountOwner, channel string, wrapped bool, args ...any) (T, error) {
	var result T
	data, err := owner.AccountCall(ctx, channel, args...)
	if err != nil {
		return result, err
	}
	if wrapped {
		r, err := readReply(data, nil)
		if err != nil {
			return result, err
		}
		if !r.ok() {
			return result, refusal{r.Reason, r.Message}
		}
		data = r.Value
	}
	return result, json.Unmarshal(data, &result)
}

// refusal is an AccountResult that said no, kept apart from a thrown error.
type refusal struct{ reason, message string }

func (r refusal) Error() string { return r.reason }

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
				a.problem = problemSentence("PROFILE", err)
				return
			}
			s.applyAccountStatus(status)
		})
	}()
}

// applyAccountStatus takes a status; who the sheet is about changing starts it again.
func (s *Store) applyAccountStatus(status source.AccountStatus) {
	a := &s.account
	if a.status.Username != status.Username {
		a.face = source.AccountFace{}
		// Signed out, or another account in: what this run held of the first one's
		// machines goes with it (session.go · forgetMachines), as on the console.
		if a.read && s.doorKind == DoorOwn {
			s.hostOf().forgetMachines()
		}
	}
	changed := !a.read || a.status.Username != status.Username || a.status.Locked != status.Locked || a.status.SessionExpired != status.SessionExpired
	a.status, a.read, a.problem = status, true, ""
	if status.Username != "" {
		a.asking, a.join = false, nil
	}
	if p := a.sheet; p != nil && changed {
		next := s.newAccountSheet(p.tab)
		if p.state == "register" && status.Username == "" {
			next.state = "register"
		}
		a.sheet = next
	}
	s.loadAccountTab()
}

func (s *Store) newAccountSheet(tab string) *accountSheet {
	p := &accountSheet{tab: tab, matches: map[string]*string{}, state: "signin", check: "invalid", page: !s.account.pageMissing}
	if s.account.status.Legacy != nil && s.account.status.Username == "" {
		p.state = "legacy"
	}
	return p
}

// openAccount is the avatar's door: the profile when signed in, the account sheet when not.
func (s *Store) openAccount() { s.openAccountTab(tabProfile) }

func (s *Store) openAccountTab(tab string) {
	s.moreOpen = false
	s.account.sheet = s.newAccountSheet(tab)
	s.refreshAccount()
}

func (s *Store) loadAccountTab() {
	owner, ok := s.src.(source.AccountOwner)
	a := &s.account
	p := a.sheet
	if !ok || p == nil || !a.read || a.status.Locked {
		return
	}
	signedOut := a.status.Username == ""
	if !signedOut && (a.status.SessionExpired || a.status.RegistryMismatch != nil) {
		return
	}
	tab := p.tab
	p.loadRev++
	rev := p.loadRev
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		var apply func()
		var err error
		doing := "PROFILE"
		switch {
		case signedOut:
			offers, _ := accountRead[[]accountProvider](ctx, owner, "oauthProviders", false)
			apply = func() { p.providers = offers }
		case tab == tabProfile || tab == tabDevices:
			var profile accountProfileData
			profile, err = accountRead[accountProfileData](ctx, owner, "profile", true)
			var admitted []accountAdmitted
			if err == nil && tab == tabDevices {
				doing = "DEVICES"
				admitted, _ = accountRead[[]accountAdmitted](ctx, owner, "admittedDevices", false)
			}
			apply = func() {
				p.profile, p.admitted = profile, admitted
				if profile.Username == a.status.Username {
					a.face = profile.AccountFace
				}
			}
		case tab == tabSeats:
			doing = "SEATS"
			var seats accountSeatData
			seats, err = accountRead[accountSeatData](ctx, owner, "seats", true)
			apply = func() { p.seats = seats }
		case tab == tabRequests:
			var requests accountQueue
			requests, err = accountRead[accountQueue](ctx, owner, "requests", false)
			apply = func() { p.requests = requests }
		default:
			apply = func() {}
		}
		s.update(func() {
			if a.sheet != p || p.loadRev != rev || s.ctx.Err() != nil {
				return
			}
			p.loaded = true
			if err != nil {
				p.problem = s.accountProblem(doing, err)
				return
			}
			apply()
		})
	}()
}

// accountProblem says an error: a refusal in the copy table's words, a throw with what was attempted.
func (s *Store) accountProblem(doing string, err error) string {
	var r refusal
	if errors.As(err, &r) {
		return refusalSentence(r.reason, r.message, s.account.status.Username)
	}
	return problemSentence(doing, err)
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
