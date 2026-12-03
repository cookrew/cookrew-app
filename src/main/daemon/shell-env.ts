/**
 * WHETHER THE DAEMON'S OWNER IS THE NATIVE (MyGo) APP, from what launched it.
 *
 * Two names say it: the isolated runs (native/core/daemon/isolated.go) set
 * COOKREWD_SHELL, and the installed app (native/connect_desktop.go ·
 * daemonOptions) sets COOKREW_SHELL. The shim read only the first, so an
 * installed daemon never asked the app for anything — no secrets key (every
 * seal refused, every value "stored by an older Cookrew"), no notifications,
 * no tray (12-03). Either name is the native shell; a test reads both
 * launchers' sources so a third spelling cannot slip in unseen.
 */
export const nativeShellOf = (env: Readonly<Record<string, string | undefined>>): boolean =>
  env.COOKREWD_SHELL === 'native' || env.COOKREW_SHELL === 'native'
