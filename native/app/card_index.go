package app

// THE CANVAS'S CARDS ARE FOUND BY THEIR ID, NOT READ THROUGH (owner 12-20: the page cost 14 ms
// to build on a workspace of 665 cards). Every row of the shelf asks for its card, and each
// ask read the nodes from the top: 540 rows by 665 cards, every frame. The places are now
// kept by id, made again when the workspace or its number of cards changes, and every answer
// is checked against the card standing there, so a canvas changed in place is still read right.

type cardIndex struct {
	ws    *Workspace
	n     int
	first *Card // the nodes' first card: another one means another list
	at    map[string]int
}

// nodeAt is where the card id stands among the open canvas's nodes: the first with that id, -1
// when the canvas has none.
func (s *Store) nodeAt(id string) int {
	ws := s.Workspace
	if ws == nil || len(ws.Nodes) == 0 {
		return -1
	}
	x := &s.cardAt
	if x.ws != ws || x.n != len(ws.Nodes) || x.first != &ws.Nodes[0] {
		x.ws, x.n, x.first = ws, len(ws.Nodes), &ws.Nodes[0]
		x.at = make(map[string]int, len(ws.Nodes))
		for i := len(ws.Nodes) - 1; i >= 0; i-- {
			x.at[ws.Nodes[i].ID] = i // the first of two with one id is kept
		}
	}
	if i, ok := x.at[id]; ok && ws.Nodes[i].ID == id {
		return i
	}
	// Unknown, or a card given another id where it stands: the nodes are read as before.
	for i := range ws.Nodes {
		if ws.Nodes[i].ID == id {
			x.at[id] = i
			return i
		}
	}
	return -1
}
