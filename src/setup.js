// Jeden blok na vloženie do root terminálu stroja: wrapper, riadok s kľúčom a povolenie roota iba pre tento kľúč.
// Dá sa spustiť opakovane: starý riadok s tým istým kľúčom nahradí.
export function setupScript({ wrapper, publicKey, address }) {
  const key = publicKey.trim();
  if (!/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d+|sk-[a-z0-9@.-]+) [A-Za-z0-9+/=]+( [\w.@-]+)?$/.test(key)) throw new Error('Súbor .pub neobsahuje jeden verejný SSH kľúč.');
  if (!/^[0-9A-Fa-f.:]+$/.test(address)) throw new Error('Adresa klienta musí byť IP adresa.');
  if (wrapper.includes('\r') || wrapper.includes('WRAPPER_END') || wrapper.includes('SSH_MCP_SETUP')) throw new Error('Wrapper sa nedá vložiť do skriptu.');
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
# ForceCommand v Match bloku: globalny ForceCommand v sshd_config (napr. UGOS) by inak command= z kluca potichu prebil.
F=/etc/ssh/sshd_config.d/10-ssh-mcp-${address.replaceAll(':', '_')}.conf
if grep -qEi '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config.d/' /etc/ssh/sshd_config; then
  printf 'Match User root Address ${address}\n    PermitRootLogin forced-commands-only\n    ForceCommand /root/.ssh/ai-ssh-wrapper\n' > "$F"
  chmod 644 "$F"
  sshd -t || { rm -f "$F"; echo "CHYBA: sshd odmietol nastavenie, subor je odstraneny" >&2; exit 1; }
  systemctl reload ssh 2>/dev/null || systemctl reload sshd
elif sshd -T -C user=root,addr=${address},host=klient 2>/dev/null | grep -qEi '^(permitrootlogin no|forcecommand /)'; then
  echo "CHYBA: sshd_config nenacitava /etc/ssh/sshd_config.d a root je zakazany alebo ma iny ForceCommand" >&2; exit 1
fi
echo SSH_MCP_SETUP_OK
SSH_MCP_SETUP
`;
}
