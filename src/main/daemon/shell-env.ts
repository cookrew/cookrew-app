/**
 * WHETHER THE DAEMON'S OWNER IS THE NATIVE (MyGo) APP, from what launched it.
 *
 * daemon.Launch says COOKREWD_SHELL (native/core/daemon/daemon.go ·
 * nativeShellEnv); the installed app also sets COOKREW_SHELL
 * (native/connect_desktop.go · daemonOptions), the usage tag. 0.7.0–0.7.3
 * set only the second while the shim read only the first, so an installed
 * daemon never asked the app for anything — no secrets key (every seal
 * refused, every value "stored by an older Cookrew"), no notifications, no
 * tray. Either name is the native shell now; a test reads the launchers'
 * sources so a third spelling cannot slip in unseen.
 */
export const nativeShellOf = (env: Readonly<Record<string, string | undefined>>): boolean =>
  env.COOKREWD_SHELL === 'native' || env.COOKREW_SHELL === 'native'
