package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE ROLES RAIL (role_rail.go): a role shows its prompt AND its skills, and is
// given to a face by a drag or by GIVE TO…, after an undo window.

func shortUndo(t *testing.T) {
	was := roleUndoFor
	roleUndoFor = 60 * time.Millisecond
	t.Cleanup(func() { roleUndoFor = was })
}

func (r *cardsRig) faceRect(id string) ui.Rect {
	r.t.Helper()
	label := ""
	for _, a := range r.s.openWorkspace().Agents {
		if a.ID == id {
			label = a.Name + ", " + StatusWord(InkStatus(a.Phase))
		}
	}
	r.pump("the face", func() bool { _, ok := r.tt.Find(label); return ok })
	at, _ := r.tt.Find(label)
	return at
}

func TestRoleRailShowsPromptAndSkills(t *testing.T) {
	r := newCardsRig(t)
	r.see("ROLES", "QA Lead", "COORDINATOR · 1 SKILL", "Leads QA on every SHA")
	r.click("Role QA Lead, coordinator · 1 skill")
	r.see("◎ COORDINATOR · LANE TEST", "PROMPT", "You lead QA.", "SKILLS (1)", "qa-pass", "Use when a SHA arrives")
	if r.tt.HasText("1. run the suite") {
		t.Fatal("a skill's body showed before it was opened")
	}
	r.click("Skill qa-pass")
	r.see("1. run the suite")
	r.tt.Key(0, ui.KeyEscape)
	r.tt.Frame()
	if r.s.roles.detail != nil {
		t.Fatal("Escape did not close the detail")
	}
}

func TestRoleGiveToAFaceWaitsOutItsUndo(t *testing.T) {
	shortUndo(t)
	r := newCardsRig(t)
	r.click("Role QA Lead, coordinator · 1 skill")
	r.click("GIVE TO…")
	r.see("Tap an agent to give it “QA Lead” for this session.")
	at := r.faceRect("rr-planner")
	r.tt.ClickAt(at.X+at.W/2, at.Y+at.H/2)
	r.tt.Frame()
	r.see("Giving “QA Lead” to Planner for this session…")
	r.notCalled("give")
	r.called("give qa-lead rr-planner")
	r.see("Planner has “QA Lead” for this session.")
}

func TestRoleUndoGivesNothing(t *testing.T) {
	roleUndoFor = time.Hour
	t.Cleanup(func() { roleUndoFor = 4 * time.Second })
	r := newCardsRig(t)
	r.click("Role QA Lead, coordinator · 1 skill")
	r.click("GIVE TO…")
	at := r.faceRect("rr-planner")
	r.tt.ClickAt(at.X+at.W/2, at.Y+at.H/2)
	r.tt.Frame()
	r.click("UNDO")
	if r.s.roles.undo != nil {
		t.Fatal("UNDO left the drop pending")
	}
	r.notCalled("give")
}

func TestRoleDragOntoAFaceAndOntoEmptyCanvas(t *testing.T) {
	roleUndoFor = time.Hour
	t.Cleanup(func() { roleUndoFor = 4 * time.Second })
	r := newCardsRig(t)
	r.pump("the chip", func() bool { _, ok := r.tt.Find("Role QA Lead, coordinator · 1 skill"); return ok })
	chip, _ := r.tt.Find("Role QA Lead, coordinator · 1 skill")
	drag := func(x1, y1 float32) {
		x0, y0 := chip.X+chip.W/2, chip.Y+chip.H/2
		r.tt.Press(x0, y0)
		for i := 1; i <= 8; i++ {
			f := float32(i) / 8
			r.tt.Move(x0+(x1-x0)*f, y0+(y1-y0)*f)
			r.tt.Frame()
		}
		r.tt.Release(x1, y1)
		r.tt.Frame()
		r.tt.Frame()
	}
	face := r.faceRect("rr-planner")
	drag(face.X+face.W/2, face.Y+face.H/2)
	r.see("Giving “QA Lead” to Planner for this session…")
	if u := r.s.roles.undo; u == nil || u.agentID != "rr-planner" {
		t.Fatalf("the drop on a face did not aim at it: %+v", u)
	}
	if r.s.roles.detail != nil {
		t.Fatal("the drag's release also opened the role")
	}
	r.click("UNDO")
	// Empty canvas: the bottom-right of the crew's area, away from every face.
	drag(1000, 600)
	if u := r.s.roles.undo; u == nil || u.agentID != "" {
		t.Fatalf("a drop on empty canvas is not a recruit: %+v", u)
	}
	r.see("Starting a new agent as “QA Lead”…")
}

func TestRoleBadgeSolidOrDashed(t *testing.T) {
	r := newCardsRig(t)
	n := r.s.cardNode("rr-planner")
	if n == nil {
		t.Fatal("no planner card")
	}
	role := "Release"
	n.Role = &role
	r.tt.Frame()
	r.pump("the solid badge", func() bool { _, ok := r.tt.Find("Role Release"); return ok })
	n.SessionRole = &sessionRoleFixture
	r.tt.Frame()
	r.pump("the dashed badge", func() bool {
		_, ok := r.tt.Find("Role QA Lead, this session only, waiting for its turn to end")
		return ok
	})
}

var sessionRoleFixture = sessionRole("qa-lead", "QA Lead", true)

// THE ROLE DETAIL IS A GLASS SHEET (Test Line, 0.7.16 review): on Glass the role
// detail wore a solid card, no corner marks, and a 1px ink spine down its left —
// k.Ink is light on a dark skin. It is a glass sheet now, marked at its corners,
// with no spine; the close confirmation, which had the same spine, loses it too.
func TestRoleSheetIsGlassInTheGlassSkin(t *testing.T) {
	r := newCardsRig(t)
	r.s.Skin = "glass"
	r.tt.SetDark(true)
	r.click("Role QA Lead, coordinator · 1 skill")
	r.tt.Frame()
	const x0, y0, w = (1180 - 680) / 2, (760 - 712) / 2, 680
	img := r.tt.Image()
	card := InkOf("glass", true).Card
	// Its body, 24 below the head, on its left edge: no ink spine (the ink is dark on the light
	// palette), and the pane is not the solid card.
	for _, at := range [][2]int{{x0 + 1, y0 + 40}, {x0 + 2, y0 + 200}, {x0 + w/2, y0 + 200}} {
		c := img.RGBAAt(at[0], at[1])
		inner := img.RGBAAt(at[0]+40, at[1])
		if at[0] < x0+3 && lum(c) < lum(inner)-0.12 {
			t.Errorf("the role sheet's %v is a dark spine (%v) beside the pane (%v)", at, c, inner)
		}
		if c.A == 255 && glassNear(c.R, card.R, 4) && glassNear(c.G, card.G, 4) && glassNear(c.B, card.B, 4) {
			t.Errorf("the role sheet's %v is the solid card (%v), not glass", at, c)
		}
	}
	for _, c := range [][2]int{{x0, y0}, {x0 + w - 1, y0}, {x0, y0 + 711}, {x0 + w - 1, y0 + 711}} {
		if !goldNear(img, c[0], c[1], 3) {
			t.Errorf("the role sheet has no corner mark at %v", c)
		}
	}
}

// The spine is the ink's on every skin but Glass, and only Glass gets the panel.
func TestRoleSheetKeepsItsCardOnPaperAndPoi(t *testing.T) {
	for _, skin := range []string{"ink", "poi"} {
		r := newCardsRig(t)
		r.s.Skin = skin
		r.tt.SetDark(skin == "poi")
		r.click("Role QA Lead, coordinator · 1 skill")
		r.tt.Frame()
		const x0, y0 = (1180 - 680) / 2, (760 - 712) / 2
		img := r.tt.Image()
		k := InkOf(skinFrom(skin), skin == "poi")
		if k.Spine() != k.Ink {
			t.Errorf("%s: the spine is not the ink", skin)
		}
		if c := img.RGBAAt(x0+1, y0+200); !glassNear(c.R, k.Ink.R, 24) && !glassNear(c.R, k.Card.R, 24) {
			t.Errorf("%s: the role sheet's left edge is %v (ink %v, card %v)", skin, c, k.Ink, k.Card)
		}
		if c := img.RGBAAt(x0+680/2, y0+200); c.A != 255 {
			t.Errorf("%s: the role sheet is not opaque (%v)", skin, c)
		}
	}
}
