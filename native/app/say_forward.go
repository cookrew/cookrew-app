package app

import (
	"context"
	"fmt"
	"slices"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A BATCH FORWARDED (owner 12-23: 把某一批forward给另一个workspace). Forward on a held sentence
// (say_hold.go) starts a batch with it; while it is open a tap on any message puts it in or takes it
// out, whoever said it. "Forward to…" over the box picks a workspace of this machine, and each
// message waits on its Active board, under who said it, for the next agent @'d there
// (loose_words.go), as words said there do.

// forwardItem is one message (or a sentence of it) in the batch.
type forwardItem struct {
	key, from, text string // from: who said it, "" for the person forwarding
}

// words is the item as its new board reads it.
func (it forwardItem) words() string {
	if it.from == "" {
		return it.text
	}
	return it.from + " said: " + it.text
}

// sayForward is the open batch.
type sayForward struct {
	items []forwardItem
	pick  bool   // the workspaces are shown
	busy  string // the workspace it is on its way to
}

func (f *sayForward) at(key string) int {
	return slices.IndexFunc(f.items, func(it forwardItem) bool { return it.key == key })
}

// forwardPlaces are the workspaces a batch can go to: this machine's others, for its owner.
func (s *Store) forwardPlaces() []FleetWorkspace {
	if _, ok := s.src.(source.LooseBook); !ok || s.member != nil {
		return nil
	}
	here := s.openWorkspace()
	var out []FleetWorkspace
	for _, ws := range s.localWorkspaces() {
		if !ws.Served && (here == nil || ws.ID != here.ID) {
			out = append(out, ws)
		}
	}
	return out
}

// forwardPut puts it in the batch, in place of what the same message had there.
func (s *Store) forwardPut(it forwardItem) {
	s.sayHold = nil
	if s.forward == nil {
		s.forward = &sayForward{}
	}
	if i := s.forward.at(it.key); i >= 0 {
		s.forward.items[i] = it
		return
	}
	s.forward.items = append(s.forward.items, it)
}

// forwardToggle is a tap on a message while a batch is open; the last one out ends it.
func (s *Store) forwardToggle(it forwardItem) {
	f := s.forward
	if f == nil || f.busy != "" {
		return
	}
	i := f.at(it.key)
	if i < 0 {
		s.forwardPut(it)
		return
	}
	f.items = slices.Delete(slices.Clone(f.items), i, i+1)
	if len(f.items) == 0 {
		s.forward = nil
	}
}

// forwardTo sends the batch to ws's board, in the order picked. Those that did not go stay picked.
func (s *Store) forwardTo(ws FleetWorkspace) {
	f := s.forward
	book, ok := s.src.(source.LooseBook)
	if !ok || f == nil || f.busy != "" || len(f.items) == 0 {
		return
	}
	f.busy = ws.ID
	items, who := slices.Clone(f.items), s.looseWho()
	cardCall(s, func(ctx context.Context) (int, error) {
		for i, it := range items {
			if _, err := book.LooseAdd(ctx, ws.ID, it.words(), who); err != nil {
				return i, err
			}
		}
		return len(items), nil
	}, func(went int, err error) {
		f.busy = ""
		if s.forward != f {
			return
		}
		if err != nil {
			f.items, f.pick = items[went:], false
			s.promptError(s.looseRefusal("Not forwarded: ", err))
			return
		}
		s.forward = nil
		s.leaveToast(ws.Name, messageCount(went)+" on its board")
	})
}

func messageCount(n int) string {
	if n == 1 {
		return "1 message"
	}
	return fmt.Sprintf("%d messages", n)
}

// forwardMark makes a message part of the open batch's picking: a tap puts it in or out, and one in
// it wears a ring. One whose words are cut goes in when they were read whole (rest), its ring
// faint until then.
func (s *Store) forwardMark(k Ink, host ui.Element, it forwardItem, rest *saidRest) {
	f := s.forward
	if f == nil {
		return
	}
	host.OnClick(func() {
		if rest == nil || f.at(it.key) >= 0 {
			s.forwardToggle(it)
			return
		}
		rest.read(func(words string) {
			if s.forward == f && f.at(it.key) < 0 {
				it.text = words
				s.forwardToggle(it)
			}
		})
	})
	waiting := rest != nil && rest.busy()
	in, round := f.at(it.key) >= 0, k.RF(12)
	if k.sorbet != nil {
		round = k.RF(sorbetPanelR)
	}
	host.DrawOver(func(p *ui.Painter, r ui.Rect) {
		if waiting && !in {
			p.Stroke(r, k.Gold.Alpha(0.5), round, 2)
			return
		}
		if !in {
			p.Stroke(r, k.Hair2, round, 1)
			return
		}
		p.Stroke(r, k.Gold, round, 2)
	})
}

// forwardBar is the open batch, over the box: how many are in it, where to, and × to drop it.
func (s *Store) forwardBar(c *ui.Context, k Ink, w, lead float32) {
	f := s.forward
	if f == nil {
		steadyGap(c)
		return
	}
	ui.Row(c.Key("forward-bar")).Width(w+lead).Margin(0, 0, 0, -lead).Height(48).Padding(0, 2, 0, 12).Gap(8).AlignItems(ui.Center).Radius(k.R(12)).Background(k.Card).
		InsetShadow(0, 0, 0, 1, k.Hair2).KeepFocus().Children(func() {
		words := messageCount(len(f.items)) + " · tap to add"
		if f.busy != "" {
			words = "Forwarding…"
		}
		ui.Text(c, words).Font(k.face()).FontSize(13).TextColor(k.InkSoft).SingleLine().Grow(1).Shrink(1).MinWidth(0)
		send := ui.Row(c.Key("forward-to")).Height(36).Padding(0, 12).Gap(6).AlignItems(ui.Center).Radius(k.R(10)).Background(k.Gold).KeepFocus().
			Label("Forward to…").Children(func() {
			chatGlyph(c, "forward", k.OnGold, 14)
			ui.Text(c, "Forward to…").Font(k.face()).FontSize(13).FontWeight(600).TextColor(k.OnGold).NoWrap()
		})
		tapButton(send, k.Ink, k.R(10), f.busy != "", func() { f.pick = true })
		x := ui.Box(c.Key("forward-off")).Size(36, 36).Shrink(0).AlignItems(ui.Center).Justify(ui.Center).KeepFocus().Label("Forward nothing").Children(func() {
			ui.Text(c, "×").Font(Mono).FontSize(16).TextColor(k.Muted)
		})
		tapButton(x, k.Ink, k.R(10), f.busy != "", func() { s.forward = nil })
	})
}

// forwardSheet is where the batch goes: a row a workspace.
func (s *Store) forwardSheet(c *ui.Context, k Ink, ww, wh float32) {
	f := s.forward
	if f == nil || !f.pick {
		return
	}
	shut := func() { f.pick = false }
	gsSheet(c, k, ww, wh, 420, 140, "Forward to a workspace", shut, func(w float32) {
		gsHead(c, k, "Forward "+messageCount(len(f.items)), shut)
		gsSub(c, k, "They wait on that workspace's board. The next agent you @ there takes them in.", w).Margin(4, 0, 10, 0)
		for _, ws := range s.forwardPlaces() {
			row := ui.Row(c.Key("forward-ws-"+ws.ID)).Width(w).Height(48).Padding(0, 8).Gap(10).AlignItems(ui.Center).Radius(k.R(8)).Label("Forward to " + ws.Name).Children(func() {
				ui.Text(c, ws.Name).Font(k.face()).FontSize(15).FontWeight(600).TextColor(k.Ink).SingleLine().Grow(1).Shrink(1).MinWidth(0)
				agents := "1 agent"
				if len(ws.Agents) != 1 {
					agents = fmt.Sprintf("%d agents", len(ws.Agents))
				}
				if f.busy == ws.ID {
					agents = "Forwarding…"
				}
				ui.Text(c, agents).Font(k.metaFace()).FontSize(12).TextColor(k.Muted).NoWrap()
			})
			tapButton(row, k.Ink, k.R(8), f.busy != "", func() { s.forwardTo(ws) })
		}
	})
}
