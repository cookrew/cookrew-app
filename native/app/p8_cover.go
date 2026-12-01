package app

import (
	"regexp"
	"strings"
)

// THE INSTALLED APP'S CUTOUT (fullscreen.ts · startInstalledCover): a phone's page opened
// from the home screen in full-screen display mode draws under the notch — its viewport tag
// gains viewport-fit=cover. withCover is fullscreen.ts · withCover.
var viewportFit = regexp.MustCompile(`(?i)^viewport-fit\s*=`)

func withCover(content string) string {
	var kept []string
	for _, part := range strings.Split(content, ",") {
		part = strings.TrimFunc(part, isJSSpace)
		if part != "" && !viewportFit.MatchString(part) {
			kept = append(kept, part)
		}
	}
	return strings.Join(append(kept, "viewport-fit=cover"), ", ")
}
