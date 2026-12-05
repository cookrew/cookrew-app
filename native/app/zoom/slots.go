package zoom

import "sort"

// THE CREW AS THE HAND ARRANGED IT (shared/crew-slots.ts; owner, 2026-12-05):
// which agent stands in whose laid-out place, kept on the machine
// (WorkspaceState.crewSlots, FleetWorkspace.slots) so every view lays the crew
// out alike. A drag of one face onto another swaps them (the daemon swaps:
// POST /api/workspaces/<id>/crew-swap).

// WithSlots is crew-slots.ts · withSlots: each agent at the place its slot
// names when both are here, the rest at their own, and an agent whose own place
// a swap has taken (its partner gone) at a place left free. ids is the agents'
// order (TS walks Object.keys(at), the crew's insertion order); the swaps are
// walked by id, sorted, so a map's order never changes the layout.
func WithSlots(ids []string, at map[string]Pos, slots map[string]string) map[string]Pos {
	if len(slots) == 0 {
		return at
	}
	place := map[string]string{}
	used := map[string]bool{}
	keys := make([]string, 0, len(slots))
	for id := range slots {
		keys = append(keys, id)
	}
	sort.Strings(keys)
	for _, id := range keys {
		slot := slots[id]
		_, here := at[id]
		_, there := at[slot]
		if !here || !there || used[slot] || place[id] != "" {
			continue
		}
		place[id] = slot
		used[slot] = true
	}
	for _, id := range ids {
		if _, ok := at[id]; !ok || place[id] != "" || used[id] {
			continue
		}
		place[id] = id
		used[id] = true
	}
	var free []string
	for _, id := range ids {
		if _, ok := at[id]; ok && !used[id] {
			free = append(free, id)
		}
	}
	out := make(map[string]Pos, len(at))
	for _, id := range ids {
		p, ok := at[id]
		if !ok {
			continue
		}
		slot := place[id]
		if slot == "" {
			slot = id
			if len(free) > 0 {
				slot, free = free[0], free[1:]
			}
		}
		if q, ok := at[slot]; ok {
			p = q
		}
		out[id] = p
	}
	// Anything at holds that ids does not name keeps its place.
	for id, p := range at {
		if _, ok := out[id]; !ok {
			out[id] = p
		}
	}
	return out
}

// Swapped is crew-slots.ts · swapped: a and b swap where they stand now.
func Swapped(slots map[string]string, a, b string) map[string]string {
	next := make(map[string]string, len(slots)+2)
	for k, v := range slots {
		next[k] = v
	}
	sa, sb := a, b
	if v, ok := slots[a]; ok {
		sa = v
	}
	if v, ok := slots[b]; ok {
		sb = v
	}
	if sb == a {
		delete(next, a)
	} else {
		next[a] = sb
	}
	if sa == b {
		delete(next, b)
	} else {
		next[b] = sa
	}
	return next
}

// AgentIDs is the agents' ids in their order: WithSlots's walk.
func AgentIDs(agents []Agent) []string {
	ids := make([]string, len(agents))
	for i, a := range agents {
		ids[i] = a.ID
	}
	return ids
}
