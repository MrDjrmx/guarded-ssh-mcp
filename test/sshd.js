// Local test SSH server (127.0.0.1, random port): it runs commands on this computer in a temporary directory,
// and maps SFTP to the same directory. It accepts a single generated key and refuses passwords.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import ssh2 from 'ssh2';
import { parseConfig } from '../src/config.js';

const { Server, utils } = ssh2;
const { STATUS_CODE, OPEN_MODE } = utils.sftp;

// scp opens the destination without TRUNC too, which the text flags of fs cannot express.
function fsFlags(f) {
  const rw = f & OPEN_MODE.WRITE ? (f & OPEN_MODE.READ ? constants.O_RDWR : constants.O_WRONLY) : constants.O_RDONLY;
  return rw | (f & OPEN_MODE.CREAT ? constants.O_CREAT : 0) | (f & OPEN_MODE.TRUNC ? constants.O_TRUNC : 0)
    | (f & OPEN_MODE.APPEND ? constants.O_APPEND : 0) | (f & OPEN_MODE.EXCL ? constants.O_EXCL : 0);
}

function sftpHandlers(sftp, root) {
  const open = new Map();
  let next = 0;
  // The client is done: send exit code 0 and close the channel like a real sftp-server, otherwise scp waits or reports an error.
  sftp.on('end', () => { sftp._protocol.exitStatus(sftp.outgoing.id, 0); sftp.end(); });
  const path = (p) => resolve(root, p);
  const attrs = (s) => ({ mode: s.mode, uid: 0, gid: 0, size: s.size, atime: Math.floor(s.atimeMs / 1000), mtime: Math.floor(s.mtimeMs / 1000) });
  const guard = (id, fn) => { try { fn(); } catch { sftp.status(id, STATUS_CODE.NO_SUCH_FILE); } };
  const stat = (id, p) => guard(id, () => sftp.attrs(id, attrs(statSync(path(p)))));
  sftp.on('REALPATH', (id, p) => sftp.name(id, [{ filename: path(p).replaceAll('\\', '/'), longname: '', attrs: {} }]));
  sftp.on('STAT', stat).on('LSTAT', stat);
  sftp.on('OPEN', (id, p, flags) => guard(id, () => {
    const handle = Buffer.alloc(4);
    handle.writeUInt32BE(next);
    open.set(next++, openSync(path(p), fsFlags(flags)));
    sftp.handle(id, handle);
  }));
  const fd = (handle) => open.get(handle.readUInt32BE(0));
  sftp.on('FSTAT', (id, h) => guard(id, () => sftp.attrs(id, attrs(fstatSync(fd(h))))));
  sftp.on('FSETSTAT', (id) => sftp.status(id, STATUS_CODE.OK)).on('SETSTAT', (id) => sftp.status(id, STATUS_CODE.OK));
  sftp.on('READ', (id, h, offset, length) => guard(id, () => {
    const buf = Buffer.alloc(length);
    const n = readSync(fd(h), buf, 0, length, offset);
    if (n) sftp.data(id, buf.subarray(0, n)); else sftp.status(id, STATUS_CODE.EOF);
  }));
  sftp.on('WRITE', (id, h, offset, data) => guard(id, () => { writeSync(fd(h), data, 0, data.length, offset); sftp.status(id, STATUS_CODE.OK); }));
  sftp.on('CLOSE', (id, h) => guard(id, () => { closeSync(fd(h)); open.delete(h.readUInt32BE(0)); sftp.status(id, STATUS_CODE.OK); }));
}

// On Windows kill() ends only cmd.exe; the child would keep holding the temporary directory.
const killTree = (child) => (process.platform === 'win32' ? spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']) : child.kill());

export async function startSshd() {
  const children = new Set();
  const dir = mkdtempSync(join(tmpdir(), 'ssh-mcp-test-'));
  const root = join(dir, 'root').replaceAll('\\', '/');
  const hostKey = utils.generateKeyPairSync('ed25519');
  const clientKey = utils.generateKeyPairSync('ed25519');
  const allowed = utils.parseKey(clientKey.public);

  const server = new Server({ hostKeys: [hostKey.private] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (ctx) => {
      const ok = ctx.method === 'publickey' && ctx.key.algo === allowed.type && ctx.key.data.equals(allowed.getPublicSSH())
        && (!ctx.signature || allowed.verify(ctx.blob, ctx.signature, ctx.hashAlgo));
      if (ok) ctx.accept(); else ctx.reject(['publickey']);
    });
    client.on('ready', () => client.on('session', (accept) => {
      const session = accept();
      session.on('pty', (ok) => ok());
      session.on('sftp', (ok) => sftpHandlers(ok(), root));
      session.on('exec', (ok, _no, info) => {
        const stream = ok();
        // The remote scp (scpLegacy) gets the path quoted for a POSIX shell and the data on stdin.
        const child = info.command.startsWith('scp ') ? spawn('bash', ['-c', info.command], { cwd: root }) : spawn(info.command, { shell: true, cwd: root });
        stream.pipe(child.stdin);
        child.stdin.on('error', () => {});
        child.stdout.pipe(stream, { end: false });
        child.stderr.pipe(stream.stderr, { end: false });
        child.on('close', (code) => { children.delete(child); stream.exit(code ?? 1); stream.end(); });
        children.add(child);
        stream.on('close', () => killTree(child));
      });
    }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const file = (name, content) => { const p = join(dir, name); writeFileSync(p, content, { mode: 0o600 }); return p; };
  mkdirSync(root);
  mkdirSync(join(dir, 'transfers'));
  const raw = {
    hosts: { box: { target: 'tester@127.0.0.1', port, identityFile: file('id_test', clientKey.private), os: 'test' } },
    knownHostsFile: file('known_hosts', `[127.0.0.1]:${port} ${hostKey.public}\n`),
    sshConfigFile: file('ssh_config', ''), // tests must not read the real ~/.ssh/config
    auditLog: 'audit.log',
    transferDir: 'transfers',
    connectTimeoutSec: 5,
  };
  file('config.json', JSON.stringify(raw));
  file('empty_known_hosts', '');
  return {
    dir, root, port, raw,
    cfg: parseConfig(raw, dir),
    async close() {
      children.forEach(killTree);
      await new Promise((r) => { server.close(r); });
      for (let i = 0; i < 20; i++) {
        try { rmSync(dir, { recursive: true, force: true }); return; } catch { await new Promise((r) => { setTimeout(r, 250); }); }
      }
    },
  };
}
