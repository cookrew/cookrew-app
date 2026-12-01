#!/usr/bin/env python3
# Resolve a merge conflict in PORTING.md: each component keeps its most
# advanced mark ([x] > [~] > [ ]; [-] stays), notes from both sides are kept,
# and the Lines total is recounted.  python3 native/parity/ledger_merge.py
import re
from pathlib import Path

p = Path(__file__).resolve().parent.parent / "PORTING.md"
text = p.read_text()
rank = {" ": 0, "~": 1, "x": 2, "-": 3}
row = re.compile(r"- \[(x|~| |-)\] `([^`]+)` \((\d+)\)")
best = {}
for m in row.finditer(text):
    if m[2] not in best or rank[m[1]] > rank[best[m[2]]]:
        best[m[2]] = m[1]

out, side = [], None
ours, theirs = [], []
for line in text.splitlines():
    if line.startswith("<<<<<<< "):
        side, ours, theirs = "ours", [], []
        continue
    if line.startswith("=======") and side == "ours":
        side = "theirs"
        continue
    if line.startswith(">>>>>>> ") and side == "theirs":
        merged = list(ours)
        for l in theirs:
            if l not in merged:
                merged.append(l)
        out.extend(merged)
        side = None
        continue
    (ours if side == "ours" else theirs if side == "theirs" else out).append(line)

seen, final = set(), []
for line in out:
    m = row.match(line)
    if m:
        if m[2] in seen:
            continue
        seen.add(m[2])
        line = f"- [{best[m[2]]}] `{m[2]}` ({m[3]})"
    if line.startswith("Lines: done") and "Lines" in seen:
        continue
    if line.startswith("Lines: done"):
        seen.add("Lines")
    final.append(line)
text = "\n".join(final) + "\n"
tot = {"x": 0, "~": 0, " ": 0}
for m in row.finditer(text):
    if m[1] in tot:
        tot[m[1]] += int(m[3])
text = re.sub(r"Lines: done \d+, partial \d+, todo \d+ of \d+\.",
              f"Lines: done {tot['x']}, partial {tot['~']}, todo {tot[' ']} of {sum(tot.values())}.", text, count=1)
p.write_text(text)
print(tot, sum(tot.values()))
