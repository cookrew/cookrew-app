package app

import "testing"

// Owner 12-18: an agent the feed calls offline while its monitor, shell or subagent still runs
// says what it is watching, not "offline".
func TestOfflineWithBackgroundWorkSaysItsWatch(t *testing.T) {
	cases := []struct {
		running, live, shells int
		word, tone            string
	}{
		{0, 1, 0, monitoringWord(1), "monitoring"},
		{0, 0, 1, "shell running · 1", "monitoring"},
		{1, 0, 0, "waiting for 1 subagent", "delegating"},
		{0, 0, 0, "offline", "offline"},
	}
	for _, c := range cases {
		word, tone := waitingWordOf("offline", c.running, c.live, c.shells, "offline")
		if word != c.word || tone != c.tone {
			t.Errorf("waitingWordOf(offline, %d, %d, %d) = %q, %q; want %q, %q", c.running, c.live, c.shells, word, tone, c.word, c.tone)
		}
	}
	if !isDelegating("offline", 1) {
		t.Error("an offline-phased agent with a running subagent is parked on it")
	}
}

// Owner 12-18: opening an agent again shows its transcript at once, from the keep.
func TestChatKeepHoldsRecentTranscripts(t *testing.T) {
	s := &Store{}
	for i := 0; i < chatKeepMax+2; i++ {
		s.chat = &chatModel{id: "t" + itoa(i), loaded: true, cancel: func() {}}
		s.letGoChat()
	}
	if s.chat != nil {
		t.Fatal("letting go leaves no transcript in view")
	}
	if len(s.chatKept) != chatKeepMax {
		t.Fatalf("keep holds %d, want %d", len(s.chatKept), chatKeepMax)
	}
	if s.takeKeptChat("t0") != nil {
		t.Error("the oldest falls out of a full keep")
	}
	newest := "t" + itoa(chatKeepMax+1)
	m := s.takeKeptChat(newest)
	if m == nil || !m.loaded {
		t.Fatal("the newest comes back loaded")
	}
	if s.takeKeptChat(newest) != nil {
		t.Error("a taken transcript leaves the keep")
	}
	s.chat = &chatModel{id: "bad", loaded: true, err: "x", cancel: func() {}}
	s.letGoChat()
	if s.takeKeptChat("bad") != nil {
		t.Error("a transcript that could not be read is not kept")
	}
}

func TestTakeOpenKeepsOlderRowsPagedIn(t *testing.T) {
	m := &chatModel{loaded: true, back: "older", index: []StreamCheckpoint{{Identity: "a", Ordinal: 1}, {Identity: "b", Ordinal: 5}}}
	cur := "fresh"
	m.takeOpen(streamOpen{Index: []StreamCheckpoint{{Identity: "b", Ordinal: 5}, {Identity: "c", Ordinal: 6}}, BackwardsCursor: &cur})
	if len(m.index) != 3 || m.index[0].Ordinal != 1 || m.index[2].Ordinal != 6 {
		t.Fatalf("index = %+v", m.index)
	}
	if m.back != "older" {
		t.Errorf("back = %q: the deeper cursor is kept", m.back)
	}
}
