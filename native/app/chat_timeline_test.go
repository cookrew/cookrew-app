package app

import (
	"fmt"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// Owner 12-28: the feed is an IM's timeline. Every prompt and every reply stands where it was
// said, whoever's it is; the agent at work has its one line under the prompt it works on.
func TestFeedMessagesStandInTheOrderSaid(t *testing.T) {
	a := FleetAgent{ID: "a", Name: "Ada", Phase: "replied"}
	b := FleetAgent{ID: "b", Name: "Bo", Phase: "thinking"}
	cy := FleetAgent{ID: "c", Name: "Cy", Phase: "replied"}
	s := &Store{}
	s.slips.hist = map[string]*slipHist{
		a.ID: {at: "-", records: []source.TurnRecord{
			{Prompt: "first ask", Reply: "fifth, an answer", StartedAt: 100, EndedAt: 400, UUID: "u1", Final: true},
		}},
		b.ID: {at: "-", records: []source.TurnRecord{
			{Prompt: "second ask", StartedAt: 200, UUID: "u2"},
		}},
		cy.ID: {at: "-", records: []source.TurnRecord{
			{Prompt: "third ask", Reply: "fourth, an answer", StartedAt: 250, EndedAt: 300, UUID: "u3", Final: true},
		}},
	}
	var got []string
	for _, it := range s.chatFeedItems(chatStations{feed: []FleetAgent{cy, b, a}}) {
		switch it.kind {
		case feedPrompt:
			got = append(got, fmt.Sprintf("%s< %s live=%t", it.a.Name, it.prompt.text, it.live))
		case feedReply:
			got = append(got, fmt.Sprintf("%s> %s acts=%t quiet=%t", it.a.Name, it.reply.text, it.acts, it.quiet))
		default:
			got = append(got, fmt.Sprintf("%s kind %d", it.a.Name, it.kind))
		}
	}
	// Bo's prompt keeps its place, its line under it, while what was said later stands after it.
	want := []string{
		"Ada< first ask live=false",
		"Bo< second ask live=true",
		"Cy< third ask live=false",
		"Cy> fourth, an answer acts=true quiet=false",
		"Ada> fifth, an answer acts=true quiet=false",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("the feed reads\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// A message whose time is not known stands with what its agent said next, never before what it
// said earlier; an agent with nothing to stand by still stands in the feed.
func TestFeedMessagesWithNoTimeKeepTheirAgentsOrder(t *testing.T) {
	a := FleetAgent{ID: "a", Name: "Ada", Phase: "replied"}
	s := &Store{}
	s.slips.hist = map[string]*slipHist{a.ID: {at: "-", records: []source.TurnRecord{
		{Prompt: "an ask with no time", Reply: "an answer", EndedAt: 900, UUID: "u1", Final: true},
	}}}
	items := s.chatAgentItems(a)
	if len(items) != 2 || items[0].kind != feedPrompt || items[0].at != 900 || !items[1].tail || !items[1].acts {
		t.Fatalf("items %+v", items)
	}
	idle := FleetAgent{ID: "i", Name: "Idle", Phase: "thinking"}
	if items := s.chatAgentItems(idle); len(items) != 1 || items[0].kind != feedState || !items[0].acts || items[0].quiet {
		t.Fatalf("an agent at work with no prompt in sight: %+v", items)
	}
}

// What a person sees, on every way in: the working agent's one line stands right under the prompt
// it works on, and no block of buttons under it.
func TestAWorkingAgentsLineStandsUnderItsPromptOnEverySource(t *testing.T) {
	for _, width := range []int{390, firstWindowW} {
		onEverySource(t, width, func(t *testing.T, sw *sourceWorld) {
			tt := sw.tt
			sw.settle()
			prompt, ok := tt.Find("Review the API diff for breaking changes")
			if !ok || prompt.H <= 0 {
				t.Fatalf("no prompt of the working agent in sight: %q", tt.Texts())
			}
			var line struct{ Y, H float32 }
			for _, n := range tt.AccessAll() {
				if strings.HasPrefix(n.Name, "Reviewing… (38s)") && n.Bounds.H > 0 {
					line.Y, line.H = n.Bounds.Y, n.Bounds.H
				}
			}
			shot(t, tt, fmt.Sprintf("timeline-%d-%s.png", width, strings.ReplaceAll(sw.kind, " ", "-")))
			if line.H <= 0 {
				t.Fatalf("the working agent says nothing of its work: %q", tt.Texts())
			}
			if gap := line.Y - (prompt.Y + prompt.H); gap < 0 || gap > 40 {
				t.Fatalf("its line stands %v under its prompt (prompt %+v, line %+v)", gap, prompt, line)
			}
			if line.H > 24 {
				t.Fatalf("its line is %v tall: more than one line", line.H)
			}
		})
	}
}
