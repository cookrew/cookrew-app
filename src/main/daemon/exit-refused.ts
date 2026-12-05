/**
 * cookrewd's exit code when it declines to boot: sysexits' EX_CONFIG (78), the
 * start was wrong, not the code. entry.ts leaves with it when the daemon is not
 * isolated where it must be (isolation.ts), or stands on a pane of the very
 * session it would adopt (self-host-guard.ts).
 *
 * Its owner reads it as a refusal, never a crash, and says why in the daemon's
 * own words: the MyGo app (native/core/daemon · ExitRefused, crash_desktop.go ·
 * daemonRefusal) and the Electron shell (shell/index.ts · launchDaemon).
 *
 * Crash issue #141 (2026-12-05): the self-host guard left with 1, and the MyGo
 * app filed the refusal as "cookrewd quit unexpectedly (exit code 1)".
 */
export const EXIT_REFUSED = 78
