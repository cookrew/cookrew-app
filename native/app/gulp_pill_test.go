package app

import (
	"strconv"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE PILL (owner 12-18): agents | artifacts as a capsule of their own at the box's left.
func TestGulpPillStandsLeftOfTheBox(t *testing.T) {
	s, _, tt, _, cancel := looseStore(t)
	defer cancel()
	d := s.dockPending()
	agentsLabel := dockCountLabel("Agents", len(d.faces), "want you")
	if d.waiting > 0 {
		agentsLabel += ", " + itoa(d.waiting) + " waiting"
	}
	agents, okA := tt.Find(agentsLabel)
	arts, okB := tt.Find(dockCountLabel("Artifacts", len(d.items)+len(d.ritems), "new"))
	box, okC := tt.Find("Message the agents")
	if !okA || !okB || !okC {
		t.Fatalf("missing: agents %v artifacts %v box %v · %q", okA, okB, okC, tt.Texts())
	}
	if agents.X >= arts.X {
		t.Fatalf("agents should stand left of artifacts: agents %+v artifacts %+v", agents, arts)
	}
	if arts.X+arts.W+pillGap > box.X {
		t.Fatalf("the pill should stand outside the box, at its left: artifacts %+v words %+v", arts, box)
	}
	if arts.Y+arts.H/2 < box.Y || arts.Y+arts.H/2 > box.Y+box.H {
		t.Fatalf("the pill is not on the box's row: artifacts %+v words %+v", arts, box)
	}
	shot(t, tt, "gulp-pill.png")
}

// THE GULP: an @ that takes waiting words starts the pill swallowing them, the box's own last;
// the pill squashes as they land and wears the agent's face meanwhile.
func TestGulpPillSwallowsForTheAt(t *testing.T) {
	s, src, tt, pump, cancel := looseStore(t)
	defer cancel()
	reviewer := chatAgentNamed(t, s, "Reviewer")
	for _, w := range []string{"登录先只做 Mac", "手机下周再说"} {
		*s.promptDraft("") = w
		s.promptSubmit("", s.promptRows())
	}
	pump("the two waiting", func() bool { return len(s.loose.words) == 2 })
	tt.Frame()
	tt.Frame()
	*s.promptDraft("") = "@Reviewer 看一下"
	tt.Frame()
	s.promptSubmit("", s.promptRows())
	pump("the take", func() bool { return src.taken() == 1 })
	if s.gulp.id != reviewer.ID || len(s.gulp.ghosts) != 3 || s.gulp.ghosts[2].text != "看一下" {
		t.Fatalf("gulp %q with %+v", s.gulp.id, s.gulp.ghosts)
	}
	if s.gulp.ghosts[1].delay != gulpEmerge+gulpStagger {
		t.Fatalf("the words should go one after another: %+v", s.gulp.ghosts)
	}
	first := s.gulp.ghosts[0].delay + gulpFly
	if sx, sy := s.gulpScale(first + 65*time.Millisecond); sx <= 1 || sy >= 1 {
		t.Fatalf("a landing should squash the pill: %v × %v", sx, sy)
	}
	if sx, sy := s.gulpScale(first - 20*time.Millisecond); sy <= 1 || sx >= 1 {
		t.Fatalf("the pill should open before the first landing: %v × %v", sx, sy)
	}
	if a := s.gulpAgent(); a == nil || a.ID != reviewer.ID {
		t.Fatal("the pill does not wear the agent it swallows for")
	}
	tt.SetPreferences(ui.Preferences{ReduceMotion: false, TextScale: 1})
	start := s.gulp.from
	defer func() { gulpNow = time.Now }()
	for _, ms := range []int{0, 100, 200, 330, 430, 560, 680, 780, 900, 1010, 1130, 1300} {
		at := start.Add(time.Duration(ms) * time.Millisecond)
		gulpNow = func() time.Time { return at }
		tt.Frame()
		tt.Frame() // the ghosts and the ring read the pill's place from the frame before
		shot(t, tt, "gulp-"+strconv.Itoa(ms)+".png")
	}
	if s.gulp.row.W == 0 || s.gulp.row.H == 0 {
		t.Fatalf("no latest-message row for the agent badge: %+v", s.gulp.row)
	}
	if gulpArrives() >= gulpSettle+gulpHold {
		t.Fatalf("the badge should land before the gulp ends: %v vs %v", gulpArrives(), gulpSettle+gulpHold)
	}
	end := start.Add(s.gulpLands() + gulpSettle + gulpHold)
	gulpNow = func() time.Time { return end }
	tt.Frame()
	if s.gulpAgent() != nil {
		t.Fatal("the gulp never ended")
	}
}

// A plain @ with nothing waiting still gulps the box's words.
func TestGulpPillPlainAt(t *testing.T) {
	s, _, tt, _, cancel := looseStore(t)
	defer cancel()
	reviewer := chatAgentNamed(t, s, "Reviewer")
	*s.promptDraft("") = "@Reviewer 再看一下"
	tt.Frame()
	tt.Frame()
	s.promptSubmit("", s.promptRows())
	if s.gulp.id != reviewer.ID || len(s.gulp.ghosts) != 1 || s.gulp.ghosts[0].text != "再看一下" {
		t.Fatalf("gulp %q with %+v", s.gulp.id, s.gulp.ghosts)
	}
}
