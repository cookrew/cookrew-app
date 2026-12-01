package app

import (
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func (s *Store) accountKnowledge() (via string, known bool) {
	st := s.accountRoute()
	if st != nil {
		for _, id := range []string{"claude", "codex"} {
			for _, h := range st.Harnesses {
				if h.ID == id && h.Installed && h.SignedIn != nil && *h.SignedIn {
					return id, true
				}
			}
		}
	}
	if s.access.state != nil && s.access.state.Active != nil {
		return "endpoint", true
	}
	if st == nil {
		return "", false
	}
	if st.Status == "online" && st.DefaultModel != nil {
		return "magpie", true
	}
	return "", !st.Withheld.DefaultModel && !st.Withheld.EndpointInventory && !st.Withheld.ProviderData
}

func (s *Store) accountRoute() *RouteState {
	if s.routing == nil {
		return nil
	}
	st := s.routing.state
	if st != nil && st.SchemaVersion != nil && *st.SchemaVersion > routeSchema {
		return nil
	}
	return st
}

type accountLine struct{ name, line string }

func subscriptionLines(st *RouteState) []accountLine {
	if st == nil {
		return nil
	}
	if st.Status != "absent" {
		return []accountLine{{"Claude", "magpie accounts add claude"}, {"ChatGPT", "magpie accounts add codex"}}
	}
	var result []accountLine
	for _, h := range st.Harnesses {
		if !h.Installed || h.LoginLine == nil {
			continue
		}
		switch h.ID {
		case "claude":
			result = append(result, accountLine{"Claude", *h.LoginLine})
		case "codex":
			result = append(result, accountLine{"ChatGPT", *h.LoginLine})
		}
	}
	return result
}

func guideWay(c *ui.Context, k Ink, w float32, title, does string, act func()) {
	ui.Column(c).Width(w).Padding(0, 0, 8, 0).Gap(4).Children(func() {
		guideHeading(c, k, title)
		if does != "" {
			guideText(c, k, does, w)
		}
		if act != nil {
			ui.Row(c).Gap(6).Children(act)
		}
	})
}

func (s *Store) accountWays(c *ui.Context, k Ink, w float32) {
	st := s.accountRoute()
	via, known := s.accountKnowledge()
	ui.Column(c).Width(w).Margin(18, 0, 4, 0).Gap(8).Children(func() {
		guideHeading(c, k, "Connect an AI account")
		lede := "Agents need an AI account to run on. Pick any way below; you can add more later under Routing."
		switch via {
		case "claude":
			lede = "Ready: Claude Code is signed in."
		case "codex":
			lede = "Ready: Codex is signed in."
		case "endpoint":
			lede = "Ready: agents run on your own endpoint."
		case "magpie":
			lede = "Ready: new agents go through Magpie."
		default:
			if st != nil && !known {
				lede = "The default route is hidden on this device; its selection is unknown."
			}
		}
		guideText(c, k, lede, w)
		if st != nil && st.Withheld.EndpointInventory {
			routeBad(c, "Routing details are hidden on this device because the host configuration could not be read.", w)
		}
		if st != nil && st.Withheld.ProviderData {
			routeBad(c, "Provider details and model choices are hidden on this device because their source cannot be verified.", w)
		}
		s.magpieSwitches(c, k, w, st != nil && (st.Status != "absent" || st.SwitchedOff))
		press := func(label, line string) {
			if line == "" {
				return
			}
			if running := s.runningLabel(line); running != "" {
				label = running
			}
			routeBtn(c, k, label, false, s.setupRun != nil && s.setupRun.running, func() { s.runSetupLine(line) })
		}
		if st != nil && st.Status == "offline" {
			guideWay(c, k, w, "Magpie is installed but not running.", "", func() { press("Start Magpie", st.Setup.ServeLine) })
		}
		lines := subscriptionLines(st)
		does := "Sign in with the plan you already pay for. A browser page opens; come back here when it says you are signed in."
		if len(lines) == 0 {
			does = "Install Claude Code or Codex above first, or install Magpie."
		}
		guideWay(c, k, w, "Claude or ChatGPT subscription", does, func() {
			for _, l := range lines {
				press(l.name, l.line)
			}
		})
		needs := func() {
			ui.Text(c, "Needs Magpie on this computer.").Font(Sans).FontSize(12).TextColor(k.Muted)
			if st != nil && st.Status == "absent" {
				press("Install Magpie", st.Setup.InstallLine)
			}
		}
		g := &s.modelGuide
		absent := st == nil || st.Status == "absent"
		if g.magpieOn() {
			guideWay(c, k, w, "API key", "In Magpie’s settings choose Providers › Add, pick the vendor and paste its key there. Magpie keeps it; it never passes through a terminal or Cookrew.", func() {
				if absent {
					needs()
					return
				}
				_, desktop := s.src.(source.MagpieGuide)
				if desktop {
					routeBtn(c, k, "Open Magpie settings", false, g.pageBusy, s.openMagpieSettings)
				} else {
					guideText(c, k, "Magpie’s settings open from the desktop app.", w)
				}
			})
			if !absent {
				s.cloudModelsRow(c, k, w)
			}
			if g.remoteOn() || g.live == nil {
				var act func()
				if absent {
					act = needs
				}
				guideWay(c, k, w, "Another computer’s Magpie", "Use the accounts, quota and routing groups of a Magpie on another of your computers, over an encrypted link: see Your computers. Nobody copies or types a key.", act)
			}
			if g.pageProblem != "" {
				routeBad(c, g.pageProblem, w)
			}
		}
		s.accessRowsView(c, k, w, true)
		if st != nil && st.Status == "online" && st.DefaultModel == nil && !st.Withheld.DefaultModel && !st.Withheld.EndpointInventory && !st.Withheld.ProviderData && len(st.Models) > 0 {
			s.accountDefault(c, k, w, st.Models)
		}
	})
}

func (s *Store) accountDefault(c *ui.Context, k Ink, w float32, models []RouteModel) {
	group := func(m RouteModel) bool {
		return m.Group || strings.HasPrefix(m.ID, "group/") || strings.Contains(m.ID, "/group/")
	}
	choices := slices.Clone(models)
	slices.SortStableFunc(choices, func(a, b RouteModel) int {
		if group(a) == group(b) {
			return 0
		}
		if group(a) {
			return -1
		}
		return 1
	})
	guideHeading(c, k, "One step left: the model new agents use")
	guideText(c, k, "Magpie has models now. Pick the one new agents go to; a routing group follows the quota for you.", w)
	labels := []string{"Choose a model"}
	for _, m := range choices {
		label := m.ID
		if m.DisplayName != "" && m.DisplayName != m.ID {
			label = m.DisplayName + " · " + m.ID
		}
		labels = append(labels, label)
	}
	selected := labels[0]
	ui.Select(c.Key("account-default"), &selected, labels).Width(min(w, 370)).Label(labels[0]).OnChange(func() {
		if i := slices.Index(labels, selected); i > 0 {
			s.setDefaultRoute(choices[i-1].ID)
		}
	})
}

const accountSettle = 6 * time.Second
const accountAnswerWait = 1500 * time.Millisecond

type accountNudge struct {
	armed, settled, dismissed bool
	generation                uint64
}

func (s *Store) nudgeEligible() bool {
	if s.first == nil || stageAt(s.first.stage) <= stageAt("task") || s.nudge.dismissed {
		return false
	}
	st := s.accountRoute()
	via, known := s.accountKnowledge()
	return known && via == "" && !(st != nil && st.Status == "offline" && st.DefaultModel != nil)
}

func (s *Store) syncAccountNudge() {
	n := &s.nudge
	armed := s.nudgeEligible()
	if n.armed == armed {
		return
	}
	n.armed = armed
	n.generation++
	if !armed || n.settled || s.ctx == nil {
		return
	}
	generation := n.generation
	go func() {
		wait := func(d time.Duration) bool {
			timer := time.NewTimer(d)
			defer timer.Stop()
			select {
			case <-timer.C:
				return true
			case <-s.ctx.Done():
				return false
			}
		}
		if !wait(accountSettle) {
			return
		}
		s.update(func() {
			if n.generation == generation {
				if _, desktop := s.src.(source.EndpointAccess); desktop {
					s.readRoute()
					s.readAccess()
				}
			}
		})
		if !wait(accountAnswerWait) {
			return
		}
		s.update(func() {
			if n.generation == generation {
				n.settled = true
			}
		})
	}()
}

func (s *Store) accountNudgeView(c *ui.Context, k Ink, w float32) {
	if !s.nudge.settled || !s.nudgeEligible() || (s.routing != nil && s.routing.open) {
		return
	}
	ui.Column(c).Absolute().Bottom(72).Left(max(8, (w-500)/2)).Width(min(w-16, 500)).ZIndex(52).
		Padding(10, 14).Gap(6).Background(k.Card).Border(1, k.Hair2).Radius(12).AlignItems(ui.Center).Children(func() {
		guideText(c, k, "No AI account yet, so agents have nothing to run on.", min(w-44, 472))
		ui.Row(c).Gap(8).Children(func() {
			frButton(c, k, "Set one up", true, false, s.openRouting)
			frButton(c, k, "Not now", false, false, func() { s.nudge.dismissed = true; s.syncAccountNudge() })
		})
	})
}
