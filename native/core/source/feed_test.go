package source

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// THE TWO FEEDS CARRY THE SAME CHANGES (source.go · linkKind, streamKind). The daemon tells
// its own window what happens on the owner link, and every other device on its stream, by
// two sets of names. A change told on one feed and not the other is a thing that updates
// by itself on one device and waits for a reload on another: a device was never told a new
// row of the event log, so its bar did not follow the log, read marks made elsewhere did not
// reach it and no toast was shown, all of which the window had.
//
// The names are read out of the daemon's sources, each is given to the feed's own reading,
// and a change only one feed carries has its reason here or the test fails.
// See postmortem/2026-12-25-the-same-machine-is-a-different-app-from-each-device.md.

// windowOnlyChanges are told to the machine's own window and to no other device.
var windowOnlyChanges = map[Kind]string{
	FirstRunChanged:        "the first run is walked at the machine itself",
	AccountChanged:         "the whole account is at the machine; a device holds a session of its own",
	AccountRequestsChanged: "the whole account is at the machine; a device holds a session of its own",
	AccountEvent:           "the whole account is at the machine; a device holds a session of its own",
	ChatEventChanged:       "a shared card's room is opened at the window; a member's device follows the room's own stream",
	BrowserStepFrame:       "a cast's frames ride the link's own frames",
	NoteOpened:             "the machine opens a note in its own window, where its notification was pressed",
	NativeRunAsked:         "a step run in the desktop's own web view",
	RemoteHostChanged:      "the machine's own switch for remote control, set where the person sits",
	ListenChanged:          "the machine's own ear; a device hears with its own",
	UpdateStatusChanged:    "the app's own update, at the machine",
}

// deviceOnlyChanges are told on the stream and not to the machine's own window.
var deviceOnlyChanges = map[Kind]string{
	BuildChanged: "a page is told its machine was rebuilt, and loads again; the window is the build",
	StreamOpened: "a device's stream says its opening frames are out, and its notes' bodies are read then; the window's document comes whole",
}

func TestTheTwoFeedsCarryTheSameChanges(t *testing.T) {
	main := filepath.Join("..", "..", "..", "src", "main")
	var linkNames, streamNames []string
	toWindow := regexp.MustCompile(`(?:webContents|sender|contents|window)\.send\(\s*['"]([a-z][\w:.-]*)['"]`)
	err := filepath.WalkDir(main, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".ts") {
			return err
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		for _, m := range toWindow.FindAllStringSubmatch(string(raw), -1) {
			linkNames = append(linkNames, m[1])
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// The fleet's events go to the window by a name held in a constant (zoom-fleet.ts).
	linkNames = append(linkNames, "zoom-fleet:event")
	api, err := os.ReadFile(filepath.Join(main, "mobile-api.ts"))
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range regexp.MustCompile(`\bsend\(\s*"([a-z][\w:.-]*)"`).FindAllStringSubmatch(string(api), -1) {
		streamNames = append(streamNames, m[1])
	}
	// What the machine tells its owner rides the stream by the names of a table (OWNER_TOLD).
	table := regexp.MustCompile(`OWNER_TOLD = \[([^\]]*)\]`).FindStringSubmatch(string(api))
	if table == nil {
		t.Fatal("mobile-api.ts has no OWNER_TOLD: the scrape no longer matches")
	}
	for _, m := range regexp.MustCompile(`"([^"]+)"`).FindAllStringSubmatch(table[1], -1) {
		streamNames = append(streamNames, m[1])
	}
	if len(linkNames) < 25 || len(streamNames) < 20 {
		t.Fatalf("read %d events to the window and %d on the stream: the scrape no longer matches", len(linkNames), len(streamNames))
	}

	window, device := map[Kind]string{}, map[Kind]string{}
	for _, name := range linkNames {
		if kind, ok := linkKind(name); ok {
			window[kind] = name
		}
	}
	for _, name := range streamNames {
		if kind, ok := streamKind(name); ok {
			device[kind] = name
		}
	}
	// A device follows the fleet on a stream of its own (/api/fleet/stream; followFleet).
	device[FleetChanged] = "/api/fleet/stream"

	var missing []string
	for kind, name := range window {
		if _, both := device[kind]; both {
			if _, listed := windowOnlyChanges[kind]; listed {
				t.Errorf("%s is told on the stream now: take it out of windowOnlyChanges", kind)
			}
			continue
		}
		if _, listed := windowOnlyChanges[kind]; !listed {
			missing = append(missing, string(kind)+" (the window is told "+name+"; no event of the stream carries it)")
		}
	}
	for kind, name := range device {
		if _, both := window[kind]; both {
			if _, listed := deviceOnlyChanges[kind]; listed {
				t.Errorf("%s is told to the window now: take it out of deviceOnlyChanges", kind)
			}
			continue
		}
		if _, listed := deviceOnlyChanges[kind]; !listed {
			missing = append(missing, string(kind)+" (the stream says "+name+"; the window is told nothing of it)")
		}
	}
	sort.Strings(missing)
	if len(missing) > 0 {
		t.Errorf("a change one feed carries and the other does not:\n  %s\n"+
			"Tell it on both (main: webContents.send and the stream; source.go: linkKind and streamKind),\n"+
			"or give it its reason in windowOnlyChanges or deviceOnlyChanges.", strings.Join(missing, "\n  "))
	}
	for kind := range windowOnlyChanges {
		if _, told := window[kind]; !told {
			t.Errorf("windowOnlyChanges names %s, which the window is no longer told", kind)
		}
	}
	for kind := range deviceOnlyChanges {
		if _, told := device[kind]; !told {
			t.Errorf("deviceOnlyChanges names %s, which the stream no longer says", kind)
		}
	}
}
