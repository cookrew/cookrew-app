package app

import (
	"embed"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo/ui"
)

// The faces of the prompt (prompt/PromptFace.tsx, FaceTip.tsx,
// HarnessGlyph.tsx, ItemRefChip.tsx, WhoPicker.tsx · NewFace): who the words
// go to, folded on the zoom's bar (or alone in a corner over an item) with a
// badge for what a tap leads to and a dot for words waiting; the newer
// harnesses' own marks; the item riding the words as a #ref chip.

//go:embed brand/harness
var harnessLogoFS embed.FS

var (
	harnessLogoOnce sync.Once
	harnessLogos    = map[string]ui.ImageSource{}
)

var harnessLogoFile = map[string]string{"agy": "agy.png", "devin": "devin.png", "dsh": "deepseek.svg", "alma": "alma.png"}

// harnessLogo is a harness's own artwork (agy, devin, dsh, alma); nil keeps the ink mark.
func harnessLogo(preset string) ui.ImageSource {
	harnessLogoOnce.Do(func() {
		for id, name := range harnessLogoFile {
			b, err := harnessLogoFS.ReadFile("brand/harness/" + name)
			if err != nil {
				continue
			}
			if strings.HasSuffix(name, ".svg") {
				if svg, err := ui.ParseSVG(b); err == nil {
					harnessLogos[id] = svg
				}
			} else if img, err := ui.DecodeImage(b); err == nil {
				harnessLogos[id] = img
			}
		}
	})
	return harnessLogos[HarnessOf(preset)]
}

// HarnessGlyph is a harness's own logo, or nothing.
func HarnessGlyph(c *ui.Context, preset string, size float32) bool {
	src := harnessLogo(preset)
	if src == nil {
		return false
	}
	ui.Image(c, src).Size(size, size).Radius(4) // round: harness logo, kept round in every theme
	return true
}

// p2LogoSize is .pf-harness-glyph's box: 18 wherever the logo stands in for a face (the
// <img>'s own width/height; the ink-avatar percentages do not reach it).
const p2LogoSize = 18

// newFace is what a row (or the chip) shows for a new agent: its harness's logo, else the ink mark.
func newFace(c *ui.Context, harness string, size float32) {
	if HarnessGlyph(c, harness, p2LogoSize) {
		return
	}
	// The mark alone: the disc is hidden under a new agent's dashed ring
	// (prompt-face.css · .pf-new .ink-own > g:not(.ink-glyph)).
	// Bare, not Avatar: the dashed outline is its frame, so POI does not stand a card inside it.
	f := p2GlyphFace(HarnessOf(harness))
	if f == nil {
		f = FaceOf("new:"+harness, HarnessOf(harness), "idle", false, weightFor(size))
	}
	ui.Box(c).Size(size, size).Children(func() { avatarArt(c, f, size) })
}

// promptFaceView is the folded face: a tap opens the box. A hover shows its tip (FaceTip.tsx).
func (s *Store) promptFaceView(c *ui.Context, k Ink, key string) ui.Element {
	to, rows := s.promptTo()
	harness := s.promptHarness()
	draft := *s.promptDraft(to) != ""
	var label, tip string
	name := harness
	if to != "" {
		name = s.agentName(to, rows)
		label, tip = "Reply to "+name, "Reply to "+name+" · click, or press ⏎"
	} else {
		label, tip = "New "+harness+" agent", "New "+harness+" agent · click, or press ⏎"
	}
	// Keyed as it is made: its drop state (DroppedFiles) is read before the children are.
	face := ui.Box(c.Key(key)).Size(34, 34)
	if s.pr.faceFocus && !s.promptShown() {
		s.pr.faceFocus = false
		face.Focus()
	}
	// A file dropped on the folded face opens the box with it attached (prompt_drop.go); the
	// open box takes its own, so the face only while folded (GlobalPrompt.tsx · useDropOn).
	dropping := false
	if !s.promptShown() {
		// Words dragged in from another app open the box with them written in, unsent (prompt_give.go).
		over, _ := takesDrops(face, func(d dropped) {
			s.openPrompt()
			s.giveDropped(to, name, d)
		})
		dropping = face.FileDragOver() || s.pr.dropHeld || over
		if files := face.DroppedFiles(); files != nil {
			s.openPrompt()
			s.promptDropped(to, name, files)
		}
	}
	tapFeel(face.Children(func() {
		ring := ui.Box(c).Size(30, 30).Radius(k.R(15)).Absolute().Left(2).Top(2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			if to != "" {
				r := rowOf(rows, to)
				s.agentFace(c, k, to, HarnessOf(r.Preset), r.Status, r.Orch, 24, "small")
				return
			}
			// .pf-new .pf-disc .ink-avatar: 74% of the 34 disc; Chrome's grid centres it half a pixel up-left.
			ui.Box(c).Translate(-0.5, -0.5).Children(func() { newFace(c, harness, 34*0.74) })
		})
		if dropping {
			ring.TransformOrigin(0.5, 0.5).Scale(1.12, 1.12) // .pf-dropping .pf-disc: a size up under the coin
		}
		if to != "" {
			ring.Background(k.Paper).Border(1, k.Hair2)
		} else {
			// .pf-new .pf-disc::after: a 1.5px dashed ring in the muted ink, 2 inside the disc.
			p2DashedRing(c, 30, 1.5, k.Muted).Absolute().Left(2).Top(2)
		}
		// The verb and the dot give way to the drop's coin (.pf-dropping .pf-verb, .pf-dot: hidden).
		if !dropping {
			p2Verb(c, k, to != "").Absolute().Right(-2.6).Bottom(-3) // .pf-verb: right/bottom -3 (Chrome lands it 0.4 in at 1×)
		} else {
			steadyGap(c)
		}
		// A seal dot: words wait in its draft.
		if draft && !dropping {
			ui.Box(c).Size(8, 8).Radius(k.R(4)).Background(k.Seal).Shadow(0, 0, 0, 1.5, k.shadow(k.Card)).Absolute().Right(-1).Top(-1)
		} else {
			steadyGap(c)
		}
		if s.listening() {
			ui.Box(c).Size(34, 34).Radius(k.FaceR(17)).Border(2, k.Wait).Absolute().Left(0).Top(0)
		} else {
			steadyGap(c)
		}
		if dropping {
			faceDropCue(c, k)
		} else {
			steadyGap(c)
		}
	}).Label(label).OnClick(func() {
		s.pr.tipGone = true // a press takes the tip (FaceTip.tsx · pointerdown → hide)
		if s.listening() {
			s.toggleEar(to)
		}
		s.openPrompt()
	}), k.Ink, 0)
	// prompt-motion.css · .pf-tip: an ink pill right-aligned over the face, 12 above it, shown
	// while the pointer rests on the face (a press takes it): 11px mono, the harness in the
	// serif, ⏎ in a 16×15 key.
	if s.faceTipShown(face.Hovered()) {
		// The runs' edge spaces collapse in the pill's inline-flex: the 5 px gap is all between them.
		word, tail := "New", "agent · click, or press"
		if to != "" {
			word, tail = "Reply to", "· click, or press"
		}
		// face-tip.ts · tipPlace: its right edge on the face's, 12 (TIP_GAP) above it.
		tipBG, tipInk := k.Ink, k.Card
		if k.machineBar() {
			tipBG, tipInk = k.Card, k.Ink
		}
		tipRow := ui.Row(c).Absolute().Right(0).Top(-12-25).Height(25).Padding(5, 8, 5, 9).Gap(5).Radius(k.R(7)).Background(tipBG).Border(1, k.Rule).
			Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.1))).Key(key + "-tip").Label(tip).PassThrough()
		tipRow.Children(func() {
			// MyGo sets the mono line 1 px and the serif 2 px lower than Chrome: lifted, their room kept.
			ui.Text(c, word).Font(Mono).FontSize(11).LineHeight(1.3).LetterSpacing(0.22).TextColor(tipInk).NoWrap().Margin(-1, 0, 1, 0)
			ui.Text(c, name).Font(k.face()).FontSize(11).FontWeight(600).LineHeight(1.3).LetterSpacing(0.22).TextColor(tipInk).NoWrap().Margin(-2, 0, 2, 0) // .pf-tip b inherits the spacing
			ui.Text(c, tail).Font(Mono).FontSize(11).LineHeight(1.3).LetterSpacing(0.22).TextColor(tipInk).NoWrap().Margin(-1, 0, 1, 0)
			ui.Text(c, "⏎").Font(Mono).FontSize(10).LineHeight(1).TextColor(k.Card).Size(16, 15).
				Radius(k.R(4)).Background(ui.RGB(251, 248, 241).Alpha(0.18)).AlignItems(ui.Center).TextAlign(ui.Center)
		})
	} else {
		steadyGap(c) // the tip comes and goes by itself: the place held (steady.go)
	}
	return face
}

func rowOf(rows []whoRow, id string) whoRow {
	for _, r := range rows {
		if r.ID == id {
			return r
		}
	}
	return whoRow{ID: id, Status: "idle"}
}

// openPrompt opens the box and puts the caret in it.
func (s *Store) openPrompt() { s.pr.open, s.pr.focus = true, true }

// foldPrompt folds it back into its face, the words kept.
func (s *Store) foldPrompt() { s.pr.open, s.pr.who, s.pr.tuneOpen = false, false, false }

// promptCorner is the face alone in a corner over a browser's or a note's full view, and the box when open.
// The shipped dock draws neither (owner 12-17, L267: 输入框在artifact视图下还存在，该退役): an artifact
// on its own page, a phone's pushed one or the whole stage, is the artifact alone; the chat page's
// box, always open there, no longer follows it in.
func (s *Store) promptCorner(c *ui.Context, k Ink, w, h float64) {
	if s.linkedFull() {
		return
	}
	// The item's latest user in the box holds it open, as an agent does over the bar.
	if to, _ := s.promptTo(); to != "" {
		s.pr.pinned = true
	} else if s.pr.pinned {
		s.pr.pinned, s.pr.open = false, false
	}
	if s.pr.open || s.pr.pinned {
		s.globalPrompt(c, k, w, h, h-48-promptFoot)
		return
	}
	At(s.promptFaceView(c, k, "prompt-face"), w-34-18, h-34-18)
}

// itemRefChip is the item riding the words: × leaves it out until the view moves.
func (s *Store) itemRefChip(c *ui.Context, k Ink, a promptArtifact, boxW float32) {
	// global-prompt.css · .cr-prompt-ref: a paper-2 pill, 8 in at the left, 4 between, in the seal;
	// its 12px icon, the name 600 → bolder (900) 11.5px/1 mono, and a 26×26 × in the muted 14px.
	ui.Row(c).Height(26).MaxWidth(boxW*0.3).Padding(0, 0, 0, 8).Gap(4).AlignItems(ui.Center).Radius(k.R(999)).Background(k.Paper2).
		Tooltip("The " + a.Kind + " \"" + a.Name + "\" goes with the words").Children(func() {
		k.CrGlyph(c, a.Kind, k.Seal, 12)
		// MyGo sets the mono a pixel lower than Chrome in its line: the words and the × go up one.
		ui.Text(c, "#"+a.Name).Font(Mono).FontSize(11.5).FontWeight(900).LineHeight(1).TextColor(k.Seal).SingleLine().Shrink(1).MinWidth(0).Translate(0, -1)
		tapFeel(ui.Box(c).Size(26, 26).AlignItems(ui.Center).Justify(ui.Center).Key("ref-off").Label("Leave "+a.Name+" out").
			Tooltip("Leave it out").OnClick(func() { s.pr.itemLeftOut = s.promptViewKey() }), k.Ink, 0).Children(func() {
			ui.Text(c, "×").Font(Mono).FontSize(14).LineHeight(1).TextColor(k.Muted).Translate(0, -1)
		})
	})
}

// attachedItem is the item in view that nobody has used: it rides the words, until left out.
func (s *Store) attachedItem(to string) *promptArtifact {
	item := s.promptItem()
	if item == "" || to != "" || s.pr.itemLeftOut == s.promptViewKey() {
		return nil
	}
	for _, a := range s.promptArtifacts() {
		if a.ID == item {
			return &a
		}
	}
	return nil
}

// faceTipShown is FaceTip.tsx's clock: the tip comes once the pointer has rested on the
// face 450 ms (TIP_DELAY_MS), goes with a press, and comes again only after it leaves.
func (s *Store) faceTipShown(hovered bool) bool {
	p := &s.pr
	if !hovered {
		p.tipSince, p.tipGone = time.Time{}, false
		return false
	}
	if p.tipSince.IsZero() {
		p.tipSince = time.Now()
		if s.update != nil {
			time.AfterFunc(faceTipDelay, func() { s.update(func() {}) })
		}
	}
	return !p.tipGone && time.Since(p.tipSince) >= faceTipDelay
}

const faceTipDelay = 450 * time.Millisecond
