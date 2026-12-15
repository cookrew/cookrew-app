package app

import (
	"context"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// SENDING A FILE ARTIFACT TO ANOTHER MACHINE (owner 12-10; src/main/ftp/ftp-door.ts): Send on a
// file's face asks the machine that holds it for the account's other machines (a Mac, a cloud
// sandbox) and shows them as pills; a press sends the file there through the sealed FTP tunnel,
// where it becomes a file artifact. The bytes go from the machine that holds them, never through
// this device.

type fileSend struct {
	card     string
	phase    string // loading | pick | sending | done | failed
	machines []source.FtpMachine
	said     string
}

// openFileSend starts the picker for a card (a second press closes it).
func (s *Store) openFileSend(card string) {
	fs, ok := s.src.(source.FileSending)
	if !ok {
		return
	}
	if s.fileSend != nil && s.fileSend.card == card && s.fileSend.phase != "sending" {
		s.fileSend = nil
		return
	}
	st := &fileSend{card: card, phase: "loading"}
	s.fileSend = st
	later(s, 30*time.Second, func(ctx context.Context) ([]source.FtpMachine, error) { return fs.FileMachines(ctx) },
		func(got []source.FtpMachine, err error) {
			switch {
			case err != nil:
				st.phase, st.said = "failed", err.Error()
			case len(got) == 0:
				st.phase, st.said = "failed", "No other machine on this account yet: order a cloud sandbox, or sign in on another Mac."
			default:
				st.phase, st.machines = "pick", got
			}
		})
}

// sendFileTo sends the picker's card to a machine.
func (s *Store) sendFileTo(st *fileSend, m source.FtpMachine) {
	fs, ok := s.src.(source.FileSending)
	if !ok {
		return
	}
	st.phase, st.said = "sending", "Sending to "+m.Name+"…"
	later(s, 2*time.Hour, func(ctx context.Context) (string, error) { return fs.SendFile(ctx, st.card, m.ID) },
		func(said string, err error) {
			if err != nil {
				st.phase, st.said = "failed", "Not sent to "+m.Name+": "+err.Error()
				return
			}
			st.phase, st.said = "done", "Sent to "+m.Name+". "+said
		})
}

// fileSendRow is the picker under a face's buttons: the machines, or what the send is doing.
func (s *Store) fileSendRow(c *ui.Context, k Ink, card string, w float32) {
	st := s.fileSend
	if st == nil || st.card != card {
		return
	}
	if st.phase == "pick" {
		ui.Row(c).Gap(6).Wrap().Justify(ui.Center).MaxWidth(w - 24).Children(func() {
			for _, m := range st.machines {
				fileButton(c, k, "file-send-to-"+card+"-"+m.ID, m.Name, func() { s.sendFileTo(st, m) })
			}
		})
		return
	}
	words := map[string]string{"loading": "Asking for the account's machines…"}[st.phase]
	if words == "" {
		words = st.said
	}
	ui.Text(c, words).Font(k.mono()).FontSize(10).TextColor(k.Muted).Wrap().TextAlign(ui.Center).Width(w - 24)
}
