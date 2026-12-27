package source

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// The bodies are read from the document's own route, at this client's seat: a few notes by name,
// many as all, and a room member's road is never asked (its notes come whole).
func TestTheBodiesAreReadFromTheDocumentsRoute(t *testing.T) {
	var asked []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Path+"?"+r.URL.RawQuery)
		fmt.Fprint(w, `{"bodies":{"n1":{"tag":"t1","content":"whole words"}}}`)
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	r := &Remote{API: client}
	if r.canvasPath() != "/api/workspace?canvas=1&notes=later&changes=1" || r.canvasQuery(false) != "canvas=1&notes=later&changes=1" {
		t.Fatalf("the document is asked as %q and %q", r.canvasPath(), r.canvasQuery(false))
	}
	r.TakeSeat("w2")
	bodies, err := r.NoteBodies(context.Background(), []string{"n1", "n2"})
	if err != nil || bodies["n1"] != (NoteBody{Tag: "t1", Content: "whole words"}) {
		t.Fatalf("bodies %v, %v", bodies, err)
	}
	many := make([]string, noteBodiesNamed+1)
	for i := range many {
		many[i] = fmt.Sprint("n", i)
	}
	if _, err := r.NoteBodies(context.Background(), many); err != nil {
		t.Fatal(err)
	}
	want := []string{"/api/workspace?bodies=n1%2Cn2&seat=w2", "/api/workspace?bodies=all&seat=w2"}
	if strings.Join(asked, " ") != strings.Join(want, " ") {
		t.Fatalf("asked %q, want %q", asked, want)
	}
	member := api.NewConsole(nil)
	member.Enter(api.Scope{Base: server.URL})
	member.NoRouteSchema = true
	if _, err := (&Remote{API: member}).NoteBodies(context.Background(), []string{"n1"}); err == nil || len(asked) != 2 {
		t.Fatalf("a member's road was asked for bodies: %v, %q", err, asked)
	}
}

func TestTheStreamSaysItsOpeningIsOut(t *testing.T) {
	if kind, ok := streamKind("opened"); !ok || kind != StreamOpened {
		t.Fatalf("opened is %q, %v", kind, ok)
	}
}
