# The daemon is killed half a minute after the app's first start in a new home

## Seen

`cookrewd` on an Apple-silicon Mac died 33 to 39 s after the app was started for the first time
with a new home folder (isolated trial copies), twice in two days, each with a crash report:
`EXC_GUARD` · `GUARD_TYPE_FD` · "CLOSE on file descriptor 24" (25), in a `WorkerThread` under
`node::Environment::RunCleanup`. The next start of the same copy was fine. An installed app, whose
home is not new, wrote no report in a week.

## Cause

1. The Macs and Linux x64 run our own build of Node 24.19.0. The arm64 Mac one of 2026-12-23 was
   built on `macos-latest`, by then an image with Xcode 26.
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

The runtime's checks (`.github/workflows/node-runtime.yml` · `CHECKS`) ask for what the daemon
uses of ICU, crypto and sqlite; none started a worker. vitest runs on the runner's Node, not on
the one that ships. The image name floats: nobody chose Xcode 26. The first crash was taken for a
trial app stopped by its own launcher.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `a0206ac05` | the sweep's worker is made with `trackUnmanagedFds: false`: Node closes nothing at its end | |

Still open: the runtime itself. Branch `node-runtime/xcode16` builds the arm64 Mac one on
`macos-15`, the image the Intel one is built on, with two checks (below); `scripts/node-runtime.cjs`
pins it once it is built and tried. Until then the binary that ships is the faulty one.

## What holds it now

- `tests/storage-gc-worker.test.ts` · "ends its worker without closing a descriptor the worker had
  opened". It holds the option, on any Node. It does not see a faulty runtime.
- On the branch: `node-runtime.yml` · "The library's own hash for int" compiles ten lines with the
  image's compiler before the build, and a line of `CHECKS` opens and closes a file in a worker of
  the built binary. Both were tried on the faulty compiler and binary, and fail there.
- Not covered: other containers of that binary keyed by a type V8 hashes. Only this one was shown
  wrong. The Intel Mac build (Xcode 16) was run and the Linux one (libstdc++) read: both are right.

## If you see it again

A crash report with `GUARD_TYPE_FD` under `RunCleanup`, or Node's warning "File descriptor N closed
but not opened in unmanaged mode": open and close a file in a worker of the bundle's own binary
(the worker line of `CHECKS`). The warning there means the runtime, not the daemon's code.
`otool -l cookrewd | grep -A4 LC_BUILD_VERSION` names the SDK it was built with. A second worker
in the daemon needs the same option as the sweep's until the runtime is right.
