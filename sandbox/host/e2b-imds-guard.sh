#!/bin/bash
# Installed by install-embed.sh as /usr/local/sbin/e2b-imds-guard (root). Idempotent.
# E2B Embed redirects all sandbox TCP to the orchestrator's host-side proxies, so a
# sandbox request to IMDS leaves from the host itself. Drop link-local metadata
# traffic from sockets in the orchestrator container's cgroup only; the SSM agent
# and the rest of the host keep IMDS.
set -euo pipefail
TABLE=e2b_imds_guard
ID=$(docker inspect -f '{{.Id}}' e2b-orchestrator-1 2>/dev/null || true)
if [[ -z $ID ]]; then
  nft list table inet $TABLE >/dev/null 2>&1 && nft delete table inet $TABLE
  exit 0
fi
CG="system.slice/docker-${ID}.scope"
[[ -d /sys/fs/cgroup/$CG ]] || { echo "cgroup $CG missing" >&2; exit 1; }
WANT="# cg=$CG"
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
logger -t e2b-imds-guard "loaded for $CG $WANT"
