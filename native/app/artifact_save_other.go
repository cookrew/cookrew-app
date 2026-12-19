//go:build !js

package app

import (
	"os"
	"path/filepath"
)

// saveDownload keeps bytes in ~/Downloads under name (the artifact sheet's Save).
func saveDownload(name, _ string, data []byte) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(home, "Downloads", filepath.Base(name)), data, 0o644)
}
