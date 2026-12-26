# The daemon is killed half a minute after the app's first start in a new home

## Seen

`cookrewd` on an Apple-silicon Mac died 33 to 39 s after the app was started for the first time
with a new home folder (isolated trial copies), twice in two days, each with a crash report:
`EXC_GUARD` · `GUARD_TYPE_FD` · "CLOSE on file descriptor 24" (25), in a `WorkerThread` under
`node::Environment::RunCleanup`. The next start of the same copy was fine, and a third first start
lived, with Node's warning (below) in its log. An installed app wrote no report in a week.

## Cause

1. The daemon's Node on the Macs and Linux x64 was our own build of 24.19.0. The arm64 Mac one, of
   2026-12-23, was built on `macos-latest`, by then an image with Xcode 26.
2. V8 declares `std::hash<T>` for every type its own hash takes (`deps/v8/src/base/hashing.h`).
   Older libc++ has a full specialization for `int`, which wins. Xcode 26's has none: in files that
   include V8's header `std::hash<int>` is V8's bit mixer, in Node's own files it is the library's.
   The linker keeps one copy of each function of `std::unordered_set<int>`; in that binary `insert`
   came from one side and `erase` from the other.
3. Node keeps, per worker thread, the set of descriptors `fs.open` gave it, erases each on
   `fs.close`, and closes what is left when the thread ends. With an `erase` that finds nothing,
   every number the worker ever opened is closed once more at its end, whoever holds it by then.
4. The daemon's one worker is the storage sweep: 30 s after a start, once in 24 h. In a new home
   the first name lookup falls into the same seconds and takes the freed number for a descriptor
   macOS guards, and closing that kills the process. In a used home the number is some socket or
   file of the daemon by then, closed without a word. Which one, and what it broke, was not seen.

## Why nothing caught it

The runtime's checks (`.github/workflows/node-runtime.yml` · `CHECKS`) asked for ICU, crypto and
sqlite; none started a worker. vitest runs on the runner's Node, not on the one that ships. The
image name floats: nobody chose Xcode 26. The first crash was blamed on the trial's launcher.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `a0206ac05` | the sweep's worker is made with `trackUnmanagedFds: false`: Node closes nothing at its end | 0.8.337 |
| `c026cc2ec` | the Apple silicon Mac ships nodejs.org's Node again: 9 MB more of a download | 0.8.338 |
| `9cae83e87` | the runtime's workflow builds the Macs on `macos-15`, with the two checks below | |
| `b89f9969a` | our own build again for Apple silicon, made on `macos-15`; its flavor name is its own (`icu-en-zh-2`), so no cache keeps the faulty one | 0.8.343 |

As installed in 0.8.344: SDK 15.5, no descriptor closed twice in 2000 opens, 45.4 MB (54.9 before).

## What holds it now

- `tests/storage-gc-worker.test.ts` · "ends its worker without closing a descriptor the worker had
  opened". It holds the option, on any Node. It does not see a faulty runtime.
- `tests/mygo-linux-build.test.ts` · "does not pin the Apple silicon build …": its checksum; "takes
  the Apple silicon Mac's second build …": the release and the cache folder the new one comes from.
- `node-runtime.yml` · "The library's own hash for int" compiles ten lines with the image's
  compiler before the build, and a line of `CHECKS` opens and closes a file in a worker of the
  built binary. Both were tried on the faulty compiler and binary, and fail there.

## If you see it again

A crash report with `GUARD_TYPE_FD` under `RunCleanup`, or Node's warning "File descriptor N closed
but not opened in unmanaged mode": open and close a file in a worker of the bundle's own binary
(the worker line of `CHECKS`). The warning there means the runtime, not the daemon's code.
`otool -l cookrewd | grep -A4 LC_BUILD_VERSION` names the SDK it was built with: 26 was the fault.
