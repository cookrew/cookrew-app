//go:build windows

package daemon

import (
	"os"
	"path/filepath"
	"strings"
)

// isolatedHere is Isolated on Windows: the same walls in Windows' own words. A
// Windows program cannot run on an empty environment the way a Unix one can
// (Node's sockets want SystemRoot, its children want ComSpec and PATHEXT), so
// the machine's own facts come along — SystemRoot, the Program Files folders,
// the processor — and nothing of the person's: USERPROFILE, HOME, APPDATA,
// LOCALAPPDATA, TEMP and TMP are all the base's. There is no herdr on Windows,
// and no Unix socket path to keep short. The panes are PowerShell, whatever
// SHELL says (windows-panes.ts, W3).
func isolatedHere(base, appRoot string, port int) (Options, bool, error) {
	o, err := isolatedWindows(base, appRoot, port, os.Getenv)
	return o, true, err
}

func isolatedWindows(base, appRoot string, port int, getenv func(string) string) (Options, error) {
	// Every path the daemon gets grows from base: spelled out, no 8.3 short name
	// (os.MkdirTemp under %TEMP% gives one on the runners: longpath_windows.go).
	if err := os.MkdirAll(base, 0o700); err != nil {
		return Options{}, err
	}
	base = longPath(base)
	home := filepath.Join(base, "home")
	roaming := filepath.Join(home, "AppData", "Roaming")
	local := filepath.Join(home, "AppData", "Local")
	tmp := filepath.Join(base, "tmp")
	userData := filepath.Join(base, "userdata")
	for _, d := range []string{home, roaming, local, tmp, userData} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return Options{}, err
		}
	}
	root := getenv("SystemRoot")
	if root == "" {
		root = `C:\Windows`
	}
	user := getenv("USERNAME")
	if user == "" {
		user = "cookrew"
	}
	drive := filepath.VolumeName(home)
	env := []string{
		"SystemRoot=" + root,
		"windir=" + root,
		"SystemDrive=" + filepath.VolumeName(root),
		"ComSpec=" + filepath.Join(root, "System32", "cmd.exe"),
		"PATHEXT=.COM;.EXE;.BAT;.CMD;.VBS;.JS;.WS;.MSC",
		"PATH=" + strings.Join([]string{
			filepath.Join(root, "System32"),
			root,
			filepath.Join(root, "System32", "Wbem"),
			filepath.Join(root, "System32", "WindowsPowerShell", "v1.0"),
		}, ";"),
		"USERPROFILE=" + home,
		"HOME=" + home,
		"HOMEDRIVE=" + drive,
		"HOMEPATH=" + strings.TrimPrefix(home, drive),
		"APPDATA=" + roaming,
		"LOCALAPPDATA=" + local,
		"TEMP=" + tmp,
		"TMP=" + tmp,
		"USERNAME=" + user,
		"LANG=en_US.UTF-8",
	}
	// The machine's facts a program may look for; none of them is the person's.
	for _, k := range []string{"ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "ProgramData", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"} {
		if v := getenv(k); v != "" {
			env = append(env, k+"="+v)
		}
	}
	return Options{
		Entry:    filepath.Join(appRoot, "out", "daemon", "index.js"),
		UserData: userData,
		Clean:    true,
		Dir:      appRoot,
		Env:      append(env, isolatedCookrew(appRoot, port)...),
	}, nil
}
