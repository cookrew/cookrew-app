package app

import (
	"context"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A ROLE'S TWO SHEETS (owner 2026-12-06: "a role shows its prompt + skills"):
//
//   - the detail (a chip's click): the distilled prompt, then each skill's
//     name and when to use it, opened to its SKILL.md body; EDIT, DELETE and
//     GIVE TO… (the next face tapped takes it).
//   - the review (⋯ → MAKE ROLE on an agent, or EDIT): the agent's record is
//     distilled (role:distill) into a draft that is edited here, prompt and
//     every skill, before anything is saved. A field the scan flagged as a
//     secret keeps SAVE off until it is changed; the daemon scans again and
//     refuses on any secret (roles.ts). Cancel writes nothing.

type roleDetailSheet struct {
	role    source.SavedRole
	detail  *source.RoleDetail
	err     string
	open    map[int]bool
	confirm bool
	busy    bool
}

type roleReview struct {
	agentID   string
	agentName string
	draft     *source.RoleDraft
	findings  []source.RoleFinding
	// flagged is each flagged field's text when it was flagged: SAVE stays off while it is unchanged.
	flagged map[string]string
	open    map[int]bool
	busy    bool
	saving  bool
	err     string
	started time.Time
}

func (s *Store) openRoleDetail(role source.SavedRole) {
	s.rail.sheet = "" // one sheet at a time: the detail takes the screen from the pinned page
	d := &roleDetailSheet{role: role, open: map[int]bool{}}
	s.roles.detail = d
	book, ok := s.roleBook()
	if !ok {
		return
	}
	roleCall(s, 15*time.Second, func(ctx context.Context) (source.RoleDetail, error) { return book.RoleShow(ctx, role.ID) }, func(got source.RoleDetail, err error) {
		if err != nil {
			d.err = err.Error()
			return
		}
		d.detail = &got
	})
}

// roleMake opens the review for an agent and distills its record into a draft.
func (s *Store) roleMake(agentID, agentName string) {
	s.rail.sheet = "" // one sheet at a time: the review takes the screen from the pinned page
	book, ok := s.roleBook()
	if !ok {
		return
	}
	rv := &roleReview{agentID: agentID, agentName: agentName, busy: true, open: map[int]bool{0: true}, started: time.Now()}
	s.roles.review = rv
	roleCall(s, roleDistillFor, func(ctx context.Context) (source.RoleDistilled, error) { return book.RoleDistill(ctx, agentID) }, func(got source.RoleDistilled, err error) {
		rv.busy = false
		if err != nil {
			rv.err = err.Error()
			return
		}
		rv.draft = &got.Draft
		rv.flag(got.Findings)
	})
}

// roleEdit opens the review on a saved role.
func (s *Store) roleEdit(d *source.RoleDetail) {
	s.rail.sheet = "" // one sheet at a time
	draft := source.RoleDraft{
		Name: d.Role.Name, Kind: d.Role.Kind, Lane: d.Role.Lane, Summary: d.Role.Summary, Prompt: d.Role.Prompt,
		Skills: append([]source.RoleSkill(nil), d.Skills...), Source: d.Role.Source,
	}
	s.roles.detail = nil
	s.roles.review = &roleReview{draft: &draft, open: map[int]bool{}, flagged: map[string]string{}}
}

func (rv *roleReview) flag(findings []source.RoleFinding) {
	rv.findings = findings
	rv.flagged = map[string]string{}
	for _, f := range findings {
		rv.flagged[f.Where] = fieldText(rv.draft, f.Where)
	}
}

// fieldText is a draft field by the name the scan gives it (roles.ts · fieldsOf).
func fieldText(d *source.RoleDraft, where string) string {
	if d == nil {
		return ""
	}
	switch where {
	case "name":
		return d.Name
	case "summary":
		return d.Summary
	case "prompt":
		return d.Prompt
	}
	for _, sk := range d.Skills {
		switch where {
		case "skill " + sk.Name + " · description":
			return sk.Description
		case "skill " + sk.Name + " · body":
			return sk.Body
		}
	}
	return "\x00gone" // the field was renamed or removed: no longer the one flagged
}

// blocked is the flagged fields still as they were flagged.
func (rv *roleReview) blocked() []source.RoleFinding {
	var out []source.RoleFinding
	for _, f := range rv.findings {
		if fieldText(rv.draft, f.Where) == rv.flagged[f.Where] {
			out = append(out, f)
		}
	}
	return out
}

// findingsOn is the still-blocking findings of one field.
func (rv *roleReview) findingsOn(prefix string) []source.RoleFinding {
	var out []source.RoleFinding
	for _, f := range rv.blocked() {
		if f.Where == prefix || strings.HasPrefix(f.Where, prefix+" ") {
			out = append(out, f)
		}
	}
	return out
}

// roleSheet is the frame both sheets share: a scrim, a card with a head, a scrolled body and a foot.
func roleSheet(c *ui.Context, k Ink, ww, wh float32, key, title, sub string, close func(), body, foot func()) {
	w := min(ww-32, 680)
	h := min(wh-48, 780)
	ui.Box(c).Absolute().Left(0).Top(0).Size(ww, wh).ZIndex(120).Background(k.Scrim).Key(key + "-scrim").OnClick(close).Children(func() {
		panel := ui.Column(c.Key(key)).Absolute().Left((ww-w)/2).Top((wh-h)/2).Size(w, h).Background(k.Card).Radius(k.R(12)).Border(1, k.Hair2).
			Shadow(0, 10, 28, 0, k.shadow(k.Shadow))
		// The ink stripe down the left is the paper themes' sheet (confirm.go); on glass the
		// panel is the VI's own: its material, light edge and corner marks (k.Panel), and an
		// ink stripe there is a bright line down its side (Test Line, v0.7.16 Glass).
		if !k.glassVI() {
			panel = panel.InsetShadow(3, 0, 0, 0, k.Ink)
		}
		k.Panel(panel, "sheet").Label(title).OnClick(func() {}).Children(func() {
			ui.Row(c).FillWidth().Padding(12, 16).Gap(10).AlignItems(ui.Center).Children(func() {
				ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(2).Children(func() {
					ui.Text(c, title).Font(k.face()).FontSize(18).FontWeight(600).TextColor(k.Ink).SingleLine()
					if sub != "" {
						ui.Text(c, sub).Font(Mono).FontSize(9).LetterSpacing(0.5).TextColor(k.InkSoft).SingleLine()
					}
				})
				ui.Box(c).Padding(2).Key(key + "-close").Label("Close").OnClick(close).Children(func() { k.CrGlyph(c, "close", k.InkSoft, 14) })
			})
			ui.Box(c).FillWidth().Height(1).Background(k.Hair2)
			ui.Scroll(c).FillWidth().Grow(1).Children(func() {
				ui.Column(c).FillWidth().Padding(14, 16).Gap(10).Children(body)
			})
			ui.Box(c).FillWidth().Height(1).Background(k.Hair2)
			ui.Row(c).FillWidth().Padding(10, 16).Gap(8).AlignItems(ui.Center).Children(foot)
		})
	})
	if c.Shortcut(0, ui.KeyEscape) {
		close()
	}
}

func roleLabel(c *ui.Context, k Ink, text string) {
	ui.Text(c, Caps(text)).Font(Mono).FontSize(9).LetterSpacing(0.76).TextColor(k.InkSoft).Padding(4, 0, 0, 0)
}

func sheetButton(c *ui.Context, k Ink, key, word string, primary, disabled bool, do func()) {
	bg, fg := ui.Transparent, k.Ink
	if primary {
		bg, fg = k.Ink, k.Paper
	}
	b := ui.Box(c).Padding(6, 12).Radius(k.R(4)).Background(bg).Border(1, k.Ink).Key(key).Label(word).Children(func() {
		ui.Text(c, word).Font(Mono).FontSize(9.5).LetterSpacing(0.76).TextColor(fg).NoWrap()
	})
	if disabled {
		b.Opacity(0.4)
	} else {
		b.OnClick(do)
	}
}

// skillRow is a skill's name and when to use it; a click opens its body.
func skillRow(c *ui.Context, k Ink, key string, sk source.RoleSkill, open bool, toggle func()) {
	arrow := "▸"
	if open {
		arrow = "▾"
	}
	ui.Column(c.Key(key)).FillWidth().Padding(8, 10).Gap(4).Radius(k.R(6)).Background(k.Paper).Border(1, k.Hair2).Children(func() {
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Baseline).Key(key + "-head").Label("Skill " + sk.Name).OnClick(toggle).Children(func() {
			ui.Text(c, arrow).Font(Mono).FontSize(10).TextColor(k.InkSoft)
			ui.Text(c, sk.Name).Font(Mono).FontSize(11).FontWeight(700).TextColor(k.Ink).NoWrap()
			ui.Text(c, sk.Description).Font(Sans).FontSize(11.5).TextColor(k.InkSoft).Wrap().Shrink(1).MinWidth(0)
		})
		if open {
			ui.Text(c, sk.Body).Font(Mono).FontSize(10.5).LineHeight(1.45).TextColor(k.Ink).Wrap().Padding(4, 0, 0, 18)
		}
	})
}

// roleDetailView is a saved role: its prompt and its skills.
func (s *Store) roleDetailView(c *ui.Context, k Ink, ww, wh float32) {
	d := s.roles.detail
	role := d.role
	if d.detail != nil {
		role = d.detail.Role
	}
	glyph, kind := kindMark(role.Kind)
	sub := glyph + " " + kind
	if role.Lane != "" {
		sub += " · LANE " + Caps(role.Lane)
	}
	if role.Source != nil && role.Source.Agent != "" {
		sub += " · FROM " + Caps(role.Source.Agent)
	}
	if role.Legacy {
		sub += " · LEGACY: PROMPT ONLY"
	}
	closeIt := func() { s.roles.detail = nil }
	roleSheet(c, k, ww, wh, "role-detail", role.Name, sub, closeIt, func() {
		if role.Summary != "" {
			ui.Text(c, role.Summary).Font(Sans).FontSize(13).LineHeight(1.45).TextColor(k.Ink).Wrap()
		}
		roleLabel(c, k, "Prompt")
		ui.Text(c, role.Prompt).Font(Mono).FontSize(11).LineHeight(1.5).TextColor(k.Ink).Wrap().Padding(10).Radius(k.R(6)).
			Background(k.Paper).Border(1, k.Hair2).FillWidth().Key("role-detail-prompt")
		skills := role.Skills
		if d.detail != nil {
			skills = d.detail.Skills
		}
		roleLabel(c, k, "Skills ("+itoa(len(skills))+")")
		if len(skills) == 0 {
			roleHint(c, k, "This role carries no skills.")
		}
		for i, sk := range skills {
			idx := i
			skillRow(c, k, "role-detail-skill-"+itoa(i), sk, d.open[i] && d.detail != nil, func() { d.open[idx] = !d.open[idx] })
		}
		if d.err != "" {
			ui.Text(c, d.err).Font(Sans).FontSize(12).TextColor(k.Wait).Wrap()
		}
	}, func() {
		if d.confirm {
			ui.Text(c, "Delete “"+role.Name+"”? Agents holding it keep it for their session.").Font(Sans).FontSize(12).TextColor(k.Wait).Wrap().Grow(1).Shrink(1).MinWidth(0)
			sheetButton(c, k, "role-detail-keep", "KEEP", false, false, func() { d.confirm = false })
			sheetButton(c, k, "role-detail-delete-yes", "DELETE", true, d.busy, func() { s.roleDelete(d) })
			return
		}
		sheetButton(c, k, "role-detail-delete", "DELETE", false, false, func() { d.confirm = true })
		ui.Box(c).Grow(1)
		sheetButton(c, k, "role-detail-edit", "EDIT", false, d.detail == nil, func() { s.roleEdit(d.detail) })
		sheetButton(c, k, "role-detail-give", "GIVE TO…", true, false, func() {
			picked := role
			s.roles.picking = &picked
			s.roles.detail = nil
		})
	})
}

func (s *Store) roleDelete(d *roleDetailSheet) {
	book, ok := s.roleBook()
	if !ok {
		return
	}
	d.busy = true
	name := d.role.Name
	roleCall(s, 15*time.Second, func(ctx context.Context) (struct{}, error) { return struct{}{}, book.RoleDelete(ctx, name) }, func(_ struct{}, err error) {
		d.busy = false
		if err != nil {
			d.err = err.Error()
			return
		}
		s.roles.detail = nil
		s.roleRefresh()
		s.roleNote("Deleted the role “" + name + "”.")
	})
}

func roleField(c *ui.Context, k Ink, key string, value *string, placeholder, label string) ui.Element {
	return imeTextInputBase(c.Key(key), value).Placeholder(placeholder).Font(Mono).FontSize(12).TextColor(k.Ink).PlaceholderColor(k.Muted).
		CaretColor(k.Ink).FillWidth().Padding(6, 8).Radius(k.R(4)).Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).Label(label)
}

func roleArea(c *ui.Context, k Ink, key string, value *string, h float32, label string) ui.Element {
	return imeTextAreaBase(c.Key(key), value).Font(Mono).FontSize(11).LineHeight(1.5).TextColor(k.Ink).CaretColor(k.Ink).
		FillWidth().Height(h).Padding(8).Radius(k.R(4)).Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).Label(label)
}

func findingLines(c *ui.Context, k Ink, fs []source.RoleFinding) {
	for _, f := range fs {
		ui.Text(c, "⚠ "+f.Where+": looks like a "+f.Kind+". Remove it to save.").Font(Mono).FontSize(10).TextColor(k.Wait).Wrap().Label("alert: secret in " + f.Where)
	}
}

// roleReviewView is the review before a save: the draft, all of it editable.
func (s *Store) roleReviewView(c *ui.Context, k Ink, ww, wh float32) {
	rv := s.roles.review
	title := "Make a role"
	sub := ""
	if rv.agentName != "" {
		sub = "FROM " + Caps(rv.agentName) + "'S WORK"
	}
	if rv.draft != nil && rv.draft.Source != nil && rv.draft.Source.Turns.To > 0 {
		sub += " · T" + itoa(rv.draft.Source.Turns.From) + "–T" + itoa(rv.draft.Source.Turns.To)
	}
	if rv.agentID == "" {
		title = "Edit role"
	}
	closeIt := func() {
		if !rv.saving {
			s.roles.review = nil
		}
	}
	roleSheet(c, k, ww, wh, "role-review", title, sub, closeIt, func() {
		switch {
		case rv.busy:
			roleHint(c, k, "Reading "+rv.agentName+"'s record and distilling it into a prompt and skills, with secrets and paths taken out. Nothing is saved until you press SAVE.")
			ui.Text(c, "Distilling… "+itoa(int(time.Since(rv.started).Seconds()))+" s").Font(Mono).FontSize(10).TextColor(k.SealText).Key("role-review-wait")
			c.Invalidate()
			return
		case rv.draft == nil:
			ui.Text(c, rv.err).Font(Sans).FontSize(12.5).TextColor(k.Wait).Wrap().Label("alert: " + rv.err)
			return
		}
		s.roleDraftForm(c, k, rv)
	}, func() {
		if rv.err != "" && rv.draft != nil {
			ui.Text(c, rv.err).Font(Sans).FontSize(11.5).TextColor(k.Wait).Wrap().Grow(1).Shrink(1).MinWidth(0).Label("alert: " + rv.err)
		} else {
			roleHint(c, k, "Saved to this Mac's role library only. Given to an agent, a role is installed for that session and removed when it ends.")
		}
		sheetButton(c, k, "role-review-cancel", "CANCEL", false, rv.saving, closeIt)
		word := "SAVE"
		if rv.saving {
			word = "SAVING…"
		}
		blocked := len(rv.blocked()) > 0
		sheetButton(c, k, "role-review-save", word, true, rv.draft == nil || rv.saving || blocked || strings.TrimSpace(rv.draft.Name) == "", func() { s.roleSave(rv) })
	})
}

// roleDraftForm is the draft's fields: name, kind (and lane), summary, prompt, then each skill.
func (s *Store) roleDraftForm(c *ui.Context, k Ink, rv *roleReview) {
	d := rv.draft
	roleLabel(c, k, "Name")
	roleField(c, k, "role-review-name", &d.Name, "role name", "Role name")
	findingLines(c, k, rv.findingsOn("name"))
	roleLabel(c, k, "Kind")
	ui.Row(c).Gap(6).Children(func() {
		for _, kind := range []string{"coordinator", "orchestrator", "executor"} {
			glyph, word := kindMark(kind)
			on := d.Kind == kind
			kk := kind
			sheetButton(c, k, "role-kind-"+kind, glyph+" "+word, on, false, func() {
				d.Kind = kk
				if kk != "coordinator" {
					d.Lane = ""
				}
			})
		}
	})
	if d.Kind == "coordinator" {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Text(c, "LANE").Font(Mono).FontSize(9).TextColor(k.InkSoft)
			for _, lane := range []string{"test", "release"} {
				ll := lane
				sheetButton(c, k, "role-lane-"+lane, Caps(lane), d.Lane == lane, false, func() { d.Lane = ll })
			}
		})
	}
	roleLabel(c, k, "Summary")
	roleField(c, k, "role-review-summary", &d.Summary, "one line", "Summary")
	findingLines(c, k, rv.findingsOn("summary"))
	roleLabel(c, k, "Prompt")
	roleArea(c, k, "role-review-prompt", &d.Prompt, 200, "Role prompt")
	findingLines(c, k, rv.findingsOn("prompt"))
	ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
		ui.Box(c).Grow(1).Children(func() { roleLabel(c, k, "Skills ("+itoa(len(d.Skills))+")") })
		sheetButton(c, k, "role-skill-add", "+ SKILL", false, len(d.Skills) >= 6, func() {
			d.Skills = append(d.Skills, source.RoleSkill{Name: "new-skill", Description: "Use when ", Body: "1. "})
			rv.open[len(d.Skills)-1] = true
		})
	})
	if len(d.Skills) == 0 {
		roleHint(c, k, "No skills: the role is its prompt alone.")
	}
	for i := range d.Skills {
		idx := i
		sk := &d.Skills[i]
		ui.Column(c.Key("role-review-skill-"+itoa(i))).FillWidth().Padding(10).Gap(6).Radius(k.R(6)).Background(k.Paper2).Border(1, k.Hair2).Children(func() {
			ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
				arrow := "▸"
				if rv.open[idx] {
					arrow = "▾"
				}
				ui.Box(c).Padding(2, 4).Key("role-skill-open-" + itoa(idx)).Label("Show the body").OnClick(func() { rv.open[idx] = !rv.open[idx] }).Children(func() {
					ui.Text(c, arrow).Font(Mono).FontSize(11).TextColor(k.InkSoft)
				})
				ui.Box(c).Grow(1).Shrink(1).MinWidth(0).Children(func() {
					roleField(c, k, "role-skill-name-"+itoa(idx), &sk.Name, "kebab-case-name", "Skill name")
				})
				ui.Box(c).Padding(2, 6).Key("role-skill-drop-" + itoa(idx)).Label("Remove skill").OnClick(func() {
					d.Skills = append(d.Skills[:idx:idx], d.Skills[idx+1:]...)
					rv.open = map[int]bool{}
				}).Children(func() { k.CrGlyph(c, "close", k.InkSoft, 12) })
			})
			roleField(c, k, "role-skill-desc-"+itoa(idx), &sk.Description, "Use when …", "When to use it")
			if rv.open[idx] {
				roleArea(c, k, "role-skill-body-"+itoa(idx), &sk.Body, 160, "SKILL.md body")
			}
			findingLines(c, k, rv.findingsOn("skill "+sk.Name))
		})
	}
}

func (s *Store) roleSave(rv *roleReview) {
	book, ok := s.roleBook()
	if !ok || rv.draft == nil || rv.saving {
		return
	}
	rv.saving, rv.err = true, ""
	draft := *rv.draft
	draft.Skills = append([]source.RoleSkill(nil), rv.draft.Skills...)
	roleCall(s, 30*time.Second, func(ctx context.Context) (source.RoleSaved, error) { return book.RoleSaveDraft(ctx, draft) }, func(got source.RoleSaved, err error) {
		rv.saving = false
		switch {
		case err != nil:
			rv.err = err.Error()
		case !got.OK:
			rv.err = got.Error
			rv.flag(got.Findings)
		default:
			s.roles.review = nil
			s.roleRefresh()
			word := "Saved the role “" + draft.Name + "”."
			if got.Replaced {
				word = "Saved “" + draft.Name + "”, replacing the role of that name."
			}
			s.roleNote(word)
		}
	})
}
