import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { audit, redact } from './audit.js';
import { getHost, localPath } from './config.js';

// The system OpenSSH is used: it handles keys, the agent, ~/.ssh/config and known_hosts;
// this process never reads a private key.
// shortcut: every command is a new SSH connection; for hundreds of commands a minute add ControlMaster (not on Windows).
function sshOptions(cfg, host) {
  const quoted = (p) => `"${p.replaceAll('\\', '/')}"`;
  const o = [
    '-o', 'BatchMode=yes', // never prompts for a password or a confirmation
    '-o', 'StrictHostKeyChecking=yes', // unknown or changed host key = refused
    '-o', 'PasswordAuthentication=no',
    '-o', 'KbdInteractiveAuthentication=no',
    '-o', `ConnectTimeout=${cfg.connectTimeoutSec}`,
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=4',
  ];
  if (cfg.sshConfigFile) o.push('-F', cfg.sshConfigFile);
  if (cfg.knownHostsFile) o.push('-o', `UserKnownHostsFile=${quoted(cfg.knownHostsFile)}`);
  if (host.identityFile) o.push('-i', host.identityFile, '-o', 'IdentitiesOnly=yes');
  return o;
}

const MAX_UNREAD = 2 * 1024 * 1024; // per job and stream; older unread data is dropped
const CHUNK = 60_000; // max characters per stream in one response
const MAX_RUNNING = 16;
const KEEP_FINISHED_MS = 15 * 60_000;
const MAX_FINISHED = 50;

const jobs = new Map();
let seq = 0;

process.on('exit', () => { for (const j of jobs.values()) if (j.exit === undefined) j.child.kill(); });

function collect(stream, job, key) {
  stream.setEncoding('utf8');
  stream.on('data', (d) => {
    let s = job[key] + d;
    if (s.length > MAX_UNREAD) { job.dropped += s.length - MAX_UNREAD; s = s.slice(-MAX_UNREAD); }
    job[key] = s;
  });
}

function run(bin, args, timeoutSec) {
  const job = { stdout: '', stderr: '', dropped: 0, started: Date.now() };
  job.child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  collect(job.child.stdout, job, 'stdout');
  collect(job.child.stderr, job, 'stderr');
  const timer = setTimeout(() => { job.timedOut = true; job.child.kill(); }, timeoutSec * 1000);
  job.done = new Promise((res) => {
    const finish = (code, error) => {
      if (job.exit !== undefined) return;
      clearTimeout(timer);
      job.exit = code ?? -1; // -1: killed by a signal (timeout, kill) or failed to start
      job.ended = Date.now();
      if (error) job.stderr += `${bin}: ${error.message}\n`;
      res(job);
    };
    job.child.on('error', (e) => finish(-1, e));
    job.child.on('close', (code) => finish(code));
  });
  return job;
}

export function startJob(cfg, hostName, command, { timeoutSec = cfg.defaultTimeoutSec, pty = false } = {}) {
  const host = getHost(cfg, hostName);
  if ([...jobs.values()].filter((j) => j.exit === undefined).length >= MAX_RUNNING) {
    throw new Error(`${MAX_RUNNING} commands are already running; wait for them or end one with job_kill.`);
  }
  const finished = [...jobs.values()].filter((j) => j.exit !== undefined);
  for (const old of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED))) jobs.delete(old.id);
  const id = `j${++seq}`;
  audit(cfg, 'exec_start', { job: id, host: hostName, command });
  // shortcut: without pty the remote process runs to its end after a timeout or job_kill; with pty (-tt) it gets SIGHUP.
  const args = [...sshOptions(cfg, host), ...(pty ? ['-tt'] : []), '-p', String(host.port), '--', host.target, command];
  const job = Object.assign(run('ssh', args, timeoutSec), { id, host: hostName, command });
  jobs.set(id, job);
  job.done.then(() => {
    setTimeout(() => jobs.delete(id), KEEP_FINISHED_MS).unref();
    // The command has already finished: a write error must not crash the server or the other running jobs.
    try {
      audit(cfg, 'exec_end', { job: id, host: hostName, exit: job.exit, ms: job.ended - job.started, timedOut: job.timedOut, killed: job.killed });
    } catch (e) { console.error(`ssh-mcp: cannot write the audit log: ${e.message}`); }
  });
  return job;
}

export function getJob(id) {
  const job = jobs.get(id);
  if (!job) throw new Error(`Job "${id}" does not exist (finished jobs are forgotten after 15 minutes).`);
  return job;
}

export const listJobs = () => [...jobs.values()].map((j) => ({
  job_id: j.id, host: j.host, command: redact(j.command).slice(0, 200), running: j.exit === undefined,
  exit_code: j.exit, seconds: Math.round(((j.ended ?? Date.now()) - j.started) / 1000),
}));

export function killJob(job) {
  if (job.exit === undefined) { job.killed = true; job.child.kill(); }
  return job.done;
}

// Waits at most waitSec for completion and returns the output not read yet (in chunks).
export async function readJob(job, waitSec) {
  let timer;
  await Promise.race([job.done, new Promise((r) => { timer = setTimeout(r, waitSec * 1000); })]);
  clearTimeout(timer);
  const take = (key) => { const s = job[key].slice(0, CHUNK); job[key] = job[key].slice(CHUNK); return s; };
  const out = { stdout: take('stdout'), stderr: take('stderr'), dropped: job.dropped };
  job.dropped = 0;
  return {
    ...out, job_id: job.id, host: job.host, running: job.exit === undefined, exit_code: job.exit,
    timed_out: job.timedOut, killed: job.killed, seconds: Math.round(((job.ended ?? Date.now()) - job.started) / 100) / 10,
    more: job.stdout.length + job.stderr.length > 0,
  };
}

// Host status: a real login (verifies the network, the host key and the user key), not just a ping.
export async function checkHost(cfg, hostName) {
  const host = getHost(cfg, hostName);
  const job = await run('ssh', [...sshOptions(cfg, host), '-p', String(host.port), '--', host.target, 'exit'], cfg.connectTimeoutSec + 5).done;
  audit(cfg, 'check', { host: hostName, exit: job.exit });
  return job.exit === 0 ? { online: true } : { online: false, error: job.timedOut ? 'timeout' : job.stderr.trim().split('\n').pop() };
}

async function scp(cfg, event, hostName, remote, local, upload) {
  const host = getHost(cfg, hostName);
  if (!remote || /[\r\n]/.test(remote)) throw new Error('Invalid remote path.');
  // scpLegacy: transfer through the remote scp command instead of SFTP (hosts where SFTP does not see the whole disk, e.g. UGOS). The shell reads the path there, hence the quotes.
  const spec = `${host.target}:${host.scpLegacy ? `'${remote.replaceAll("'", "'\\''")}'` : remote}`;
  const args = [...sshOptions(cfg, host), ...(host.scpLegacy ? ['-O', '-T'] : []), '-P', String(host.port), '-q', '--', ...(upload ? [local, spec] : [spec, local])];
  audit(cfg, `${event}_start`, { host: hostName, path: remote }); // before the transfer: nothing is transferred without an audit line
  const job = await run('scp', args, cfg.defaultTimeoutSec).done;
  const bytes = job.exit === 0 ? statSync(local).size : undefined;
  audit(cfg, event, { host: hostName, path: remote, bytes, exit: job.exit });
  if (job.exit !== 0) throw new Error(`Transfer failed (code ${job.exit}${job.timedOut ? ', timeout' : ''}): ${job.stderr.trim()}`);
  return bytes;
}

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ssh-mcp-'));
  return fn(join(dir, 'f')).finally(() => rmSync(dir, { recursive: true, force: true }));
}

// shortcut: the file is downloaded whole and only then is its size checked; for large logs use run_command with tail.
export const readFile = (cfg, hostName, path) => withTemp(async (tmp) => {
  const bytes = await scp(cfg, 'read_file', hostName, path, tmp, false);
  if (bytes > cfg.maxReadBytes) throw new Error(`The file is ${bytes} bytes (limit ${cfg.maxReadBytes}). Use download_file or run_command with tail/head.`);
  const buf = readFileSync(tmp);
  if (buf.includes(0)) throw new Error('The file is binary; use download_file.');
  return buf.toString('utf8');
});

export const writeFile = (cfg, hostName, path, content) => withTemp(async (tmp) => {
  // scp carries the file mode: 0600 would make a new file on the host readable by root only. The temp directory is private.
  writeFileSync(tmp, content, { mode: 0o644 });
  return scp(cfg, 'write_file', hostName, path, tmp, true);
});

export const upload = (cfg, hostName, local, remote) => scp(cfg, 'upload', hostName, remote, localPath(cfg, local), true);
export const download = (cfg, hostName, remote, local) => scp(cfg, 'download', hostName, remote, localPath(cfg, local), false);
