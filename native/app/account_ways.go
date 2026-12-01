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

// accountWays is AccountWays.tsx (first-run.css · .fr-access.fr-accounts): the
// head, what is ready, the Magpie switches, then one .fr-access-row per way in.
func (s *Store) accountWays(c *ui.Context, k Ink, w float32) {
	st := s.accountRoute()
	via, known := s.accountKnowledge()
	ui.Column(c).Width(w).Margin(22, 0, 0, 0).Label("Account ways").Children(func() {
		// .fr-access-head: 600 13px/1.4 mono; the paragraph's 11.5 em margins collapse over it.
		ui.Text(c, "Connect an AI account").Font(Mono).FontSize(13).FontWeight(600).LineHeight(1.4).TextColor(k.Ink).Margin(-1, 0, 1, 0)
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
		para := func(text string, color ui.Color) {
			ui.Text(c, text).Font(Mono).FontSize(11.5).LineHeight(1.45).TextColor(color).Wrap().Width(w).Margin(10.5, 0, 1, 0)
		}
		para(lede, k.Muted)
		if st != nil && st.Withheld.EndpointInventory {
			para("Routing details are hidden on this device because the host configuration could not be read.", k.Ink)
		}
		if st != nil && st.Withheld.ProviderData {
			para("Provider details and model choices are hidden on this device because their source cannot be verified.", k.Ink)
		}
		// .mg-switches: 10 above (the paragraph's 11.5 wins), 14 under.
		ui.Box(c).Width(w).Margin(11.5, 0, 14, 0).Children(func() {
			s.magpieSwitches(c, k, w, st != nil && (st.Status != "absent" || st.SwitchedOff))
		})
		held := s.setupRun != nil && s.setupRun.running
		press := func(label, line string) {
			if line == "" {
				return
			}
			if running := s.runningLabel(line); running != "" {
				label = running
			}
			frFix(c, k, label, label, held, func() { s.runSetupLine(line) })
		}
		way := func(title, does string, act func()) {
			s.frRow(c, k, w, frRowData{bare: true, name: title, does: does, button: func(c *ui.Context, k Ink) {
				if act != nil {
					// .fr-way-act: right-aligned, wrapping at 340, 6 apart.
					ui.Row(c).MaxWidth(340).Wrap().Gap(6).AlignItems(ui.Center).Justify(ui.End).Children(act)
				}
			}})
		}
		if st != nil && st.Status == "offline" {
			way("Magpie is installed but not running.", "", func() { press("Start Magpie", st.Setup.ServeLine) })
		}
		lines := subscriptionLines(st)
		does := "Sign in with the plan you already pay for. A browser page opens; come back here when it says you are signed in."
		if len(lines) == 0 {
			does = "Install Claude Code or Codex above first, or install Magpie."
		}
		way("Claude or ChatGPT subscription", does, func() {
			for _, l := range lines {
				press(l.name, l.line)
			}
		})
		needs := func() {
			ui.Text(c, "Needs Magpie on this computer.").Font(Mono).FontSize(11.5).LineHeight(1.45).TextColor(k.Ink).NoWrap()
			if st != nil && st.Status == "absent" {
				press("Install Magpie", st.Setup.InstallLine)
			}
		}
		g := &s.modelGuide
		absent := st == nil || st.Status == "absent"
		if g.magpieOn() {
			way("API key", "In Magpie’s settings choose Providers › Add, pick the vendor and paste its key there. Magpie keeps it; it never passes through a terminal or Cookrew.", func() {
				if absent {
					needs()
					return
				}
				frFix(c, k, "Open Magpie settings", "Open Magpie settings", g.pageBusy, s.openMagpieSettings)
			})
			if !absent {
				s.cloudModelsRow(c, k, w)
			}
			if g.remoteOn() || g.live == nil {
				var act func()
				if absent {
					act = needs
				}
				way("Another computer’s Magpie", "Use the accounts, quota and routing groups of a Magpie on another of your computers, over an encrypted link: see Your computers. Nobody copies or types a key.", act)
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
