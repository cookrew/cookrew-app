package app

// The troops' cards and the two troops (AgentPets.tsx, ItemPets.tsx · ItemCard,
// AgentPetCard.tsx), and the state that keeps them.

// petOwners is item id → the agents wired to it (stage-select.ts · ownersOf), from the canvas's cables.
func (s *Store) petOwners() map[string][]string {
	out := map[string][]string{}
	ws := s.openWorkspace()
	if ws == nil {
		return out
	}
	for _, a := range ws.Agents {
		for _, t := range a.Attachments {
			out[t.ID] = append(out[t.ID], a.ID)
		}
	}
	return out
}
