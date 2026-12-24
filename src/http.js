import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { audit, caller } from './audit.js';

// Bez TLS sa dá počúvať iba na loopbacku alebo na adrese Tailscale (tú šifruje WireGuard).
const privateNet = new BlockList();
privateNet.addSubnet('127.0.0.0', 8);
privateNet.addSubnet('100.64.0.0', 10);
privateNet.addAddress('::1', 'ipv6');
privateNet.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

export const isPrivateBind = (host) => isIP(host) !== 0 && privateNet.check(host, isIP(host) === 6 ? 'ipv6' : 'ipv4');

export function readToken(cfg) {
  let token = process.env.SSH_MCP_TOKEN;
  if (!token) try { token = readFileSync(cfg.http.tokenFile, 'utf8').trim(); } catch { /* chýba: hlási sa nižšie */ }
  if (!token || token.length < 32) throw new Error(`HTTP režim vyžaduje token s aspoň 32 znakmi v ${cfg.http.tokenFile} (vytvor ho: ssh-mcp token) alebo v SSH_MCP_TOKEN.`);
  return token;
}

const digest = (s) => createHash('sha256').update(s).digest();

export function startHttp(cfg, factory) {
  const { host, port, tlsCert, tlsKey, behindProxy } = cfg.http;
  const expected = digest(`Bearer ${readToken(cfg)}`);
  const tls = tlsCert && tlsKey;
  // behindProxy: kontajner bez zverejneného portu, TLS končí na Tailscale sidecari pred ním.
  if (!tls && !behindProxy && !isPrivateBind(host)) {
    throw new Error(`Bez TLS (http.tlsCert, http.tlsKey) sa dá počúvať iba na 127.0.0.1 alebo na adrese Tailscale (100.64.0.0/10), nie na ${host}.`);
  }
  const mcp = toNodeHandler(createMcpHandler(factory));
  const clean = (v) => String(v).replace(/[^\w.:@+-]/g, '').slice(0, 80);
  // Za proxy je adresa spojenia vždy sidecar; skutočného klienta pozná iba on (hlavičky dopĺňa tailscale serve).
  const who = (req) => {
    const h = req.headers;
    const ip = clean((behindProxy && h['x-forwarded-for']) || req.socket.remoteAddress);
    return `http:${ip}${behindProxy && h['tailscale-user-login'] ? `/${clean(h['tailscale-user-login'])}` : ''}`;
  };
  let lastFail = 0;
  let suppressed = 0;
  const authFail = (client) => {
    // Najviac jeden riadok za sekundu: neprihlásený klient nesmie zaplniť disk ani zhodiť server chybou zápisu.
    if (Date.now() - lastFail < 1000) { suppressed++; return; }
    try { audit(cfg, 'auth_fail', { client, suppressed }); } catch (e) { console.error(`ssh-mcp: audit sa nedá zapísať: ${e.message}`); }
    lastFail = Date.now();
    suppressed = 0;
  };
  const onRequest = (req, res) => {
    // Všetko pred odovzdaním SDK je v try: výnimka v obsluhe požiadavky by inak zhodila celý proces aj bežiace joby.
    try {
      const client = who(req);
      if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) {
        authFail(client);
        res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end();
        return;
      }
      if (req.url.split('?')[0] !== '/mcp') { res.writeHead(404).end(); return; }
      Promise.resolve(caller.run(client, () => mcp(req, res))).catch((e) => { console.error(`ssh-mcp http: ${e.message}`); res.destroy(); });
    } catch (e) {
      console.error(`ssh-mcp http: ${e.message}`);
      res.destroy();
    }
  };
  const server = tls ? createHttps({ cert: readFileSync(tlsCert), key: readFileSync(tlsKey) }, onRequest) : createHttp(onRequest);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      server.on('error', (e) => console.error(`ssh-mcp http: ${e.message}`));
      resolve(server);
    });
  });
}
