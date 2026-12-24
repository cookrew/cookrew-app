package app

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
)

// THE SEALED SLOT, AS TEXT (shared/secret-slot.ts) and its copy
// (nodes/SecretSlot.tsx · SECRET_SLOT_COPY, sealedWhen). A note line that is
// exactly `🔒 <name>` is a slot: the name of a secret sealed into the store,
// never its value. Pure. shared/secret-slot.ts still runs in the daemon; no
// test compares the two.

var secretNameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)

func isSecretName(name string) bool { return secretNameRe.MatchString(name) }

var (
	notSlug     = regexp.MustCompile(`[^a-z0-9]+`)
	leadDashes  = regexp.MustCompile(`^-+`)
	trailDashes = regexp.MustCompile(`-+$`)
	slotLineRe  = regexp.MustCompile(`^🔒 ([a-z0-9][a-z0-9-]{0,63})[` + jsSpace + `]*$`)
)

// secretNameFrom is what the owner typed, as a name an agent can type; "" when nothing is left.
func secretNameFrom(raw string) string {
	// JS lowers İ to i and a combining dot; Go to a bare i.
	slug := leadDashes.ReplaceAllString(notSlug.ReplaceAllString(strings.ToLower(strings.ReplaceAll(raw, "İ", "i\u0307")), "-"), "")
	if len(slug) > 64 {
		slug = slug[:64] // ASCII by now
	}
	slug = trailDashes.ReplaceAllString(slug, "")
	if isSecretName(slug) {
		return slug
	}
	return ""
}

func secretSlotLine(name string) string { return "🔒 " + name }

func secretSlotOf(line string) string {
	if m := slotLineRe.FindStringSubmatch(line); m != nil {
		return m[1]
	}
	return ""
}

// secretSlotsOf is every slot in a body, in order, each name once.
func secretSlotsOf(content string) []string {
	out := []string{}
	for _, line := range strings.Split(content, "\n") {
		if name := secretSlotOf(line); name != "" && !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	return out
}

// withoutSlotLines is a body's words, the slot lines taken out.
func withoutSlotLines(content string) string {
	var kept []string
	for _, line := range strings.Split(content, "\n") {
		if secretSlotOf(line) == "" {
			kept = append(kept, line)
		}
	}
	return jsTrim(strings.Join(kept, "\n"))
}

// withWords is a secret note's body with new words: the words, then every slot it had.
func withWords(content, words string) string {
	names := secretSlotsOf(content)
	for _, n := range secretSlotsOf(words) {
		if !slices.Contains(names, n) {
			names = append(names, n)
		}
	}
	var lines []string
	for _, n := range names {
		lines = append(lines, secretSlotLine(n))
	}
	var parts []string
	for _, p := range []string{withoutSlotLines(words), strings.Join(lines, "\n")} {
		if p != "" {
			parts = append(parts, p)
		}
	}
	return strings.Join(parts, "\n\n") + "\n"
}

// withSlotLine is a body with one more slot, on a line of its own.
func withSlotLine(content, name string) string {
	if content != "" && !strings.HasSuffix(content, "\n") {
		content += "\n"
	}
	return content + secretSlotLine(name) + "\n"
}

// vaultPlan is what the vault's new row would do.
type vaultPlan struct {
	Name string
	OK   bool
	Hint string
}

func vaultAdd(raw, value string, sealed, held []string) vaultPlan {
	name := secretNameFrom(raw)
	if name == "" {
		return vaultPlan{"", false, "letters, digits and dashes"}
	}
	if slices.Contains(held, name) {
		return vaultPlan{name, false, name + " is already in this note"}
	}
	if slices.Contains(sealed, name) {
		if value != "" {
			return vaultPlan{name, false, name + " is already sealed: leave the value empty to use it"}
		}
		return vaultPlan{name, true, "uses the sealed " + name}
	}
	if value != "" {
		return vaultPlan{name, true, "agents read it as " + name}
	}
	return vaultPlan{name, true, "agents read it as " + name + " · fill it in later"}
}

// secretCopy is SECRET_SLOT_COPY.
var secretCopy = struct{ title, name, secret, served, off, on, seal, sealing, empty, set, how, where string }{
	title: "SEALED SLOT", name: "NAME", secret: "SECRET", served: "served sessions may read", off: "no (default)", on: "yes",
	seal: "SEAL", sealing: "SEALING…", empty: "not set", set: "set ✓",
	how:   "agents: cookrew secret exec <name> -- <command> — the value is in that command's environment and its children inherit it; read prints it into the pane · every read audited",
	where: "stored on this machine; the phone sends it over TLS — to the desktop directly, or hop by hop through cookrew.dev; the note keeps only the name",
}

// sealedWhen is "updated 10:52": the clock of the seal, never the value.
func sealedWhen(updatedAt float64, now time.Time) string {
	at := time.UnixMilli(int64(updatedAt)).In(time.Local)
	n := now.In(time.Local)
	clock := fmt.Sprintf("%02d:%02d", at.Hour(), at.Minute())
	if n.Year() == at.Year() && n.YearDay() == at.YearDay() {
		return "updated " + clock
	}
	return "updated " + at.UTC().Format("2006-01-02") + " " + clock
}
