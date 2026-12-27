package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

// WHERE THE PHONE APP KEEPS WHAT SIGNS IT IN. Its stores are plain JSON: the session, each machine's
// key and connect code (kept), a sign-in under way (pending), this device's private key (device-v2).
// Android copies an app's files/ folder to the person's cloud backup and to a new phone unless its
// manifest says otherwise, and MyGo's does not: whoever had such a copy was this phone. The one folder
// Android leaves out of both is no_backup, beside files/
// (developer.android.com/identity/data/autobackup · "Files excluded by default";
// Context.getNoBackupFilesDir). The manifest could close the whole app to backups; it is the
// toolkit's to write, and this holds whether it does or not. An iPhone has no such folder: a file there is marked, natively.

// phoneStoreFiles are the stores that hold a secret. trace.log and the downloaded update do not.
var phoneStoreFiles = []string{"kept.json", "pending.json", "device-v2.json"}

// noBackupFolder is where Android keeps what no backup takes, from the app's files folder (HOME and
// XDG_CONFIG_HOME, as MyGo sets them); "" when that is not the folder Android gives an app.
func noBackupFolder(files string) string {
	if filepath.Base(files) != "files" {
		return ""
	}
	return filepath.Join(filepath.Dir(files), "no_backup", "Cookrew")
}

// settlePhoneStores moves the stores from the folder a backup takes to the one it does not, and
// answers where each stands now. A store moves in one step (a rename on one filesystem), once; where
// both are, the moved one is the store and the old is removed. One that cannot move is used where it
// is: an update never signs a phone out. said names what stayed and why, in kinds: no path, no value.
func settlePhoneStores(from, to string) (at map[string]string, said []string) {
	at = make(map[string]string, len(phoneStoreFiles))
	for _, name := range phoneStoreFiles {
		at[name] = filepath.Join(from, name)
	}
	if to == "" {
		return at, []string{"the stores stay where a backup takes them: no folder without one"}
	}
	if err := os.MkdirAll(to, 0o700); err != nil {
		return at, []string{"the stores stay where a backup takes them: " + failureKind(err)}
	}
	for _, name := range phoneStoreFiles {
		old, moved := filepath.Join(from, name), filepath.Join(to, name)
		// Refused, the store is read where it lies, never as an empty one, and tried again at the next start.
		if _, err := os.Lstat(moved); errors.Is(err, fs.ErrNotExist) {
			if err := os.Rename(old, moved); err != nil && !errors.Is(err, fs.ErrNotExist) {
				said = append(said, name+" stays where a backup takes it: "+failureKind(err))
				continue
			}
		} else if err != nil {
			said = append(said, name+" stays where a backup takes it: "+failureKind(err))
			continue
		}
		at[name] = moved
		// What an old copy, or a write cut short, left behind holds the same secrets.
		for _, left := range []string{old, old + ".tmp"} {
			if err := os.Remove(left); err != nil && !errors.Is(err, fs.ErrNotExist) {
				said = append(said, "an old copy of "+name+" could not be removed: "+failureKind(err))
			}
		}
	}
	return at, said
}

// failureKind is an error without the path it names.
func failureKind(err error) string {
	var at *fs.PathError
	var link *os.LinkError
	switch {
	case errors.Is(err, fs.ErrPermission):
		return "not permitted"
	case errors.As(err, &at):
		return at.Err.Error()
	case errors.As(err, &link):
		return link.Err.Error()
	}
	return "failed"
}
