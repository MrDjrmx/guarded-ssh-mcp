import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Who is calling: 'stdio', or 'http:<ip>' set in http.js.
export const caller = new AsyncLocalStorage();

// Best effort: masks common secret shapes in a command. Command output and file contents are never logged.
// Masking must not hide what was executed: a key body is base64 only, and a quoted value containing $ or ` is not masked whole.
export function redact(s) {
  return s
    .replace(/(-----BEGIN [A-Z ]*PRIVATE KEY-----)[A-Za-z0-9+/=\s]*(-----END [A-Z ]*PRIVATE KEY-----)?/g, '$1***')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***')
    .replace(/(:\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1***@')
    .replace(/((?<![A-Za-z0-9_-])--?[A-Za-z-]*(?:pass(?:word)?|token|secret|api-?key)[ =])("[^"$`]*"|'[^']*'|[^\s"'$`]\S*)/gi, '$1***')
    .replace(/((?<![A-Za-z0-9_])[A-Za-z0-9_]*(?:pass(?:word|wd)?|secret|token|api_?key|private_?key|credential)[A-Za-z0-9_]*\s*[=:]\s*)("[^"$`]*"|'[^']*'|[^\s;&|"'$`][^\s;&|]*)/gi, '$1***');
}

// Synchronous and uncaught on purpose: if the audit line cannot be written, the command does not run.
export function audit(cfg, event, fields) {
  mkdirSync(dirname(cfg.auditLog), { recursive: true });
  const line = { ts: new Date().toISOString(), event, client: caller.getStore() ?? 'stdio', ...fields };
  if (line.command) {
    // Hash and length of the original command: what exactly ran can be verified later even when part of it is masked.
    line.sha256 = createHash('sha256').update(line.command).digest('hex');
    line.len = line.command.length;
    line.command = redact(line.command);
  }
  appendFileSync(cfg.auditLog, JSON.stringify(line) + '\n', { mode: 0o600 });
}
