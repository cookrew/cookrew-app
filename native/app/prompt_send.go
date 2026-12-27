package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

// What the box does (GlobalPrompt.tsx · deliver, makeNew; wait-answer.ts;
// VoiceBar.tsx; use-prompt-attach.ts): words to an agent's line, a new agent
// made from them, a menu answered, the keys a thumb lacks, the clipboard and
// files put into the draft.

// promptSubmit is Enter or Send (send-plan.ts): "@Other …" goes to Other, words to the
// box's agent, and with nobody in the box they make a new agent. "#Name" and a teammate's
// "@Name" are said as the commands that reach them; an item nobody used rides ahead.
func (s *Store) promptSubmit(to string, rows []whoRow) {
	p := &s.pr
	p.err = ""
	if jsTrim(*s.promptDraft(to)) != "" {
		s.chatOwnSend() // on the chat page the feed goes to its end, where the words will stand
	}
	// A room member's box speaks to the room's agent through the room (p6_room_app.go). On the
	// chat page it shares the room's Active board as the owner's does: no @ waits there, and an @
	// takes the waiting words in (loose_words.go · memberLoose).
	if s.member != nil {
		if s.memberMakes(to, rows) {
			p.bufSet = false
			return
		}
		if !s.memberLoose(to, rows) {
			s.memberSubmit(to, rows)
		}
		p.bufSet = false
		return
	}
	d := s.promptDraft(to)
	text := *d
	arts, item := s.promptArtifacts(), s.attachedItem(to)
	plan := planSend(text, to, s.full, mentionIn(text, to, rows))
	// On the chat page words with no @ wait, and the next @ takes them in (loose_words.go).
	if s.looseTakes(to, plan, text, item, arts, rows) {
		p.bufSet = false
		return
	}
	switch plan.Kind {
	case "mention":
		out, _ := saidAs(withItemRef(plan.Words, item, arts), plan.ID, arts, rows)
		*d = ""
		// The words and Enter in one go (send.ts · sendToAgent): Other's line was not this box's,
		// and Enter takes whatever sat in it along with them.
		s.sendWords(plan.ID, jsTrim(out), func() {
			if *s.promptDraft(to) == "" {
				*s.promptDraft(to) = text
			}
		})
		s.endLine(plan.ID, out)
		s.gulpInto(plan.ID, nil, shownWords(plan.Words)) // the pill swallows them for it (gulp_pill.go)
		s.leaveToast(s.agentName(plan.ID, rows), shownWords(plan.Words))
	case "agent":
		out, _ := saidAs(withItemRef(plan.Words, item, arts), plan.ID, arts, rows)
		if menu := s.liveMenu(to); menu != nil && jsTrim(out) != "" {
			// Words typed at a menu would land as keys, and their Enter would pick a row.
			if !hasWordsRow(menu) {
				s.promptError("Answer the menu first: a row, or Esc.")
				return
			}
			*d = ""
			out, unquote := s.takeQuote(to, out)
			s.answerMenu(to, menu, map[string]any{"kind": "words", "text": out}, func() {
				unquote()
				if *s.draftOf(to) == "" {
					*s.draftOf(to) = plan.Words
				}
			})
			s.leaveToast(s.agentName(to, rows), shownWords(plan.Words))
			return
		}
		s.noteInput(to)
		if jsTrim(out) == "" {
			// A bare Enter where the agent's terminal is in sight: it submits what LIVE holds.
			s.submitLine(to, "", nil)
			return
		}
		*d = ""
		out, unquote := s.takeQuote(to, out) // the sentence they answer goes ahead of them (say_hold.go)
		// The words are on the agent's line already, typed as they were written (live_line.go):
		// only what is left goes, then Enter on its own.
		s.markSent(to, out)
		s.aheadStart(to, out)
		unsent := s.unsent(to, text)
		s.submitLine(to, out, func(err error) {
			if err != nil {
				s.update(unquote)
			}
			unsent(err)
		})
		s.leaveToast(s.agentName(to, rows), shownWords(plan.Words))
	case "new":
		if !p.busy {
			s.makeNew(plan.Words, item, arts, rows)
			p.newPick = false
		}
	}
	p.bufSet = false
}

// sendWords types the words into another agent's line and presses Enter on its own (send.ts ·
// sendToAgent), in order with every other key for it; the card says what was sent for a moment.
// An Enter that never went: back calls the words back.
func (s *Store) sendWords(id, text string, back func()) {
	if s.src == nil {
		return
	}
	s.noteInput(id)
	enter := "\r"
	// A remote @ send can use the host's paste-and-submit in one /raw call.
	// Leave terminal commands and other raw input on the keyboard path.
	if s.remotePlainSubmit(id, text) {
		enter = text + enter
	} else if text != "" {
		s.typeKeys(id, text)
	}
	s.markSent(id, text)
	s.aheadStart(id, text)
	s.typeKeysThen(id, enter, func(err error) {
		if err != nil {
			s.update(func() {
				delete(s.sent, id)
				s.aheadOff(id, true)
				back()
				s.promptError(notSent(err))
			})
		}
	})
}

// At this byte count /raw normally wraps a standalone body before it reaches
// a waking terminal (enter-pacing.ts). Keep that path for larger prompts.
const remotePlainSubmitLimit = 512

func (s *Store) remotePlainSubmit(id, text string) bool {
	if _, remote := s.src.(*source.Remote); !remote || s.lineWaits(id) || s.liveMenu(id) != nil {
		return false
	}
	a, known := s.agentInFleet(id)
	return known && a.Phase != "waiting" && !s.recordless(&a) &&
		len(text) > 0 && len(text) < remotePlainSubmitLimit &&
		!strings.ContainsAny(text[:1], "/!#@") && strings.IndexFunc(text, unicode.IsControl) < 0
}

// markSent: the card shows what was sent for a moment, in place of its turn. Words sent read the
// reply they answer (chat_actions.go · chatReadOnSend).
func (s *Store) markSent(id, text string) {
	if s.sent == nil {
		s.sent = map[string]sentReply{}
	}
	s.sent[id] = sentReply{jsTrim(text), time.Now()}
	s.chatReadOnSend(id, text)
}

// unsent is what a send's Enter does when it never went: the line holds what was last read
// on it, and the words come back into the box that was emptied for them.
func (s *Store) unsent(id, text string) func(error) {
	return func(err error) {
		if err == nil {
			return
		}
		s.update(func() {
			delete(s.sent, id)
			s.aheadOff(id, true)
			s.unsentLine(id)
			if d := s.draftOf(id); *d == "" {
				*d = text
			}
			s.promptError(notSent(err))
		})
	}
}

// makeNew makes an agent named from the words typed, on the harness and tune picked; the box follows it.
func (s *Store) makeNew(raw string, item *promptArtifact, arts []promptArtifact, rows []whoRow) {
	makers, ok := s.src.(source.Makers)
	if !ok {
		s.promptError("This build cannot create an agent.")
		return
	}
	harness := s.promptHarness()
	tune := offeredPick(s.pr.tunes[harness], s.offerOf(harness), s.promptGateway())
	var cards []Card
	if s.Workspace != nil {
		cards = s.Workspace.Nodes
	}
	x, y := nextSpot(cards)
	prompt, _ := saidAs(withItemRef(raw, item, arts), "", arts, rows)
	named, _ := saidAs(raw, "", arts, rows)
	opts := map[string]any{"name": NameFromPrompt(named), "preset": harness, "position": map[string]float64{"x": x, "y": y},
		"orch": false, "prompt": prompt, "autoName": true}
	if tune != (LaunchTune{}) {
		opts["tune"] = tune
	}
	// On the chat page the words waiting for an @ go into its first prompt (loose_words.go).
	loose := s.looseOn()
	if loose {
		opts["loose"] = map[string]any{"who": s.looseWho()}
	}
	// A room member's make names its ask: asked again, it is that one (member_make.go).
	if s.member != nil {
		opts["requestId"] = s.memberMakeID(harness, prompt)
	}
	s.pr.busy, s.pr.err = true, ""
	at := s.promptViewKey()
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 60*time.Second)
		defer cancel()
		res, err := makers.CreateTerminal(ctx, opts)
		var made struct {
			ID string `json:"id"`
		}
		if err == nil {
			json.Unmarshal(res, &made)
		}
		s.update(func() {
			s.pr.busy = false
			if errors.Is(err, source.ErrRoomStillMaking) {
				s.promptError(roomStillMaking)
				return
			}
			if err != nil {
				s.promptError(s.looseRefusal("That agent could not be made: ", err))
				return
			}
			s.memberMade()
			*s.draftOf(newDraftKey) = ""
			s.pr.bufSet = false
			if made.ID != "" {
				s.pr.released, s.pr.standIn, s.pr.standAt = "", made.ID, at
				if loose {
					s.looseSwallowInto(made.ID, shownWords(raw))
				}
			}
			s.leaveToast("New "+harness+" agent", shownWords(raw))
		})
	}()
}

// liveMenu is the menu the agent waits on, if any.
func (s *Store) liveMenu(id string) *WaitChoice {
	if id == "" {
		return nil
	}
	if a, ok := s.Activity[id]; ok {
		return waitChoiceOf(a)
	}
	return nil
}

// waitViewOf is what the box over the prompt shows for the agent.
func (s *Store) waitViewOf(id string) *waitView {
	return answerView(s.liveMenu(id), s.pr.answers[id], time.Now())
}

// answerMenu sends "this menu, this act"; main checks it against the screen.
func (s *Store) answerMenu(id string, menu *WaitChoice, act map[string]any, onRefused func()) {
	pr, ok := s.src.(source.Prompting)
	if !ok {
		return
	}
	answer := source.MenuAnswer{Menu: choiceID(menu), Brief: briefID(menu.About), Act: act, Label: menuActLabel(menu, act)}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
		defer cancel()
		res, err := pr.AnswerMenu(ctx, id, answer)
		if err == nil && res.OK {
			if s.member != nil {
				s.update(func() { s.loose.at = time.Time{} }) // read who answered soon (room_turn_acts.go)
			}
			return
		}
		if err != nil && s.member != nil {
			// A room member refused by the room: its own sentence (collaboration off names the owner).
			s.update(func() {
				delete(s.pr.answers, id)
				s.promptError(s.looseRefusal("Not answered: ", err))
				if onRefused != nil {
					onRefused()
				}
			})
			return
		}
		reason := "refused"
		if err == nil && res.Reason == "moved" {
			reason = "moved"
		}
		s.update(func() {
			delete(s.pr.answers, id)
			s.sayFailed(answerFailed[reason])
			s.pr.failedOf = id
			if onRefused != nil {
				onRefused()
			}
		})
	}()
}

// answerRow sends a row (index -1: a bare Esc); a row that changes the menu leaves it up.
func (s *Store) answerRow(id string, v *waitView, index int, keys string) {
	act := map[string]any{"kind": "row", "index": index}
	if keys == keyEsc {
		act = map[string]any{"kind": "esc"}
	}
	s.answerMenu(id, v.choice, act, nil)
	if staysOpen(v.choice.option(index)) {
		return
	}
	if s.pr.answers == nil {
		s.pr.answers = map[string]*waitAnswer{}
	}
	s.pr.answers[id] = &waitAnswer{choiceSig(v.choice), index, v.choice, time.Now()}
	s.wakeAfter(waitFill)
	s.wakeAfter(waitRetry)
}

// tapRow is a row tapped (or Enter on it).
func (s *Store) tapRow(id string, index int) {
	v := s.waitViewOf(id)
	if v == nil || v.sent != noneSent {
		return
	}
	if _, ok := choiceKeys(v.choice, index); ok {
		s.answerRow(id, v, index, "")
	}
}

// waitKeyed answers the menu with a row's key typed into an empty box (or Esc); true when it did.
func (s *Store) waitKeyed(id, key string) bool {
	v := s.waitViewOf(id)
	if v == nil || (hasWordsRow(v.choice) && key != "Escape") {
		return false
	}
	index, keys, ok := keyAction(v, key)
	if !ok {
		return false
	}
	s.answerRow(id, v, index, keys)
	return true
}

// trayKey is a key from the tray: the menu's way while one stands, else the terminal's.
func (s *Store) trayKey(id, seq string) {
	if menu := s.liveMenu(id); menu != nil {
		s.answerMenu(id, menu, map[string]any{"kind": "key", "seq": seq}, nil)
		return
	}
	s.noteInput(id)
	s.typeKeys(id, seq)
}

// pasteKey pastes the clipboard into the agent's terminal as a bracketed paste (terminal-paste-bus.ts):
// a block of lines arrives as one, not as one prompt a line. A picture goes into the draft instead.
func (s *Store) pasteKey(svc ui.Services, id string) {
	if s.takeClipboardPictures(svc, id) {
		return
	}
	// The outcome is said under the head (TerminalOverlay · clipNote); no clipboard reads as empty here.
	if text := svc.ReadClipboard(); text != "" {
		s.noteInput(id)
		s.typeKeys(id, "\x1b[200~"+text+"\x1b[201~")
		s.p2NoteClip(id, "Pasted")
	} else {
		s.p2NoteClip(id, "Nothing to paste")
	}
}

// takeClipboardPictures saves the clipboard's pictures and puts them in the draft; false when there are none.
func (s *Store) takeClipboardPictures(svc ui.Services, to string) bool {
	// A browser's page holds a paste's pictures itself (paste_pictures.go).
	if s.takePastedPictures(to) {
		return true
	}
	data := svc.ReadClipboardData(transfer.PNG)
	var images [][]byte
	for _, item := range data.Items() {
		if b, err := item.Read(transfer.PNG); err == nil && len(b) > 0 {
			images = append(images, b)
		}
	}
	if len(images) == 0 {
		return false
	}
	s.attachPictures(to, images)
	return true
}

// pickFiles is the paperclip: the native file dialog, its picks into the draft as paths.
func (s *Store) pickFiles(to string) {
	if s.pr.attaching > 0 {
		return
	}
	if s.member != nil {
		// A member's words go to the room's agent through the room, whose door carries no
		// file: said at the press, on every device alike, not after a file was picked.
		s.promptError(errMemberFiles)
		return
	}
	if s.PickFiles == nil && s.PickToSend != nil {
		// A machine that is not this device (a phone's, owner 12-09, S24: the paperclip said
		// the window had no dialog; a machine entered on the desktop): the picks are read
		// here, saved on the agents' machine, and their paths there go into the draft.
		go func() {
			picked, err := s.PickToSend(s.ctx)
			s.update(func() {
				if err != nil {
					s.promptError("Could not attach: " + err.Error())
					return
				}
				if len(picked) == 0 {
					return
				}
				s.attachInto(to, func(ctx context.Context, pr source.Prompting) ([]string, error) {
					var paths []string
					for _, f := range picked {
						p, err := saveAttachment(ctx, pr, f.Name, f.Data)
						if err != nil {
							return paths, err
						}
						paths = append(paths, p)
					}
					return paths, nil
				})
			})
		}()
		return
	}
	if s.PickFiles == nil {
		s.promptError("Could not open the file dialog: this window has none yet.")
		return
	}
	go func() {
		paths, err := s.PickFiles()
		s.update(func() {
			if err != nil {
				s.promptError("Could not open the file dialog: " + err.Error())
				return
			}
			if len(paths) > 0 {
				d := s.promptDraft(to)
				*d = withAttached(*d, paths)
			}
		})
	}()
}

// attachInto saves what save makes and puts the paths into the draft the box had then.
func (s *Store) attachInto(to string, save func(context.Context, source.Prompting) ([]string, error)) {
	pr, ok := s.src.(source.Prompting)
	if !ok {
		return
	}
	s.pr.attaching++
	go func() {
		// A give has no time of its own: each file has what its bytes need (attachWithin).
		ctx, cancel := context.WithCancel(s.ctx)
		defer cancel()
		paths, err := save(ctx, pr)
		s.update(func() {
			s.pr.attaching--
			if len(paths) > 0 {
				d := s.promptDraft(to)
				*d = withAttached(*d, paths)
			}
			if err != nil {
				s.promptError("Could not attach: " + err.Error())
			}
		})
	}()
}
