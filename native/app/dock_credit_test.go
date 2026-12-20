package app

import "testing"

// A machine's credit in words: the share used, floored; a warning from 90%;
// used up and paused say when it comes back.
func TestCreditWords(t *testing.T) {
	for _, tc := range []struct {
		name        string
		credit      *MachineCredit
		words, tone string
	}{
		{"none said", nil, "", "calm"},
		{"no daily amount", &MachineCredit{Used: 5}, "", "calm"},
		{"fresh day", &MachineCredit{Daily: 14_000_000}, "credit 0% used", "calm"},
		{"half", &MachineCredit{Used: 7_000_000, Daily: 14_000_000}, "credit 50% used", "calm"},
		{"the owner's 12-20 afternoon", &MachineCredit{Used: 13_514_850, Daily: 14_000_000}, "credit 96% used", "warn"},
		{"a breath left", &MachineCredit{Used: 13_999_999, Daily: 14_000_000}, "credit 99% used", "warn"},
		{"used up", &MachineCredit{Used: 14_000_000, Daily: 14_000_000}, "credit used up · back 00:00 Beijing", "hot"},
		{"past the amount", &MachineCredit{Used: 14_200_000, Daily: 14_000_000}, "credit used up · back 00:00 Beijing", "hot"},
		{"everyone waits", &MachineCredit{Used: 1, Daily: 14_000_000, Paused: true}, "models paused · back 00:00 Beijing", "hot"},
	} {
		if words, tone := creditWords(tc.credit); words != tc.words || tone != tc.tone {
			t.Errorf("%s: %q (%s), want %q (%s)", tc.name, words, tone, tc.words, tc.tone)
		}
	}
}

// The dock's machine line says the credit its snapshot carries, and nothing where none is said.
func TestDockMachineLineSaysCredit(t *testing.T) {
	withDock(t)
	r, cancel := newDockRig(t, newM17Fake(t), 1280, 800)
	defer cancel()
	s, tt := r.s, r.tt
	if err := tt.Click(s.machineName()); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if _, ok := tt.Find("credit 96% used"); ok {
		t.Fatal("a machine that says no credit shows one")
	}
	s.Machines[0].Snapshot.Machine.Credit = &MachineCredit{Used: 13_514_850, Daily: 14_000_000}
	r.settle()
	if _, ok := tt.Find("credit 96% used"); !ok {
		t.Fatal("the machine's line does not say its credit")
	}
	s.Machines[0].Snapshot.Machine.Credit = &MachineCredit{Used: 14_000_000, Daily: 14_000_000}
	r.settle()
	if _, ok := tt.Find("credit used up · back 00:00 Beijing"); !ok {
		t.Fatal("the machine's line does not say the credit is used up")
	}
}
