package app

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

func (t *teamSource) ListTurns(context.Context, string) ([]source.TurnRecord, error) {
	return []source.TurnRecord{{Index: 1, Prompt: "Plan the İstanbul release"}, {Index: 2, Title: "Shipped 中文 docs 🚀"}}, nil
}
func (t *teamSource) ForkTerminal(context.Context, string, *int) error { return nil }

func (t *teamSource) SandboxProviders(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":true,"value":[{"account":"c","deviceId":"p1","name":"Cookrew Cloud","official":true,"online":true,"sandboxes":{"capacity":5,"free":2,"lifetimeMs":1}}]}`), nil
}
func (t *teamSource) SandboxOrders(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":true,"value":[]}`), nil
}
func (t *teamSource) SandboxOrder(_ context.Context, provider, task string) (json.RawMessage, error) {
	t.note("order " + provider + " " + task)
	return json.RawMessage(`{"ok":true,"value":{"id":"o1","name":"Sandbox İ","state":"queued","deviceId":null,"error":null}}`), nil
}
func (t *teamSource) SandboxEnd(_ context.Context, id string) (json.RawMessage, error) {
	t.note("end " + id)
	return json.RawMessage(`{"ok":true,"value":{"id":"o1","name":"Sandbox İ","state":"ended","deviceId":null,"error":null}}`), nil
}

func answer(status int, ct string, body string, h ...string) *api.Answer {
	header := http.Header{}
	header.Set("content-type", ct)
	for i := 0; i+1 < len(h); i += 2 {
		header.Set(h[i], h[i+1])
	}
	return &api.Answer{Status: status, Header: header, Body: []byte(body)}
}

func (t *teamSource) ArtifactView(_ context.Context, id string) (*api.Answer, error) {
	return answer(200, "application/json", `{"kind":"note","name":"N","title":"Plan 中文","markdown":"# Heading İ\n\nbody text"}`), nil
}
func (t *teamSource) FilesRoots(context.Context) (*api.Answer, error) {
	return answer(200, "application/json", `{"roots":[{"name":"Home","path":"/Users/x"}]}`), nil
}
func (t *teamSource) FilesList(_ context.Context, root, path string) (*api.Answer, error) {
	t.note("list " + root + " " + path)
	if path == "" {
		return answer(200, "application/json", `{"path":"","entries":[{"name":"notes.md","kind":"file","size":1,"mtimeMs":1},{"name":"docs","kind":"dir","size":0,"mtimeMs":1},{"name":"sock","kind":"other","size":0,"mtimeMs":1}],"truncated":true}`), nil
	}
	return answer(403, "application/json", `{"why":"That folder is not shared."}`), nil
}
func (t *teamSource) FilesRaw(_ context.Context, root, path string) (*api.Answer, error) {
	t.note("raw " + path)
	return answer(200, "text/markdown", "# 文档 notes\n\nhello", "x-cookrew-file", "notes.md"), nil
}

func TestTurnChooser(t *testing.T) {
	s, _, tt, settle := runTeams(t)
	boardSelect(t, tt, settle, "Planner", "Reviewer", "Checker")
	click(t, tt, settle, "FORK TEAM", "Choose the checkpoint this agent forks from")
	if !tt.HasText("LATEST CHECKPOINT") || !tt.HasText("Plan the İstanbul release") || !tt.HasText("Shipped 中文 docs 🚀") {
		t.Fatalf("chooser: %q", tt.Texts())
	}
	click(t, tt, settle, "ASSEMBLE")
	if !tt.HasText("ASSEMBLE (0)") || !tt.HasText("” or switch it off ASSEMBLE.") {
		t.Fatalf("assembly hint: %q", tt.Texts())
	}
	click(t, tt, settle, "T2")
	if !tt.HasText("ASSEMBLE (1)") || tt.HasText("” or switch it off ASSEMBLE.") {
		t.Fatalf("assembled: %q", tt.Texts())
	}
	spec := s.teams.fork.spec()
	if c := spec.Choices[0]; c.Mode != "assembled" || len(c.TurnIndexes) != 1 || c.TurnIndexes[0] != 2 {
		t.Fatalf("spec %+v", spec.Choices[0])
	}
}

func TestNewDeviceOrdersSandbox(t *testing.T) {
	s, src, tt, settle := runTeams(t)
	s.account.status.Username = "bob"
	s.stop = StopDevices
	tt.Frame()
	click(t, tt, settle, "New device")
	if !tt.HasText("Cookrew Cloud · free · 24 h · 2 of 5 free") || !tt.HasText("START CLOUD SANDBOX") || !tt.HasText("A phone") {
		t.Fatalf("sheet: %q", tt.Texts())
	}
	click(t, tt, settle, "First task (optional)")
	tt.Type("Review the 中文 docs")
	tt.Frame()
	click(t, tt, settle, "START CLOUD SANDBOX")
	if got := src.called(); got[len(got)-1] != "order p1 Review the 中文 docs" || s.teams.device != nil {
		t.Fatalf("calls %q", got)
	}
	if !tt.HasText("Sandbox İ") || !tt.HasText("Waiting for a slot") {
		t.Fatalf("tile: %q", tt.Texts())
	}
	click(t, tt, settle, "Remove")
	// Remove asks first (sandbox_remove_confirm.go): nothing is ended until the sheet's own Remove.
	if got := src.called(); got[len(got)-1] == "end o1" || !tt.HasText(sandboxRemoveTitle) {
		t.Fatalf("Remove did not ask: %q", got)
	}
	click(t, tt, settle, sandboxRemoveConfirm)
	if got := src.called(); got[len(got)-1] != "end o1" || !tt.HasText("Sandbox İ ended.") {
		t.Fatalf("end: %q %q", got, tt.Texts())
	}
}

func TestFilesAndArtifact(t *testing.T) {
	s, src, tt, settle := runTeams(t)
	// Files is the menu's (more_menu.go): the computer's shared folders, from any page.
	click(t, tt, settle, "More", "Files…", "Home")
	if !tt.HasText("notes.md") || !tt.HasText("Folder") || !tt.HasText("Unavailable") || !tt.HasText("Only part of this folder is shown.") {
		t.Fatalf("folder: %q", tt.Texts())
	}
	// The listing is ordered as it arrives: the machine sent the file first, the folder is drawn first.
	if got := s.teams.files.entries; len(got) != 3 || got[0].Name != "docs" || got[1].Name != "notes.md" {
		t.Fatalf("the listing as it is held: %+v", got)
	}
	click(t, tt, settle, "docs")
	if !tt.HasText("That folder is not shared.") {
		t.Fatalf("refusal: %q", tt.Texts())
	}
	click(t, tt, settle, "Back", "notes.md")
	if !tt.HasText("文档 notes") {
		t.Fatalf("preview: %q", tt.Texts())
	}
	click(t, tt, settle, "Back")
	if s.teams.files == nil || s.teams.files.at.Kind != "folder" {
		t.Fatalf("back: %+v", s.teams.files)
	}
	if got := strings.Join(src.called(), ","); !strings.Contains(got, "list /Users/x ,list /Users/x docs,list /Users/x ,raw notes.md") {
		t.Fatalf("calls %s", got)
	}
	s.teams.files = nil
	s.openArtifact("n1", "Note card")
	settle()
	if !tt.HasText("Plan 中文") || !tt.HasText("Heading İ") {
		t.Fatalf("artifact: %q", tt.Texts())
	}
}
