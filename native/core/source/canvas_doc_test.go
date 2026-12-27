package source

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"os/exec"
	"reflect"
	"strings"
	"testing"
)

func decoded(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("%v in %.200s", err, raw)
	}
	delete(out, "tag")
	delete(out, "seq")
	return out
}

// The document folded from the machine's patches is the machine's document, step by step, over random
// runs of changes made as its store makes them (parity/oracle/canvas-patch.mjs runs the TypeScript).
func TestTheDocumentFoldedFromPatchesIsTheWholeOne(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	for _, seed := range []string{"7", "42", "1009"} {
		var stderr bytes.Buffer
		cmd := exec.Command("node", "../../parity/oracle/canvas-patch.mjs", seed, "400")
		cmd.Stderr = &stderr
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("%v: %s", err, stderr.String())
		}
		lines := bufio.NewScanner(bytes.NewReader(out))
		lines.Buffer(nil, 1<<24)
		var h heldCanvas
		step := 0
		for ; lines.Scan(); step++ {
			var said struct{ Patch, Whole json.RawMessage }
			if err := json.Unmarshal(lines.Bytes(), &said); err != nil {
				t.Fatal(err)
			}
			if step == 0 {
				h.streamed([]byte(`{"tag":"t1","seq":"run.1",` + string(said.Whole[1:])))
				continue
			}
			got, again := h.patched(said.Patch)
			if again || got == nil {
				t.Fatalf("seed %s, step %d: not laid: %.300s", seed, step, said.Patch)
			}
			if a, b := decoded(t, got), decoded(t, said.Whole); !reflect.DeepEqual(a, b) {
				t.Fatalf("seed %s, step %d: %.300s made\n%.600s\nwant\n%.600s", seed, step, said.Patch, got, said.Whole)
			}
			if want := fmt.Sprintf("t%d", step+1); h.tag != want || !strings.HasPrefix(string(got), `{"tag":"`+want+`"`) {
				t.Fatalf("step %d holds %q", step, h.tag)
			}
		}
		if step != 401 {
			t.Fatalf("seed %s: %d steps", seed, step)
		}
	}
}

// A read of the document and the patches of the stream come in any order: those from before the read
// are in it, those that came while it was on its way are laid on it, and one that starts from
// another document asks for a new dial.
func TestPatchesMeetTheFirstReadInAnyOrder(t *testing.T) {
	doc := func(n int) json.RawMessage {
		return json.RawMessage(fmt.Sprintf(`{"tag":"t%d","seq":"run.%d","name":"v%d","nodes":[{"id":"a","git":{"branch":"dev"},"cwd":"/w"}]}`, n, n, n))
	}
	patch := func(from, to int) json.RawMessage {
		return json.RawMessage(fmt.Sprintf(`{"from":"t%d","to":"t%d","seq":"run.%d","set":{"name":"v%d"}}`, from, to, to, to))
	}
	name := func(raw json.RawMessage) string {
		var d struct{ Name string }
		json.Unmarshal(raw, &d)
		return d.Name
	}
	var h heldCanvas
	keep := h.reading()
	for _, p := range []json.RawMessage{patch(1, 2), patch(2, 3), patch(3, 4)} {
		if whole, again := h.patched(p); whole != nil || again {
			t.Fatal("a patch before the document was not kept waiting")
		}
	}
	shown, again := keep(doc(3))
	if again || name(shown) != "v4" || h.tag != "t4" {
		t.Fatalf("shown %s, again %v, held %s", shown, again, h.tag)
	}
	if whole, again := h.patched(patch(3, 4)); whole != nil || again {
		t.Fatal("a patch already in the document was told again")
	}
	if whole, again := h.patched(patch(4, 5)); again || name(whole) != "v5" {
		t.Fatalf("made %s", whole)
	}
	if whole, again := h.patched(patch(6, 7)); whole != nil || !again || h.tag != "t5" {
		t.Fatalf("a gap made %s, again %v, held %s", whole, again, h.tag)
	}
	if _, again := h.patched(json.RawMessage(`{"from":"x5","to":"x6","seq":"other.6"}`)); !again {
		t.Fatal("a patch of another run was laid")
	}
	// What does not fit leaves nothing held: the next dial says no document, and is sent the whole.
	if whole, again := h.patched(json.RawMessage(`{"from":"t5","to":"t6","seq":"run.6","gone":["nobody"]}`)); whole != nil || !again || h.tag != "" || strings.Contains(h.query(true), "have=") {
		t.Fatalf("a patch that does not fit made %s, held %q", whole, h.tag)
	}
}

// A canvas that goes back to what it was has the tag it had: what came when is told by the count, not by the tag.
func TestAChangeUndoneIsLaidLikeAnyOther(t *testing.T) {
	var h heldCanvas
	h.streamed(json.RawMessage(`{"tag":"A","seq":"run.1","name":"a","nodes":[]}`))
	there, _ := h.patched(json.RawMessage(`{"from":"A","to":"B","seq":"run.2","set":{"name":"b"}}`))
	back, again := h.patched(json.RawMessage(`{"from":"B","to":"A","seq":"run.3","set":{"name":"a"}}`))
	if string(there) != `{"tag":"B","seq":"run.2","name":"b","nodes":[]}` || string(back) != `{"tag":"A","seq":"run.3","name":"a","nodes":[]}` || again {
		t.Fatalf("made %s, then %s, again %v", there, back, again)
	}
	// The machine started again: the same document, another run. Its next change is laid.
	if whole, again := h.patched(json.RawMessage(`{"from":"A","to":"C","seq":"next.7","set":{"name":"c"}}`)); again || whole == nil {
		t.Fatal("after a restart a change was not laid on the document held")
	}
}

// The git chip a read of the document has stays on a card that changes, unless it changed its folder.
func TestAChangedCardKeepsItsGitChip(t *testing.T) {
	var h heldCanvas
	h.streamed(json.RawMessage(`{"tag":"t1","seq":"run.1","nodes":[{"id":"a","name":"x","cwd":"/w","git":{"branch":"dev"}},{"id":"b","cwd":"/w","git":{"branch":"dev"}}]}`))
	whole, _ := h.patched(json.RawMessage(`{"from":"t1","to":"t2","seq":"run.2","nodes":[{"id":"a","name":"y","cwd":"/w"},{"id":"b","cwd":"/other"}]}`))
	want := `{"tag":"t2","seq":"run.2","nodes":[{"git":{"branch":"dev"},"id":"a","name":"y","cwd":"/w"},{"id":"b","cwd":"/other"}]}`
	if string(whole) != want {
		t.Fatalf("made %s", whole)
	}
}

// A card moved and moved back: the document has the tag it had before both. A read that brings it while
// the first change still waits is what the app is shown: that change starts from the read's tag, and is
// older than it. The second, which makes what was read, comes after and tells nothing.
func TestAChangeOlderThanTheReadIsNotLaidOnIt(t *testing.T) {
	var h heldCanvas
	keep := h.reading()
	h.patched(json.RawMessage(`{"from":"A","to":"B","seq":"run.2","set":{"name":"b"}}`))
	read := `{"tag":"A","seq":"run.3","name":"a","nodes":[]}`
	if shown, again := keep(json.RawMessage(read)); string(shown) != read || again || h.seq != "run.3" {
		t.Fatalf("the app is shown %s (again %v), older than the read %s", shown, again, read)
	}
	if whole, again := h.patched(json.RawMessage(`{"from":"B","to":"A","seq":"run.3","set":{"name":"a"}}`)); whole != nil || again {
		t.Fatalf("the change that made what was read: made %s, again %v", whole, again)
	}
	// And the next change is laid on it.
	if whole, again := h.patched(json.RawMessage(`{"from":"A","to":"C","seq":"run.4","set":{"name":"c"}}`)); again || whole == nil {
		t.Fatal("the change after the read was not laid")
	}
}

// Changes that do not fit, one after another with none laid in between, are given up: the dials ask
// for whole documents from then on, and a change that still comes dials no more.
func TestChangesThatNeverFitAreGivenUp(t *testing.T) {
	var h heldCanvas
	h.streamed(json.RawMessage(`{"tag":"A","seq":"run.1","name":"a","nodes":[]}`))
	stray := json.RawMessage(`{"from":"X","to":"Y","seq":"other.1"}`)
	misfits := func(n int) {
		t.Helper()
		for i := range n {
			if whole, again := h.patched(stray); whole != nil || !again {
				t.Fatalf("stray change %d: made %s, again %v", i+1, whole, again)
			}
		}
	}
	// Fewer than the most, a change laid, and fewer than the most again: still asking.
	misfits(canvasMisfitsMost - 1)
	if whole, _ := h.patched(json.RawMessage(`{"from":"A","to":"B","seq":"run.2","set":{"name":"b"}}`)); whole == nil {
		t.Fatal("a change that fits was not laid")
	}
	misfits(canvasMisfitsMost - 1)
	if got := h.query(true); got != canvasAsk+"&have=B" {
		t.Fatalf("it gave up early: %q", got)
	}
	misfits(1)
	if got := h.query(true); got != canvasAskWhole+"&have=B" || strings.Contains(got, "changes") {
		t.Fatalf("after %d running it still asks %q", canvasMisfitsMost, got)
	}
	if whole, again := h.patched(stray); whole != nil || again {
		t.Fatal("a change that came after giving up dialled again")
	}
}
