package app

import (
	"context"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"image"
	"image/jpeg"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// THE SITE'S FILM (scripts/site-film): the app's own view, on the demo cast, driven through the
// keys and presses a person makes and drawn frame by frame on one clock. Nothing here is a mock
// of the interface: the frames are ui.Tester's pictures of Store.View.
//
//	FILM_SHOOT=<dir> go test ./app -run TestFilmShoot -count=1          every frame (30 a second)
//	FILM_SHOOT=<dir> FILM_STILLS=12,17.8,24 go test ./app -run …        only these moments, as PNG-sized stills
//
// The clock is the film's: a take's script names the second each thing happens at, so a cut made
// on the music's beat needs no retiming afterwards.

const filmFPS = 30

type filmSource struct {
	*looseSource
	quiet atomic.Bool
}

// filmTurn is an agent's turn as its full view reads it.
type filmTurn struct {
	prompt, reply string
	tools         [][2]string
}

// The film's own transcripts: what each agent was asked in the film, not the fixture's.
var filmTranscripts = map[string]filmTurn{
	"rr-planner": {
		prompt: "Ship v1.4 on Friday\nTell customers in plain words\nplan the release",
		reply:  "The plan is in release-plan.md and the v1.4 notes are drafted in plain words. One step is yours: publishing them to the site.",
		tools:  [][2]string{{"Read", "CHANGELOG.md"}, {"Bash", "git log v1.3..HEAD --oneline"}, {"Write", "release-plan.md"}},
	},
	"rr-reviewer": {
		prompt: "review the API diff",
		reply:  "Two routes changed shape: /v1/runs and /v1/runs/:id. Clients on v1.3 break unless the old paths stay as aliases.",
		tools:  [][2]string{{"Bash", "git diff v1.3 -- src/api"}, {"Read", "src/api/routes.ts"}},
	},
}

func filmBlock(id string) (map[string]any, bool) {
	turn, ok := filmTranscripts[id]
	if !ok {
		return nil, false
	}
	var activity []any
	for _, tool := range turn.tools {
		activity = append(activity, map[string]any{"tool": tool[0], "args": tool[1], "result": "", "at": 0})
	}
	at := time.Now().UnixMilli()
	return map[string]any{"id": "film-1", "index": 0, "ordinal": 0, "prompt": turn.prompt, "reply": turn.reply, "activity": activity,
		"startedAt": at - 60_000, "endedAt": 0, "compacted": false, "file": "film.jsonl", "sessionId": "film"}, true
}

func (f *filmSource) StreamOpen(ctx context.Context, id string) (json.RawMessage, error) {
	if b, ok := filmBlock(id); ok {
		return json.Marshal(map[string]any{"index": []any{}, "tail": map[string]any{"block": b, "final": false}})
	}
	return f.accountSource.StreamOpen(ctx, id)
}

func (f *filmSource) StreamBlocks(ctx context.Context, id string, c source.Cursor) (json.RawMessage, error) {
	if b, ok := filmBlock(id); ok {
		return json.Marshal(map[string]any{"blocks": []any{b}})
	}
	return f.accountSource.StreamBlocks(ctx, id, c)
}

// The demo crew holds no subagents and no monitors: the fixture's two are the full view's tests'
// (the store's start waits for them, so they go quiet once it is up).
func (f *filmSource) Subagents(ctx context.Context) (json.RawMessage, error) {
	if f.quiet.Load() {
		return json.RawMessage(`{}`), nil
	}
	return f.looseSource.Subagents(ctx)
}
func (f *filmSource) Monitors(ctx context.Context) (json.RawMessage, error) {
	if f.quiet.Load() {
		return json.RawMessage(`{}`), nil
	}
	return f.looseSource.Monitors(ctx)
}

type filmPoint struct {
	T     float64 `json:"t"`
	X     float64 `json:"x"`
	Y     float64 `json:"y"`
	Click bool    `json:"click,omitempty"`
}

type filmTake struct {
	Name    string                `json:"name"`
	From    float64               `json:"from"`
	W       int                   `json:"w"`
	H       int                   `json:"h"`
	Scale   float64               `json:"scale"`
	Frames  []int                 `json:"frames"` // frame n of the take → file index
	Files   int                   `json:"files"`
	Pointer []filmPoint           `json:"pointer"`
	Marks   map[string]float64    `json:"marks"`
	Rects   map[string][4]float64 `json:"rects"`
}

type filmDirector struct {
	t       *testing.T
	s       *Store
	src     *filmSource
	tt      *ui.Tester
	pump    func(string, func() bool)
	updates chan func()
	dir     string
	take    filmTake
	now     float64 // the film's second
	base    time.Time
	last    uint64
	stills  map[int]bool
	on      bool // frames are kept (false while a take is being set up)
}

// drain runs what the store's goroutines have handed back: twice, a few milliseconds apart, so a
// call answered by the fixture between two frames lands before the next one.
func (d *filmDirector) drain() {
	for pass := 0; pass < 2; pass++ {
		for more := true; more; {
			select {
			case fn := <-d.updates:
				fn()
			default:
				more = false
			}
		}
		if pass == 0 {
			time.Sleep(3 * time.Millisecond)
		}
	}
}

func (d *filmDirector) keep() {
	if !d.on {
		return
	}
	n := len(d.take.Frames)
	if d.stills != nil {
		if d.stills[n] {
			d.write(fmt.Sprintf("%s-still-%07.3f.jpg", d.take.Name, d.now), d.tt.Image())
		}
		d.take.Frames = append(d.take.Frames, 0)
		return
	}
	img := d.tt.Image()
	h := fnv.New64a()
	h.Write(img.Pix)
	if sum := h.Sum64(); sum != d.last || d.take.Files == 0 {
		d.last = sum
		d.write(fmt.Sprintf("%s-%05d.jpg", d.take.Name, d.take.Files), img)
		d.take.Files++
	}
	d.take.Frames = append(d.take.Frames, d.take.Files-1)
}

func (d *filmDirector) write(name string, img *image.RGBA) {
	f, err := os.Create(filepath.Join(d.dir, name))
	if err != nil {
		d.t.Fatal(err)
	}
	defer f.Close()
	if err := jpeg.Encode(f, img, &jpeg.Options{Quality: 92}); err != nil {
		d.t.Fatal(err)
	}
}

// step draws the next thirtieth of a second.
func (d *filmDirector) step() {
	d.now += 1.0 / filmFPS
	d.drain()
	d.tt.Advance(time.Second / filmFPS)
	d.tt.Frame()
	d.tt.Frame()
	d.keep()
}

// until runs the clock to the film's second sec.
func (d *filmDirector) until(sec float64) {
	for d.now+0.5/filmFPS < sec {
		d.step()
	}
}

// foot keeps the feed at its newest message, as it follows for a reader who is at the foot.
func (d *filmDirector) foot() { d.s.chatJumpFoot() }

func (d *filmDirector) mark(name string) { d.take.Marks[name] = d.now }

// rect keeps where a labelled part stands now, for the film's camera.
func (d *filmDirector) rect(name, label string) {
	if r, ok := d.tt.Find(label); ok {
		d.take.Rects[name] = [4]float64{float64(r.X), float64(r.Y), float64(r.W), float64(r.H)}
	} else {
		d.t.Logf("film: no %q on screen at %.2f: %q", label, d.now, d.tt.Texts())
	}
}

// typeBy types words so that the last letter lands at the film's second end.
func (d *filmDirector) typeBy(words string, end float64) {
	rs := []rune(words)
	start := d.now
	for i, r := range rs {
		d.tt.Type(string(r))
		d.until(start + (end-start)*float64(i+1)/float64(len(rs)))
	}
}

func (d *filmDirector) key(k ui.Key) {
	d.tt.Key(0, k)
	d.drain()
}

func (d *filmDirector) center(label string) (float32, float32) {
	r, ok := d.tt.Find(label)
	if !ok {
		d.t.Fatalf("film: no %q on screen at %.2f: %q", label, d.now, d.tt.Texts())
	}
	return r.X + r.W/2, r.Y + r.H/2
}

// point moves the pointer onto a labelled part (the film draws the pointer's travel to it).
func (d *filmDirector) point(label string) {
	x, y := d.center(label)
	d.pointAt(x, y)
}

func (d *filmDirector) pointAt(x, y float32) {
	d.tt.Move(x, y)
	d.take.Pointer = append(d.take.Pointer, filmPoint{T: d.now, X: float64(x), Y: float64(y)})
}

// press presses a labelled part, as a person's click.
func (d *filmDirector) press(label string) {
	x, y := d.center(label)
	d.tt.Move(x, y)
	d.take.Pointer = append(d.take.Pointer, filmPoint{T: d.now, X: float64(x), Y: float64(y), Click: true})
	if err := d.tt.Click(label); err != nil {
		d.t.Fatalf("film: press %q at %.2f: %v", label, d.now, err)
	}
	d.drain()
}

// pressLike presses the first part whose name starts with prefix (a count in a label moves).
func (d *filmDirector) pressLike(prefix string) {
	for _, n := range d.tt.AccessAll() {
		if strings.HasPrefix(n.Name, prefix) && n.Bounds.W > 0 {
			x, y := n.Bounds.X+n.Bounds.W/2, n.Bounds.Y+n.Bounds.H/2
			d.tt.Move(x, y)
			d.take.Pointer = append(d.take.Pointer, filmPoint{T: d.now, X: float64(x), Y: float64(y), Click: true})
			d.tt.ClickAt(x, y)
			d.drain()
			return
		}
	}
	d.t.Fatalf("film: nothing named %q… at %.2f: %q", prefix, d.now, d.tt.Texts())
}

func (d *filmDirector) cast(id string, fn func(a *FleetAgent, act *Activity)) {
	ws := d.s.openWorkspace()
	for i := range ws.Agents {
		if ws.Agents[i].ID == id {
			act := d.s.Activity[id]
			act.TerminalID, act.Agent = id, true
			fn(&ws.Agents[i], &act)
			d.s.Activity[id] = act
			d.s.slipHeardActivity(act) // as the store hears a terminal's report
			return
		}
	}
	d.t.Fatalf("film: no agent %q", id)
}

// ms is the film's second as the machine's clock reads it.
func (d *filmDirector) ms() float64 {
	return float64(d.base.Add(time.Duration(d.now * float64(time.Second))).UnixMilli())
}

// turn moves an agent to a phase at the film's second, within one report.
func (d *filmDirector) turn(id, phase string, fn func(a *FleetAgent, act *Activity, at float64)) {
	d.cast(id, func(a *FleetAgent, act *Activity) {
		at := d.ms()
		a.Phase, act.Phase = phase, phase
		a.PhaseSince = &at
		act.UpdatedAt = at
		if phase != "waiting" {
			act.WaitChoice = nil
		}
		if fn != nil {
			fn(a, act, at)
		}
	})
}

func (d *filmDirector) working(id, prompt, status string, tools ...string) {
	d.turn(id, "thinking", func(a *FleetAgent, act *Activity, at float64) {
		if prompt != "" {
			a.Task, act.Prompt = &prompt, &prompt
			act.TurnStartedAt = &at
			act.TurnCount++
		}
		a.Reply, act.Reply = nil, nil
		a.Status = &status
		act.Glance = &Glance{Status: &status, Tools: tools}
	})
}

func (d *filmDirector) status(id, status string, tools ...string) {
	d.cast(id, func(a *FleetAgent, act *Activity) {
		a.Status = &status
		act.Glance = &Glance{Status: &status, Tools: tools}
	})
}

func (d *filmDirector) replied(id, reply string) {
	d.turn(id, "replied", func(a *FleetAgent, act *Activity, _ float64) {
		a.Reply, act.Reply = &reply, &reply
		a.Status, act.Glance = nil, nil
	})
}

func (d *filmDirector) asks(id, menu string) {
	d.turn(id, "waiting", func(a *FleetAgent, act *Activity, _ float64) {
		a.Status, act.Glance = nil, nil
		act.WaitChoice = json.RawMessage(menu)
		act.Rest = map[string]json.RawMessage{"waitSeq": json.RawMessage("1")}
	})
}

func (d *filmDirector) rests(id string, ago float64) {
	d.cast(id, func(a *FleetAgent, act *Activity) {
		at := d.ms() - ago*1000
		a.Phase, act.Phase = "idle", "idle"
		a.PhaseSince = &at
		a.Status, act.Glance, act.WaitChoice = nil, nil, nil
	})
}

func (d *filmDirector) finish() {
	if d.stills != nil {
		return
	}
	b, _ := json.MarshalIndent(d.take, "", " ")
	if err := os.WriteFile(filepath.Join(d.dir, d.take.Name+".json"), b, 0o644); err != nil {
		d.t.Fatal(err)
	}
}

// filmOpen is a take's room: the demo crew on the film's clock, in the shipped look.
func filmOpen(t *testing.T, name string, w, h int, scale float32, from float64) *filmDirector {
	t.Helper()
	sorbetOn(t)
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	// deepStoreAs, without its 20 s: a take draws for minutes.
	src := &filmSource{looseSource: &looseSource{deepSource: &deepSource{accountSource: &accountSource{fx: loadFixture(t)}}}}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	t.Cleanup(cancel)
	updates := make(chan func(), 1024)
	s := &Store{stop: StopAgents, Skin: "ink"}
	s.Run(ctx, src, func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	})
	pump := func(what string, ready func() bool) {
		t.Helper()
		deadline := time.Now().Add(20 * time.Second)
		for !ready() {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(5 * time.Millisecond):
				if time.Now().After(deadline) {
					t.Fatalf("film: waiting for %s", what)
				}
			}
		}
	}
	pump("the crew", func() bool {
		return s.localMachine() != nil && s.localMachine().Snapshot != nil && s.Workspace != nil && len(s.deep.watch.subs) > 0
	})
	src.quiet.Store(true)
	s.deep.watch.subs, s.deep.watch.mons = nil, nil
	s.shell.chatTour = "done"
	s.pr.presets = []source.Preset{{Name: "Claude Code"}, {Name: "Codex"}, {Name: "OpenCode"}, {Name: "Pi"}}
	s.pr.presetsAsked = true
	tt := ui.NewTester(s.View, w, h)
	tt.SetScale(scale)
	tt.SetPreferences(ui.Preferences{ReduceMotion: false, TextScale: 1})
	pump("the activities", func() bool { return len(s.Activity) > 0 })
	d := &filmDirector{t: t, s: s, src: src, tt: tt, pump: pump, updates: updates, dir: os.Getenv("FILM_SHOOT"), now: from, base: time.Now().Add(-time.Duration(from * float64(time.Second))),
		take: filmTake{Name: name, From: from, W: w, H: h, Scale: float64(scale), Marks: map[string]float64{}, Rects: map[string][4]float64{}}}
	if list := os.Getenv("FILM_STILLS"); list != "" {
		d.stills = map[int]bool{}
		for _, part := range strings.Split(list, ",") {
			if sec, err := strconv.ParseFloat(strings.TrimSpace(part), 64); err == nil {
				d.stills[int((sec-from)*filmFPS+0.5)] = true
			}
		}
	}
	gulpNow = func() time.Time { return d.base.Add(time.Duration(d.now * float64(time.Second))) }
	t.Cleanup(func() { gulpNow = time.Now })
	return d
}

const filmPlannerMenu = `{"kind":"menu","question":"Publish the v1.4 notes to the site now?","sub":"Bash · npm run publish:notes","cursor":0,"escIndex":2,"options":[{"key":"1","label":"Yes, publish","detail":null},{"key":"2","label":"Yes, and don't ask again today","detail":null},{"key":"3","label":"No, hold it for review","detail":null}]}`

// filmDrop takes an agent out of the room: the film's crew starts one short, and makes that one.
func (d *filmDirector) drop(id string) {
	ws := d.s.openWorkspace()
	for i := range ws.Agents {
		if ws.Agents[i].ID == id {
			ws.Agents = append(ws.Agents[:i:i], ws.Agents[i+1:]...)
			break
		}
	}
	if w := d.s.Workspace; w != nil {
		for i := range w.Nodes {
			if w.Nodes[i].ID == id {
				w.Nodes = append(w.Nodes[:i:i], w.Nodes[i+1:]...)
				break
			}
		}
	}
	delete(d.s.Activity, id)
	delete(d.s.slips.heard, id)
}

func TestFilmShoot(t *testing.T) {
	if os.Getenv("FILM_SHOOT") == "" {
		t.Skip("set FILM_SHOOT=<dir> to shoot the site's film")
	}
	takes := os.Getenv("FILM_TAKES")
	if takes == "" || strings.Contains(takes, "desk") {
		t.Run("desk", filmDesk)
	}
	if takes == "" || strings.Contains(takes, "phone") {
		t.Run("phone", filmPhone)
	}
}

// The desk's take, 10 s → 41 s of the film: jot two ideas, @ an agent (the pill gulps them), make a
// new agent from the box, read a reply and its artifact, answer a question.
func filmDesk(t *testing.T) {
	d := filmOpen(t, "desk", 1200, 750, 2, 9.0)
	s, tt := d.s, d.tt
	reviewer := FleetAgent{}
	for _, a := range s.openWorkspace().Agents {
		if a.ID == "rr-reviewer" {
			reviewer = a
		}
	}
	var reviewerNode Card
	for _, n := range s.Workspace.Nodes {
		if n.ID == "rr-reviewer" {
			reviewerNode = n
		}
	}
	d.drop("rr-reviewer")
	d.rests("rr-planner", 1800)
	d.rests("rr-notes", 5400)
	d.working("rr-checker", "Open the notes page and check every link", "Checking links… (41s)", "Browser open notes.example/release-notes.html")
	// The round each agent stands in is the one set here, heard once.
	s.slips.heard = nil
	for _, a := range s.openWorkspace().Agents {
		act := s.Activity[a.ID]
		if a.Phase == "idle" {
			act.Prompt = nil // its last round was answered and read long ago
		}
		s.slipHeardActivity(act)
	}
	s.pr.focus = true
	atRest(t, s, tt)
	d.on = true
	d.until(10.0)
	d.rect("box", "Message the agents")
	d.rect("pill", "Agents and artifacts")

	// 01 · Jot it down: two ideas, no @. Each waits on the board as its own bubble.
	d.until(10.2)
	d.typeBy("Ship v1.4 on Friday", 11.1)
	d.until(11.5)
	d.key(ui.KeyEnter)
	d.mark("idea1")
	d.until(11.7)
	d.typeBy("Tell customers in plain words", 12.4)
	d.until(12.53)
	d.key(ui.KeyEnter)
	d.mark("idea2")
	d.until(14.2)

	// 02 · @ an agent: the picker, then the pill gulps the waiting ideas with the prompt.
	d.typeBy("@", 14.25)
	d.mark("at")
	d.until(14.9)
	d.typeBy("pl", 15.1)
	d.until(15.6)
	d.key(ui.KeyEnter)
	d.until(15.8)
	d.typeBy("plan the release", 16.6)
	d.until(17.2)
	d.key(ui.KeyEnter)
	d.mark("gulp")
	d.pump("the take", func() bool { return d.src.taken() == 1 })
	d.until(17.9)
	d.working("rr-planner", "Ship v1.4 on Friday\nTell customers in plain words\nplan the release", "Planning… (1s)", "Read CHANGELOG.md")
	d.step()
	d.foot()
	d.until(19.0)
	d.status("rr-planner", "Planning… (2s)", "Read CHANGELOG.md", "Bash git log v1.3..HEAD --oneline")
	d.until(20.2)

	// 03 · A crew: @ offers a new agent on any harness; the box makes it.
	d.typeBy("@", 20.25)
	d.until(20.5)
	d.point("Claude Code, new agent")
	d.until(21.0)
	d.point("Codex, new agent")
	d.until(21.5)
	d.point("OpenCode, new agent")
	d.until(22.0)
	d.point("Pi, new agent")
	d.until(22.45)
	d.point("Codex, new agent")
	d.until(22.75)
	d.press("Codex, new agent")
	d.mark("newpick")
	d.until(23.0)
	d.typeBy("review the API diff", 23.8)
	d.until(24.0)
	d.key(ui.KeyEnter)
	d.mark("made")
	d.until(24.3)
	// The machine answers with the new agent, named from its prompt.
	reviewer.Name = "Reviewer"
	ws := s.openWorkspace()
	ws.Agents = append(ws.Agents, reviewer)
	s.Workspace.Nodes = append(s.Workspace.Nodes, reviewerNode)
	d.working("rr-reviewer", "review the API diff", "Reviewing… (1s)", "Bash git diff v1.3 -- src/api")
	d.step()
	d.foot()
	d.until(25.0)

	// A reply lands with what it made; the artifact opens beside the chat.
	d.replied("rr-checker", "All 12 links on the release notes page resolve, and the page renders at 390 px without overflow. One image is missing its alt text; I listed it in release-checklist.")
	d.mark("reply")
	d.status("rr-planner", "Planning… (8s)", "Write release-plan.md")
	d.status("rr-reviewer", "Reviewing… (2s)", "Read src/api/routes.ts")
	d.step()
	d.foot()
	d.until(26.3)
	d.point("Open artifact: release-checklist")
	d.until(26.6)
	d.press("Open artifact: release-checklist")
	d.mark("artifact")
	d.until(28.6)
	d.press("Close release-checklist")
	d.until(28.9)
	d.point("Got it")
	d.until(29.3)
	d.press("Got it")
	d.mark("gotit")

	// 04 · It asks when it needs you: the capsule's list, the question, one press.
	d.until(30.5)
	d.asks("rr-planner", filmPlannerMenu)
	d.mark("asks")
	d.step()
	d.foot()
	d.until(32.0)
	d.pressLike("Agents, ")
	d.mark("list")
	d.until(33.5)
	d.press("Planner, needs you")
	d.mark("question")
	d.until(34.8)
	d.point("1: Yes, publish")
	d.until(36.0)
	d.press("1: Yes, publish")
	d.mark("answer")
	d.until(36.5)
	d.working("rr-planner", "", "Publishing… (1s)", "Bash npm run publish:notes")
	d.until(37.6)
	d.press("Close Planner")
	d.until(38.0)
	d.pointAt(640, 470) // off the Active card: its tip is not this beat's subject
	d.until(38.6)
	d.replied("rr-planner", "Published. The v1.4 notes are live on the site, and release-plan.md has Friday's steps.")
	d.step()
	d.foot()
	d.until(41.0)
	filmAway(d)
	d.until(55.0)
	d.finish()
}

const filmReviewerMenu = `{"kind":"menu","question":"Two routes changed shape. Keep the old paths as aliases?","sub":"src/api/routes.ts · /v1/runs · /v1/runs/:id","cursor":0,"escIndex":2,"options":[{"key":"1","label":"Yes, keep them for one release","detail":null},{"key":"2","label":"No, break them now","detail":null},{"key":"3","label":"Tell Reviewer what to do instead","detail":null}]}`

// filmAway is what the machine does from 41 s while its person is away: the desk only shows it,
// the phone answers it.
func filmAway(d *filmDirector) {
	d.until(42.0)
	d.asks("rr-reviewer", filmReviewerMenu)
	d.mark("asks2")
	d.step()
	d.foot()
	if d.take.Name == "phone" {
		d.until(49.0)
		d.pressLike("Agents, ")
		d.until(50.3)
		d.press("Reviewer, needs you")
		d.until(52.5)
		d.press("1: Yes, keep them for one release")
	}
	d.until(53.0)
	d.working("rr-reviewer", "", "Adding aliases… (1s)", "Edit src/api/routes.ts")
	d.mark("resumed")
	if d.take.Name == "phone" {
		d.until(53.6)
		d.press("Back to agents")
		d.step()
		d.foot()
	}
	d.until(54.0)
	d.status("rr-reviewer", "Adding aliases… (2s)", "Bash npm test -- api")
}

// The phone's take, 41 s → 55 s: the same room in the person's hand, the question answered there.
func filmPhone(t *testing.T) {
	d := filmOpen(t, "phone", 390, 844, 3, 40.0)
	s, tt := d.s, d.tt
	d.rests("rr-checker", 600)
	d.rests("rr-notes", 5400)
	s.slips.heard = nil
	for _, a := range s.openWorkspace().Agents {
		act := s.Activity[a.ID]
		act.Prompt = nil
		s.slipHeardActivity(act)
	}
	d.working("rr-planner", "Ship v1.4 on Friday\nTell customers in plain words\nplan the release", "Publishing… (1s)")
	d.replied("rr-planner", "Published. The v1.4 notes are live on the site, and release-plan.md has Friday's steps.")
	d.working("rr-reviewer", "review the API diff", "Reviewing… (9s)", "Read src/api/routes.ts")
	atRest(t, s, tt)
	d.foot()
	d.on = true
	d.until(41.0)
	filmAway(d)
	d.until(55.0)
	d.finish()
}
