package app

import (
	"os"
	"strings"
	"testing"
)

// Test Line on v0.7.16, Glass: the role sheet had no corner marks, was opaque and
// carried a 1px bright line down its left (2026-12-07). It is a k.Panel now, and its
// ink stripe is drawn only where the theme is not glass. This holds each half: the
// next sheet added here, or a hasty revert to a bare card, fails rather than looks wrong.
func TestRoleSheetWearsTheThemePanel(t *testing.T) {
	testRoleSheetIsAPanel(t)
	testRoleSheetStripeIsPaperOnly(t)
}

func testRoleSheetIsAPanel(t *testing.T) {
	src, err := os.ReadFile("role_sheet.go")
	if err != nil {
		t.Fatal(err)
	}
	code := string(src)
	if !strings.Contains(code, `k.Panel(panel, "sheet")`) {
		t.Error("role_sheet.go: the sheet is not k.Panel(panel, \"sheet\"): on glass it loses the material, the light edge and the corner marks")
	}
}

func testRoleSheetStripeIsPaperOnly(t *testing.T) {
	src, err := os.ReadFile("role_sheet.go")
	if err != nil {
		t.Fatal(err)
	}
	code := string(src)
	// The ink stripe suits the paper themes; on glass it is a bright line down the side.
	stripe := strings.Index(code, "InsetShadow(3, 0, 0, 0, k.Ink)")
	if stripe < 0 {
		return // removed outright: nothing to guard
	}
	guard := code[:stripe]
	if !strings.Contains(guard, "if !k.glassVI()") {
		t.Error("role_sheet.go: the sheet's ink stripe is drawn on every theme; draw it only when !k.glassVI()")
	}
}
