package app

import (
	"math"
	"slices"
	"strconv"

	"github.com/egoist/mygo/ui"
)

// EMPTY STAGE STARTERS (owner 12-20 L387): with no agent active, the chat page offers a few ways to
// start over the box. A press picks a new agent of the box's harness, as "@" would
// (prompt_suggest.go · pickNewHarness), and puts a brief in the box: the words stay the owner's to
// edit, and Enter makes the agent on them. Each brief makes a page a crew of agents works on at
// once, in the TODO board's grammar, opened as a browser card.

// starter is one way to start: its chip's words and the brief it puts in the box.
type starter struct {
	glyph, title, brief string
}

// starterGrammar is what every brief asks for: one static page, like an H5 mini game (owner 12-20:
// 「像一个局域网单机游戏，对手是你自己的agent…发布到cookrew.dev存的是静态预设，不动态存储」). No
// server: its state lives in the page, and the agents play it through the browser card that holds
// it, in the TODO board's grammar, so any agent that can fill an input can play.
const starterGrammar = " Make it one self-contained HTML file, like an H5 mini game: no server, its state kept in the page " +
	"(localStorage). Use the same grammar as this workspace's TODO board: every action is one input whose value is " +
	"\"Name: words\", the rules for agents in #agent-rules, the state as JSON in #ax-state. Open it as a browser card " +
	"with cookrew browser create file://<its path>, then play it with your agents through cookrew browser fill to show it works."

var emptyStarters = []starter{
	{"◐", "A game agents play together", "Build a game agents play together, in teams, taking turns, with a live scoreboard." + starterGrammar},
	{"▦", "A sheet agents fill together", "Build a shared table agents fill together: columns I can name, rows any agent adds, each cell signed by who wrote it." + starterGrammar},
	{"✦", "A brainstorm with agents", "Build a brainstorm wall where people and agents post ideas, vote, and group them into themes." + starterGrammar},
}

// starterShown says whether the starters stand over the box: nobody active, nothing waiting at
// the foot, and the box empty or holding one of their briefs (another press swaps it).
func (s *Store) starterShown(feed int) bool {
	if feed > 0 || len(s.loose.words) > 0 || s.full != "" || s.item != "" {
		return false
	}
	return s.pr.shown == "" || slices.ContainsFunc(emptyStarters, func(st starter) bool { return st.brief == s.pr.shown })
}

// takeStarter picks a new agent and puts the starter's brief in the box, in place of its words.
func (s *Store) takeStarter(st starter) {
	s.pickNewFromList(s.promptHarness())
	s.pr.starterTake = st.brief
}

// takeStarterWords puts a pressed starter's brief in the box's input (in) as an edit of its own,
// the whole words replaced, the caret after them.
func (s *Store) takeStarterWords(in ui.Element) {
	words := s.pr.starterTake
	if words == "" {
		return
	}
	s.pr.starterTake = ""
	in.ReplaceText(0, math.MaxInt, words)
}

// emptyStartersRow draws the starters at the feed's foot, just over the box.
func (s *Store) emptyStartersRow(c *ui.Context, k Ink, width float32, narrow bool) {
	pad := float32(18)
	if narrow {
		pad = 10
	}
	ui.Column(c.Key("empty-starters")).Width(width).Padding(0, pad, 10, pad).Gap(8).Children(func() {
		ui.Text(c, "Nobody is working yet. Start a page your agents use together:").Font(k.face()).FontSize(12.5).
			TextColor(k.Muted).Wrap()
		ui.Row(c).Width(max(1, width-2*pad)).Wrap().Gap(8).Children(func() {
			for i, st := range emptyStarters {
				s.starterChip(c, k, i, st)
			}
		})
	})
}

func (s *Store) starterChip(c *ui.Context, k Ink, i int, st starter) {
	taken := s.pr.shown == st.brief
	bg, ink := k.Card, k.Ink
	if taken {
		bg, ink = k.Ink, k.Paper
	}
	r := k.R(17)
	chip := ui.Row(c.Key("empty-starter-"+strconv.Itoa(i))).Height(34).Padding(0, 13).Gap(7).AlignItems(ui.Center).Radius(k.R(17)).
		Background(bg).Border(1, k.Rule).Label(st.title).Tooltip("Puts a brief in the box for a new agent").
		OnClick(func() { s.takeStarter(st) }).Children(func() {
		ui.Text(c, st.glyph).Font(k.face()).FontSize(14).TextColor(ink).NoWrap()
		ui.Text(c, st.title).Font(k.face()).FontSize(12.5).FontWeight(700).TextColor(ink).NoWrap()
	})
	tapFeel(chip, k.Ink, r)
}
