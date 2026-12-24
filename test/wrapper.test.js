// deploy/ai-ssh-wrapper: a copy with its log in a temporary directory is run through bash, the way sshd runs it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const hasBash = spawnSync('bash', ['-c', 'exit 0']).status === 0;
const dir = mkdtempSync(join(tmpdir(), 'ssh-mcp-wrapper-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const source = readFileSync(fileURLToPath(new URL('../deploy/ai-ssh-wrapper', import.meta.url)), 'utf8');
const copy = (logPath) => {
  const file = join(dir, `wrapper-${Math.abs(logPath.length * 31 + logPath.charCodeAt(logPath.length - 1))}`);
  writeFileSync(file, source.replace('LOG=/root/ai-ssh.log', `LOG='${logPath.replaceAll('\\', '/')}'`));
  return file;
};
const log = join(dir, 'ai-ssh.log');
const wrapper = copy(log);
const run = (cmd, file = wrapper) => spawnSync('bash', [file.replaceAll('\\', '/')], {
  encoding: 'utf8', env: { ...process.env, SSH_ORIGINAL_COMMAND: cmd, SSH_CLIENT: '100.64.0.1 50000 22' },
});

test('wrapper lets ordinary commands through and keeps the exit code', { skip: !hasBash }, () => {
  assert.equal(run('echo pong').stdout.trim(), 'pong');
  assert.equal(run('exit').status, 0); // the host status check in ssh-mcp
  assert.equal(run('exit 3').status, 3);
  for (const cmd of [
    'grep reboot /dev/null', 'echo shutdown', 'echo docker network ls', 'echo "docker ps"', 'true # rm -rf /tmp/x',
    'rm -rf /tmp/ssh-mcp-wrapper-test-neexistuje', 'false && docker network rm nepouzivana', 'ls /dev/null; echo hotovo', 'echo docker network rm nepouzivana', 'echo docker compose down',
  ]) assert.notEqual(run(cmd).status, 126, cmd);
});

test('wrapper stops known accidents and logs everything', { skip: !hasBash }, () => {
  for (const cmd of [
    'reboot', 'sudo reboot', '/sbin/shutdown -h now', 'systemctl reboot', 'echo x && poweroff',
    'docker network prune -f', 'docker  swarm leave --force', 'docker system prune -af', 'cd /tmp; docker volume prune',
    'docker volume rm data', 'docker compose down -v', 'docker-compose -f a.yml down --volumes',
    'rm -rf /', 'rm -rf /*', 'rm -rf /volume1', 'rm -fr /volume1/docker', 'rm -rf "/volume1"',
    'mkfs.ext4 /dev/sda1', 'dd if=/dev/zero of=/dev/sda bs=1M', 'echo a\nreboot',
  ]) {
    const r = run(cmd);
    assert.equal(r.status, 126, cmd);
    assert.match(r.stderr, /BLOCKED/);
  }
  const lines = readFileSync(log, 'utf8');
  assert.match(lines, /src=100\.64\.0\.1 BLOCKED cmd=reboot/);
  assert.match(lines, / RUN cmd=echo\\ pong/);
});

test('wrapper gives no shell without a command and runs nothing without the log', { skip: !hasBash }, () => {
  const empty = run('');
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /interactive shell is disabled/);
  const noLog = run('echo must-not-run', copy(join(dir, 'neexistuje', 'x.log')));
  assert.equal(noLog.status, 125);
  assert.ok(!noLog.stdout.includes('must-not-run'));
});

test('setup-host: the block installs the wrapper and the key line, repeatedly without a duplicate', { skip: !hasBash }, async () => {
  const { setupScript } = await import('../src/setup.js');
  const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITESTtestTESTtestTESTtestTESTtestTESTtestTEST ssh-mcp';
  assert.throws(() => setupScript({ wrapper: source, publicKey: `${key}'; reboot #`, address: '100.64.0.1' }), /public SSH key/);
  assert.throws(() => setupScript({ wrapper: source, publicKey: key, address: '1.2.3.4; reboot' }), /IP address/);
  const script = setupScript({ wrapper: source, publicKey: key, address: '100.64.0.1' });
  assert.match(script, /PermitRootLogin forced-commands-only/);
  assert.match(script, /ForceCommand \/root\/\.ssh\/ai-ssh-wrapper/);

  const home = join(dir, 'setup-home');
  const bin = join(dir, 'bin');
  mkdirSync(home); mkdirSync(bin);
  writeFileSync(join(bin, 'sshd'), '#!/bin/sh\necho permitrootlogin prohibit-password\n', { mode: 0o755 }); // root allowed: sshd is not changed
  writeFileSync(join(home, 'authorized_keys'), 'ssh-ed25519 AAAAother other-key'); // no trailing newline
  const sh = (p) => p.replaceAll('\\', '/');
  const apply = () => spawnSync('bash', [], { input: script, encoding: 'utf8', env: { ...process.env, SSH_MCP_SETUP_DIR: sh(home), PATH: `${bin}${delimiter}${process.env.PATH}` } });
  for (let i = 0; i < 2; i++) { const r = apply(); assert.match(r.stdout, /SSH_MCP_SETUP_OK/, r.stderr); }
  assert.equal(readFileSync(join(home, 'ai-ssh-wrapper'), 'utf8'), source);
  assert.deepEqual(readFileSync(join(home, 'authorized_keys'), 'utf8').split('\n'), [
    'ssh-ed25519 AAAAother other-key', `restrict,pty,from="100.64.0.1",command="/root/.ssh/ai-ssh-wrapper" ${key}`, '']);
});
