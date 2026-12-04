package app

// RenameForTest drives a card's name field as a person does: open it, type,
// Enter. For the end-to-end test on a real cookrewd (core/daemon); call it on
// the UI thread.
func RenameForTest(s *Store, id, current, typed string) {
	s.startRename(id, nameAtFull, current)
	s.nameEditOf(id, nameAtFull).st.Draft = typed
	s.commitRename(id, nameAtFull, current, "enter")
}
