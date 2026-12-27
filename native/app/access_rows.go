package app

import (
	"context"
	"net/url"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

const endpointFailed = "That could not be saved. Try again."

type accessRows struct {
	state                *source.AccessState
	form                 *source.EndpointForm
	editing, busy        bool
	read                 uint64
	problem, field, note string
	focus                string
}

func (s *Store) readAccess() {
	a := &s.access
	src, ok := s.src.(source.EndpointAccess)
	if !ok || a.busy {
		return
	}
	a.read++
	read := a.read
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		state, err := src.AccessState(ctx)
		s.update(func() {
			if a.read == read && err == nil && state != nil {
				a.state = state
				s.syncAccountNudge()
			}
		})
	}()
}

func (a *accessRows) closeForm() {
	if a.form != nil {
		a.form.Key = ""
	}
	a.form, a.editing, a.problem, a.field, a.focus = nil, false, "", "", ""
}

func (s *Store) changeAccess(save bool) {
	a := &s.access
	src, ok := s.src.(source.EndpointAccess)
	if !ok || a.busy || (save && a.form == nil) {
		return
	}
	var form source.EndpointForm
	current := a.form
	if save {
		form = *current
	}
	a.busy, a.problem, a.field = true, "", ""
	a.read++
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 45*time.Second)
		defer cancel()
		var answer *source.AccessAnswer
		var err error
		if save {
			answer, err = src.AccessSave(ctx, form)
			form.Key = ""
		} else {
			var state *source.AccessState
			state, err = src.AccessClear(ctx)
			answer = &source.AccessAnswer{OK: state != nil, State: state}
		}
		s.update(func() {
			a.busy = false
			if err != nil || answer == nil || !answer.OK || answer.State == nil {
				if a.form != current {
					return
				}
				a.problem = endpointFailed
				if answer != nil && answer.Why != "" {
					a.problem, a.field, a.focus = answer.Why, answer.Field, answer.Field
				}
				return
			}
			a.state, a.note = answer.State, ""
			if answer.Moved {
				a.note = "Agents already running were on the old address, and can no longer read the key. Close them and start new ones."
			}
			a.closeForm()
			s.syncAccountNudge()
			if s.firstShowing() {
				s.checkComputer()
			} else {
				s.readRoute()
			}
		})
	}()
}

func guideText(c *ui.Context, k Ink, text string, w float32) {
	ui.Text(c, text).Font(Sans).FontSize(12).TextColor(k.Muted).Width(w).Wrap()
}

func guideHeading(c *ui.Context, k Ink, title string) {
	ui.Text(c, title).Font(Sans).FontSize(14).Bold().TextColor(k.Ink)
}

func (s *Store) accessRowsView(c *ui.Context, k Ink, w float32, bare bool) {
	a := &s.access
	if a.state == nil || (!bare && a.state.Active == nil) {
		return
	}
	ui.Column(c).Width(w).Gap(8).Children(func() {
		if !bare {
			guideHeading(c, k, "No Claude or Codex account?")
		}
		if active := a.state.Active; active != nil {
			ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Column(c).Grow(1).MinWidth(0).Gap(3).Children(func() {
					guideHeading(c, k, "Your agents use "+active.Host)
					guideText(c, k, active.Model+" · "+strings.Join(active.Tools, " or "), w-180)
				})
				routeBtn(c, k, "Edit", false, a.busy, func() {
					a.closeForm()
					s.readAccess()
					a.form = &source.EndpointForm{Protocol: active.Protocol, BaseURL: active.BaseURL, Model: active.Model, Simple: active.Simple}
					a.editing = true
				})
				routeBtn(c, k, "Remove", false, a.busy, func() { s.changeAccess(false) })
			})
		} else {
			// .fr-access-row: the way in on the left, its button on the right, a hairline between.
			for _, row := range a.state.Rows {
				s.frRow(c, k, w, frRowData{bare: true, name: row.Title, does: row.Does, button: func(c *ui.Context, k Ink) {
					frFix(c, k, "Set up", row.Title, a.busy, func() { a.closeForm(); a.form = &source.EndpointForm{Protocol: "anthropic"} })
				}})
			}
		}
		if a.note != "" {
			guideText(c, k, a.note, w)
		}
		if a.form != nil {
			s.endpointForm(c, k, w)
		} else if a.problem != "" {
			routeBad(c, k, a.problem, w)
		}
	})
}

func (s *Store) endpointForm(c *ui.Context, k Ink, w float32) {
	a := &s.access
	f := a.form
	save := func() { s.changeAccess(true) }
	ui.Column(c).Width(w).Padding(12).Gap(8).Background(k.Paper2).Border(1, k.Hair2).Children(func() {
		inner := w - 24
		field := func(id, label, hint string, value *string) {
			guideHeading(c, k, label)
			input := imeTextInputBase(c.Key("endpoint-"+id), value).Width(inner).Height(34).Padding(6, 9).
				Background(k.Card).Border(1, k.Hair2).Label(label).Placeholder(hint).Disabled(a.busy).Invalid(a.field == id).OnSubmit(save)
			if id == "key" {
				input.Password()
			}
			if a.focus == id {
				input.Focus().ScrollIntoView(ui.ScrollIntoViewOptions{Block: ui.ScrollCenter})
				a.focus = ""
			}
			if a.field == id && a.problem != "" {
				routeBad(c, k, a.problem, inner)
			}
		}
		protocol := func(id, label string) {
			routeLineBtn(c, k, label, inner, f.Protocol == id, a.busy, func() { f.Protocol = id })
		}
		ui.Column(c).Gap(4).Children(func() {
			protocol("anthropic", "Anthropic API, runs on Pi or Claude Code")
			protocol("openai", "OpenAI API, runs on Codex or Pi")
		})
		field("baseUrl", "Address", "https://api.example.com", &f.BaseURL)
		field("key", "Key", "", &f.Key)
		note := "Stored in a private file on this computer, not encrypted. It is sent only to this address."
		if a.state.KeyStore == "keychain" {
			note = "Kept encrypted by this computer’s keychain. It is sent only to this address."
		}
		if a.editing {
			note = "Leave it empty to keep the saved key. " + note
		}
		guideText(c, k, note, inner)
		field("model", "Model", firstThatFits([]string{"The model’s id, as the service names it", "The model’s id"}, inner-20,
			func(t string) float32 { return wordsWidth(c, t, Sans, 14, 0) }), &f.Model)
		u, err := url.Parse(strings.TrimSpace(f.BaseURL))
		if f.Protocol == "anthropic" && (err != nil || !strings.EqualFold(u.Hostname(), "api.anthropic.com")) {
			guideText(c, k, "We recommend Pi here. Claude Code is built for Anthropic’s own API, and other services can refuse its requests.", inner)
			ui.Checkbox(c.Key("endpoint-simple"), &f.Simple, "Use Claude Code in simple mode").Disabled(a.busy)
			guideText(c, k, "More services accept it. It leaves out hooks, MCP servers and CLAUDE.md.", inner)
		}
		if a.problem != "" && (a.field == "" || a.field == "protocol") {
			routeBad(c, k, a.problem, inner)
		}
		label := "Check and save"
		if a.busy {
			label = "Checking…"
		}
		ui.Row(c).Gap(8).Children(func() {
			frButton(c, k, label, true, a.busy, save)
			frButton(c, k, "Cancel", false, false, a.closeForm)
		})
	})
}
