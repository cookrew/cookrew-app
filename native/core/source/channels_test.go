package source

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// THE DAEMON'S CHANNELS ARE THE ONES ITS WINDOW ASKS. A channel is a handler main registers
// on the owner link (ipcMain.handle). The window asked one per operation, and every other
// device asked a route: two implementations of one machine. As operations moved to the
// routes (shared.go), their channels stayed registered with nobody asking them: 131 by
// 2026-12-26. Each was a second way in that nothing held to the first. One had opened a card
// payment's page for the window, so the page stopped opening when the window stopped asking
// it; a test of that handler's text stayed green over it.
//
// So a channel main registers is one the window asks, or it is listed here with its reason.
// tests/ipc-channels.test.ts holds the other direction: what the window asks, main registers.
// See postmortem/2026-12-25-the-same-machine-is-a-different-app-from-each-device.md.

// unaskedChannels are the channels main registers that no code of the window asks, each with
// why it stands. None may be the channel of an operation a route serves.
var unaskedChannels = map[string]string{
	// From before the window was this app: their sheets are not drawn here yet, and no route
	// serves them either. Wire one, or take its channel out with its sheet's code.
	"grant:list":         "the grants' roster has no sheet in this app yet",
	"phone:invite":       "the join code the native phone app scanned: that app is gone, and no sheet here asks for one",
	"room-invite:accept": "a room's invite is taken in the console; the window has no sheet for one yet",
	"room-invite:lookup": "a room's invite is taken in the console; the window has no sheet for one yet",
	"serving:callers":    "who is at each served door has no sheet in this app yet",
	"workspace:snap":     "the wall's pictures are not taken by this app yet",
}

func TestEveryChannelMainRegistersIsAsked(t *testing.T) {
	registered := registeredChannels(t)
	if len(registered) < 60 {
		t.Fatalf("only %d channels were read out of main: the scrape no longer matches", len(registered))
	}
	asked := literalsOutsideCases(t)
	var dead []string
	for _, channel := range registered {
		// The account's channels are asked by a name built at the call ("account:"+name,
		// account.go) and registered from a table its own test holds (account-ipc.ts).
		if strings.HasPrefix(channel, "account:") {
			continue
		}
		if _, listed := unaskedChannels[channel]; listed {
			if asked[channel] {
				t.Errorf("%s is asked by the window now: take it out of unaskedChannels", channel)
			}
			continue
		}
		if !asked[channel] {
			dead = append(dead, channel)
		}
	}
	if len(dead) > 0 {
		t.Errorf("main registers %d channels the window never asks:\n  %s\n"+
			"An operation is served by its route, for every door (shared.go): take the channel out of main.\n"+
			"A channel that is kept for a reason is listed in unaskedChannels with it.", len(dead), strings.Join(dead, "\n  "))
	}
	known := map[string]bool{}
	for _, channel := range registered {
		known[channel] = true
	}
	for channel := range unaskedChannels {
		if !known[channel] {
			t.Errorf("unaskedChannels names %s, which main no longer registers", channel)
		}
	}
}

var (
	handleCall   = regexp.MustCompile(`(?:ipcMain\.handle|(?:^|[^.\w])handle)\(\s*['"]([^'"]+)['"]`)
	channelTable = regexp.MustCompile(`const\s+\w*_CHANNELS\s*=\s*\[([^\]]*)\]\s*as const`)
	quoted       = regexp.MustCompile(`['"]([^'"]+)['"]`)
)

// registeredChannels reads main's registrations as tests/ipc-channels.test.ts does: a
// handle('x', …) with its name spelled, and a table of names a module registers from.
func registeredChannels(t *testing.T) []string {
	t.Helper()
	seen := map[string]bool{}
	root := filepath.Join("..", "..", "..", "src", "main")
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".ts") {
			return err
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		text := string(raw)
		for _, m := range handleCall.FindAllStringSubmatch(text, -1) {
			seen[m[1]] = true
		}
		for _, table := range channelTable.FindAllStringSubmatch(text, -1) {
			for _, m := range quoted.FindAllStringSubmatch(table[1], -1) {
				seen[m[1]] = true
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	out := make([]string, 0, len(seen))
	for channel := range seen {
		out = append(out, channel)
	}
	sort.Strings(out)
	return out
}

// literalsOutsideCases is every string the app's own code spells, but for the names a switch
// is taken over: an event the window hears is a case, a channel it asks is not.
func literalsOutsideCases(t *testing.T) map[string]bool {
	t.Helper()
	out := map[string]bool{}
	fset := token.NewFileSet()
	root := filepath.Join("..", "..")
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if name := d.Name(); name == "parity" || name == "node_modules" || strings.HasPrefix(name, ".") && path != root {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		inCase := map[ast.Expr]bool{}
		ast.Inspect(file, func(n ast.Node) bool {
			switch node := n.(type) {
			case *ast.CaseClause:
				for _, expr := range node.List {
					inCase[expr] = true
				}
			case *ast.BasicLit:
				if node.Kind != token.STRING || inCase[node] {
					return true
				}
				if value, err := strconv.Unquote(node.Value); err == nil {
					out[value] = true
				}
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}
