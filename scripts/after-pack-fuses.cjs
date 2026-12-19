// THE FUSES (owner 2026-11-05: only Cookrew may read a sealed secret).
//
// The keychain item that holds the secrets' key trusts this signed binary
// (src/main/secrets-seal.ts), so the wall is only as good as what the binary
// will agree to run. Fuses are read from the binary itself, flipped here between
// packing and signing, so the signature covers them.
//
//   NODE_OPTIONS, --inspect        off: each ran any JS inside the real app, where
//                                  safeStorage opens every value
//   only the asar, checked         on: the app's code cannot be swapped under the
//                                  same signature
//   RunAsNode                      ON, and it must stay on: the `cookrew` shim runs
//                                  on this binary (src/main/cli-shim.ts). Node mode
//                                  has no safeStorage, and the hardened runtime
//                                  refuses an unsigned native addon, so it gives a
//                                  script no way to the keychain item.
//
// Mac only: the shim's keychain promise is a Mac one, and a fuse that stops an
// unsigned Windows or Linux build from starting would buy nothing.


const fuseConfig = (options) => ({
  [options.RunAsNode]: true,
  [options.EnableNodeOptionsEnvironmentVariable]: false,
  [options.EnableNodeCliInspectArguments]: false,
  [options.EnableEmbeddedAsarIntegrityValidation]: true,
  [options.OnlyLoadAppFromAsar]: true
})

exports.fuseConfig = fuseConfig

exports.default = async function afterPack(context) {
  // The fuses stay Mac only. On Linux: the MyGo folder (scripts/dist-linux-mygo.mjs). The Electron
  // app is no fallback any more: it loaded the React renderer, which is gone (owner, 2026-12-20).
  if (context.electronPlatformName === 'linux') {
    if (process.env.COOKREW_MYGO !== '1') throw new Error('Linux packs the MyGo app only: run `npm run dist:linux` (COOKREW_MYGO=1)')
    return require('./mygo-graft-linux.cjs').graftMyGoLinux(context)
  }
  // Windows: the MyGo app (COOKREW_MYGO_WINDOWS=1, scripts/dist-windows-mygo.mjs); likewise no Electron app.
  if (context.electronPlatformName === 'win32') {
    if (process.env.COOKREW_MYGO_WINDOWS !== '1') throw new Error('Windows packs the MyGo app only: run `npm run dist:win` (COOKREW_MYGO_WINDOWS=1)')
    return require('./mygo-graft-windows.cjs').graftMyGoWindows(context)
  }
  if (context.electronPlatformName !== 'darwin') return
  const { flipFuses, FuseV1Options, FuseVersion } = await import('@electron/fuses')
  const app = `${context.appOutDir}/${context.packager.appInfo.productFilename}.app`
  await flipFuses(app, {
    version: FuseVersion.V1,
    // Flipping breaks the ad hoc seal an arm64 binary needs to start at all;
    // this redoes it, and a real identity signs over it after this hook.
    resetAdHocDarwinSignature: true,
    ...fuseConfig(FuseV1Options)
  })
  // Then the window's app becomes the MyGo one, and the daemon's runtime a plain node
  // (scripts/mygo-graft.cjs, node-runtime.cjs). The fuses above still matter where the
  // Electron binary stays: COOKREW_DAEMON_RUNTIME=electron keeps it as cookrewd, which is
  // why RunAsNode must stay on.
  await require('./mygo-graft.cjs').graftMyGo(context)
}
