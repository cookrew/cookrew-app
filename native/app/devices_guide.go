package app

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

type modelGuide struct {
	live                  *source.MagpieLive
	liveBusy              bool
	liveProblem           string
	peers                 *source.ModelDesktops
	peerRead, peerSettled uint64
	peerProblem           string
	busy                  map[string]bool
	problems              map[string]string
	copied                string
	cloud                 *source.CloudModels
	cloudBusy             bool
	cloudProblem          string
	page, pageProblem     string
	// sheetOpen is the Magpie sheet (MagpieSheet.tsx): asking while pageBusy,
	// failed with pageProblem, open on page.
	sheetOpen bool
	pageBusy  bool
}

func (g *modelGuide) magpieOn() bool {
	return g.live == nil || g.live.Values == nil || g.live.Values.Magpie
}
func (g *modelGuide) remoteOn() bool {
	return g.live != nil && g.live.Values != nil && g.live.Values.Magpie && g.live.Values.MagpieRemote
}

func (s *Store) readModelGuide() {
	src, ok := s.src.(source.MagpieGuide)
	if !ok {
		return
	}
	s.readModelPeers()
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		live, err := src.MagpieLive(ctx)
		s.update(func() {
			if err == nil && !s.modelGuide.liveBusy {
				s.modelGuide.live = live
			}
		})
	}()
	s.readCloudModels()
}

func (s *Store) readModelPeers() {
	src, ok := s.src.(source.MagpieGuide)
	if !ok {
		return
	}
	g := &s.modelGuide
	g.peerRead++
	seq := g.peerRead
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		peers, err := src.ModelDesktops(ctx)
		s.update(func() {
			if seq <= g.peerSettled {
				return
			}
			g.peerSettled = seq
			if err != nil || peers == nil || peers.Desktops == nil {
				g.peerProblem = "That did not go through. Try again."
				return
			}
			g.peers, g.peerProblem = peers, ""
		})
	}()
}

func (s *Store) useModelPeer(d source.ModelDesktop, on bool) {
	g := &s.modelGuide
	src, ok := s.src.(source.MagpieGuide)
	if !ok || g.busy[d.ID] || (on && (!g.remoteOn() || !d.Online)) {
		return
	}
	if g.busy == nil {
		g.busy = map[string]bool{}
		g.problems = map[string]string{}
	}
	g.busy[d.ID] = true
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 45*time.Second)
		defer cancel()
		err := src.UseModelDesktop(ctx, d, on)
		s.update(func() {
			delete(g.busy, d.ID)
			delete(g.problems, d.ID)
			if err != nil {
				g.problems[d.ID] = err.Error()
			}
			s.readModelPeers()
			s.readRoute()
		})
	}()
}

func (s *Store) changeMagpieSwitch(name string, on bool) {
	g := &s.modelGuide
	src, ok := s.src.(source.MagpieGuide)
	if !ok || g.liveBusy {
		return
	}
	g.liveBusy, g.liveProblem = true, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
		defer cancel()
		err := src.SetMagpieLive(ctx, name, on)
		live, readErr := src.MagpieLive(ctx)
		s.update(func() {
			g.liveBusy = false
			if readErr == nil {
				g.live = live
			}
			if err != nil {
				g.liveProblem = err.Error()
			}
			s.readRoute()
			s.readModelPeers()
			s.readCloudModels()
		})
	}()
}

// magpieSwitches is MagpieSwitches.tsx's guide variant (first-run.css · .mg-switches):
// two page checkboxes with their notes, Magpie's settings, and the line that
// says both apply at once.
func (s *Store) magpieSwitches(c *ui.Context, k Ink, w float32, installed bool) {
	g := &s.modelGuide
	if g.live == nil || g.live.Values == nil {
		return
	}
	ui.Column(c).Width(w).Gap(10).Children(func() {
		check := func(name, label, note string, checked, blocked bool) {
			pinned := slices.Contains(g.live.Pinned, name)
			disabled := g.liveBusy || blocked || pinned
			// .fr-check.mg-check: the box 3 down, 10 from the words.
			row := ui.Row(c).Width(w).Gap(10).AlignItems(ui.Start).Label(label).Children(func() {
				p4Checkbox(c, k, checked).Margin(3, 0, 0, 0)
				// One up: MyGo sets JetBrains Mono a pixel lower in its line than Chrome.
				ui.Column(c).Grow(1).MinWidth(0).Margin(-1, 0, 1, 0).Children(func() {
					ui.Text(c, label).Font(Mono).FontSize(13).LineHeight(1.45).TextColor(k.Ink).Wrap().FillWidth()
					ui.Text(c, note).Font(Mono).FontSize(11).LineHeight(1.45).TextColor(k.Dim).Wrap().FillWidth()
					if pinned {
						env := "COOKREW_MAGPIE"
						if name == "magpieRemote" {
							env = "COOKREW_MAGPIE_REMOTE"
						}
						ui.Text(c, "Set by "+env+" when Cookrew started.").Font(Mono).FontSize(11).LineHeight(1.45).TextColor(k.Ink).Wrap().FillWidth()
					}
				})
			})
			if disabled {
				row.Opacity(0.5)
			} else {
				row.OnClick(func() { s.changeMagpieSwitch(name, !checked) })
			}
		}
		check("magpie", "Use Magpie", "Route agents’ models through Magpie: one place for every subscription, API key and routing group. Off: every agent runs on its own sign-in, and Cookrew shows no Magpie way in.", g.magpieOn(), false)
		remoteNote := "Connect a Magpie running on another computer you own and use its accounts, or share this one with your devices, each with its own key and daily cap."
		if !g.magpieOn() {
			remoteNote = "Turn on Magpie first."
		}
		check("magpieRemote", "Use another computer’s Magpie (Magpie remote)", remoteNote, g.magpieOn() && g.remoteOn(), !g.magpieOn())
		if g.magpieOn() {
			// .mg-configure: the button, and its note wrapped under it when it does not fit beside.
			ui.Row(c).Width(w).Wrap().Gap(10).AlignItems(ui.Center).Children(func() {
				label := "Open Magpie settings"
				if g.pageBusy {
					label = "Opening…"
				}
				frFix(c, k, label, "Open Magpie settings", !installed || g.pageBusy, s.openMagpieSettings)
				note := "Magpie’s own settings page opens in a browser card here: accounts, keys, routing groups and Remote magpie."
				if !installed {
					note = "Magpie is not installed yet."
				}
				ui.Text(c, note).Font(Mono).FontSize(13.0/1.2).LineHeight(1.45).TextColor(k.Ink).Wrap().Width(w).Margin(-1, 0, 1, 0)
			})
		}
		ui.Text(c, "Applies at once: the next agent and this screen follow it.").Font(Mono).FontSize(11.5).LineHeight(1.45).TextColor(k.Muted).Wrap().Width(w).Margin(-1, 0, 1, 0)
		if g.liveProblem != "" {
			ui.Text(c, g.liveProblem).Font(Mono).FontSize(12).LineHeight(1.45).TextColor(ui.Hex("#b3392f")).Wrap().Width(w)
		}
	})
}

var magpieBarePage = regexp.MustCompile(`^http://127\.0\.0\.1:[0-9]{2,5}/$`)

func (s *Store) openMagpieSettings() {
	g := &s.modelGuide
	src, hasGuide := s.src.(source.MagpieGuide)
	nodes, hasNodes := s.src.(source.Nodes)
	makers, hasMakers := s.src.(source.Makers)
	if g.pageBusy {
		return
	}
	// The sheet opens at once and says how the asking went (MagpieSheet.tsx).
	g.sheetOpen, g.page = true, ""
	if !hasGuide || !hasNodes || !hasMakers {
		g.pageProblem = magpieSheetNoDesktop
		return
	}
	if s.Workspace == nil {
		g.pageProblem = "Could not open Magpie’s settings."
		return
	}
	workspace := s.List.ActiveID
	cards := slices.Clone(s.Workspace.Nodes)
	g.pageBusy, g.pageProblem = true, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
		defer cancel()
		offered := make([]string, 0)
		right := float32(0)
		for _, card := range cards {
			if card.Kind == "browser" && card.Name == "Magpie" {
				offered = append(offered, card.ID)
			}
			right = max(right, card.Position.X+card.Size.Width)
		}
		for _, card := range cards {
			if card.Kind == "browser" && card.Name != "Magpie" {
				offered = append(offered, card.ID)
			}
		}
		a, err := src.OpenMagpiePage(ctx, offered[:min(2000, len(offered))])
		problem := "Could not open Magpie’s settings."
		if err == nil && a != nil {
			if a.Why != "" {
				problem = a.Why
			}
			if a.OK && a.CardID != "" && magpieBarePage.MatchString(a.URL) {
				i := slices.IndexFunc(cards, func(card Card) bool { return card.ID == a.CardID && card.Kind == "browser" })
				if !a.Fresh && i >= 0 {
					card := cards[i]
					patch := map[string]any{"url": a.URL}
					if len(card.Tabs) > 0 {
						at := slices.IndexFunc(card.Tabs, func(t CardTab) bool { return t.ID == card.ActiveTabID })
						if at < 0 {
							at = 0
						}
						tabs := slices.Clone(card.Tabs)
						tabs[at].URL = a.URL
						patch["tabs"] = tabs
					}
					err = nodes.UpdateNode(ctx, a.CardID, patch)
				} else {
					_, err = makers.AddNode(ctx, map[string]any{"id": a.CardID, "kind": "browser", "name": "Magpie", "url": a.URL,
						"position": map[string]float32{"x": right + 110, "y": 0}, "size": map[string]int{"width": 1040, "height": 720}})
				}
				if err == nil {
					problem = ""
				}
			}
		}
		s.update(func() {
			g.pageBusy = false
			// Closed while it asked: what it found is not shown.
			if !g.sheetOpen {
				return
			}
			g.pageProblem = problem
			if problem != "" || s.Workspace == nil || s.List.ActiveID != workspace {
				return
			}
			// The daemon pushes workspace and fleet changes after the card update.
			g.page = a.CardID
		})
	}()
}

func (s *Store) readCloudModels() {
	src, ok := s.src.(source.MagpieGuide)
	if !ok || s.modelGuide.cloudBusy {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		st, err := src.CloudModels(ctx)
		s.update(func() {
			if err == nil && !s.modelGuide.cloudBusy {
				s.modelGuide.cloud = st
			}
		})
	}()
}

func (s *Store) cloudModelsRow(c *ui.Context, k Ink, w float32) {
	g := &s.modelGuide
	if g.cloud == nil || g.cloud.On == nil {
		return
	}
	on := *g.cloud.On
	guideWay(c, k, w, "Cookrew Cloud", "DeepSeek, free daily allowance", func() {
		label := "Use Cookrew Cloud models (DeepSeek, free daily allowance)"
		if on {
			label = "Turn off"
		}
		if g.cloudBusy {
			if on {
				label = "Turning off…"
			} else {
				label = "Turning on…"
			}
		}
		routeBtn(c, k, label, !on, g.cloudBusy, func() {
			src, ok := s.src.(source.MagpieGuide)
			if !ok || g.cloudBusy {
				return
			}
			g.cloudBusy, g.cloudProblem = true, ""
			go func() {
				ctx, cancel := context.WithTimeout(s.ctx, 45*time.Second)
				defer cancel()
				err := src.SetCloudModels(ctx, !on)
				st, readErr := src.CloudModels(ctx)
				s.update(func() {
					g.cloudBusy = false
					if readErr == nil {
						g.cloud = st
					}
					if err != nil {
						g.cloudProblem = err.Error()
					}
					s.readRoute()
				})
			}()
		})
	})
	if on {
		if len(g.cloud.Models) > 0 {
			guideText(c, k, "Models: "+strings.Join(g.cloud.Models, ", "), w)
		}
		usage := g.cloud.Usage
		switch {
		case usage == nil:
			guideText(c, k, "Today’s use is not known yet.", w)
		case !usage.OK:
			if usage.Why != "" {
				routeBad(c, usage.Why, w)
			}
		default:
			used, limit := usage.Value.UsedCredit, usage.Value.DailyCredit
			guideText(c, k, fmt.Sprintf("Today: ¥%.2f of ¥%.2f", used/1e6, limit/1e6), w)
			if usage.Value.Paused {
				routeBad(c, "Cookrew Cloud has given out everyone’s allowance for today. It is back after midnight, China time.", w)
			} else if limit > 0 && used >= limit {
				routeBad(c, "You have used today’s allowance. It is back after midnight, China time.", w)
			}
		}
	}
	if g.cloudProblem != "" {
		routeBad(c, g.cloudProblem, w)
	}
}

func modelInstallLines(d source.ModelDesktop) []accountLine {
	switch d.OS {
	case "win32":
		return []accountLine{{"Claude Code", ""}, {"Codex", ""}}
	case "darwin", "linux":
	default:
		return nil
	}
	claude := accountLine{"Claude Code", "curl -fsSL https://claude.ai/install.sh | bash"}
	codex := accountLine{name: "Codex"}
	cpu := map[string]string{"x64": "x86_64", "arm64": "aarch64"}[d.Arch]
	os := map[string]string{"darwin": "apple-darwin", "linux": "unknown-linux-musl"}[d.OS]
	if cpu != "" {
		name := "codex-" + cpu + "-" + os
		codex.line = fmt.Sprintf("mkdir -p ~/.local/bin && curl -fsSL https://github.com/openai/codex/releases/latest/download/%s.tar.gz | tar -xz -C ~/.local/bin && mv ~/.local/bin/%s ~/.local/bin/codex", name, name)
	}
	return []accountLine{claude, codex}
}

// devicesGuide can be mounted in another settings surface using the same store.
// devicesGuide is DevicesGuide.tsx (devices-guide.css): Your computers' four
// steps, each a rounded box, under the routing panel's segment head.
func (s *Store) devicesGuide(c *ui.Context, k Ink, w float32, modelHint string) {
	_, desktop := s.src.(source.MagpieGuide)
	g := &s.modelGuide
	if !desktop || !g.magpieOn() {
		return
	}
	list := g.peers
	var peers []source.ModelDesktop
	if list != nil {
		peers = list.Desktops
	}
	signedIn := list != nil && list.SignedIn
	used := slices.ContainsFunc(peers, func(d source.ModelDesktop) bool { return d.ProviderID != nil })
	st := s.accountRoute()
	hidden := st != nil && (st.Withheld.EndpointInventory || st.Withheld.ProviderData)
	modelHere := st != nil && !hidden && st.Status == "online" && len(st.Models) > 0
	iw := w - 26 // inside a step: its padding 12 and its 1px line on each side
	// One up: MyGo sets JetBrains Mono a pixel lower in its line than Chrome.
	up := func(e ui.Element) ui.Element { return e.Margin(-1, 0, 1, 0) }
	// upAt is up with margins of its own around it.
	upAt := func(e ui.Element, top, right, bottom, left float32) ui.Element {
		return e.Margin(top-1, right, bottom+1, left)
	}
	small := func(text string, color ui.Color) {
		up(ui.Text(c, text).Font(Mono).FontSize(13.0 / 1.2).LineHeight(1.45).TextColor(color).Wrap().Width(iw))
	}
	// small.cr-routing-bad inside a step: the step's muted, the bad line's padding.
	blocked := func(text string) {
		up(ui.Text(c, text).Font(Mono).FontSize(11.5).LineHeight(1.45).TextColor(k.Muted).Wrap().Width(iw).Padding(2, 8))
	}
	step := func(title, does string, done bool, block string, body func()) {
		// .cr-devices-step: padding 10px 12px inside a 1px line (MyGo draws it outside the padding), rounded 8, its parts 4 apart.
		ui.Column(c).Width(w).Padding(10, 12).Gap(4).Border(1, k.Rule).Radius(8).Label(title).Children(func() {
			ui.Row(c).Children(func() {
				up(ui.Text(c, title).Font(Mono).FontSize(13).FontWeight(700).LineHeight(1.45).TextColor(k.Ink).NoWrap())
				if done {
					up(ui.Text(c, " ✓").Font(Mono).FontSize(13).FontWeight(700).LineHeight(1.45).TextColor(ui.Hex("#2e9e5b")).NoWrap())
				}
			})
			small(does, k.Muted)
			if block != "" {
				blocked(block)
			}
			body()
		})
	}
	online := func(d source.ModelDesktop) string {
		if d.Online {
			return "online"
		}
		return "offline"
	}
	// A name and, after a space, what state it is in (b + small on one 13px line).
	named := func(name string, bold bool, note string) {
		ui.Row(c).Height(18.85).AlignItems(ui.End).Children(func() {
			weight := 400
			if bold {
				weight = 700
			}
			up(ui.Text(c, name).Font(Mono).FontSize(13).FontWeight(weight).LineHeight(1.45).TextColor(k.Ink).NoWrap())
			if note != "" {
				upAt(ui.Text(c, note).Font(Mono).FontSize(13.0/1.2).LineHeight(1.45).TextColor(k.Muted).NoWrap(), 0, 0, 0, 7.8)
			}
		})
	}
	ui.Column(c).Width(w).Margin(14, 0, 14, 0).Label("Your computers").Children(func() {
		// .cr-routing-seg: pixel caps, 10 above and 4 under; the grid's 8 between its parts.
		ui.Text(c, Caps("Your computers")).Font(Mono).FontSize(8.5).LineHeight(1.45).LetterSpacing(1.02).TextColor(k.InkSoft).NoWrap().Margin(9, 0, 5, 0)
		// p.small: its 13px margins, and the grid's 8 on either side.
		upAt(ui.Text(c, "Log into a model on one computer. Every other computer of yours uses it, through an encrypted link only your computers can read.").
			Font(Mono).FontSize(13).LineHeight(1.45).TextColor(k.Ink).Wrap().Width(w), 21, 0, 21, 0)
		if g.peerProblem != "" {
			routeBad(c, g.peerProblem, w)
		}
		ui.Column(c).Width(w).Gap(12).Children(func() {
			block := ""
			if !signedIn {
				block = "Sign in first: your computers find each other through your account."
			}
			step("1 · Add your computers", "Sign in to the same account on each one. Add a computer gives a one-time code to type on the new one.", signedIn && len(peers) > 0, block, func() {
				// .cr-devices-list: a nested list, its markers hollow, 18 in, 2 above and under.
				ui.Column(c).Width(iw).Margin(2, 0, 2, 0).Children(func() {
					item := func(draw func()) {
						ui.Row(c).Width(iw).Children(func() {
							ui.Box(c).Size(18, 18.85).Children(func() {
								ui.Box(c).Absolute().Left(4).Top(7).Size(5, 5).Radius(2.5).Border(1, k.Ink)
							})
							draw()
						})
					}
					item(func() { named("This computer", true, "") })
					if len(peers) == 0 {
						item(func() { small("No other computer on this account yet.", k.Muted) })
					}
					for _, d := range peers {
						item(func() { named(d.Name, false, online(d)) })
					}
				})
				label := "Sign in"
				if signedIn {
					label = "Add a computer"
				}
				// The account sheet's Devices tab, where a computer is added (requestAccountSheet('devices')).
				routeBtn(c, k, label, false, false, func() { s.openAccountTab(tabDevices) }).Width(iw)
			})
			step("2 · Put an agent on each", "Run one of these on that computer, in any terminal. Nothing in them is a key.", false, "", func() {
				for _, d := range peers {
					// .cr-devices-agents: 4 more above, its lines 2 apart.
					ui.Column(c).Width(iw).Margin(4, 0, 0, 0).Gap(2).Children(func() {
						named(d.Name, true, "")
						for _, line := range modelInstallLines(d) {
							if line.line == "" {
								named(line.name, false, "Install it by hand on this system.")
								continue
							}
							ui.Column(c).Width(iw).Children(func() {
								ui.Row(c).Height(18.85).AlignItems(ui.End).Children(func() {
									up(ui.Text(c, line.name).Font(Mono).FontSize(13.0 / 1.2).LineHeight(1.45).TextColor(k.Muted).NoWrap())
								})
								// .cr-devices-line: the line on one row, clipped, its Copy beside it.
								ui.Row(c).Width(iw).Height(24).Gap(6).AlignItems(ui.Center).Children(func() {
									ui.Box(c).Grow(1).MinWidth(0).Clip().Children(func() {
										up(ui.Text(c, line.line).Font(Mono).FontSize(11).LineHeight(1.45).TextColor(k.Ink).NoWrap())
									})
									label := "Copy"
									copyID := d.ID + "/" + line.name
									if g.copied == copyID {
										label = "Copied"
									}
									routeBtn(c, k, label, false, false, func() {
										c.WriteClipboardThen(line.line, func(err error) {
											if err == nil {
												g.copied = copyID
											}
										})
									})
								})
							})
						}
					})
				}
			})
			step("3 · Log into a model on one computer", "Pick one computer, usually the one that is always on, and connect an AI account there. The others do not need one.", modelHere || used, "", func() {
				if hidden {
					small("Model availability is hidden on this device.", k.Muted)
				}
				small(modelHint, k.Muted)
			})
			block = ""
			if !g.remoteOn() {
				block = "Turn on Magpie and Magpie remote in Launch settings, here and on the computer that has the model."
			}
			step("4 · Use it from the others", "On each other computer, press Use its Magpie. It asks that computer for a key of its own, with a daily cap; nobody copies a key.", used, block, func() {
				for _, d := range peers {
					// .cr-devices-use: the computer on the left, its press on the right.
					ui.Row(c).Width(iw).MinHeight(24).AlignItems(ui.Center).Children(func() {
						ui.Box(c).Grow(1).Children(func() { named(d.Name, true, online(d)) })
						if d.ProviderID != nil {
							upAt(ui.Text(c, "In use · models as "+*d.ProviderID+"/…").Font(Mono).FontSize(13.0/1.2).LineHeight(1.45).TextColor(k.Muted).NoWrap(), 0, 6, 0, 0)
							routeBtn(c, k, "Stop using", false, g.busy[d.ID], func() { s.useModelPeer(d, false) })
						} else {
							label := "Use its Magpie"
							if g.busy[d.ID] {
								label = "Connecting…"
							}
							routeBtn(c, k, label, true, g.busy[d.ID] || !g.remoteOn() || !d.Online, func() { s.useModelPeer(d, true) })
						}
					})
					if problem := g.problems[d.ID]; problem != "" {
						routeBad(c, problem, iw)
					}
				}
				if list != nil && list.Forwarder == nil {
					blocked("Another program holds port 3428 on this computer, so other computers’ Magpies cannot be used until it is free.")
				}
				if list != nil && !list.Sealed && used {
					small("This computer has no keychain, so the key from the other computer is kept in a file only you can read, not encrypted.", k.Muted)
				}
			})
		})
	})
}

// SHEET_COPY (MagpieSheet.tsx).
const (
	magpieSheetSub       = "accounts · keys · routing groups · Magpie remote"
	magpieSheetAsking    = "Starting Magpie’s page…"
	magpieSheetNoDesktop = "Magpie’s settings open from the desktop app."
)

// magpieSettingsView is MagpieSheet.tsx over routing-panel.css · .cr-magpie-*:
// the head, then what the asking came to. This app shows Magpie's page as the
// cast of the card main signed in, where the renderer has a webview.
func (s *Store) magpieSettingsView(c *ui.Context, k Ink, w, h float32) {
	g := &s.modelGuide
	id := g.page
	closeSheet := func() {
		g.sheetOpen, g.page, g.pageProblem = false, "", ""
		s.closeCast()
		s.readRoute()
		s.readCloudModels()
	}
	if c.Shortcut(0, ui.KeyEscape) {
		closeSheet()
		return
	}
	// .gs-scrim pads 20; the panel is min(1240, 100%) by min(900, 100%).
	pw, ph := min(w-40, 1240), min(h-40, 900)
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(125).Background(ui.RGB(45, 42, 32).Alpha(.35)).
		AlignItems(ui.Center).Justify(ui.Center).OnClick(closeSheet).Children(func() {
		ui.Column(c).Size(pw, ph).Padding(10, 12, 12, 12).Gap(8).Border(2, k.Rule).Background(k.Card).Shadow(6, 6, 0, 0, routeAmber).
			Label("Magpie").OnClick(func() {}).Children(func() {
			inner := pw - 28
			ui.Row(c).Width(inner).Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Text(c, "MAGPIE").Font(Mono).FontSize(11).FontWeight(700).LetterSpacing(1.1).TextColor(k.Ink).NoWrap()
				if w > 700 {
					ui.Text(c, magpieSheetSub).Font(Sans).FontSize(11.5).TextColor(k.Ink).Opacity(.7).NoWrap()
				}
				ui.Box(c).Grow(1)
				routeBtn(c, k, "Reload", false, id == "", func() { s.openMagpieSettings() })
				routeBtn(c, k, "Open as a card", false, false, func() {
					closeSheet()
					if id == "" {
						return
					}
					if s.firstShowing() {
						s.first.away = true
					}
					if s.routing != nil {
						s.routing.open = false
					}
					s.launch = nil
					s.openItem(id)
				})
				routeBtn(c, k, "✕", false, false, closeSheet).Label("Close")
			})
			switch {
			case g.pageProblem != "":
				// .cr-magpie-note.cr-routing-bad: margin 12px 4px, padding 2px 8px, the button inline after a space.
				ui.Row(c).Margin(12, 4, 12, 4).Padding(2, 8).Gap(8).AlignItems(ui.Center).Children(func() {
					ui.Text(c, g.pageProblem).Font(Mono).FontSize(12.5).TextColor(routeRose).Wrap().MaxWidth(inner - 120)
					routeBtn(c, k, "Try again", false, false, func() { s.openMagpieSettings() })
				})
			case id == "":
				ui.Text(c, magpieSheetAsking).Font(Sans).FontSize(12.5).TextColor(k.Ink).Margin(12, 4, 12, 4)
			default:
				vh := ph - 4 - 22 - 24 - 8
				ui.Box(c).Size(inner, vh).Border(2, k.Rule).Children(func() {
					v := s.castOf(id)
					v.view(c, k, "Magpie’s page", inner-4, vh-4)
				})
			}
		})
	})
}
