#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { configPath, loadConfig } from './config.js';
import { startHttp } from './http.js';
import { createServer } from './server.js';
import { setupScript } from './setup.js';
import { checkHost } from './ssh.js';

const USAGE = `Usage: ssh-mcp [command]
  init    creates the config from the example (if missing) and prints the setup for AI clients
  stdio   MCP over stdio (default; started by the AI client)
  http    MCP over Streamable HTTP at /mcp (token required)
  check   lists the configured hosts and whether login works
  token   generates a new HTTP token into a file (does not print it)
  setup-host <host> [client address]
          prints a block to paste into the host's root terminal: it installs this server's key there
Config: ${configPath()} (or the SSH_MCP_CONFIG variable)`;

async function main(cmd = 'stdio', hostName, address) {
  if (!['init', 'stdio', 'http', 'check', 'token', 'setup-host'].includes(cmd)) { console.error(USAGE); process.exit(2); }
  if (cmd === 'init') {
    const config = configPath();
    if (!existsSync(config)) {
      mkdirSync(dirname(config), { recursive: true });
      copyFileSync(new URL('../config.example.json', import.meta.url), config);
      console.log(`Created config ${config}: edit the hosts, users and key path in it.`);
    } else console.log(`Config already exists: ${config}`);
    const entry = fileURLToPath(import.meta.url);
    console.log(`Check the hosts:           ssh-mcp check
Claude Code:               claude mcp add --scope user ssh -- node "${entry}"
Other clients (stdio):     "command": "node", "args": [${JSON.stringify(entry)}]`);
    return;
  }
  const cfg = loadConfig();
  if (cmd === 'stdio') {
    // stdout belongs to the protocol: nothing else is written to it.
    serveStdio(() => createServer(cfg));
  } else if (cmd === 'http') {
    // A remote client has no business on this computer's whole disk: transfers go only through transferDir.
    cfg.transferDir ??= join(dirname(configPath()), 'transfers');
    mkdirSync(cfg.transferDir, { recursive: true });
    await startHttp(cfg, () => createServer(cfg));
    const scheme = cfg.http.tlsCert && cfg.http.tlsKey ? 'https' : 'http';
    console.error(`ssh-mcp listening on ${scheme}://${cfg.http.host}:${cfg.http.port}/mcp`);
  } else if (cmd === 'check') {
    for (const name of Object.keys(cfg.hosts)) {
      const r = await checkHost(cfg, name);
      console.log(`${name.padEnd(12)} ${cfg.hosts[name].target.padEnd(28)} ${r.online ? 'OK' : `ERROR: ${r.error}`}`);
    }
  } else if (cmd === 'setup-host') {
    const host = cfg.hosts[hostName ?? ''];
    if (!host?.identityFile) throw new Error('Usage: ssh-mcp setup-host <configured host with identityFile> [client address]');
    // No address given: this computer's Tailscale address, which the server will connect from.
    address ??= execFileSync('tailscale', ['ip', '-4'], { encoding: 'utf8' }).trim().split(/\s+/)[0];
    process.stdout.write(setupScript({
      wrapper: readFileSync(new URL('../deploy/ai-ssh-wrapper', import.meta.url), 'utf8'),
      publicKey: readFileSync(`${host.identityFile}.pub`, 'utf8'), address,
    }));
  } else {
    mkdirSync(dirname(cfg.http.tokenFile), { recursive: true });
    writeFileSync(cfg.http.tokenFile, randomBytes(32).toString('base64url') + '\n', { mode: 0o600 });
    console.log(`Token written to ${cfg.http.tokenFile}`);
  }
}

main(...process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
