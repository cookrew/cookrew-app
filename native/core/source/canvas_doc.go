package source

import (
	"bytes"
	"encoding/json"
	"maps"
	"slices"
)

// canvasPatch is what changed between two of a machine's workspace documents
// (src/shared/canvas-patch.ts, which makes it).
type canvasPatch struct {
	From  string                     `json:"from"`
	To    string                     `json:"to"`
	Seq   string                     `json:"seq"`
	Nodes []json.RawMessage          `json:"nodes"`
	Gone  []string                   `json:"gone"`
	Order []string                   `json:"order"`
	Set   map[string]json.RawMessage `json:"set"`
	Unset []string                   `json:"unset"`
}

// canvasDoc is a document taken apart as far as a patch needs: its nodes by id, each as it came, and
// its other fields.
type canvasDoc struct {
	order  []string
	nodes  map[string]json.RawMessage
	fields map[string]json.RawMessage
}

func nodeID(raw json.RawMessage) string {
	var node struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(raw, &node) != nil {
		return ""
	}
	return node.ID
}

func readCanvasDoc(raw json.RawMessage) *canvasDoc {
	d := &canvasDoc{nodes: map[string]json.RawMessage{}}
	if json.Unmarshal(raw, &d.fields) != nil || d.fields == nil {
		return nil
	}
	var nodes []json.RawMessage
	if json.Unmarshal(d.fields["nodes"], &nodes) != nil {
		return nil
	}
	delete(d.fields, "nodes")
	delete(d.fields, "tag")
	delete(d.fields, "seq")
	for _, node := range nodes {
		id := nodeID(node)
		if id == "" || d.nodes[id] != nil {
			return nil
		}
		d.order = append(d.order, id)
		d.nodes[id] = node
	}
	return d
}

// lay makes d the document p makes; false when p does not fit it, and d is then no document.
func (d *canvasDoc) lay(p canvasPatch) bool {
	for _, id := range p.Gone {
		if d.nodes[id] == nil {
			return false
		}
		delete(d.nodes, id)
	}
	if len(p.Gone) > 0 {
		d.order = slices.DeleteFunc(d.order, func(id string) bool { return d.nodes[id] == nil })
	}
	for _, node := range p.Nodes {
		id := nodeID(node)
		if id == "" {
			return false
		}
		if was := d.nodes[id]; was == nil {
			d.order = append(d.order, id)
		} else {
			node = withGit(node, was)
		}
		d.nodes[id] = node
	}
	if p.Order != nil {
		if len(p.Order) != len(d.nodes) || slices.ContainsFunc(p.Order, func(id string) bool { return d.nodes[id] == nil }) {
			return false
		}
		d.order = p.Order
	}
	maps.Copy(d.fields, p.Set)
	for _, key := range p.Unset {
		delete(d.fields, key)
	}
	return true
}

// withGit keeps a terminal's git chip, which a read of the document has and a change does not say: it is
// looked up by the machine for the read, and is no part of its canvas (src/main/canvas-json.ts).
func withGit(node, was json.RawMessage) json.RawMessage {
	if !bytes.Contains(was, []byte(`"git":`)) || bytes.Contains(node, []byte(`"git":`)) {
		return node
	}
	var had struct {
		Git json.RawMessage `json:"git"`
		Cwd string          `json:"cwd"`
	}
	var has struct {
		Cwd string `json:"cwd"`
	}
	if json.Unmarshal(was, &had) != nil || json.Unmarshal(node, &has) != nil || len(had.Git) == 0 || had.Cwd != has.Cwd {
		return node // another folder has another branch
	}
	return slices.Concat([]byte(`{"git":`), had.Git, []byte(`,`), bytes.TrimPrefix(bytes.TrimSpace(node), []byte(`{`)))
}

// json is the document whole, with its tag and when it was.
func (d *canvasDoc) json(tag, seq string) json.RawMessage {
	size := 128
	for _, node := range d.nodes {
		size += len(node) + 1
	}
	for key, value := range d.fields {
		size += len(key) + len(value) + 4
	}
	out := make([]byte, 0, size)
	text := func(s string) { b, _ := json.Marshal(s); out = append(out, b...) }
	out = append(out, `{"tag":`...)
	text(tag)
	out = append(out, `,"seq":`...)
	text(seq)
	for _, key := range slices.Sorted(maps.Keys(d.fields)) {
		out = append(out, ',')
		text(key)
		out = append(append(out, ':'), d.fields[key]...)
	}
	out = append(out, `,"nodes":[`...)
	for i, id := range d.order {
		if i > 0 {
			out = append(out, ',')
		}
		out = append(out, d.nodes[id]...)
	}
	return append(out, `]}`...)
}
