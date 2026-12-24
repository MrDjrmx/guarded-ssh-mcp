// One block to paste into the host's root terminal: the wrapper, the key line, and root login allowed for this key only.
// Safe to run again: it replaces the old line with the same key.
export function setupScript({ wrapper, publicKey, address }) {
  const key = publicKey.trim();
  if (!/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d+|sk-[a-z0-9@.-]+) [A-Za-z0-9+/=]+( [\w.@-]+)?$/.test(key)) throw new Error('The .pub file does not contain exactly one public SSH key.');
  if (!/^[0-9A-Fa-f.:]+$/.test(address)) throw new Error('The client address must be an IP address.');
  if (wrapper.includes('\r') || wrapper.includes('WRAPPER_END') || wrapper.includes('SSH_MCP_SETUP')) throw new Error('The wrapper cannot be embedded in the script.');
  return `bash <<'SSH_MCP_SETUP'
set -eu
umask 077
D="\${SSH_MCP_SETUP_DIR:-/root/.ssh}"
mkdir -p "$D"
cat > "$D/ai-ssh-wrapper" <<'WRAPPER_END'
${wrapper.trimEnd()}
WRAPPER_END
chmod 700 "$D/ai-ssh-wrapper"
bash -n "$D/ai-ssh-wrapper"
KEY='${key}'
A="$D/authorized_keys"
touch "$A"
cp -p "$A" "$A.bak"
{ grep -vF "$(printf '%s' "$KEY" | cut -d' ' -f2)" "$A.bak" || true; printf '%s\\n' 'restrict,pty,from="${address}",command="/root/.ssh/ai-ssh-wrapper" '"$KEY"; } > "$A"
chmod 600 "$A"
# ForceCommand in the Match block: a global ForceCommand in sshd_config (e.g. UGOS) would otherwise silently override command= from the key.
F=/etc/ssh/sshd_config.d/10-ssh-mcp-${address.replaceAll(':', '_')}.conf
if grep -qEi '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config.d/' /etc/ssh/sshd_config; then
  printf 'Match User root Address ${address}\n    PermitRootLogin forced-commands-only\n    ForceCommand /root/.ssh/ai-ssh-wrapper\n' > "$F"
  chmod 644 "$F"
  sshd -t || { rm -f "$F"; echo "ERROR: sshd rejected the configuration, the file was removed" >&2; exit 1; }
  systemctl reload ssh 2>/dev/null || systemctl reload sshd
elif sshd -T -C user=root,addr=${address},host=client 2>/dev/null | grep -qEi '^(permitrootlogin no|forcecommand /)'; then
  echo "ERROR: sshd_config does not include /etc/ssh/sshd_config.d and root login is disabled or has another ForceCommand" >&2; exit 1
fi
echo SSH_MCP_SETUP_OK
SSH_MCP_SETUP
`;
}
