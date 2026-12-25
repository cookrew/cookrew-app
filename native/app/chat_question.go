package app

import "github.com/egoist/mygo/ui"

// chatQuestion is what a waiting agent asks, in its block on the chat page (owner 12-25: a question
// shows in the chat, not only once the agent is opened): the menu the box over the prompt mirrors
// (waitBox), its rows answered where they stand. Words go to the agent's own box: the row that
// takes them opens it, and so does Reply.
func (s *Store) chatQuestion(c *ui.Context, k Ink, a FleetAgent, width float32) {
	v := s.waitViewOf(a.ID)
	if v == nil {
		return
	}
	ch := v.choice
	box := ui.Column(c.Key("chat-question-"+a.ID)).Width(min(520, width)).AlignSelf(ui.Start).Padding(8, 9, 9, 9).Gap(6).
		Radius(k.R(12)).Background(k.Card).InsetShadow(0, 0, 0, 1.5, k.Wait).Label(a.Name + " asks: " + ch.Question)
	size := float32(13.5)
	if k.sorbet != nil {
		box.Radius(k.R(sorbetPanelR)).Padding(12)
		size = sorbetBody
	}
	box.Children(func() {
		if ch.Sub != nil && *ch.Sub != "" {
			ui.Text(c, *ch.Sub).Font(k.metaFace()).FontSize(11).TextColor(k.Muted).Wrap().MaxLines(3)
		}
		ui.Text(c, ch.Question).Font(k.face()).FontSize(size).LineHeight(1.35).FontWeight(600).TextColor(k.Ink).Wrap()
		if ch.Steps != nil {
			ui.Text(c, itoa(ch.Steps.Done)+" of "+itoa(ch.Steps.Total)+" answered").Font(k.metaFace()).FontSize(11).TextColor(k.Muted)
		}
		if ch.About != nil {
			waitAbout(c, k, chatAbout(ch.About))
		}
		for _, r := range ch.Review {
			ui.Text(c, r.Question+": "+r.Answer).Font(k.metaFace()).FontSize(12).TextColor(k.InkSoft).Wrap()
		}
		if !chatAboutWhole(ch.About) {
			// Nothing is approved here that is not all in sight: Reply, under this, opens the whole of it.
			ui.Text(c, "Open it to read the rest and answer.").Font(k.metaFace()).FontSize(12).TextColor(k.Muted).Wrap()
			return
		}
		for i := range ch.Options {
			s.chatQuestionRow(c, k, a, v, i)
		}
		if failed := s.failedNow(); failed != "" && s.pr.failedOf == a.ID {
			ui.Text(c, failed).Font(k.metaFace()).FontSize(11).TextColor(k.Wait).Wrap()
		}
	})
}

// chatAboutLines is how much of what a permission would run stands in the feed.
const chatAboutLines = 14

func chatAboutWhole(a *WaitAbout) bool {
	return a == nil || !a.Partial && len(a.Body) <= chatAboutLines
}

func chatAbout(a *WaitAbout) *WaitAbout {
	if len(a.Body) <= chatAboutLines {
		return a
	}
	short := *a
	short.Body = append(append([]string{}, a.Body[:chatAboutLines]...), "…")
	return &short
}

// chatQuestionRow is one of its rows: a press answers, but for one that wants words, which opens the agent's box too.
func (s *Store) chatQuestionRow(c *ui.Context, k Ink, a FleetAgent, v *waitView, i int) {
	if v.sent == noneSent && (v.choice.Options[i].Role == "type" || isAt(v.choice.EscIndex, i)) {
		tapFeel(waitRowLook(c, k, func(v float64) float32 { return float32(v) }, v, i, false).OnClick(func() {
			s.tapRow(a.ID, i)
			s.chatPick(a, true)
		}), k.Ink, k.R(9))
		return
	}
	s.waitRow(c, k, a.ID, v, i, false)
}
