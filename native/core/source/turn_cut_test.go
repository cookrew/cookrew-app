package source

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
)

func TestPromptIsTheMachinesOwnCut(t *testing.T) {
	raw, err := os.ReadFile("../../../tests/fixtures/turn-prompt-cut.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Whole string   `json:"whole"`
		Cut   string   `json:"cut"`
		Said  *TextCut `json:"promptCut"`
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	r := TurnRecord{Prompt: v.Cut, PromptCut: v.Said}
	if !r.PromptIs(v.Whole) {
		t.Fatal("the whole prompt is not taken for its own start")
	}
	for _, other := range []string{v.Cut, v.Whole + "!", "x" + v.Whole, ""} {
		if r.PromptIs(other) {
			t.Fatalf("taken for it: %d characters", len(other))
		}
	}
	if whole := (TurnRecord{Prompt: "a\r\nb "}); !whole.PromptIs("a\nb") || whole.PromptIs("a") {
		t.Fatal("a whole prompt is not compared by its words")
	}
}

func TestAFeedAsksForCutPromptsAndAMemberDoesNot(t *testing.T) {
	var asked []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Query().Get("promptMax")+"/"+r.URL.Query().Get("aroundIndex"))
		_, _ = w.Write([]byte(`{"turns":[{"index":4,"prompt":"whole"}],"total":4}`))
	}))
	defer server.Close()
	client := api.NewConsole(nil)
	client.Enter(api.Scope{Base: server.URL})
	mine, member := &Remote{API: client}, &Remote{API: client, RoomLoose: true}
	for _, r := range []*Remote{mine, member} {
		if _, err := r.RevalidateTurnTail(t.Context(), "a", 8, ""); err != nil {
			t.Fatal(err)
		}
	}
	if got, err := mine.WholeTurn(t.Context(), "a", 4); err != nil || got.Prompt != "whole" {
		t.Fatalf("%+v %v", got, err)
	}
	// The page nearest to a turn that went is not that turn.
	if _, err := mine.WholeTurn(t.Context(), "a", 3); !errors.Is(err, errTurnGone) {
		t.Fatalf("%v", err)
	}
	want := []string{"1500/", "/", "/4", "/3"}
	for i, w := range want {
		if asked[i] != w {
			t.Fatalf("asked %q, want %q", asked, want)
		}
	}
}
