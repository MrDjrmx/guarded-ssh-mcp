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

const USAGE = `Použitie: ssh-mcp [príkaz]
  init    vytvorí konfiguráciu z príkladu (ak ešte nie je) a vypíše nastavenie pre AI klientov
  stdio   MCP cez stdio (predvolené; spúšťa ho AI klient)
  http    MCP cez Streamable HTTP na /mcp (token povinný)
  check   vypíše stroje z konfigurácie a či sa na ne dá prihlásiť
  token   vygeneruje nový token pre HTTP do súboru (nevypíše ho)
  setup-host <stroj> [adresa klienta]
          vypíše blok na vloženie do root terminálu stroja: nastaví na ňom kľúč tohto servera
Konfigurácia: ${configPath()} (alebo premenná SSH_MCP_CONFIG)`;

async function main(cmd = 'stdio', hostName, address) {
  if (!['init', 'stdio', 'http', 'check', 'token', 'setup-host'].includes(cmd)) { console.error(USAGE); process.exit(2); }
  if (cmd === 'init') {
    const config = configPath();
    if (!existsSync(config)) {
      mkdirSync(dirname(config), { recursive: true });
      copyFileSync(new URL('../config.example.json', import.meta.url), config);
      console.log(`Vytvorená konfigurácia ${config}: uprav v nej stroje, používateľov a cestu ku kľúču.`);
    } else console.log(`Konfigurácia už existuje: ${config}`);
    const entry = fileURLToPath(import.meta.url);
    console.log(`Overenie strojov:          ssh-mcp check
Claude Code:               claude mcp add --scope user ssh -- node "${entry}"
Ostatní klienti (stdio):   "command": "node", "args": [${JSON.stringify(entry)}]`);
    return;
  }
  const cfg = loadConfig();
  if (cmd === 'stdio') {
    // stdout patrí protokolu: nič iné sa naň nepíše.
    serveStdio(() => createServer(cfg));
  } else if (cmd === 'http') {
    // Vzdialený klient nemá čo hľadať v celom disku tohto počítača: prenosy idú iba cez transferDir.
    cfg.transferDir ??= join(dirname(configPath()), 'transfers');
    mkdirSync(cfg.transferDir, { recursive: true });
    await startHttp(cfg, () => createServer(cfg));
    const scheme = cfg.http.tlsCert && cfg.http.tlsKey ? 'https' : 'http';
    console.error(`ssh-mcp počúva na ${scheme}://${cfg.http.host}:${cfg.http.port}/mcp`);
  } else if (cmd === 'check') {
    for (const name of Object.keys(cfg.hosts)) {
      const r = await checkHost(cfg, name);
      console.log(`${name.padEnd(12)} ${cfg.hosts[name].target.padEnd(28)} ${r.online ? 'OK' : `CHYBA: ${r.error}`}`);
    }
  } else if (cmd === 'setup-host') {
    const host = cfg.hosts[hostName ?? ''];
    if (!host?.identityFile) throw new Error('Použitie: ssh-mcp setup-host <stroj z konfigurácie s identityFile> [adresa klienta]');
    // Bez adresy: Tailscale adresa tohto počítača, z nej sa bude server pripájať.
    address ??= execFileSync('tailscale', ['ip', '-4'], { encoding: 'utf8' }).trim().split(/\s+/)[0];
    process.stdout.write(setupScript({
      wrapper: readFileSync(new URL('../deploy/ai-ssh-wrapper', import.meta.url), 'utf8'),
      publicKey: readFileSync(`${host.identityFile}.pub`, 'utf8'), address,
    }));
  } else {
    mkdirSync(dirname(cfg.http.tokenFile), { recursive: true });
    writeFileSync(cfg.http.tokenFile, randomBytes(32).toString('base64url') + '\n', { mode: 0o600 });
    console.log(`Token je zapísaný v ${cfg.http.tokenFile}`);
  }
}

main(...process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
