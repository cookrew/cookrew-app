#!/usr/bin/env python3
"""Prune self-hosted E2B template storage on a sandbox host (run as root there).

Self-hosted E2B never deletes the layers of a superseded or failed template
build; each layer is a whole VM snapshot, so the storage fills a disk in days.

A RUNNING SANDBOX READS ITS DISK FROM THE BUILD IT BOOTED FROM, block by block,
for as long as it lives. On 2026-12-20 a prune removed two such builds (they
were no longer the newest of their template) and both sandboxes lost their
disk: I/O errors on every block not yet read, the app in them dead for good.
So the builds running sandboxes booted from are kept, and where the running
sandboxes cannot be told, NOTHING is removed.

KEEP = the newest uploaded build of every named template (alias)
     + the build every running or paused sandbox booted from (--running)
     + every build of a base env + every snapshot's build
     + anything a running process has open
     + anything touched in the last 40 min (a build in flight),
     closed under the parent references in each kept build's headers.
Everything else is removed. Dry run unless --apply. Prints what it does.

  template-prune.py --running running.json [--apply]

running.json is what template-running.mjs prints: [{"sandboxId", "templateId",
"startedAt"}]. Exit 2, nothing removed: no list, a list that cannot be read, or
more VMs on this host than the list names.
"""
import datetime
import json
import os
import re
import subprocess
import sys
import time
import uuid

ROOT = os.environ.get("E2B_PRUNE_ROOT", "/var/lib/e2b/storage/templates")
# A test's stand-in for the database, lsof and the VM count (tests/sandbox-template-prune.test.ts).
FIXTURE = os.environ.get("E2B_PRUNE_FIXTURE")
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
ENV_RE = re.compile(r"[a-z0-9]{6,40}")
RECENT_S = 40 * 60
# A sandbox started this close after a build finished may have booted from that build or the one before: both stay.
BOOT_SLACK_S = 120
UPLOADED = "b.status in ('uploaded','success')"


class Refused(Exception):
    """Why nothing may be removed."""


def psql(query):
    return subprocess.run(
        ["docker", "exec", "e2b-postgres-1", "psql", "-U", "postgres", "-At", "-c", query],
        capture_output=True, text=True, check=True).stdout.splitlines()


def ids(lines):
    return {line.strip() for line in lines if UUID_RE.fullmatch(line.strip())}


def facts():
    """What the host knows: every uploaded build, the seeds the database names, open files, VMs."""
    if FIXTURE:
        with open(FIXTURE) as f:
            d = json.load(f)
        return {"builds": [(b["id"], b["env"], float(b["finished"])) for b in d.get("builds", [])],
                "seeds": set(d.get("seeds", [])), "open": set(d.get("open", [])), "vms": int(d.get("vms", 0))}
    builds = []
    for line in psql("select b.id, b.env_id, extract(epoch from b.finished_at) from env_builds b "
                     "where " + UPLOADED + " and b.finished_at is not null"):
        part = line.strip().split("|")
        if len(part) == 3 and UUID_RE.fullmatch(part[0]):
            builds.append((part[0], part[1], float(part[2])))
    seeds = set()
    # Newest uploaded build of each aliased template.
    seeds |= ids(psql("select distinct on (b.env_id) b.id from env_builds b "
                      "join env_aliases a on a.env_id=b.env_id "
                      "where " + UPLOADED + " order by b.env_id, b.created_at desc"))
    # Paused user sandboxes.
    seeds |= ids(psql("select b.id from env_builds b join snapshots s on s.env_id=b.env_id"))
    # Base envs with no alias and no snapshot (the image templates are built from).
    seeds |= ids(psql("select b.id from env_builds b where b.env_id not in "
                      "(select env_id from env_aliases) and b.env_id not in (select env_id from snapshots)"))
    lsof = subprocess.run("lsof -n 2>/dev/null | grep -F " + ROOT, shell=True,
                          capture_output=True, text=True).stdout
    vms = subprocess.run(["pgrep", "-c", "-x", "firecracker"], capture_output=True, text=True).stdout.strip()
    return {"builds": builds, "seeds": seeds, "open": set(UUID_RE.findall(lsof)), "vms": int(vms or 0)}


def epoch(iso):
    return datetime.datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp()


def read_running(path):
    """The running sandboxes as (template, started); Refused where they cannot be told."""
    if path is None:
        raise Refused("no --running list: the builds running sandboxes booted from cannot be told")
    try:
        with open(path) as f:
            rows = json.load(f)
        if not isinstance(rows, list):
            raise ValueError("not a list")
        out = []
        for row in rows:
            template = row["templateId"]
            if not isinstance(template, str) or not ENV_RE.fullmatch(template):
                raise ValueError("a sandbox with no template")
            out.append((template, epoch(row["startedAt"])))
        return out
    except Refused:
        raise
    except Exception as why:  # unreadable, not JSON, a row missing its template or start
        raise Refused("the --running list cannot be read (%s)" % why)


def boot_builds(running, builds):
    """The build each running sandbox booted from: its template's newest finished by its start.

    One that finished within BOOT_SLACK_S after the start stays too, and so does the one before it.
    A sandbox whose template has no such build (a snapshot's own env) is kept by the other rules.
    """
    keep = set()
    for template, started in running:
        of_env = sorted((finished, build) for build, env, finished in builds if env == template)
        before = [build for finished, build in of_env if finished <= started]
        near = [build for finished, build in of_env if started < finished <= started + BOOT_SLACK_S]
        keep.update(before[-1:])
        keep.update(near)
    return keep


def closed(seeds, dirs):
    """The seeds that exist, and every build their headers name."""
    raw = {d: uuid.UUID(d).bytes for d in dirs}
    keep, todo = set(), [s for s in seeds if s in dirs]
    keep.update(todo)
    while todo:
        path = os.path.join(ROOT, todo.pop())
        for name in os.listdir(path):
            if not (name.endswith(".header") or name == "metadata.json"):
                continue
            with open(os.path.join(path, name), "rb") as f:
                blob = f.read()
            found = set(UUID_RE.findall(blob.decode("latin-1"))) & dirs
            found |= {d for d, bb in raw.items() if bb in blob}
            for r in found - keep:
                keep.add(r)
                todo.append(r)
    return keep


def size(path):
    return sum(os.lstat(os.path.join(d, f)).st_blocks * 512
               for d, _, fs in os.walk(path) for f in fs)


def main():
    args = sys.argv[1:]
    apply = "--apply" in args
    running_file = args[args.index("--running") + 1] if "--running" in args and args.index("--running") + 1 < len(args) else None
    try:
        running = read_running(running_file)
        known = facts()
        if known["vms"] > len(running):
            raise Refused("%d VMs run on this host and the list names %d sandboxes" % (known["vms"], len(running)))
    except Refused as why:
        print("template-prune: nothing removed: %s" % why)
        return 2
    dirs = {d for d in os.listdir(ROOT) if UUID_RE.fullmatch(d)}
    booted = boot_builds(running, known["builds"])
    now = time.time()
    recent = {d for d in dirs if now - os.path.getmtime(os.path.join(ROOT, d)) < RECENT_S}
    keep = closed(known["seeds"] | booted | known["open"] | recent, dirs)

    drop = sorted(dirs - keep)
    freed = 0
    for d in drop:
        p = os.path.join(ROOT, d)
        freed += size(p)
        if apply:
            subprocess.run(["rm", "-rf", "--", p], check=True)
    verb = "removed" if apply else "would remove"
    print("template-prune: %d sandboxes running, their builds kept: %s" % (len(running), " ".join(sorted(booted)) or "none"))
    print("template-prune: keep %d, %s %d (%.1f GB)" % (len(keep), verb, len(drop), freed / 1e9))
    for d in drop:
        print("  " + d)
    return 0


if __name__ == "__main__":
    sys.exit(main())
