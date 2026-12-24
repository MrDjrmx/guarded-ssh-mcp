#!/bin/sh
# This server's key is created on first start in the /data volume and never leaves it.
set -eu
[ -f /data/id_ed25519 ] || ssh-keygen -q -t ed25519 -N '' -C ssh-mcp@coolify -f /data/id_ed25519
mkdir -p /data/transfers /data/tmp
echo "ssh-mcp public key (goes into authorized_keys on the managed hosts):" >&2
cat /data/id_ed25519.pub >&2
exec node /app/src/index.js http
