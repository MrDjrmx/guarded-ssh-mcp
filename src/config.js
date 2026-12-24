import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

export const configPath = () => process.env.SSH_MCP_CONFIG || join(homedir(), '.config', 'ssh-mcp', 'config.json');

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
// The target is passed to ssh as an argument: it must not look like an option or contain anything but [user@]host.
const TARGET = /^([A-Za-z0-9._-]+@)?[A-Za-z0-9][A-Za-z0-9._-]*$/;

const fail = (msg) => { throw new Error(`Config: ${msg}`); };

export function parseConfig(raw, baseDir) {
  if (!raw || typeof raw !== 'object' || !raw.hosts || typeof raw.hosts !== 'object') fail('the "hosts" object is missing.');
  const path = (p) => (p ? resolve(baseDir, p.replace(/^~(?=[\\/])/, homedir())) : undefined);
  const hosts = {};
  for (const [name, h] of Object.entries(raw.hosts)) {
    if (!NAME.test(name)) fail(`invalid host name "${name}".`);
    if ('password' in h || 'passphrase' in h) fail(`host "${name}": passwords are not supported, only SSH keys.`);
    if (typeof h.target !== 'string' || !TARGET.test(h.target)) fail(`host "${name}": "target" must be [user@]address.`);
    const port = h.port ?? 22;
    if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`host "${name}": invalid port.`);
    hosts[name] = { target: h.target, port, identityFile: path(h.identityFile), scpLegacy: h.scpLegacy === true, os: h.os, description: h.description };
  }
  if (!Object.keys(hosts).length) fail('the host list is empty.');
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
  try { text = readFileSync(file, 'utf8'); } catch { fail(`cannot read ${file} (create it from config.example.json).`); }
  let raw;
  try { raw = JSON.parse(text); } catch (e) { fail(`${file} is not valid JSON: ${e.message}`); }
  return parseConfig(raw, dirname(resolve(file)));
}

export function getHost(cfg, name) {
  const host = Object.hasOwn(cfg.hosts, name) ? cfg.hosts[name] : undefined;
  if (!host) throw new Error(`Host "${name}" is not in the allowlist. Allowed: ${Object.keys(cfg.hosts).join(', ')}`);
  return host;
}

// Local path for upload/download; when transferDir is set, it must stay inside it.
// shortcut: symlinks inside transferDir are not resolved; add realpath if someone untrusted can write there.
export function localPath(cfg, p) {
  const abs = resolve(cfg.transferDir ?? '.', p);
  const inside = (root) => { const rel = relative(root, abs); return !rel.startsWith('..') && !isAbsolute(rel); };
  if (cfg.transferDir) {
    if (!inside(cfg.transferDir)) throw new Error(`Local path must be inside ${cfg.transferDir}.`);
    return abs;
  }
  // Without transferDir the whole disk is open except what would let the client remove its own limits: keys, config, token, audit.
  const guarded = [join(homedir(), '.ssh'), dirname(configPath()), dirname(cfg.auditLog), cfg.knownHostsFile, cfg.http.tokenFile,
    ...Object.values(cfg.hosts).map((h) => h.identityFile)].filter(Boolean);
  if (guarded.some(inside)) throw new Error('This local path is protected (SSH keys, server config and audit log).');
  return abs;
}
