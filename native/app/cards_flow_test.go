package app

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// cardsSource is the demo cast with an agent card's controls behind it: the
// dials, the route, renames, checkpoints, roles, workdirs and the secrets.
type cardsSource struct {
	*accountSource
	cmu      sync.Mutex
	calls    []string
	tuneRead int
	refuse   map[string]string // a rename's refusal, by name asked
	secrets  map[string]source.SecretListing
	note     string // the note's body, as node:update left it
}

func newCardsSource(t *testing.T) *cardsSource {
	fx := loadFixture(t)
	// The checklist note becomes a secret note: its words, then one slot.
	var canvas map[string]any
	json.Unmarshal(fx.Canvas, &canvas)
	for _, n := range canvas["nodes"].([]any) {
		if m := n.(map[string]any); m["id"] == "rr-note" {
			m["content"] = "# release-checklist\n\nKeys for the release.\n\n🔒 npm-token\n"
		}
	}
	fx.Canvas, _ = json.Marshal(canvas)
	return &cardsSource{accountSource: &accountSource{fx: fx}, refuse: map[string]string{}, secrets: map[string]source.SecretListing{}}
}

func (c *cardsSource) log(format string, args ...any) {
	c.cmu.Lock()
	defer c.cmu.Unlock()
	c.calls = append(c.calls, fmt.Sprintf(format, args...))
}

func (c *cardsSource) has(call string) bool {
	c.cmu.Lock()
	defer c.cmu.Unlock()
	for _, x := range c.calls {
		if x == call {
			return true
		}
	}
	return false
}

func (c *cardsSource) Workspaces(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"activeId":"demo-ws","workspaces":[{"id":"demo-ws","name":"Release Room","dir":"~/release-room","dirs":["~/release-room","~/release-room-docs"]}]}`), nil
}

func (c *cardsSource) ListTuning(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"rr-planner":{"model":"claude-opus-5-5","effort":"max","at":100}}`), nil
}

func (c *cardsSource) TerminalTuning(_ context.Context, id string) (json.RawMessage, error) {
	c.cmu.Lock()
	c.tuneRead++
	c.cmu.Unlock()
	if id != "rr-planner" {
		return json.RawMessage(`{"harness":"codex","knobs":[],"tuning":{"model":"gpt-6-astra","effort":"high","at":100},"asks":[],"caveat":null,"records":["model","effort"]}`), nil
	}
	return json.RawMessage(`{"harness":"claude","knobs":["model","effort"],"tuning":{"model":"claude-opus-5-5","effort":"max","at":100},"asks":[],
		"caveat":"a pick restarts the agent on the same session","records":["model","effort"],
		"choices":{"route":["direct","group/smart","claude/claude-opus-5-5","claude/claude-sonnet-5"]}}`), nil
}

func (c *cardsSource) TuneTerminal(_ context.Context, id, knob, value string) (source.TuneAnswer, error) {
	c.log("tune %s %s %s", id, knob, value)
	return source.TuneAnswer{OK: true}, nil
}

func (c *cardsSource) TerminalRoute(context.Context, string) (json.RawMessage, error) {
	return json.RawMessage(`{"route":"direct","effective":"direct","appliesOn":"now","live":null,"turn":null,"offline":false,"note":null,"gateway":"online","routable":true}`), nil
}

func (c *cardsSource) TerminalRouteSet(_ context.Context, id, route string) (json.RawMessage, error) {
	c.log("route %s %s", id, route)
	return json.RawMessage(`{"error":"not in the catalog"}`), nil
}

func (c *cardsSource) RenameNode(_ context.Context, id, name string) (source.RenameOutcome, error) {
	c.log("rename %s %s", id, name)
	if why, ok := c.refuse[name]; ok {
		return source.RenameOutcome{Error: why}, nil
	}
	return source.RenameOutcome{OK: true, Name: name, Changed: true}, nil
}

func (c *cardsSource) ListTurns(context.Context, string) ([]source.TurnRecord, error) {
	return []source.TurnRecord{
		{Index: 1, Prompt: "Draft the release plan", Reply: "Plan drafted.", UUID: "u1", StartedAt: 1000, EndedAt: 61000},
		{Index: 2, Prompt: "Split it into tickets", Reply: "Twelve tickets.", UUID: "u2", StartedAt: 70000, EndedAt: 75000},
	}, nil
}

func (c *cardsSource) ForkTerminal(_ context.Context, id string, index *int) error {
	at := "latest"
	if index != nil {
		at = fmt.Sprint(*index)
	}
	c.log("fork %s %s", id, at)
	return nil
}

// The saved roles v2 (source.RoleBook): one role on the shelf; a distill answers a draft whose prompt holds a flagged secret.
func (c *cardsSource) Roles(context.Context) ([]source.SavedRole, error) {
	return []source.SavedRole{{ID: "qa-lead", Name: "QA Lead", Summary: "Leads QA on every SHA",
		Prompt: "You lead QA.", Skills: []source.RoleSkill{{Name: "qa-pass", Description: "Use when a SHA arrives"}}}}, nil
}

func (c *cardsSource) RoleShow(_ context.Context, role string) (source.RoleDetail, error) {
	roles, _ := c.Roles(context.Background())
	return source.RoleDetail{Role: roles[0], Skills: []source.RoleSkill{{Name: "qa-pass", Description: "Use when a SHA arrives", Body: "1. run the suite"}}}, nil
}

func (c *cardsSource) RoleDistill(_ context.Context, id string) (source.RoleDistilled, error) {
	c.log("distill %s", id)
	return source.RoleDistilled{
		Draft: source.RoleDraft{Name: "Release planner", Summary: "Plans releases", Prompt: "You plan releases. token ghp_x",
			Skills: []source.RoleSkill{{Name: "split-tickets", Description: "Use when a plan is ready", Body: "1. split it"}}},
		Findings: []source.RoleFinding{{Where: "prompt", Kind: "github-token"}},
	}, nil
}

func (c *cardsSource) RoleSaveDraft(_ context.Context, d source.RoleDraft) (source.RoleSaved, error) {
	c.log("role-save %s %s %d", d.Name, d.Prompt, len(d.Skills))
	return source.RoleSaved{OK: true, Role: &source.SavedRole{ID: "release-planner", Name: d.Name}}, nil
}

func (c *cardsSource) RoleGive(_ context.Context, role, id string) (source.SessionRole, error) {
	c.log("give %s %s", role, id)
	return source.SessionRole{RoleID: role, Name: "QA Lead", Kind: "coordinator"}, nil
}

func (c *cardsSource) RoleTakeBack(_ context.Context, id string) error {
	c.log("take-back %s", id)
	return nil
}

func (c *cardsSource) RoleDelete(_ context.Context, role string) error {
	c.log("role-delete %s", role)
	return nil
}

func (c *cardsSource) SetTerminalCwd(_ context.Context, id, dir string) error {
	c.log("cwd %s %s", id, dir)
	return nil
}

func (c *cardsSource) SecretList(context.Context) ([]source.SecretListing, error) {
	c.cmu.Lock()
	defer c.cmu.Unlock()
	var out []source.SecretListing
	for _, s := range c.secrets {
		out = append(out, s)
	}
	return out, nil
}

func (c *cardsSource) SecretPut(_ context.Context, name, value string, served bool) (source.SecretListing, error) {
	c.log("seal %s %s %v", name, value, served)
	row := source.SecretListing{Name: name, Served: served, UpdatedAt: float64(time.Now().UnixMilli())}
	c.cmu.Lock()
	c.secrets[name] = row
	c.cmu.Unlock()
	return row, nil
}

func (c *cardsSource) UpdateNode(_ context.Context, id string, patch map[string]any) error {
	c.log("update %s", id)
	c.cmu.Lock()
	if s, ok := patch["content"].(string); ok {
		c.note = s
	}
	c.cmu.Unlock()
	return nil
}

type cardsRig struct {
	t   *testing.T
	s   *Store
	src *cardsSource
	tt  *ui.Tester
	ups chan func()
	ctx context.Context
}

func newCardsRig(t *testing.T) *cardsRig {
	src := newCardsSource(t)
	// A hang detector, not a budget: a 30-step flow under a loaded gate (load 60-170)
	// outran 10 s and failed while correct (12-05). go test -timeout still bounds a hang.
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second*testSlow)
	t.Cleanup(cancel)
	r := &cardsRig{t: t, s: &Store{stop: StopAgents}, src: src, ups: make(chan func(), 256), ctx: ctx}
	r.s.Run(ctx, src, func(fn func()) { r.ups <- fn })
	r.pump("the crew", func() bool {
		return r.s.localMachine() != nil && r.s.localMachine().Snapshot != nil && r.s.Workspace != nil && len(r.s.List.Workspaces) > 0
	})
	r.tt = ui.NewTester(r.s.View, 1180, 760)
	return r
}

// pump runs the store's updates until ready says so, drawing a frame between them.
func (r *cardsRig) pump(what string, ready func() bool) {
	r.t.Helper()
	for !ready() {
		select {
		case fn := <-r.ups:
			fn()
			if r.tt != nil {
				r.tt.Frame()
			}
		case <-time.After(20 * time.Millisecond):
			if r.tt != nil {
				r.tt.Frame()
			}
		case <-r.ctx.Done():
			texts := []string{}
			if r.tt != nil {
				texts = r.tt.Texts()
			}
			r.t.Fatalf("waiting for %s; calls %q; texts %q", what, r.src.calls, texts)
		}
	}
}

func (r *cardsRig) click(label string) {
	r.t.Helper()
	r.pump("“"+label+"”", func() bool { _, ok := r.tt.Find(label); return ok })
	if err := r.tt.Click(label); err != nil {
		r.t.Fatal(err)
	}
	r.tt.Frame()
}

func (r *cardsRig) see(want ...string) {
	r.t.Helper()
	for _, w := range want {
		r.pump("text “"+w+"”", func() bool { return r.tt.HasText(w) })
	}
}

// notCalled: no call starting with prefix was made.
func (r *cardsRig) notCalled(prefix string) {
	r.t.Helper()
	r.src.cmu.Lock()
	defer r.src.cmu.Unlock()
	for _, c := range r.src.calls {
		if strings.HasPrefix(c, prefix) {
			r.t.Fatalf("unexpected call %q", c)
		}
	}
}

func (r *cardsRig) called(call string) {
	r.t.Helper()
	r.pump("call “"+call+"”", func() bool { return r.src.has(call) })
}

// The tune button in the prompt: it reads `opus · max`, opens the rail, and
// each dial's pick goes to the card (terminal:tune), then re-reads.
func TestCardTuneFlow(t *testing.T) {
	r := newCardsRig(t)
	r.s.openFull("rr-planner")
	r.click("Model, effort and route: opus · max")
	r.see("MDL", "EFF", "direct · opus", "max")
	// THE ONE MODEL LIST: a claude card with routes has one MDL dial, sections and all.
	r.click("Model: direct · opus")
	r.see("CLAUDE", "GROUPS", "DIRECT", "claude/claude-sonnet-5", "group/smart", "direct · fable")
	r.click("claude/claude-sonnet-5")
	r.called("tune rr-planner model claude/claude-sonnet-5")
	r.click("Effort: max")
	r.see("low", "medium", "xhigh", "a pick restarts the agent on the same session")
	r.click("low")
	r.called("tune rr-planner effort low")
	// The chase: a few re-reads after a turn, then silence.
	r.pump("the chase", func() bool { r.src.cmu.Lock(); defer r.src.cmu.Unlock(); return r.src.tuneRead >= 4 })
	r.tt.Key(0, ui.KeyEscape)
	r.tt.Frame()
	if r.tt.HasText("EFF") {
		t.Fatalf("Escape left the panel open: %q", r.tt.Texts())
	}
	// A codex card's dials are read-only, and it lists no typed knob: the
	// button reads "—" (zoom-bar.ts · tuneSummary) and the rail says where they are set.
	r.s.openFull("rr-reviewer")
	r.click("Model, effort and route: —")
	r.see("codex changes this in its own picker — type /model in the pane")
}

// The card menu: right-click a face; FORK from a checkpoint, MAKE ROLE from
// its work (the review sheet: a flagged secret keeps SAVE off until its field
// changes), WORKDIR moves it, RENAME refuses in the main process's words.
func TestCardMenuFlow(t *testing.T) {
	r := newCardsRig(t)
	face := ""
	for _, a := range r.s.openWorkspace().Agents {
		if a.ID == "rr-planner" {
			face = a.Name + ", " + StatusWord(InkStatus(a.Phase))
		}
	}
	open := func() {
		r.pump("the face", func() bool { _, ok := r.tt.Find(face); return ok })
		if err := r.tt.RightClick(face); err != nil {
			t.Fatal(err)
		}
		r.tt.Frame()
		r.see("RENAME", "MAKE ROLE", "FORK", "WORKDIR", "LANE")
	}
	open()
	r.click("FORK from a checkpoint")
	r.see("FORK FROM CHECKPOINT", "T2", "Split it into tickets", "T1")
	r.click("T2 Split it into tickets")
	r.click("FORK")
	r.called("fork rr-planner 2")
	r.pump("the menu to close after FORK", func() bool { return r.s.cards.menu == nil })

	open()
	r.click("MAKE ROLE from its work")
	r.called("distill rr-planner")
	r.pump("the draft", func() bool { rv := r.s.roles.review; return rv != nil && rv.draft != nil })
	r.see("Make a role", "FROM PLANNER'S WORK", "PROMPT", "SKILLS (1)", "alert: secret in prompt")
	if r.s.roles.review.blocked() == nil {
		t.Fatal("a flagged prompt did not keep SAVE off")
	}
	r.click("SAVE")
	r.tt.Frame()
	r.notCalled("role-save")
	// Changing the flagged field lets SAVE try again; the daemon scans it again.
	r.s.roles.review.draft.Prompt = "You plan releases."
	r.tt.Frame()
	r.click("SAVE")
	r.called("role-save Release planner You plan releases. 1")
	r.pump("the review to close after SAVE", func() bool { return r.s.roles.review == nil })

	open()
	r.click("WORKDIR ~/release-room")
	r.see("Moving respawns the agent in the new directory, with its session and checkpoints intact.", "~/release-room-docs")
	r.click("~/release-room-docs")
	r.called("cwd rr-planner ~/release-room-docs")
	r.pump("the menu to close after the move", func() bool { return r.s.cards.menu == nil })

	open()
	r.src.refuse["Reviewer"] = `"Reviewer" is already a card in this workspace. Pick another name.`
	r.click("RENAME Planner")
	r.click("Card name")
	r.tt.Key(ui.Cmd, ui.KeyA)
	r.tt.Type("Reviewer")
	r.tt.Key(0, ui.KeyEnter)
	r.called("rename rr-planner Reviewer")
	r.see(`"Reviewer" is already a card in this workspace. Pick another name.`)
	r.tt.Key(0, ui.KeyEscape)
	r.tt.Frame()
	if r.s.cards.menu != nil {
		t.Fatal("Escape did not close the menu")
	}
}

// A name renames in place: a double-click opens the field with the name in
// it, Enter saves it through node:rename, an empty name is refused in words.
func TestNameEditInPlace(t *testing.T) {
	r := newCardsRig(t)
	r.pump("the name", func() bool { _, ok := r.tt.Find("Planner"); return ok })
	at, _ := r.tt.Find("Planner")
	r.tt.ClickAt(at.X+at.W/2, at.Y+at.H/2)
	r.tt.ClickAt(at.X+at.W/2, at.Y+at.H/2)
	r.tt.Frame()
	r.pump("the field", func() bool { _, ok := r.tt.Find("Rename Planner"); return ok })
	r.tt.Key(ui.Cmd, ui.KeyA)
	r.tt.Key(0, ui.KeyBackspace)
	r.tt.Type("   ")
	r.tt.Key(0, ui.KeyEnter)
	r.see(emptyNameError)
	r.tt.Key(ui.Cmd, ui.KeyA)
	r.tt.Type("Release Planner")
	r.tt.Key(0, ui.KeyEnter)
	r.called("rename rr-planner Release Planner")
	// The saved name shows until the card wears it.
	r.see("Release Planner")
	if r.s.nameEditOf("rr-planner", nameAtCrew).st.Editing {
		t.Fatal("the field stayed open after the save")
	}
}

// The vault in a secret note: the note's words, then a row per slot; a value
// pasted and sealed goes to the store, never back; a new row adds a slot line.
func TestSecretVaultFlow(t *testing.T) {
	r := newCardsRig(t)
	r.s.openItem("rr-note")
	r.see("Keys for the release.", "NAME", "VALUE", "STATE", "npm-token", "not set", "+ add secret")
	if r.tt.HasText("🔒 npm-token") {
		t.Fatal("the slot line was drawn as words")
	}
	r.click("SECRET npm-token")
	r.tt.Type("tok-123")
	r.see("served sessions may read", "SEAL")
	pressed := time.Now()
	r.tt.Key(0, ui.KeyEnter)
	r.called("seal npm-token tok-123 false")
	// The row wears the seal's minute (sealedWhen): any from the press to now, as a
	// minute may turn in between (it did under -race, and the wait ran to its deadline).
	r.pump("the sealed row", func() bool {
		for at := pressed.Truncate(time.Minute); !at.After(time.Now()); at = at.Add(time.Minute) {
			if r.tt.HasText("set ✓ · updated " + at.Format("15:04")) {
				return true
			}
		}
		return false
	})
	if v := r.s.cards.vault.rows["npm-token"].value; v != "" {
		t.Fatalf("the value stayed on the page: %q", v)
	}
	r.click("+ add secret")
	r.click("The secret's name")
	r.tt.Type("DeepSeek key")
	r.see("agents read it as deepseek-key · fill it in later")
	r.tt.Key(0, ui.KeyEnter)
	r.called("update rr-note")
	r.src.cmu.Lock()
	note := r.src.note
	r.src.cmu.Unlock()
	if !strings.HasSuffix(note, "🔒 npm-token\n🔒 deepseek-key\n") {
		t.Fatalf("note body %q", note)
	}
}

// The pager under a card: ◀ reads the checkpoints and lands on the latest,
// ▶ past the newest is live again, FORK forks from the one in view.
func TestTurnPager(t *testing.T) {
	r := newCardsRig(t)
	p := r.s.pagingOf("rr-planner", 2)
	view := func(c *ui.Context) {
		k := InkOf("ink", false)
		ui.Column(c).Fill().Background(k.Paper).Children(func() {
			r.s.turnPagerBar(c, k, "rr-planner", p, true)
			if v := p.viewing(); v != nil {
				pastTurnView(c, k, *v, 400)
			}
			turnBlock(c, k, TurnView{Ask: ptr("Ship it"), Tools: []string{"Read a.ts", "Bash ls"}, Latest: &Latest{Text: "Working…", Tone: "working"}}, 400)
		})
	}
	tt := ui.NewTester(view, 600, 300)
	r.tt = tt
	r.see("LIVE · 2 CHECKPOINTS", "You:", "Ship it", "Bash ls", "Working…")
	r.click("Previous checkpoint")
	r.see("CHECKPOINT 2", "Split it into tickets", "Twelve tickets.", "LIVE")
	r.click("Previous checkpoint")
	r.see("CHECKPOINT 1", "Draft the release plan", "1m00s")
	r.click("Fork a new agent from checkpoint 1")
	r.called("fork rr-planner 1")
	r.click("Next checkpoint")
	r.click("Next checkpoint")
	r.see("LIVE · 2 CHECKPOINTS")
	if p.records != nil {
		t.Fatal("live kept the history")
	}
}
