package app

import (
	"encoding/json"
	"time"

	"github.com/egoist/mygo/ui"
)

// ⋯ → APPLE WATCH (WatchPairRow.tsx): the row that opens the sheet and, with
// a watch paired, the one that forgets it (a second tap: it means pairing
// again on the wrist). The menu draws them where HeaderMore puts them, after
// Agent light; watchRows is what it draws.

type watchRowState struct {
	read, reading bool
	paired        bool
	platform      string
	forgetting    bool
	failed        bool
}

// watchRow is one of the rows: its icon, label, title and what a tap does
// (keepOpen: the menu stays, as the forget row's stopPropagation keeps it).
type watchRow struct {
	Icon, Label, Title string
	KeepOpen           bool
	Do                 func()
}

// watchRows is WatchPairRow: none where the source cannot pair a watch.
func (s *Store) watchRows() []watchRow {
	w, ok := s.watchSource()
	if !ok {
		return nil
	}
	st := &s.m13.row
	if !st.read && !st.reading {
		st.reading = true
		later(s, 10*time.Second, w.WatchState, func(raw json.RawMessage, err error) {
			st.reading, st.read = false, true
			var v watchStateView
			if err == nil && json.Unmarshal(raw, &v) == nil {
				st.paired = v.Paired
				if st.platform == "" {
					st.platform = v.Platform
				}
			}
		})
	}
	label := "Apple Watch…"
	if st.failed {
		label = "Apple Watch · try again"
	}
	rows := []watchRow{{Icon: "watch", Label: label, Title: machineCopy("Pair an Apple Watch with this Mac", s.watchPlatform(st.platform)), Do: func() { s.p5PairDoor("watch", func() { s.openWatchPair(false) }) }}}
	if st.paired {
		forget := "Forget the watch"
		if st.forgetting {
			forget = "Tap again to forget it"
		}
		rows = append(rows, watchRow{Icon: "close", Label: forget, Title: "The paired watch stops working here and now", KeepOpen: true, Do: s.forgetWatch})
	}
	return rows
}

func (s *Store) forgetWatch() {
	st := &s.m13.row
	if !st.forgetting {
		st.forgetting = true
		return
	}
	st.forgetting = false
	w, ok := s.watchSource()
	if !ok {
		return
	}
	later(s, 15*time.Second, w.WatchForget, func(_ json.RawMessage, err error) {
		if err != nil {
			st.failed = true
			return
		}
		st.paired = false
	})
}

// open reports whether an M13 sheet is up (the canvas's keys wait).
func (m *m13Sheets) open() bool {
	return m.watch != nil || m.share != nil || m.sealAsk || m.peers.failed || len(m.peers.waiting) > 0
}

// m13View draws M13's sheets: the sandbox share over the wall, the watch's
// pairing over the new-device sheet, and another computer's words over all.
func (s *Store) m13View(c *ui.Context, k Ink, w, h float32) {
	if s.m13.share != nil {
		s.sandboxShareView(c, k, w, h)
	}
	if s.m13.watch != nil {
		s.watchPairView(c, k, w, h)
	}
	if s.m13.sealAsk {
		s.sealedOnlyConfirm(c, k, w, h)
	}
	s.sealPeerSheet(c, k, w, h)
}
