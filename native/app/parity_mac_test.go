package app

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

// THE PARITY REFERENCES ARE THE MAC'S (native/WINDOWS.md · W7).
//
// parity/ref holds what the Electron app and the React console drew on a Mac,
// shot by the parity/ref-*.mjs scripts. On Windows the text is DirectWrite's, in
// Windows' fonts (Segoe UI, Microsoft YaHei UI: W3's stacks), so a comparison
// there measures the system and not the drawing: every one of them drifted on
// the runners (base run 47031960974). Windows' own references are W7's (P1).
//
// parityOnMac is called where a test is about to read a reference: on Windows
// the test (or subtest) stops there, skipped, and what it asserted before still
// counted. Elsewhere it does nothing. TestEveryParityReadIsMacOnly keeps every
// read behind it.
func parityOnMac(t testing.TB) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the parity references are Mac renders (Electron and React on macOS); Windows' own comparison is W7's (native/WINDOWS.md)")
	}
}

// parityRef is the reference folder as code names it: a string with parity/ref
// as a whole path segment ("../parity/ref/p7-", not parity/ref-fixture), or a
// filepath.Join with "parity" then "ref".
var parityRef = regexp.MustCompile(`(^|/)parity/ref(/|$)`)

func namesParityRef(n ast.Node) bool {
	str := func(e ast.Expr) string {
		b, ok := e.(*ast.BasicLit)
		if !ok || b.Kind != token.STRING {
			return ""
		}
		s, _ := strconv.Unquote(b.Value)
		return s
	}
	switch x := n.(type) {
	case *ast.BasicLit:
		return parityRef.MatchString(str(x))
	case *ast.CallExpr:
		if sel, ok := x.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "Join" {
			for i := 0; i+1 < len(x.Args); i++ {
				if str(x.Args[i]) == "parity" && str(x.Args[i+1]) == "ref" {
					return true
				}
			}
		}
	}
	return false
}

// Every test that reads a parity reference does so after parityOnMac: each
// expression in this package's tests that names the reference folder has a
// parityOnMac(…) statement before it in a list of statements around it (its
// own block, or one it sits inside). A reference named anywhere else — outside
// any function, or with no such call first — fails here, on every system.
func TestEveryParityReadIsMacOnly(t *testing.T) {
	paths, err := filepath.Glob("*_test.go")
	if err != nil || len(paths) == 0 {
		t.Fatalf("no tests to read: %v", err)
	}
	fset := token.NewFileSet()
	reads := 0
	for _, path := range paths {
		f, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		var stack []ast.Node
		ast.Inspect(f, func(n ast.Node) bool {
			if n == nil {
				stack = stack[:len(stack)-1]
				return false
			}
			stack = append(stack, n)
			if !namesParityRef(n) {
				return true
			}
			reads++
			if !guardedBefore(stack, n.Pos()) {
				t.Errorf("%s reads a parity reference with no parityOnMac(t) before it", fset.Position(n.Pos()))
			}
			return true
		})
	}
	// The test reads what it guards: none found would be a broken matcher.
	if reads < 40 {
		t.Fatalf("found %d reads of parity/ref; the matcher no longer sees them", reads)
	}
}

// guardedBefore says whether a parityOnMac(…) statement comes before pos in a
// statement list that encloses it.
func guardedBefore(stack []ast.Node, pos token.Pos) bool {
	for i := len(stack) - 2; i >= 0; i-- {
		var list []ast.Stmt
		switch x := stack[i].(type) {
		case *ast.BlockStmt:
			list = x.List
		case *ast.CaseClause:
			list = x.Body
		case *ast.CommClause:
			list = x.Body
		}
		for _, s := range list {
			if s.Pos() >= pos {
				break
			}
			if es, ok := s.(*ast.ExprStmt); ok {
				if c, ok := es.X.(*ast.CallExpr); ok {
					if id, ok := c.Fun.(*ast.Ident); ok && id.Name == "parityOnMac" {
						return true
					}
				}
			}
		}
	}
	return false
}

// The guard sees an unguarded read, and a guarded one as guarded.
func TestTheParityGuardSeesReads(t *testing.T) {
	// REF stands for the folder, so this file names it nowhere itself.
	src := strings.ReplaceAll(`package app
func a(t *testing.T) { readPNG(filepath.Join("..", "parity", "ref", "x.png")) }
func b(t *testing.T) { parityOnMac(t); readPNG("../REF/x.png") }
func c(t *testing.T) { parityOnMac(t); t.Run("x", func(t *testing.T) { readPNG("../REF/y.png") }) }
func d(t *testing.T) { readPNG("../REF-fixture/x.png"); os.ReadFile("../parity/out/x.png") }
func e(t *testing.T) { readPNG("../REF/z.png"); parityOnMac(t) }
`, "REF", "parity"+"/ref")
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, "x.go", src, 0)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{} // function -> guarded
	var stack []ast.Node
	fn := ""
	ast.Inspect(f, func(n ast.Node) bool {
		if n == nil {
			stack = stack[:len(stack)-1]
			return false
		}
		stack = append(stack, n)
		if d, ok := n.(*ast.FuncDecl); ok {
			fn = d.Name.Name
		}
		if namesParityRef(n) {
			got[fn] = guardedBefore(stack, n.Pos())
		}
		return true
	})
	want := map[string]bool{"a": false, "b": true, "c": true, "e": false}
	if len(got) != len(want) {
		t.Fatalf("reads seen in %v, want %v", got, want)
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s: guarded %v, want %v", k, got[k], v)
		}
	}
}
