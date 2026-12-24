#!/bin/sh
# Kľúč tohto servera vzniká pri prvom štarte vo zväzku /data a nikdy ho neopustí.
set -eu
[ -f /data/id_ed25519 ] || ssh-keygen -q -t ed25519 -N '' -C ssh-mcp@coolify -f /data/id_ed25519
mkdir -p /data/transfers /data/tmp
echo "Verejný kľúč ssh-mcp (patrí do authorized_keys na ovládaných strojoch):" >&2
cat /data/id_ed25519.pub >&2
exec node /app/src/index.js http
