package app

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

func TestNewDeviceCardFitsWrappedDescription(t *testing.T) {
	const width, height = 390, 844
	sources := deviceSources(deviceSourceOptions{Surface: "console", Username: "fixture"}, nil, "", false)
	computer := sources[1]
	tt := ui.NewTester(func(c *ui.Context) {
		RegisterFonts()
		k := InkOf("ink", false)
		newDeviceDialog(c, k, width, height, nil, func(inner float32) {
			newSheetView(c, k, inner, k.face(), "New device", nil, sources, computer.ID, "", false,
				func(string) {}, func() {}, func() {})
		})
	}, width, height)

	card, ok := tt.Find(computer.Name)
	if !ok {
		t.Fatal("missing computer card")
	}
	description, ok := tt.Find(computer.Meta)
	if !ok {
		t.Fatal("missing computer description")
	}

	// Measure the same wrapped text at its natural height. The old estimate gave the
	// description a two-line box even though the last word wrapped onto a third line.
	measurement := ui.NewTester(func(c *ui.Context) {
		ui.Text(c, computer.Meta).Font(Mono).FontSize(10).LineHeight(1.3).Width(description.W)
	}, width, height)
	natural, ok := measurement.Find(computer.Meta)
	const pixelTolerance = 1
	const minDescriptionHeight = 3*13 - pixelTolerance
	const minBottomPadding = 9 - pixelTolerance
	if !ok || natural.H < minDescriptionHeight {
		t.Fatalf("expected a three-line description, got %+v", natural)
	}
	if description.H < natural.H || description.Y+natural.H > card.Y+card.H-minBottomPadding {
		t.Errorf("the description at %+v needs %.1f high and clear space above the card's border at %.1f", description, natural.H, card.Y+card.H)
	}
}
