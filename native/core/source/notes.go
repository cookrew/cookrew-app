package source

import "errors"

// This desktop's notifications (main/notifier.ts), as its window has a hand in them: what the
// account's other machines hold for the owner is read by the window, and told to main; and a
// notification pressed comes back as the card it told of.

// NoteOpened is a pressed notification: {kind: agent|item, id, workspaceId, machineId?}
// (main/notifier.ts · NoteTarget). The desktop's own.
const NoteOpened Kind = "note-opened"

// RemoteNotice is an entry of another machine's (main/hitl-moments.ts · remoteMomentOf).
type RemoteNotice struct {
	Kind          string `json:"kind"` // waiting reply artifact
	ID            string `json:"id"`
	Name          string `json:"name"`
	ItemKind      string `json:"itemKind,omitempty"` // note browser
	MachineID     string `json:"machineId"`
	MachineName   string `json:"machineName"`
	WorkspaceID   string `json:"workspaceId"`
	WorkspaceName string `json:"workspaceName"`
}

// RemoteNotifier shows them; a page has none (each machine tells the phones of its own).
type RemoteNotifier interface {
	NotifyRemote(n RemoteNotice) error
	// SettleRemote takes one down: key is `remote:<machine>:<id>`, kind agent or item.
	SettleRemote(key, kind string) error
}

func (o *Owner) NotifyRemote(n RemoteNotice) error {
	if o.Link == nil {
		return errors.New("no shell")
	}
	return o.Link.Send("notify:remote", n)
}

func (o *Owner) SettleRemote(key, kind string) error {
	if o.Link == nil {
		return errors.New("no shell")
	}
	return o.Link.Send("notify:remote-settle", key, kind)
}
