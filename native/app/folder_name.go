package app

import "strings"

// A FOLDER'S PATH IS READ BY THE RULE OF THE SYSTEM THAT SPELLED IT. A path shown here is often
// another machine's, and that machine may run Windows. Cut at "/" alone, the whole of
// C:\work\site was its folder's name: in its workspace's directories, on a fork's chips, in a
// card's menu (cut short there at its start, the part that says least) and as the name a first
// folder gave its workspace. In the Windows app itself as well: path.Base cuts at "/" on every
// system, and filepath.Base follows the system the app runs on, which is the folder's own only
// on the machine's own desk.

// windowsPath is whether p is spelled the way Windows spells a path: a drive's letter, or \\server.
func windowsPath(p string) bool {
	if strings.HasPrefix(p, `\\`) {
		return true
	}
	if len(p) < 3 || p[1] != ':' || (p[2] != '\\' && p[2] != '/') {
		return false
	}
	letter := p[0] | 0x20
	return letter >= 'a' && letter <= 'z'
}

// folderNames is the names along a folder's path, and what its spelling puts between two of
// them. A drive's letter is no name. A backslash in a path of another system is a letter of a name.
func folderNames(p string) (names []string, between string) {
	if !windowsPath(p) {
		return strings.FieldsFunc(p, func(r rune) bool { return r == '/' }), "/"
	}
	names = strings.FieldsFunc(p, func(r rune) bool { return r == '/' || r == '\\' })
	if len(names) > 0 && strings.HasSuffix(names[0], ":") {
		names = names[1:]
	}
	if strings.ContainsRune(p, '\\') {
		return names, `\`
	}
	return names, "/"
}

// folderName is the last name of a folder's path. A path with no name in it (a root) is itself.
func folderName(p string) string {
	if names, _ := folderNames(p); len(names) > 0 {
		return names[len(names)-1]
	}
	return p
}

// folderUnder is whether the folder at p lies under one whose names run as in under ("a/b"),
// in whichever spelling p has.
func folderUnder(p, under string) bool {
	names, _ := folderNames(p)
	return strings.Contains("/"+strings.Join(names, "/"), "/"+under+"/")
}
