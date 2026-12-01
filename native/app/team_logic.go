package app

import (
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode/utf16"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The teams' pure half: the fork picker's spec (TeamForkPicker.tsx), a turn's
// one-line conclusion (TeamTurnChooser.tsx), the graph thumb's layout
// (TeamGraphThumb.tsx), the import sheet's shelves (import-shelves.ts) and the
// small helpers they lean on (workspace-v2.ts, role-option.ts, workspace-sheet.ts).

// terminalChoice is TeamTurnChooser.tsx · TerminalChoice.
type terminalChoice struct {
	Mode        string // latest | first | assembled | role
	TurnIndexes []int
}

var defaultChoice = terminalChoice{Mode: "latest"}

var modeLabel = map[string]string{
	"latest":    "LATEST CHECKPOINT",
	"first":     "FIRST CHECKPOINT",
	"assembled": "ASSEMBLE",
	"role":      "FROM ROLE",
}

// conclusion is TeamTurnChooser.tsx · conclusion: the Sous title, else the prompt, on one line.
func conclusion(r source.TurnRecord) string {
	text := r.Title
	if text == "" {
		text = r.Prompt
	}
	flat := jsTrim(jsSpaces.ReplaceAllString(text, " "))
	if u := utf16.Encode([]rune(flat)); len(u) > 90 {
		return string(utf16.Decode(u[:89])) + "…"
	}
	if flat == "" {
		return "(empty prompt)"
	}
	return flat
}

// jsSpaces is the JS regexp \s+ (Unicode white space and line terminators).
var jsSpaces = regexp.MustCompile(`[\t\n\v\f\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]+`)

// normalizeDirs is shared/model.ts · normalizeDirs (no primary): dirs then dir, trimmed, deduped.
func normalizeDirs(dir string, dirs []string, hasDir bool) []string {
	raw := append([]string{}, dirs...)
	if hasDir {
		raw = append(raw, dir)
	}
	var out []string
	for _, d := range raw {
		d = jsTrim(d)
		if d != "" && !slices.Contains(out, d) {
			out = append(out, d)
		}
	}
	return out
}

// dirLabel is workspace-v2.ts · dirLabel.
func dirLabel(path string) string {
	parts := strings.Split(strings.TrimRight(path, "/"), "/")
	if last := parts[len(parts)-1]; last != "" {
		return last
	}
	return path
}

// resolveRoleOption is role-option.ts: the node's role while it is still a saved role.
func resolveRoleOption(nodeRole *string, roles []source.AgentRole) string {
	if nodeRole == nil || *nodeRole == "" {
		return ""
	}
	for _, r := range roles {
		if r.Name == *nodeRole {
			return *nodeRole
		}
	}
	return ""
}

var remoteInvoke = regexp.MustCompile(`^Error invoking remote method '[^']+': (?:Error: )?`)

// wordsOf is workspace-sheet.ts · wordsOf: an error as the sentence to show.
func wordsOf(err error) string { return remoteInvoke.ReplaceAllString(err.Error(), "") }

// ── the fork picker ──

type teamFork struct {
	nodes      []Card
	wsName     string
	included   map[string]bool
	choices    map[string]terminalChoice
	expanded   map[string]bool
	teams      []source.TeamMeta
	roles      []source.AgentRole
	apiMissing bool
	source     string // "" is the live canvas, else a saved team's name
	served     []source.ServedTeam
	sessions   map[string]int
	forkName   string
	busy       bool
	problem    string
	forkDirs   []string
	targetDirs map[string]string
	worktree   bool
	dirDraft   string
	preview    bool
	turns      map[string]*[]source.TurnRecord // nil entry: loading
	pickDir    string                          // the node whose directory list is open
}

func newTeamFork(ws *Workspace, seed map[string]bool) *teamFork {
	f := &teamFork{nodes: ws.Nodes, wsName: ws.Name, included: map[string]bool{}, choices: map[string]terminalChoice{},
		expanded: map[string]bool{}, sessions: map[string]int{}, targetDirs: map[string]string{}, worktree: true,
		turns: map[string]*[]source.TurnRecord{}}
	seeded := false
	for _, n := range ws.Nodes {
		if seed[n.ID] {
			seeded = true
		}
	}
	for _, n := range ws.Nodes {
		if !seeded || seed[n.ID] {
			f.included[n.ID] = true
		}
	}
	f.forkDirs = normalizeDirs(ws.Dir, ws.Dirs, true)
	return f
}

func (f *teamFork) choiceOf(id string) terminalChoice {
	if c, ok := f.choices[id]; ok {
		return c
	}
	return defaultChoice
}

func (f *teamFork) targetDirOf(id, cwd string) string {
	chosen, ok := f.targetDirs[id]
	if !ok {
		chosen = cwd
	}
	if slices.Contains(f.forkDirs, chosen) || len(f.forkDirs) == 0 {
		return chosen
	}
	return f.forkDirs[0]
}

func (f *teamFork) addDir(path string) {
	clean := strings.TrimRight(jsTrim(path), "/")
	if clean != "" && !slices.Contains(f.forkDirs, clean) {
		f.forkDirs = append(f.forkDirs, clean)
	}
	f.dirDraft = ""
}

func (f *teamFork) removeDir(path string) {
	if len(f.forkDirs) > 1 {
		f.forkDirs = slices.DeleteFunc(slices.Clone(f.forkDirs), func(d string) bool { return d == path })
	}
}

func (f *teamFork) setPrimary(path string) {
	if !slices.Contains(f.forkDirs, path) {
		return
	}
	next := []string{path}
	for _, d := range f.forkDirs {
		if d != path {
			next = append(next, d)
		}
	}
	f.forkDirs = next
}

// spec is TeamForkPicker.tsx · spec.
func (f *teamFork) spec() source.TeamForkSpec {
	name := jsTrim(f.forkName)
	dirs := append([]string{}, f.forkDirs...)
	if f.source != "" {
		return source.TeamForkSpec{Name: name, NodeIDs: []string{}, Choices: []source.TeamForkChoice{}, FromSavedTeam: f.source, Dirs: dirs, Worktree: f.worktree}
	}
	spec := source.TeamForkSpec{Name: name, NodeIDs: []string{}, Choices: []source.TeamForkChoice{}, Dirs: dirs, Worktree: f.worktree}
	for _, n := range f.nodes {
		if !f.included[n.ID] {
			continue
		}
		spec.NodeIDs = append(spec.NodeIDs, n.ID)
		if n.Kind != "terminal" {
			continue
		}
		choice := f.choiceOf(n.ID)
		cwd := n.Cwd
		if cwd == "" && len(f.forkDirs) > 0 {
			cwd = f.forkDirs[0]
		}
		c := source.TeamForkChoice{NodeID: n.ID, Mode: choice.Mode, TargetDir: f.targetDirOf(n.ID, cwd)}
		if choice.Mode == "assembled" {
			c.TurnIndexes = append([]int{}, choice.TurnIndexes...)
		}
		if choice.Mode == "role" && n.Role != nil {
			c.RoleName = *n.Role
		}
		spec.Choices = append(spec.Choices, c)
	}
	return spec
}

// incompleteAssembly is the first included terminal set to ASSEMBLE with no turn picked.
func (f *teamFork) incompleteAssembly() *Card {
	if f.source != "" {
		return nil
	}
	for i, n := range f.nodes {
		c := f.choiceOf(n.ID)
		if n.Kind == "terminal" && f.included[n.ID] && c.Mode == "assembled" && len(c.TurnIndexes) == 0 {
			return &f.nodes[i]
		}
	}
	return nil
}

func (f *teamFork) nothingIncluded() bool {
	if f.source != "" {
		return false
	}
	for _, n := range f.nodes {
		if f.included[n.ID] {
			return false
		}
	}
	return true
}

// chooserModes: latest, first, assembled, and FROM ROLE when the agent has a saved role.
func chooserModes(role string) []string {
	modes := []string{"latest", "first", "assembled"}
	if role != "" {
		modes = append(modes, "role")
	}
	return modes
}

// setMode keeps an assembly's turns only while it stays an assembly.
func setMode(c terminalChoice, mode string) terminalChoice {
	if mode == "assembled" {
		return terminalChoice{mode, append([]int{}, c.TurnIndexes...)}
	}
	return terminalChoice{Mode: mode}
}

// toggleTurn adds or drops a turn, kept in source (ascending) order.
func toggleTurn(c terminalChoice, index int) terminalChoice {
	var next []int
	if slices.Contains(c.TurnIndexes, index) {
		for _, i := range c.TurnIndexes {
			if i != index {
				next = append(next, i)
			}
		}
	} else {
		next = append(append([]int{}, c.TurnIndexes...), index)
		sort.Ints(next)
	}
	return terminalChoice{"assembled", next}
}

// effectiveIndex: the turn LATEST or FIRST will carry, or -1.
func effectiveIndex(records []source.TurnRecord, mode string) int {
	if len(records) == 0 {
		return -1
	}
	switch mode {
	case "latest":
		return records[len(records)-1].Index
	case "first":
		return records[0].Index
	}
	return -1
}

// modeChipLabel is the row's chip: ASSEMBLE (n), ROLE · NAME, or the mode in capitals.
func modeChipLabel(c terminalChoice, role string) string {
	switch c.Mode {
	case "assembled":
		return fmt.Sprintf("ASSEMBLE (%d)", len(c.TurnIndexes))
	case "role":
		return "ROLE · " + strings.ToUpper(role)
	}
	return strings.ToUpper(c.Mode)
}

// ── the graph thumb (TeamGraphThumb.tsx) ──

type thumbDot struct {
	Item source.TeamGraphItem
	X, Y float64
}

// thumbLayout places each item's centre in a width×height box, padded by 10.
func thumbLayout(g source.TeamGraph, width, height float64) (dots []thumbDot, at map[string][2]float64) {
	at = map[string][2]float64{}
	if len(g.Items) == 0 {
		return nil, at
	}
	minX, minY, maxX, maxY := 1e308, 1e308, -1e308, -1e308
	centres := make([][2]float64, len(g.Items))
	for i, it := range g.Items {
		cx, cy := it.Position.X+it.Size.Width/2, it.Position.Y+it.Size.Height/2
		centres[i] = [2]float64{cx, cy}
		minX, maxX = min(minX, cx), max(maxX, cx)
		minY, maxY = min(minY, cy), max(maxY, cy)
	}
	spanX, spanY := max(1, maxX-minX), max(1, maxY-minY)
	const pad = 10
	for i, it := range g.Items {
		x, y := width/2, height/2
		if len(g.Items) > 1 {
			x = pad + (centres[i][0]-minX)/spanX*(width-pad*2)
			y = pad + (centres[i][1]-minY)/spanY*(height-pad*2)
		}
		dots = append(dots, thumbDot{it, x, y})
		at[it.ID] = [2]float64{x, y}
	}
	return dots, at
}

// ── import-shelves.ts ──

type heldSeat struct {
	ID        string   `json:"id"`
	Team      string   `json:"team"`
	Source    string   `json:"source"`
	By        string   `json:"by,omitempty"`
	CreatedAt float64  `json:"createdAt"`
	ExpiresAt *float64 `json:"expiresAt,omitempty"`
	EndedAt   *float64 `json:"endedAt,omitempty"`
}

type heldSeatRow struct {
	Seat heldSeat `json:"seat"`
}

type importShelves struct {
	Yours []source.TeamMeta `json:"yours"`
	Held  []heldSeatRow     `json:"held"`
}

func shelvesOf(teams []source.TeamMeta, held []heldSeatRow) importShelves {
	yours := append([]source.TeamMeta{}, teams...)
	sort.SliceStable(yours, func(i, j int) bool { return yours[i].SavedAt > yours[j].SavedAt })
	rows := append([]heldSeatRow{}, held...)
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].Seat.CreatedAt > rows[j].Seat.CreatedAt })
	return importShelves{yours, rows}
}

func yoursLine(t source.TeamMeta) string {
	return plural(t.TerminalCount, "agent") + " · " + plural(t.NodeCount, "card") + " · saved here, only you see it"
}

func heldState(row heldSeatRow, now float64) string {
	if row.Seat.EndedAt != nil {
		return "ended"
	}
	if row.Seat.ExpiresAt != nil && *row.Seat.ExpiresAt <= now {
		return "expired"
	}
	return "open"
}

func importHeldLine(row heldSeatRow, now float64) string {
	how := "bought"
	if row.Seat.Source != "bought" {
		how = "granted"
		if row.Seat.By != "" {
			how += " by @" + row.Seat.By
		}
	}
	switch heldState(row, now) {
	case "ended":
		return how + " · ended by the owner"
	case "expired":
		return how + " · expired"
	}
	return how
}
