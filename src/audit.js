import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Kto volá: 'stdio', alebo 'http:<ip>' nastavené v http.js.
export const caller = new AsyncLocalStorage();

// Najlepšia snaha: zamaskuje bežné tvary tajomstiev v príkaze. Výstupy príkazov a obsah súborov sa nelogujú vôbec.
// Maskovanie nesmie skryť, čo sa vykonalo: telo kľúča je iba base64 a hodnota v úvodzovkách s $ alebo ` sa nemaskuje celá.
export function redact(s) {
  return s
    .replace(/(-----BEGIN [A-Z ]*PRIVATE KEY-----)[A-Za-z0-9+/=\s]*(-----END [A-Z ]*PRIVATE KEY-----)?/g, '$1***')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***')
    .replace(/(:\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1***@')
    .replace(/((?<![A-Za-z0-9_-])--?[A-Za-z-]*(?:pass(?:word)?|token|secret|api-?key)[ =])("[^"$`]*"|'[^']*'|[^\s"'$`]\S*)/gi, '$1***')
    .replace(/((?<![A-Za-z0-9_])[A-Za-z0-9_]*(?:pass(?:word|wd)?|secret|token|api_?key|private_?key|credential)[A-Za-z0-9_]*\s*[=:]\s*)("[^"$`]*"|'[^']*'|[^\s;&|"'$`][^\s;&|]*)/gi, '$1***');
}

// Synchrónne a bez zachytenia chyby: ak sa audit nedá zapísať, príkaz sa nespustí.
export function audit(cfg, event, fields) {
  mkdirSync(dirname(cfg.auditLog), { recursive: true });
  const line = { ts: new Date().toISOString(), event, client: caller.getStore() ?? 'stdio', ...fields };
  if (line.command) {
    // Odtlačok a dĺžka pôvodného príkazu: dá sa spätne overiť, čo presne bežalo, aj keď je časť zamaskovaná.
    line.sha256 = createHash('sha256').update(line.command).digest('hex');
    line.len = line.command.length;
    line.command = redact(line.command);
  }
  appendFileSync(cfg.auditLog, JSON.stringify(line) + '\n', { mode: 0o600 });
}
