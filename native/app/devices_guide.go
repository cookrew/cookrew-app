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
	// The switches are the machine's, for every door; the other computers' Magpie and the
	// cloud's models are the account's (readModelPeers and readCloudModels ask for themselves).
	src, ok := s.src.(source.MagpieSwitches)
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
	src, ok := s.src.(source.MagpieSwitches)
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
		routeLineBtn(c, k, label, w, !on, g.cloudBusy, func() {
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
				routeBad(c, k, usage.Why, w)
			}
		default:
			used, limit := usage.Value.UsedCredit, usage.Value.DailyCredit
			guideText(c, k, fmt.Sprintf("Today: ¥%.2f of ¥%.2f", used/1e6, limit/1e6), w)
			if usage.Value.Paused {
				routeBad(c, k, "Cookrew Cloud has given out everyone’s allowance for today. It is back after midnight, China time.", w)
			} else if limit > 0 && used >= limit {
				routeBad(c, k, "You have used today’s allowance. It is back after midnight, China time.", w)
			}
		}
	}
	if g.cloudProblem != "" {
		routeBad(c, k, g.cloudProblem, w)
	}
}

func modelInstallLines(d source.ModelDesktop) []accountLine {
	switch d.OS {
	case "win32":
		// shared/windows-lines.ts: PowerShell's, and they run the same from cmd but for Magpie's.
		cpu := "amd64"
		if d.Arch == "arm64" {
			cpu = "arm64"
		}
		return []accountLine{
			{"Magpie (in PowerShell)", `New-Item -ItemType Directory -Force "$HOME\.local\bin" | Out-Null; curl.exe -fL https://github.com/yetone/magpie-releases/releases/latest/download/magpie-windows-` + cpu + `.exe -o "$HOME\.local\bin\magpie.exe"`},
			{"Claude Code", `powershell -NoProfile -Command "irm https://claude.ai/install.ps1 | iex"`},
			{"Codex", `powershell -NoProfile -Command "irm https://chatgpt.com/codex/install.ps1 | iex"`},
		}
	case "darwin", "linux":
	default:
		return nil
	}
	// Magpie first: without it a computer can neither use another's models nor give its own.
	magpie := accountLine{"Magpie", magpieInstallLine}
	claude := accountLine{"Claude Code", "curl -fsSL https://claude.ai/install.sh | bash"}
	codex := accountLine{name: "Codex"}
	cpu := map[string]string{"x64": "x86_64", "arm64": "aarch64"}[d.Arch]
	os := map[string]string{"darwin": "apple-darwin", "linux": "unknown-linux-musl"}[d.OS]
	if cpu != "" {
		name := "codex-" + cpu + "-" + os
		codex.line = fmt.Sprintf("mkdir -p ~/.local/bin && curl -fsSL https://github.com/openai/codex/releases/latest/download/%s.tar.gz | tar -xz -C ~/.local/bin && mv ~/.local/bin/%s ~/.local/bin/codex", name, name)
	}
	return []accountLine{magpie, claude, codex}
}

// magpieInstallLine is main/route/setup.ts · INSTALL_LINE, for another computer of the account.
const magpieInstallLine = "curl -fsSL https://usemagpie.ai/install.sh | sh"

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
		ui.Column(c).Width(w).Padding(10, 12).Gap(4).Border(1, k.Rule).Radius(k.R(8)).Label(title).Children(func() {
			ui.Row(c).Width(iw).Children(func() {
				up(ui.Text(c, title).Font(Mono).FontSize(13).FontWeight(700).LineHeight(1.45).TextColor(k.Ink).Shrink(1).MinWidth(0))
				if done {
					up(ui.Text(c, " ✓").Font(Mono).FontSize(13).FontWeight(700).LineHeight(1.45).TextColor(ui.Hex("#2e9e5b")).NoWrap().Shrink(0))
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
		ui.Row(c).MaxWidth(iw).MinHeight(18.85).AlignItems(ui.End).Children(func() {
			weight := 400
			if bold {
				weight = 700
			}
			up(ui.Text(c, name).Font(Mono).FontSize(13).FontWeight(weight).LineHeight(1.45).TextColor(k.Ink).Shrink(1).MinWidth(0))
			if note != "" {
				upAt(ui.Text(c, note).Font(Mono).FontSize(13.0/1.2).LineHeight(1.45).TextColor(k.Muted).NoWrap().Shrink(0), 0, 0, 0, 7.8)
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
			routeBad(c, k, g.peerProblem, w)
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
								ui.Box(c).Absolute().Left(4).Top(7).Size(5, 5).Radius(k.R(2.5)).Border(1, k.Ink)
							})
							draw()
						})
					}
					item(func() { named("This computer", true, "") })
					// Not read is not none: the reason, never "no other computer" (L548).
					if why := list.Unread(); why != "" && signedIn {
						item(func() { routeBad(c, k, why, iw-18) })
					} else if len(peers) == 0 {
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
			step("2 · Put an agent on each", "Run Magpie’s line and one agent’s on that computer, in any terminal. Magpie carries the model between your computers. Nothing in them is a key.", false, "", func() {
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
								// .cr-devices-line: the line whole, on as many rows as it takes (what a person is asked to
								// run is read before it is copied), its Copy beside it.
								ui.Row(c).Width(iw).MinHeight(24).Gap(6).AlignItems(ui.Center).Children(func() {
									up(ui.Text(c, line.line).Font(Mono).FontSize(11).LineHeight(1.45).TextColor(k.Ink).Grow(1).Shrink(1).MinWidth(0))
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
				if st != nil && st.Status == "absent" && st.Setup.InstallLine != "" {
					// Signed in to Claude Code alone, this computer has nothing the others can use.
					small("To share a model from this computer, or use another’s here, it needs Magpie.", k.Ink)
					label, line := "Install Magpie", st.Setup.InstallLine
					if running := s.runningLabel(line); running != "" {
						label = running
					}
					routeBtn(c, k, label, false, s.setupRun != nil && s.setupRun.running, func() { s.runSetupLine(line) }).Label("Install Magpie to share")
				}
			})
			block = ""
			if !g.remoteOn() {
				block = "Turn on Magpie and Magpie remote in Launch settings, here and on the computer that has the model."
			}
			step("4 · Use it from the others", "Each other computer that is online connects by itself while Magpie remote is on, with a key of its own and a daily cap; nobody copies a key. One you stop using stays stopped until you press Use its Magpie.", used, block, func() {
				for _, d := range peers {
					// .cr-devices-use: the computer on the left, its press on the right.
					// Where they do not fit on one row the name has a row to itself and the rest stands under it.
					as := ""
					if d.ProviderID != nil {
						as = "In use · models as " + *d.ProviderID + "/…"
					}
					taken := wordsWidth(c, d.Name, Mono, 13, 700) + 7.8 + 50 + wordsWidth(c, as, Mono, 13.0/1.2, 0) + 6 + 130
					stacked := iw < frRowNarrowW || taken > iw
					row := ui.Row(c).Width(iw).MinHeight(24).AlignItems(ui.Center)
					if stacked {
						row.Wrap().Gap(4)
					}
					row.Children(func() {
						who := ui.Box(c).Grow(1).MinWidth(0)
						if stacked {
							who.MinWidth(iw) // a width alone still gave way to what stands beside it
						}
						who.Children(func() { named(d.Name, true, online(d)) })
						if d.ProviderID != nil {
							upAt(ui.Text(c, as).Font(Mono).FontSize(13.0/1.2).LineHeight(1.45).TextColor(k.Muted).MaxWidth(iw-6), 0, 6, 0, 0)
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
						routeBad(c, k, problem, iw)
					} else if d.ProviderID == nil && d.Note != "" && g.remoteOn() {
						small(d.Note, k.Muted)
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
		ui.Column(c).Size(pw, ph).Padding(10, 12, 12, 12).Gap(8).Border(2, k.Rule).Background(k.Card).Shadow(6, 6, 0, 0, k.shadow(routeAmber)).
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
				routeClose(c, k, "Close", closeSheet)
			})
			switch {
			case g.pageProblem != "":
				// .cr-magpie-note.cr-routing-bad: margin 12px 4px, padding 2px 8px, the button inline after a space.
				ui.Row(c).Margin(12, 4, 12, 4).Padding(2, 8).Gap(8).AlignItems(ui.Center).Children(func() {
					ui.Text(c, g.pageProblem).Font(Mono).FontSize(12.5).TextColor(k.legible(routeRose)).Wrap().MaxWidth(inner - 120)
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
