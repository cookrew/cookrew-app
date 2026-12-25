package app

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// A STORE IS HANDED ITS PARTS IN ONE PLACE (session.go). The table of ways in (session_test.go)
// says what each way into a machine is given; it can only say so while Host.Wire is where a
// store is given anything. A hook set beside a Stand call, for the one way in its author had
// open, is the drift the table is there to stop, and it reads like ordinary code: while this
// branch was out, two were added so, each at the two places that then made a nested store.
//
// So the sources are read here. Outside session.go nothing makes a Store and nothing sets a
// field of one that Wire hands out; a new exported field of Store says who sets it, or fails.
// See postmortem/2026-12-25-the-same-machine-is-a-different-app-from-each-device.md.

// Who sets an exported field of Store.
const (
	// Handed out by Host.Wire: in session.go and nowhere else. A part of the device in hand
	// (Host) or a fact of the way in (Door).
	setByWire = "Host.Wire"
	// A shell's own, set where it stands its top store (package main; the console's Devices
	// level in console_app.go): the desktop window's chrome, its full screen, its updates, its
	// quit and its crash reports, and what a shell does when the skin changes. A machine drawn
	// inside that window has none of them: it asks the window (dockOwner). The one a page has
	// too, its full screen for an artifact's, Host.Wire hands to a console's machines.
	setByShell = "the shell"
	// The app's own state: it changes as the app runs.
	setByApp = "the app"
)

var storeFieldSetBy = map[string]string{
	"SchemeAuto": setByWire, "PhonePage": setByWire, "OnConsole": setByWire,
	"Native": setByWire, "PhoneEar": setByWire,
	"PickFiles": setByWire, "PickWorkspaceFolder": setByWire, "PickToSend": setByWire,
	"Kept": setByWire, "RunKept": setByWire, "KeepSkin": setByWire,
	"MachineID": setByWire, "PathRelayed": setByWire, "PathDesktop": setByWire, "PathMachines": setByWire,
	"OpenMachine": setByWire, "OpenMachineAt": setByWire, "MoreMachines": setByWire,
	"OpenRoom": setByWire, "LeaveRoom": setByWire,
	"ConsoleAccount": setByWire, "PageFullscreen": setByWire, "Clouds": setByWire, "Rooms": setByWire,

	"OnSkin": setByShell, "Quit": setByShell, "Updater": setByShell, "Sealer": setByShell,
	"Crashes": setByShell, "WinChrome": setByShell, "WinFull": setByShell,

	// KeptSkin: Wire seeds it with the skin the page kept; the page keeps the machine's from then on (p8_page_skin.go).
	"KeptSkin": setByApp, "Skin": setByApp,
	"Workspace": setByApp, "List": setByApp, "Err": setByApp, "Machines": setByApp, "Activity": setByApp,
	// The path badge's reads; nothing but a test sets them.
	"Link": setByApp, "PathOrigin": setByApp, "PathLatency": setByApp,
}

// storeDoorFacts is what Wire sets that is not exported, by the struct it is a field of.
var storeDoorFacts = map[string]bool{
	"Store.host": true, "Store.doorKind": true, "Store.dockHost": true, "Store.member": true,
	"paneState.scope": true, "p6State.guestIn": true,
}

const appImportPath = "github.com/cookrew/cookrew-app/native/app"

// looseImports answers every import with an empty package (or one already read): the sources
// are checked for what they say of this package's own types, not built.
type looseImports map[string]*types.Package

func (l looseImports) Import(path string) (*types.Package, error) {
	if p, ok := l[path]; ok {
		return p, nil
	}
	p := types.NewPackage(path, path[strings.LastIndex(path, "/")+1:])
	p.MarkComplete()
	l[path] = p
	return p, nil
}

// looseCheck reads dir's sources (tests left out, every platform's files in) and types what
// can be typed without their imports: a selection on a type declared here still resolves.
func looseCheck(t *testing.T, fset *token.FileSet, dir, path string, known looseImports) (*types.Package, []*ast.File, *types.Info) {
	t.Helper()
	names, err := filepath.Glob(filepath.Join(dir, "*.go"))
	if err != nil {
		t.Fatal(err)
	}
	var files []*ast.File
	for _, name := range names {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, name, nil, parser.SkipObjectResolution)
		if err != nil {
			t.Fatal(err)
		}
		files = append(files, f)
	}
	info := &types.Info{Selections: map[*ast.SelectorExpr]*types.Selection{}, Types: map[ast.Expr]types.TypeAndValue{}}
	conf := types.Config{Importer: known, Error: func(error) {}, FakeImportC: true}
	pkg, _ := conf.Check(path, fset, files, info)
	if pkg == nil {
		t.Fatalf("%s could not be read", dir)
	}
	return pkg, files, info
}

func TestSessionAStoreIsHandedItsPartsInOnePlace(t *testing.T) {
	fset := token.NewFileSet()
	known := looseImports{}
	appPkg, appFiles, appInfo := looseCheck(t, fset, ".", appImportPath, known)
	known[appImportPath] = appPkg
	_, shellFiles, shellInfo := looseCheck(t, fset, "..", "main", known)

	storeObj := appPkg.Scope().Lookup("Store")
	if storeObj == nil {
		t.Fatal("no Store in this package")
	}
	store := storeObj.Type()
	fields, ok := store.Underlying().(*types.Struct)
	if !ok {
		t.Fatal("Store is no struct")
	}
	exported := map[string]bool{}
	for i := 0; i < fields.NumFields(); i++ {
		name := fields.Field(i).Name()
		if !ast.IsExported(name) {
			continue
		}
		exported[name] = true
		if _, said := storeFieldSetBy[name]; !said {
			t.Errorf("Store.%s is new: say in storeFieldSetBy who sets it. What a machine's app needs from the device in hand is a part of Host, handed out in Host.Wire (session.go)", name)
		}
	}
	for name := range storeFieldSetBy {
		if !exported[name] {
			t.Errorf("storeFieldSetBy names %s, which is no exported field of Store", name)
		}
	}

	// nameOf is a named struct's name, "" for anything else.
	nameOf := func(typ types.Type) string {
		if p, ok := typ.(*types.Pointer); ok {
			typ = p.Elem()
		}
		if n, ok := typ.(*types.Named); ok && n.Obj().Pkg() == appPkg {
			return n.Obj().Name()
		}
		return ""
	}
	var problems []string
	seen := 0
	scan := func(files []*ast.File, info *types.Info, shell bool) {
		for _, f := range files {
			at := fset.Position(f.Pos()).Filename
			base := filepath.Base(at)
			inSession := !shell && base == "session.go"
			set := func(expr ast.Expr) {
				sel, ok := expr.(*ast.SelectorExpr)
				if !ok {
					return
				}
				s := info.Selections[sel]
				if s == nil || s.Kind() != types.FieldVal {
					return
				}
				owner, field := nameOf(s.Recv()), sel.Sel.Name
				where := fmt.Sprintf("%s:%d", base, fset.Position(sel.Pos()).Line)
				if storeDoorFacts[owner+"."+field] {
					seen++
					if !inSession {
						problems = append(problems, fmt.Sprintf("%s sets %s.%s: it is a fact of the way into a machine, set by Host.Wire (session.go) for every way in", where, owner, field))
					}
					return
				}
				if owner != "Store" || !ast.IsExported(field) {
					return
				}
				seen++
				switch storeFieldSetBy[field] {
				case setByWire:
					if !inSession {
						problems = append(problems, fmt.Sprintf("%s sets Store.%s: a store is handed its parts by Host.Wire (session.go), so every way into a machine gets it or the table of ways in says why not. Put it on Host, or on Door", where, field))
					}
				case setByShell:
					if !shell && !inSession && base != "console_app.go" {
						problems = append(problems, fmt.Sprintf("%s sets Store.%s: it is a shell's own, set where a shell stands its top store", where, field))
					}
				}
			}
			ast.Inspect(f, func(n ast.Node) bool {
				switch n := n.(type) {
				case *ast.AssignStmt:
					for _, lhs := range n.Lhs {
						set(lhs)
					}
				case *ast.IncDecStmt:
					set(n.X)
				case *ast.CompositeLit:
					if tv, ok := info.Types[n]; ok && nameOf(tv.Type) == "Store" {
						seen++
						// The window's own store is made before its window (main.go), and wired with Host.Wire.
						if !inSession && !(shell && base == "main.go") {
							problems = append(problems, fmt.Sprintf("%s:%d makes a Store by hand: a machine's app is stood by Host.Stand (session.go)", base, fset.Position(n.Pos()).Line))
						}
					}
				}
				return true
			})
		}
	}
	scan(appFiles, appInfo, false)
	scan(shellFiles, shellInfo, true)
	sort.Strings(problems)
	for _, p := range problems {
		t.Error(p)
	}
	// The reading itself: a scan that stopped resolving selections would pass for ever.
	if seen < 60 {
		t.Errorf("only %d places that set a store's fields were read: the scan no longer sees them", seen)
	}
}
