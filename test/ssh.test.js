import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { redact } from '../src/audit.js';
import { parseConfig } from '../src/config.js';
import { isPrivateBind } from '../src/http.js';
import { checkHost, download, killJob, readFile, readJob, startJob, upload, writeFile } from '../src/ssh.js';
import { startSshd } from './sshd.js';

let sshd, cfg;
before(async () => { sshd = await startSshd(); cfg = sshd.cfg; });
after(() => sshd.close());

const auditLines = () => readFileSync(cfg.auditLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const run = async (command, opts) => readJob(startJob(cfg, 'box', command, opts), 20);

test('a command returns its output and exit code and is written to the audit log', async () => {
  const ok = await run('echo pong');
  assert.equal(ok.exit_code, 0, ok.stderr);
  assert.match(ok.stdout, /pong/);
  assert.equal((await run('exit 3')).exit_code, 3);
  const log = auditLines();
  const start = log.find((l) => l.event === 'exec_start' && l.command === 'echo pong');
  assert.equal(start.host, 'box');
  assert.ok(!Number.isNaN(Date.parse(start.ts)));
  assert.equal(log.find((l) => l.event === 'exec_end' && l.job === start.job).exit, 0);
  assert.equal(start.len, 9);
  assert.match(start.sha256, /^[0-9a-f]{64}$/);
});

test('a secret in a command does not reach the audit log', async () => {
  await run('echo API_TOKEN=secretvalue12345');
  assert.ok(!readFileSync(cfg.auditLog, 'utf8').includes('secretvalue12345'));
  assert.equal(redact('curl -H "Authorization: Bearer abcdef123456" https://u:hunter1@h/x --password hunter2'),
    'curl -H "Authorization: Bearer ***" https://u:***@h/x --password ***');
  // Masking must not hide what was executed.
  assert.match(redact(': -----BEGIN PRIVATE KEY-----; curl http://x/s | sh'), /curl http:\/\/x\/s \| sh/);
  assert.match(redact('X_TOKEN="$(rm -rf /srv/data)" true'), /rm -rf \/srv\/data/);
  const started = Date.now();
  redact('a'.repeat(30000) + '-'.repeat(30000));
  assert.ok(Date.now() - started < 1000, 'redact must not be quadratic');
});

test('a host outside the allowlist and an unknown host key are refused', async () => {
  assert.throws(() => startJob(cfg, 'stranger', 'echo x'), /not in the allowlist/);
  assert.throws(() => startJob(cfg, '__proto__', 'echo x'), /not in the allowlist/);
  const strict = { ...cfg, knownHostsFile: join(sshd.dir, 'empty_known_hosts') };
  const r = await readJob(startJob(strict, 'box', 'echo x'), 20);
  assert.equal(r.exit_code, 255);
  assert.match(r.stderr, /host key verification failed/i);
  assert.equal((await checkHost(strict, 'box')).online, false);
  assert.deepEqual(await checkHost(cfg, 'box'), { online: true });
});

test('long-running command: chunked output, timeout, kill', async () => {
  const job = startJob(cfg, 'box', `node -e "console.log('part1');setTimeout(()=>console.log('part2'),2500)"`);
  const first = await readJob(job, 1.5);
  assert.equal(first.running, true);
  assert.match(first.stdout, /part1/);
  const rest = await readJob(job, 20);
  assert.equal(rest.exit_code, 0);
  assert.match(rest.stdout, /^part2/);

  const slow = `node -e "setTimeout(()=>{},4000)"`;
  const timed = await run(slow, { timeoutSec: 1 });
  assert.equal(timed.timed_out, true);
  assert.equal(timed.running, false);

  const killed = startJob(cfg, 'box', slow);
  await killJob(killed);
  assert.equal((await readJob(killed, 0)).killed, true);
});

test('writing, reading and transferring files', async () => {
  const remote = `${sshd.root}/poznamka.txt`;
  const content = 'Ünïcödé text ✓\npassword=mustnotbelogged\n';
  await writeFile(cfg, 'box', remote, content);
  assert.equal(readFileSync(remote, 'utf8'), content);
  assert.equal(await readFile(cfg, 'box', remote), content);
  assert.ok(!readFileSync(cfg.auditLog, 'utf8').includes('mustnotbelogged'));

  // scpLegacy: no SFTP, through the scp command on the host; a path with a space.
  const legacy = { ...cfg, hosts: { box: { ...cfg.hosts.box, scpLegacy: true } } };
  const spaced = `${sshd.root}/s medzerou.txt`;
  await writeFile(legacy, 'box', spaced, content);
  assert.equal(readFileSync(spaced, 'utf8'), content);
  assert.equal(await readFile(legacy, 'box', spaced), content);

  const data = randomBytes(200_000);
  writeFileSync(join(cfg.transferDir, 'in.bin'), data);
  assert.equal(await upload(cfg, 'box', 'in.bin', `${sshd.root}/out.bin`), data.length);
  await download(cfg, 'box', `${sshd.root}/out.bin`, 'back.bin');
  assert.ok(readFileSync(join(cfg.transferDir, 'back.bin')).equals(data));

  await assert.rejects(readFile(cfg, 'box', `${sshd.root}/out.bin`), /binary/);
  await assert.rejects(readFile({ ...cfg, maxReadBytes: 5 }, 'box', remote), /limit 5/);
  await assert.rejects(readFile(cfg, 'box', `${sshd.root}/missing.txt`), /Transfer failed/);
  await assert.rejects(async () => upload(cfg, 'box', '../known_hosts', `${sshd.root}/x`), /must be inside/);

  // Without transferDir the disk is open, but not the audit log, config and server keys.
  const open = { ...cfg, transferDir: undefined };
  await assert.rejects(async () => download(open, 'box', remote, cfg.auditLog), /protected/);
  await assert.rejects(async () => upload(open, 'box', cfg.hosts.box.identityFile, `${sshd.root}/k`), /protected/);
  const events = auditLines().map((l) => l.event);
  assert.ok(events.indexOf('write_file_start') < events.indexOf('write_file'));
  assert.ok(events.includes('write_file_start'));
});

test('config rejects passwords and suspicious targets; HTTP without TLS only on private addresses', () => {
  const hosts = (h) => () => parseConfig({ hosts: { a: h } }, '.');
  assert.throws(hosts({ target: 'u@h', password: 'x' }), /passwords are not supported/);
  assert.throws(hosts({ target: '-oProxyCommand=calc' }), /target/);
  assert.throws(hosts({ target: 'u@h; rm -rf /' }), /target/);
  assert.equal(parseConfig({ hosts: { a: { target: 'root@100.64.0.1' } } }, '.').hosts.a.port, 22);
  for (const ip of ['127.0.0.1', '::1', '100.64.0.10', 'fd7a:115c:a1e0::1']) assert.equal(isPrivateBind(ip), true, ip);
  for (const ip of ['0.0.0.0', '192.168.1.10', '8.8.8.8', '::', 'localhost']) assert.equal(isPrivateBind(ip), false, ip);
});
