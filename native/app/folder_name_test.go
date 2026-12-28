package app

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A folder has its own name, and its place in short, by the rule of the system that spelled its
// path: a Windows machine's folder was its whole path.
func TestAFolderIsNamedByItsOwnSystemsRule(t *testing.T) {
	for _, c := range []struct{ path, name, short string }{
		{"/Users/me/work/site", "site", "…/work/site"},
		{"/w/release/", "release", "/w/release/"},
		{"/", "/", "/"},
		{"site", "site", "site"},
		{"", "", ""},
		{`C:\work\site`, "site", `C:\work\site`},
		{`C:\Users\me\work\site`, "site", `…\work\site`},
		{`c:/Users/me/work/site`, "site", "…/work/site"},
		{`D:\`, `D:\`, `D:\`},
		{`\\wsl.localhost\Ubuntu\home\me\site\`, "site", `…\me\site`},
		{`/Users/me/odd\name`, `odd\name`, `…/me/odd\name`}, // not Windows': the backslash is a letter of the name
	} {
		if got := dirLabel(c.path); got != c.name {
			t.Errorf("the name of %q is %q, want %q", c.path, got, c.name)
		}
		if got := shortDir(c.path); got != c.short {
			t.Errorf("%q in short is %q, want %q", c.path, got, c.short)
		}
	}
}

// A card that works in a lane's worktree says so on a Windows machine as well.
func TestALaneOnAWindowsMachineIsALane(t *testing.T) {
	for _, c := range []struct{ cwd, want string }{
		{"/w/release/.claude/worktrees/scout", "in a lane"},
		{`C:\work\site\.claude\worktrees\scout`, "in a lane"},
		{"/w/release", "shared tree"},
		{`C:\work\site`, "shared tree"},
		{"/w/release/.claude/worktrees", "shared tree"},
		{"/w/my.claude/worktrees-old/x", "shared tree"},
	} {
		if got := laneSub(&Card{Cwd: c.cwd}); got != c.want {
			t.Errorf("a card in %q says %q, want %q", c.cwd, got, c.want)
		}
	}
}

// In its workspace's directories a Windows machine's folder stands under its own name, its
// path whole on the line below.
func TestAWindowsFolderHasItsNameInItsWorkspacesDirectories(t *testing.T) {
	src := &dirSource{accountSource: &accountSource{fx: loadFixture(t)}, dirs: []string{`C:\Users\me\work\site`, `D:\notes`}}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopWorkspaces}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	settle := func() {
		for {
			select {
			case fn := <-updates:
				fn()
			case <-time.After(200 * time.Millisecond):
				return
			}
		}
	}
	settle()
	tt := ui.NewTester(s.View, 1180, 760)
	s.openWorkspaceWall()
	tt.Frame()
	if len(s.List.Workspaces) > 1 {
		tt.Key(0, ui.KeyLeft)
		tt.Frame()
	}
	if err := tt.Click("Directories"); err != nil {
		t.Fatal(err)
	}
	settle()
	tt.Frame()
	saveChatShot(t, tt, "folder-directories.png")
	texts := tt.Texts()
	for _, want := range []string{"site", `C:\Users\me\work\site`, "notes", `D:\notes`} {
		if !slices.Contains(texts, want) {
			t.Errorf("no %q in the directories: %q", want, texts)
		}
	}
}

// A card's menu says where its agent works by the folder's last two names, on every way in: of a
// Windows machine's path it showed the start, cut where the row ended.
func TestACardsMenuNamesAWindowsFolderInShortOnEverySource(t *testing.T) {
	asShipped(t)
	offered := 0
	onEverySource(t, 1180, func(t *testing.T, sw *sourceWorld) {
		s, tt := sw.s, sw.tt
		sw.settle()
		a, _ := chatTwoAgents(t, s)
		s.openCardMenu(a.ID, 60, 120)
		sw.settle()
		n := s.cardNode(a.ID)
		if n == nil {
			t.Fatalf("no card of the first agent: %q", tt.Texts())
		}
		if !cardAffordances(n, false, false).workdir {
			return // a card served from someone else's app is not moved from here
		}
		offered++
		n.Cwd = `C:\Users\me\work\site`
		tt.Frame()
		saveChatShot(t, tt, "folder-menu-"+sw.kind+".png")
		if texts := tt.Texts(); !slices.Contains(texts, `…\work\site`) {
			t.Errorf("the menu does not say …\\work\\site: %q", texts)
		}
	})
	if offered == 0 {
		t.Fatal("no way in offered WORKDIR: nothing was checked")
	}
	t.Logf("WORKDIR was offered, and read, on %d of %d ways in", offered, len(sourceKinds))
}

// folderSource is a machine that takes a first folder: it checks it, keeps it, and saves the name.
type folderSource struct{ renameSource }

func (f folderSource) CheckWorkspace(_ context.Context, name, _ string) (source.WorkspaceCheck, error) {
	f.note("check " + name)
	return source.WorkspaceCheck{OK: true}, nil
}
func (folderSource) AddWorkspaceDir(context.Context, string, string) error    { return nil }
func (folderSource) RemoveWorkspaceDir(context.Context, string, string) error { return nil }
func (folderSource) SetPrimaryDir(context.Context, string, string) error      { return nil }
func (folderSource) SetWorkspaceBrief(context.Context, string, string) error  { return nil }
func (folderSource) SetTerminalDir(context.Context, string, string) error     { return nil }

// The first folder gives its workspace the folder's own name: a Windows machine set up from
// another system (a Mac, a phone, a browser) got the whole path for a name.
func TestAFirstFolderOnAWindowsMachineNamesItsWorkspace(t *testing.T) {
	r, fake := newRenameRig(t, "")
	held := r.s.src.(renameSource)
	for i := range held.list.Workspaces {
		if held.list.Workspaces[i].ID == held.list.ActiveID {
			held.list.Workspaces[i].Name = "My Workspace"
		}
	}
	r.s.src = folderSource{held}
	if err := r.s.useFolder(`C:\Users\me\work\site`); err != nil {
		t.Fatal(err)
	}
	seen := fake.seen()
	for _, want := range []string{"check site", "rename " + held.list.ActiveID + " site"} {
		if !slices.Contains(seen, want) {
			t.Errorf("no %q in what the machine was asked: %q", want, seen)
		}
	}
	if r.s.firstAutoName != "site" {
		t.Errorf("the name kept as the first folder's is %q", r.s.firstAutoName)
	}
}

// The first run's page shows the chosen folder by its own name, and says the workspace is called so.
func TestTheFirstRunShowsAWindowsFolderByItsName(t *testing.T) {
	s, settle := p5Store(t)
	s.stop = StopWorkspaces
	s.first = &firstRun{stage: "task", folder: `C:\Users\me\work\site`}
	settle()
	tt := ui.NewTester(s.View, 1180, 900)
	tt.Frame()
	saveChatShot(t, tt, "folder-first-run.png")
	texts := tt.Texts()
	for _, want := range []string{"site", `C:\Users\me\work\site`, "This workspace is now called site."} {
		if !slices.Contains(texts, want) {
			t.Errorf("no %q on the first run's page: %q", want, texts)
		}
	}
}
