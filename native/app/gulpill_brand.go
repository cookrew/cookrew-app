package app

import (
	_ "embed"
	"sync"

	"github.com/egoist/mygo/ui"
)

const ProductName = "gulpill 咕噜皮"

//go:embed brand/symbol.svg
var gulpillSymbol []byte

//go:embed brand/horizontal.svg
var gulpillHorizontal []byte

//go:embed brand/logo.svg
var gulpillLogo []byte

var (
	gulpillSymbolImage     = sync.OnceValue(func() *ui.SVG { return ui.MustParseSVG(gulpillSymbol) })
	gulpillHorizontalImage = sync.OnceValue(func() *ui.SVG { return ui.MustParseSVG(gulpillHorizontal) })
	gulpillLogoImage       = sync.OnceValue(func() *ui.SVG { return ui.MustParseSVG(gulpillLogo) })
)

func brandSymbol(c *ui.Context, width float32) ui.Element {
	return ui.Image(c, gulpillSymbolImage()).Size(width, width*423/493).Label(ProductName)
}

func brandHorizontal(c *ui.Context, width float32) ui.Element {
	return ui.Box(c).Size(width, width*330/1580).Radius(8).Background(ui.RGB(0xff, 0xf9, 0xf1)).Children(func() { // round: brand artwork
		ui.Image(c, gulpillHorizontalImage()).Fill().Label(ProductName)
	})
}

func brandWelcome(c *ui.Context, width float32) ui.Element {
	return ui.Box(c).Size(width, width*655/880).Radius(12).Background(ui.RGB(0xff, 0xf9, 0xf1)).Children(func() { // round: brand artwork
		ui.Image(c, gulpillLogoImage()).Fill().Label(ProductName)
	})
}
