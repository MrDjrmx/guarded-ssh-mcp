import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { audit, caller } from './audit.js';

// Without TLS it may listen only on loopback or a Tailscale address (encrypted by WireGuard).
const privateNet = new BlockList();
privateNet.addSubnet('127.0.0.0', 8);
privateNet.addSubnet('100.64.0.0', 10);
privateNet.addAddress('::1', 'ipv6');
privateNet.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

export const isPrivateBind = (host) => isIP(host) !== 0 && privateNet.check(host, isIP(host) === 6 ? 'ipv6' : 'ipv4');

export function readToken(cfg) {
  let token = process.env.SSH_MCP_TOKEN;
  if (!token) try { token = readFileSync(cfg.http.tokenFile, 'utf8').trim(); } catch { /* missing: reported below */ }
  if (!token || token.length < 32) throw new Error(`HTTP mode requires a token of at least 32 characters in ${cfg.http.tokenFile} (create it: ssh-mcp token) or in SSH_MCP_TOKEN.`);
  return token;
}

const digest = (s) => createHash('sha256').update(s).digest();

export function startHttp(cfg, factory) {
  const { host, port, tlsCert, tlsKey, behindProxy } = cfg.http;
  const expected = digest(`Bearer ${readToken(cfg)}`);
  const tls = tlsCert && tlsKey;
  // behindProxy: a container with no published port; TLS terminates at the Tailscale sidecar in front of it.
  if (!tls && !behindProxy && !isPrivateBind(host)) {
    throw new Error(`Without TLS (http.tlsCert, http.tlsKey) it may listen only on 127.0.0.1 or a Tailscale address (100.64.0.0/10), not on ${host}.`);
  }
  const mcp = toNodeHandler(createMcpHandler(factory));
  const clean = (v) => String(v).replace(/[^\w.:@+-]/g, '').slice(0, 80);
  // Behind the proxy the connection address is always the sidecar; only it knows the real client (tailscale serve adds the headers).
  const who = (req) => {
    const h = req.headers;
    const ip = clean((behindProxy && h['x-forwarded-for']) || req.socket.remoteAddress);
    return `http:${ip}${behindProxy && h['tailscale-user-login'] ? `/${clean(h['tailscale-user-login'])}` : ''}`;
  };
  let lastFail = 0;
  let suppressed = 0;
  const authFail = (client) => {
    // At most one line per second: an unauthenticated client must not fill the disk or crash the server with a write error.
    if (Date.now() - lastFail < 1000) { suppressed++; return; }
    try { audit(cfg, 'auth_fail', { client, suppressed }); } catch (e) { console.error(`ssh-mcp: cannot write the audit log: ${e.message}`); }
    lastFail = Date.now();
    suppressed = 0;
  };
  const onRequest = (req, res) => {
    // Everything before handing over to the SDK is in try: an exception in the request handler would otherwise crash the whole process and its running jobs.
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
