package source

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// A PHONE KEEPS THE MAC'S PILE (owner 12-18): its loose words go through /api/loose, with who said them.
func TestRemoteLooseWordsOverTheAPI(t *testing.T) {
	var calls []string
	var bodies []map[string]string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.RequestURI())
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		bodies = append(bodies, body)
		switch {
		case r.Method == http.MethodGet:
			_, _ = w.Write([]byte(`{"loose":[{"id":1,"at":5,"text":"帮我处理一下这个issue","who":"anvztor"}],"taken":[]}`))
		case r.URL.Path == "/api/loose/take":
			_, _ = w.Write([]byte(`{"take":{"terminalId":"t-a","at":6,"texts":["帮我处理一下这个issue","看一下"],"who":["anvztor","drej"]},"dispatchId":"d1"}`))
		case r.Method == http.MethodPost:
			_, _ = w.Write([]byte(`{"id":2,"at":6,"text":"最后导出报告","who":"drej"}`))
		default:
			_, _ = w.Write([]byte(`{"ok":true}`))
		}
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	var book LooseBook = &Remote{API: client}
	ctx := context.Background()

	pile, err := book.LooseList(ctx, "w 1")
	if err != nil || len(pile.Loose) != 1 || pile.Loose[0].Who != "anvztor" {
		t.Fatalf("list %+v, %v", pile, err)
	}
	if w, err := book.LooseAdd(ctx, "w 1", "最后导出报告", "drej"); err != nil || w.Who != "drej" {
		t.Fatalf("add %+v, %v", w, err)
	}
	take, err := book.LooseTake(ctx, "t-a", "看一下", "drej")
	if err != nil || take.Line(0) != "anvztor: 帮我处理一下这个issue" || take.Line(1) != "drej: 看一下" {
		t.Fatalf("take %+v, %v", take, err)
	}
	if err := book.LooseDrop(ctx, "w 1", 2); err != nil {
		t.Fatal(err)
	}
	want := []string{"GET /api/loose?workspace=w+1", "POST /api/loose", "POST /api/loose/take", "DELETE /api/loose/2?workspace=w+1"}
	for i, c := range want {
		if i >= len(calls) || calls[i] != c {
			t.Fatalf("calls %v, want %v", calls, want)
		}
	}
	if bodies[1]["who"] != "drej" || bodies[1]["workspace"] != "w 1" || bodies[2]["terminalId"] != "t-a" || bodies[2]["who"] != "drej" {
		t.Fatalf("bodies %v", bodies)
	}
}
