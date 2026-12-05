package app

import (
	"context"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func (s *Store) updateChannelRows(c *ui.Context, k Ink, st *UpdateStatus) {
	settings, ok := s.src.(source.UpdateChannelSettings)
	if !ok {
		return
	}
	label, next := "Update channel: Stable", "preview"
	if st.UpdateChannel == "preview" {
		label, next = "Update channel: Preview", "stable"
	}
	switchChannel := func() {
		s.shell.upd.confirm = false
		s.act(func(ctx context.Context) { settings.SetUpdateChannel(ctx, next) })
		s.moreOpen = false
	}
	if st.PreviewUnavailable {
		s.moreTall(c, k, "route", moreRow{label: label, note: "Preview updates are unavailable. You can keep using this build.", enabled: true, tall: true}, switchChannel)
	} else {
		s.moreItem(c, k, "route", label, st.UpdateChannel == "preview", true, switchChannel, nil)
	}
	if stable := st.Reinstall; stable != nil {
		row := moreRow{label: "Reinstall stable " + stable.Version, note: "This preview is newer. Opens the stable release page so you can reinstall.", enabled: true, tall: true}
		s.moreTall(c, k, "arrow-down", row, func() {
			if updates, ok := s.src.(source.UpdateCheck); ok {
				s.act(func(ctx context.Context) { updates.OpenExternal(ctx, stable.URL) })
			}
			s.moreOpen = false
		})
	}
	if !st.On {
		s.moreItem(c, k, "arrow-up", "Check now", false, true, func() {
			s.act(func(ctx context.Context) { settings.CheckUpdateNow(ctx) })
			s.moreOpen = false
		}, nil)
	}
}
