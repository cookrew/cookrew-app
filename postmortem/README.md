# Postmortems

What went wrong here, why nothing caught it, and what holds it now. Written for the next
person or agent who meets the same thing.

## Search before you fix

```bash
grep -ril "<a word of the symptom>" postmortem/
head -qn1 postmortem/2*.md        # every report, one line each
```

There is no index and there are no numbers. Several agents write here at once: they would
take the same number, and an index falls behind. The file name is the index.

## When to write one

Only when at least one of these is true:

- it took more than one fix, or came back by another path;
- every check was green while people could not use the thing;
- it cost other agents or people their work.

Any other bug needs a test and a good commit message, not a report.

## How

1. Copy [TEMPLATE.md](TEMPLATE.md) to `YYYY-MM-DD-what-was-seen.md`: the day it was first
   seen, and the symptom in plain words. Not the cause: nobody searches for a cause they
   do not know yet.
2. At most 60 lines. Name files and tests, not line numbers.
3. Name the report in a comment at the test that holds the bug (`See postmortem/<file>`), so
   whoever breaks that test finds the reason.
4. It came back? Add to the report that is there. Do not write a second one.
5. This is a public repository. No names of people, accounts, hosts or machines, no quotes,
   no tokens. Read it once more for those before you push.
