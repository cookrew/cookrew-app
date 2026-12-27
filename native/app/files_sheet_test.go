package app

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// bigFolder is a listing as a machine sends a large folder: 2,000 entries (src/main/file-server.ts ·
// FILE_LIST_MAX), files, folders and what cannot be opened mixed, cut at the most it sends.
func bigFolder() *filesSheet {
	root := fileRoot{Name: "Projects", Path: "/p"}
	entries := make([]fileEntry, 2000)
	for i := range entries {
		kind := "file"
		switch {
		case i%97 == 5:
			kind = "other"
		case i%7 == 3:
			kind = "dir"
		}
		entries[i] = fileEntry{Name: fmt.Sprintf("entry-%04d.txt", i), Kind: kind}
	}
	return &filesSheet{at: filesLocation{Kind: "folder", Root: &root, Folders: []string{"a"}}, phase: "folder", entries: filesOrdered(entries), truncated: true}
}

// A listing is drawn with its folders first and the rest as the machine sent them; what the machine
// sent is not what is sorted.
func TestAListingIsOrderedWithItsFoldersFirst(t *testing.T) {
	sent := []fileEntry{{Name: "b.txt", Kind: "file"}, {Name: "z", Kind: "dir"}, {Name: "sock", Kind: "other"}, {Name: "a", Kind: "dir"}, {Name: "a.txt", Kind: "file"}}
	was := slices.Clone(sent)
	var got []string
	for _, e := range filesOrdered(sent) {
		got = append(got, e.Name)
	}
	if want := []string{"z", "a", "b.txt", "sock", "a.txt"}; !slices.Equal(got, want) || !slices.Equal(sent, was) {
		t.Fatalf("ordered %q, want %q; the listing sent is now %v", got, want, sent)
	}
}

// A folder of 2,000 entries built 2,000 rows on every frame (5.4 ms of each, with nothing moving). A
// frame builds the rows in view; what a person sees and presses is the same: the path, the folders
// first, a finger pans the rows by as far as it moved, a tap on a folder opens it, and the end of the
// listing says it was cut. On each of the ways in.
func TestAFolderBuildsTheRowsInView(t *testing.T) {
	offered := 0
	onEverySource(t, 1280, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		if _, ok := s.src.(source.Artifacts); !ok {
			// A way in whose source serves no files does not open the sheet (openFiles): nothing is drawn there.
			if s.openFiles(); s.teams.files != nil {
				t.Fatal("the Files sheet opened over a source that serves no files")
			}
			return
		}
		offered++
		f := bigFolder()
		s.teams.files = f
		sw.settle()
		built := func() int {
			n := 0
			for _, text := range tt.Texts() {
				if strings.HasPrefix(text, "entry-") {
					n++
				}
			}
			return n
		}
		// A text and its row's name each count: a screenful is well under a twentieth of the folder.
		if n := built(); n == 0 || n > 100 {
			t.Fatalf("%d of the folder's row texts are built in one frame (2,000 entries)", n)
		}
		first, second := f.entries[0].Name, f.entries[5].Name
		at, ok := tt.Find(first)
		if _, path := tt.Find("Folder path"); !ok || !path || f.entries[0].Kind != "dir" || !tt.HasText("Folder") {
			t.Fatalf("the folder's head: first row %q found %v, path %v: %q", first, ok, path, tt.Texts())
		}

		// A finger pans: the rows move with it, by as far as it went.
		start, _ := tt.Find(second)
		x, y := start.X+start.W/2, start.Y+start.H/2
		tt.FingerDown(x, y)
		for i := 0; i < 10; i++ {
			y -= 9
			tt.FingerMove(x, y)
			tt.Advance(16 * time.Millisecond)
		}
		now, still := tt.Find(second)
		if moved := start.Y - now.Y; !still || moved < 60 || moved > 90 {
			t.Fatalf("a finger moved 90 up and the row moved %v (found %v)", moved, still)
		}
		tt.FingerUp(x, y)
		tt.Advance(3 * time.Second)
		sw.settle()
		if n := built(); n == 0 || n > 100 {
			t.Fatalf("after the pan %d row texts are built", n)
		}
		if s.teams.files != f || len(f.at.Folders) != 1 {
			t.Fatalf("a pan opened something: %+v", f.at)
		}

		// A tap on a folder that is in view now opens it.
		var folder string
		var where struct{ x, y float32 }
		for _, e := range f.entries {
			if r, ok := tt.Find(e.Name); ok && e.Kind == "dir" && r.Y > at.Y+at.H {
				folder, where.x, where.y = e.Name, r.X+r.W/2, r.Y+r.H/2
				break
			}
		}
		if folder == "" {
			t.Fatalf("no folder in view after the pan: %q", tt.Texts())
		}
		tt.FingerDown(where.x, where.y)
		tt.FingerUp(where.x, where.y)
		sw.settle()
		if got := s.teams.files; got == nil || !slices.Equal(got.at.Folders, []string{"a", folder}) {
			t.Fatalf("a tap on %q opened %+v", folder, got)
		}

		// The end of the listing: its last entry, and the words of a listing that was cut.
		end := bigFolder()
		s.teams.files = end
		sw.settle()
		mid, _ := tt.Find(end.entries[3].Name)
		tt.Scroll(mid.X+mid.W/2, mid.Y+mid.H/2, 0, 1_000_000)
		sw.settle()
		last := end.entries[len(end.entries)-1].Name
		if _, ok := tt.Find(last); !ok || !tt.HasText("Only part of this folder is shown.") || built() > 100 {
			t.Fatalf("at the end: last entry found %v, %d row texts built: %q", ok, built(), tt.Texts())
		}
	})
	if offered < len(sourceKinds)-1 {
		t.Fatalf("the sheet was checked on %d of %d ways in", offered, len(sourceKinds))
	}
}

// BenchmarkFilesSheetFrame is one frame of the Files sheet on a portrait phone with a folder of
// 2,000 entries open, nothing moving: 5.4 ms when every entry's row was built, 0.8 ms by the screenful.
func BenchmarkFilesSheetFrame(b *testing.B) {
	s := chatFeedStore()
	s.shell.chatTour = "done"
	s.teams.files = bigFolder()
	tt := ui.NewTester(s.View, 390, 844)
	for i := 0; i < 3; i++ {
		tt.Frame()
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		tt.Frame()
	}
}
