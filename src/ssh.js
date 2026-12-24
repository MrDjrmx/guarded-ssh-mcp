import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { audit, redact } from './audit.js';
import { getHost, localPath } from './config.js';

// Používa sa systémový OpenSSH: kľúče, agenta, ~/.ssh/config aj known_hosts rieši on,
// tento proces súkromný kľúč nikdy nečíta.
// shortcut: každý príkaz je nové SSH spojenie; pri stovkách príkazov za minútu pridaj ControlMaster (nie na Windows).
function sshOptions(cfg, host) {
  const quoted = (p) => `"${p.replaceAll('\\', '/')}"`;
  const o = [
    '-o', 'BatchMode=yes', // nikdy sa nepýta na heslo ani na potvrdenie
    '-o', 'StrictHostKeyChecking=yes', // neznámy alebo zmenený host kľúč = odmietnutie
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

const MAX_UNREAD = 2 * 1024 * 1024; // na job a prúd; staršie neprečítané dáta sa zahodia
const CHUNK = 60_000; // najviac znakov na prúd v jednej odpovedi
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
      job.exit = code ?? -1; // -1: ukončené signálom (timeout, kill) alebo sa nepodarilo spustiť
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
    throw new Error(`Beží už ${MAX_RUNNING} príkazov; počkaj na ne alebo niektorý ukonči cez job_kill.`);
  }
  const finished = [...jobs.values()].filter((j) => j.exit !== undefined);
  for (const old of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED))) jobs.delete(old.id);
  const id = `j${++seq}`;
  audit(cfg, 'exec_start', { job: id, host: hostName, command });
  // shortcut: bez pty vzdialený proces po timeoute alebo job_kill dobehne sám; s pty (-tt) dostane SIGHUP.
  const args = [...sshOptions(cfg, host), ...(pty ? ['-tt'] : []), '-p', String(host.port), '--', host.target, command];
  const job = Object.assign(run('ssh', args, timeoutSec), { id, host: hostName, command });
  jobs.set(id, job);
  job.done.then(() => {
    setTimeout(() => jobs.delete(id), KEEP_FINISHED_MS).unref();
    // Príkaz už dobehol: chyba zápisu nesmie zhodiť server ani ostatné bežiace joby.
    try {
      audit(cfg, 'exec_end', { job: id, host: hostName, exit: job.exit, ms: job.ended - job.started, timedOut: job.timedOut, killed: job.killed });
    } catch (e) { console.error(`ssh-mcp: audit sa nedá zapísať: ${e.message}`); }
  });
  return job;
}

export function getJob(id) {
  const job = jobs.get(id);
  if (!job) throw new Error(`Job "${id}" neexistuje (dokončené joby sa po 15 minútach zabúdajú).`);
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

// Počká najviac waitSec na dokončenie a vráti dosiaľ neprečítaný výstup (po častiach).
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

// Stav stroja: skutočné prihlásenie (overí sieť, host kľúč aj kľúč používateľa), nie iba ping.
export async function checkHost(cfg, hostName) {
  const host = getHost(cfg, hostName);
  const job = await run('ssh', [...sshOptions(cfg, host), '-p', String(host.port), '--', host.target, 'exit'], cfg.connectTimeoutSec + 5).done;
  audit(cfg, 'check', { host: hostName, exit: job.exit });
  return job.exit === 0 ? { online: true } : { online: false, error: job.timedOut ? 'timeout' : job.stderr.trim().split('\n').pop() };
}

async function scp(cfg, event, hostName, remote, local, upload) {
  const host = getHost(cfg, hostName);
  if (!remote || /[\r\n]/.test(remote)) throw new Error('Neplatná vzdialená cesta.');
  // scpLegacy: prenos cez vzdialený príkaz scp namiesto SFTP (stroje, kde SFTP nevidí celý disk, napr. UGOS). Cestu tam číta shell, preto úvodzovky.
  const spec = `${host.target}:${host.scpLegacy ? `'${remote.replaceAll("'", "'\\''")}'` : remote}`;
  const args = [...sshOptions(cfg, host), ...(host.scpLegacy ? ['-O', '-T'] : []), '-P', String(host.port), '-q', '--', ...(upload ? [local, spec] : [spec, local])];
  audit(cfg, `${event}_start`, { host: hostName, path: remote }); // pred prenosom: bez auditu sa nič neprenesie
  const job = await run('scp', args, cfg.defaultTimeoutSec).done;
  const bytes = job.exit === 0 ? statSync(local).size : undefined;
  audit(cfg, event, { host: hostName, path: remote, bytes, exit: job.exit });
  if (job.exit !== 0) throw new Error(`Prenos zlyhal (kód ${job.exit}${job.timedOut ? ', timeout' : ''}): ${job.stderr.trim()}`);
  return bytes;
}

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ssh-mcp-'));
  return fn(join(dir, 'f')).finally(() => rmSync(dir, { recursive: true, force: true }));
}

// shortcut: súbor sa stiahne celý a až potom sa kontroluje veľkosť; na veľké logy použi run_command s tail.
export const readFile = (cfg, hostName, path) => withTemp(async (tmp) => {
  const bytes = await scp(cfg, 'read_file', hostName, path, tmp, false);
  if (bytes > cfg.maxReadBytes) throw new Error(`Súbor má ${bytes} bajtov (limit ${cfg.maxReadBytes}). Použi download_file alebo run_command s tail/head.`);
  const buf = readFileSync(tmp);
  if (buf.includes(0)) throw new Error('Súbor je binárny; použi download_file.');
  return buf.toString('utf8');
});

export const writeFile = (cfg, hostName, path, content) => withTemp(async (tmp) => {
  // scp prenáša práva súboru: 0600 by z nového súboru na stroji spravilo súbor iba pre roota. Dočasný priečinok je súkromný.
  writeFileSync(tmp, content, { mode: 0o644 });
  return scp(cfg, 'write_file', hostName, path, tmp, true);
});

export const upload = (cfg, hostName, local, remote) => scp(cfg, 'upload', hostName, remote, localPath(cfg, local), true);
export const download = (cfg, hostName, remote, local) => scp(cfg, 'download', hostName, remote, localPath(cfg, local), false);
