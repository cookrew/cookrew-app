package app

import (
	"strings"
	"unicode/utf16"
)

// ONE PAIR CODE FOR EVERY DEVICE (new-thing/pair-code.ts): a computer, a phone
// and a watch are each paired with the account's eight-character code, shown
// in the New device dialog. The words and the code's shape live here, apart
// from the pane (p5_pair_pane.go), so the oracle checks them without a window.

type p5PairKind = string // "computer", "phone", "watch"

const (
	p5PairPrimary    = "SHOW A PAIR CODE"
	p5PairMeta       = "With a pair code"
	p5PairPassword   = "Account password"
	p5PairWords      = "The phone shows six words. Are they these?"
	p5PairWordsNote  = "Only say same if the phone in your hand shows exactly these words. Other words, or none at all, mean someone else took the code: press Not the same."
	p5PairSame       = "SAME WORDS ON THE PHONE"
	p5PairNotSame    = "NOT THE SAME"
	p5PairDone       = "DONE"
	p5PairAgain      = "GET A NEW CODE"
	p5PairExpired    = "That code ran out."
	p5PairPhoneOK    = "The phone is paired. It opens this computer now."
	p5PairDropped    = "Not the same: nothing was handed over. Get a new code to try again."
	p5PairRemove     = "REMOVE IT"
	p5PairRemoving   = "REMOVING…"
	p5PairRemoveFail = "It could not be removed here. Remove it in Account → Devices."
	p5PairKeepFailed = "The phone could not be kept. Get a new code and try again."
	p5PairWatchOK    = "The watch is paired."
)

var (
	p5PairWhere = map[string]string{
		"computer": "On the new computer, open Cookrew, press the round ? at the top right, then “Have a code from another device?”, and type it.",
		"phone":    "On the phone, open console.cookrew.dev/pair and type it.",
		"watch":    "On the watch, open Cookrew and type it.",
	}
	p5PairHead        = map[string]string{"computer": "Pair a computer", "phone": "Pair a phone", "watch": "Pair a watch"}
	p5PairConsequence = map[string]string{
		"computer": "Shows a one-time pair code for the other computer. It joins your account and reaches your other computers.",
		"phone":    "Shows a one-time pair code for the phone. It joins your account and opens this computer from anywhere, end to end, once you see the same six words on both.",
		"watch":    "Shows a one-time pair code for the watch. It joins your account and works your agents from anywhere.",
	}
	p5PairWaiting = map[string]string{"computer": "Waiting for the computer…", "phone": "Waiting for the phone…", "watch": "Waiting for the watch…"}
)

func p5PairWordsFrom(name string) string { return "Claimed by " + name + "." }
func p5PairLeft(left string) string      { return left + " left · works once" }
func p5PairJoined(name string) string    { return name + " joined your account." }
func p5PairDroppedJoined(name string) string {
	return "Not the same: nothing was handed over. But “" + name + "” joined your account with the code. If it is not yours, remove it now."
}
func p5PairRemoved(name string) string { return "“" + name + "” was removed from your account." }

// p5DashedCode is dashedCode: "ABCD-EFGH" for every code, whatever spacing the
// registry sent. JS's toUpperCase is the full Unicode mapping (ß → SS), as Go's
// strings.ToUpper is not; the length is counted in UTF-16 units.
func p5DashedCode(code string) string {
	var b strings.Builder
	for _, r := range code {
		switch r {
		case ' ', '\t', '\n', '\v', '\f', '\r', '-', 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
			continue
		}
		if r >= 0x2000 && r <= 0x200a {
			continue
		}
		b.WriteRune(r)
	}
	plain := jsUpper(b.String())
	if units := utf16Units(plain); len(units) == 8 {
		return string(utf16.Decode(units[:4])) + "-" + string(utf16.Decode(units[4:]))
	}
	return plain
}
