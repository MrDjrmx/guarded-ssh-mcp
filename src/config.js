import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

export const configPath = () => process.env.SSH_MCP_CONFIG || join(homedir(), '.config', 'ssh-mcp', 'config.json');

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
// Cieľ ide ako argument do ssh: nesmie vyzerať ako prepínač ani obsahovať nič okrem [user@]host.
const TARGET = /^([A-Za-z0-9._-]+@)?[A-Za-z0-9][A-Za-z0-9._-]*$/;

const fail = (msg) => { throw new Error(`Konfigurácia: ${msg}`); };

export function parseConfig(raw, baseDir) {
  if (!raw || typeof raw !== 'object' || !raw.hosts || typeof raw.hosts !== 'object') fail('chýba objekt "hosts".');
  const path = (p) => (p ? resolve(baseDir, p.replace(/^~(?=[\\/])/, homedir())) : undefined);
  const hosts = {};
  for (const [name, h] of Object.entries(raw.hosts)) {
    if (!NAME.test(name)) fail(`neplatné meno stroja "${name}".`);
    if ('password' in h || 'passphrase' in h) fail(`stroj "${name}": heslá nie sú podporované, iba SSH kľúče.`);
    if (typeof h.target !== 'string' || !TARGET.test(h.target)) fail(`stroj "${name}": "target" musí byť [používateľ@]adresa.`);
    const port = h.port ?? 22;
    if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`stroj "${name}": neplatný port.`);
    hosts[name] = { target: h.target, port, identityFile: path(h.identityFile), scpLegacy: h.scpLegacy === true, os: h.os, description: h.description };
  }
  if (!Object.keys(hosts).length) fail('zoznam strojov je prázdny.');
  const http = raw.http ?? {};
  return {
    hosts,
    knownHostsFile: path(raw.knownHostsFile),
    sshConfigFile: path(raw.sshConfigFile),
    auditLog: path(raw.auditLog ?? 'audit.log'),
    transferDir: path(raw.transferDir),
    connectTimeoutSec: raw.connectTimeoutSec ?? 10,
    defaultTimeoutSec: raw.defaultTimeoutSec ?? 600,
    maxReadBytes: raw.maxReadBytes ?? 512 * 1024,
    http: {
      host: http.host ?? '127.0.0.1',
      port: http.port ?? 8722,
      tokenFile: path(http.tokenFile ?? 'token'),
      tlsCert: path(http.tlsCert),
      tlsKey: path(http.tlsKey),
      behindProxy: http.behindProxy === true,
    },
  };
}

export function loadConfig(file = configPath()) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { fail(`súbor ${file} sa nedá prečítať (vytvor ho podľa config.example.json).`); }
  let raw;
  try { raw = JSON.parse(text); } catch (e) { fail(`${file} nie je platný JSON: ${e.message}`); }
  return parseConfig(raw, dirname(resolve(file)));
}

export function getHost(cfg, name) {
  const host = Object.hasOwn(cfg.hosts, name) ? cfg.hosts[name] : undefined;
  if (!host) throw new Error(`Stroj "${name}" nie je v zozname povolených. Povolené: ${Object.keys(cfg.hosts).join(', ')}`);
  return host;
}

// Lokálna cesta pre upload/download; ak je nastavený transferDir, nesmie z neho vyjsť.
// shortcut: symbolické odkazy vnútri transferDir sa nerozbaľujú; pridaj realpath, ak doň môže zapisovať niekto cudzí.
export function localPath(cfg, p) {
  const abs = resolve(cfg.transferDir ?? '.', p);
  const inside = (root) => { const rel = relative(root, abs); return !rel.startsWith('..') && !isAbsolute(rel); };
  if (cfg.transferDir) {
    if (!inside(cfg.transferDir)) throw new Error(`Lokálna cesta musí byť v priečinku ${cfg.transferDir}.`);
    return abs;
  }
  // Bez transferDir je voľný celý disk okrem toho, čím by klient zrušil vlastné hranice: kľúče, konfigurácia, token, audit.
  const guarded = [join(homedir(), '.ssh'), dirname(configPath()), dirname(cfg.auditLog), cfg.knownHostsFile, cfg.http.tokenFile,
    ...Object.values(cfg.hosts).map((h) => h.identityFile)].filter(Boolean);
  if (guarded.some(inside)) throw new Error('Táto lokálna cesta je chránená (SSH kľúče, konfigurácia a audit servera).');
  return abs;
}
