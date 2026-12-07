package app

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// StoredSkin is the skin this Mac kept (~/.cookrew/skin.json), so a window can be made with
// the right material before the daemon answers: Glass starts clear, every other skin opaque.
func StoredSkin() string {
	root := os.Getenv("COOKREW_HOME")
	if root == "" {
		root = filepath.Join(os.Getenv("HOME"), ".cookrew")
	}
	raw, err := os.ReadFile(filepath.Join(root, "skin.json"))
	if err != nil {
		return "ink"
	}
	var kept struct{ Skin string }
	if json.Unmarshal(raw, &kept) != nil || !isSkinID(kept.Skin) {
		return "ink"
	}
	return kept.Skin
}

// SkinIsGlass is whether a skin draws through the window's material.
func SkinIsGlass(id string) bool {
	vi, ok := skinVIOf(id)
	return ok && vi.Chrome.Terminal == "glass"
}

// skinVIOf is a skin's whole-app VI as generated into tokens.json, nil for one without.
func skinVIOf(id string) (*skinVI, bool) {
	s, ok := skins[id]
	if !ok || s.VI == nil {
		return nil, false
	}
	return s.VI, true
}
