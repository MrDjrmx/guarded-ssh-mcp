import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { startHttp } from '../src/http.js';
import { createServer } from '../src/server.js';
import { startSshd } from './sshd.js';

let sshd;
before(async () => { sshd = await startSshd(); });
after(() => sshd.close());

const textOf = (result) => result.content.map((c) => c.text).join('\n');

async function exercise(client) {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['download_file', 'job_kill', 'job_output', 'list_hosts', 'list_jobs', 'read_file', 'run_command', 'upload_file', 'write_file']);
  const byName = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
  assert.equal(byName.run_command.destructiveHint, true);
  assert.equal(byName.write_file.destructiveHint, true);
  assert.equal(byName.read_file.readOnlyHint, true);
  assert.equal(byName.list_hosts.readOnlyHint, true);

  const hosts = JSON.parse(textOf(await client.callTool({ name: 'list_hosts', arguments: {} })));
  assert.deepEqual(hosts.map((h) => [h.name, h.online]), [['box', true]]);

  const ran = await client.callTool({ name: 'run_command', arguments: { host: 'box', command: 'echo cez-mcp' } });
  assert.match(textOf(ran), /exit 0[\s\S]*cez-mcp/);

  const denied = await client.callTool({ name: 'run_command', arguments: { host: 'iny', command: 'echo x' } });
  assert.equal(denied.isError, true);
  assert.match(textOf(denied), /nie je v zozname/);
}

test('stdio: klient vidí nástroje a spustí príkaz', async () => {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../src/index.js', import.meta.url))],
    env: { ...process.env, SSH_MCP_CONFIG: join(sshd.dir, 'config.json') },
  }));
  try { await exercise(client); } finally { await client.close(); }
  assert.ok(readFileSync(sshd.cfg.auditLog, 'utf8').includes('"client":"stdio"'));
});

test('HTTP: bez tokenu 401, s tokenom funguje, bez TLS nie na verejnej adrese', async () => {
  const token = randomBytes(32).toString('base64url');
  process.env.SSH_MCP_TOKEN = token;
  const cfg = { ...sshd.cfg, http: { ...sshd.cfg.http, port: 0 } };
  const factory = () => createServer(cfg);

  assert.throws(() => startHttp({ ...cfg, http: { ...cfg.http, host: '0.0.0.0' } }, factory), /Bez TLS/);
  process.env.SSH_MCP_TOKEN = 'kratky';
  assert.throws(() => startHttp(cfg, factory), /aspoň 32 znakmi/);
  process.env.SSH_MCP_TOKEN = token;

  const server = await startHttp(cfg, factory);
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  try {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    assert.equal((await fetch(url, { method: 'POST', headers, body })).status, 401);
    assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, authorization: 'Bearer zly-token' }, body })).status, 401);
    assert.ok(readFileSync(cfg.auditLog, 'utf8').includes('"event":"auth_fail"'));
    // Chybná cesta nesmie zhodiť server, s tokenom ani bez neho.
    const base = url.slice(0, -4);
    assert.equal((await fetch(`${base}//`)).status, 401);
    assert.equal((await fetch(`${base}//`, { headers: { authorization: `Bearer ${token}` } })).status, 404);

    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    try { await exercise(client); } finally { await client.close(); }
    assert.ok(readFileSync(cfg.auditLog, 'utf8').includes('"client":"http:127.0.0.1"'));
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
