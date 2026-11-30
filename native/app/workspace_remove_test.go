package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand/v2"
	"os/exec"
	"reflect"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

func TestRemoveLinesMatchRenderer(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	r := rand.New(rand.NewPCG(2, 9))
	names := []string{"Planner", "Reviewer", "Checker", "Notes", "Writer"}
	dirs := []string{"/w/a", "/w/b", "/w/c", "/w/wt"}
	type q struct {
		Plan     source.WorkspaceRemovePlan `json:"plan"`
		Done     bool                       `json:"done"`
		Worktree bool                       `json:"worktree"`
	}
	var qs []q
	for i := 0; i < 600; i++ {
		p := source.WorkspaceRemovePlan{ID: "x", Name: "X", Stops: []string{}, Keeps: []string{}, Forks: []source.WorkspaceFork{}, Notes: r.IntN(3), Browsers: r.IntN(3)}
		p.Stops = append(p.Stops, names[:r.IntN(len(names)+1)]...)
		p.Keeps = append(p.Keeps, dirs[:r.IntN(len(dirs)+1)]...)
		if r.IntN(2) == 0 {
			p.Forks = append(p.Forks, source.WorkspaceFork{Worktree: "/w/wt", Branch: "lane/x", Removable: r.IntN(2) == 0, Reason: []string{"", "It has 2 uncommitted changes."}[r.IntN(2)]})
		}
		qs = append(qs, q{p, r.IntN(2) == 0, r.IntN(2) == 0})
	}
	var in bytes.Buffer
	for _, x := range qs {
		b, _ := json.Marshal(x)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/door.mjs")
	cmd.Stdin = &in
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	for i := 0; sc.Scan(); i++ {
		var want []string
		json.Unmarshal(sc.Bytes(), &want)
		if got := removeLines(qs[i].Plan, qs[i].Done, qs[i].Worktree); !reflect.DeepEqual(got, want) {
			t.Fatalf("%+v\n got %q\nwant %q", qs[i], got, want)
		}
	}
}
