# A push carried 512 MB of test files into the history

## Seen

A push to `dev` of one performance fix (three source files) also added eight files of 64 MB
each at the repository's root, `cold0.bin` to `cold7.bin`. A push here is a release: within a
minute they were on `main` and in the tree of the tag of 0.8.403. Eight minutes later a second
commit took them out of the tree.

They stay in the history. A full clone is about 512 MB larger (the bytes are random and do not
pack), and the step that checks out the whole history (`fetch-depth: 0` in ci, ship and
release) went from 8 seconds to 14, 14, 22 and 35 seconds in the four jobs measured after it.
No package carries the files: a package takes listed files. Nothing private was in them.

## Cause

1. A measuring script made its files in a folder whose name it was given. Its first step had
   failed, the name was empty, and the files went into the current folder: the worktree.
2. The commit was made with `git add -A` and pushed in the same breath, without a look at
   what it held.

## Why nothing caught it

- Nothing reads what a commit adds. `.gitignore` names what is known to be made in a worktree,
  not what a script leaves there by mistake.
- The server warns of a file over 50 MB and refuses one over 100 MB. These were 64 MB: at
  most a warning among the lines of a push.
- Nothing stands between a push and a release, on purpose. The one moment to see it is
  before the push, and it is the pusher's.
- The change touched no rule of access, so it was pushed before its review, as agreed. The
  review read the three source files and would have seen the eight others, too late.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `cd29be63c` | takes the eight files out of the tree | 0.8.404 |

Not done: taking them out of the history. It needs `dev`, `main` and every tag since rewritten
and forced, with every agent's branch based on what is rewritten. A branch not told of it
brings the files back at its next rebase. That is a decision for the repository's owner.

## What holds it now

Nothing automatic, and nothing can stand before a push. What there is: `AGENTS.md`, under
Traps (stage by name, read the stat before a push), and the script, kept outside the
repository, which now refuses any folder but its own and stops at its first failed step.

## If you see it again

`git show --stat HEAD` before the push shows it in one line. After the push: take the files out
of the tree with a commit at once, before a second release carries them in its tree, and say
so where the work came from. Do not rewrite what is pushed.
