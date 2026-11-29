#!/bin/bash
# Installed by install-embed.sh as /usr/local/sbin/e2b-imds-guard (root). Idempotent.
#
# E2B Embed redirects all sandbox TCP to the orchestrator's host-side proxies, so a sandbox
# request leaves from the host itself, inside the orchestrator container's cgroup. Those proxies
# already refuse private, loopback and link-local destinations (probed 2026-11-28: host ports,
# docker bridge, VPC and 169.254.169.254-as-AWS all closed). This is the second wall for the one
# that matters most, the instance-role credentials: drop metadata traffic from that cgroup only,
# so the SSM agent and the rest of the host keep IMDS. The orchestrator itself needs loopback
# (postgres, redis, clickhouse), so a wider drop on this cgroup would break the stack.
#
# FAILS CLOSED: with the container gone the last rule stays (it matches nothing), and a recreated
# container is guarded by the docker-events watcher (e2b-imds-guard-watch) within a second.
set -euo pipefail
TABLE=e2b_imds_guard
ID=$(docker inspect -f '{{.Id}}' e2b-orchestrator-1 2>/dev/null || true)
[[ -n $ID ]] || exit 0
CG="system.slice/docker-${ID}.scope"
for _ in $(seq 1 50); do [[ -d /sys/fs/cgroup/$CG ]] && break; sleep 0.1; done
[[ -d /sys/fs/cgroup/$CG ]] || { echo "cgroup $CG missing" >&2; exit 1; }
if nft list table inet $TABLE 2>/dev/null | grep -q "docker-${ID}.scope"; then exit 0; fi
nft -f - <<EOF
table inet $TABLE
delete table inet $TABLE
table inet $TABLE {
  chain out {
    type filter hook output priority -10; policy accept;
    socket cgroupv2 level 2 "$CG" ip daddr 169.254.169.254 counter drop comment "e2b sandbox egress: no IMDS"
    socket cgroupv2 level 2 "$CG" ip daddr 169.254.170.2 counter drop comment "no ECS/Pod identity endpoint"
    socket cgroupv2 level 2 "$CG" ip6 daddr fd00:ec2::254 counter drop comment "no IMDS over IPv6"
  }
}
EOF
logger -t e2b-imds-guard "loaded for $CG"
