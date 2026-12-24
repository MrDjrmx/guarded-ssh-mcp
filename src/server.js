import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { checkHost, download, getJob, killJob, listJobs, readFile, readJob, startJob, upload, writeFile } from './ssh.js';

const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });
const json = (o) => text(JSON.stringify(o, null, 1));

function formatJob(r) {
  const state = r.running ? 'running' : `exit ${r.exit_code}${r.timed_out ? ' (timeout)' : ''}${r.killed ? ' (killed)' : ''}`;
  const parts = [`[job ${r.job_id} · ${r.host} · ${state} · ${r.seconds}s]`];
  if (r.dropped) parts.push(`(${r.dropped} older output characters dropped)`);
  if (r.stdout) parts.push(`--- stdout\n${r.stdout}`);
  if (r.stderr) parts.push(`--- stderr\n${r.stderr}`);
  if (r.running || r.more) parts.push(`More output: job_output with job_id "${r.job_id}".`);
  return text(parts.join('\n'));
}

// Annotations are only hints for the client (when to ask for confirmation), not protection; the protection is the host allowlist and the audit log.
const READ = { readOnlyHint: true, openWorldHint: true };
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

export function createServer(cfg) {
  const server = new McpServer({ name: 'ssh-mcp', version: '1.0.0' });
  const host = z.string().describe(`Host name. Allowed: ${Object.keys(cfg.hosts).join(', ')}`);
  const tool = (name, config, fn) => server.registerTool(name, config, async (args) => {
    try { return await fn(args); } catch (e) { return text(e.message, true); }
  });

  tool('list_hosts', {
    description: 'Lists the allowed hosts. With check=true (default) each one is verified by a test SSH login.',
    inputSchema: z.object({ check: z.boolean().default(true) }),
    annotations: READ,
  }, async ({ check }) => json(await Promise.all(Object.entries(cfg.hosts).map(async ([name, h]) => ({
    name, target: h.target, os: h.os, description: h.description, ...(check ? await checkHost(cfg, name) : {}),
  })))));

  tool('run_command', {
    description: 'Runs a command on a host over SSH (in the default shell of the user; cmd or PowerShell on Windows). '
      + 'Waits at most wait_s seconds; if the command has not finished by then, it keeps running as a job and its output is read with job_output. '
      + 'No stdin: do not use interactive commands.',
    inputSchema: z.object({
      host,
      command: z.string().min(1).max(30000),
      timeout_s: z.number().int().min(1).max(86400).optional().describe(`Seconds after which the command is terminated (default ${cfg.defaultTimeoutSec}).`),
      wait_s: z.number().min(0).max(120).default(30),
      pty: z.boolean().default(false).describe('Allocates a terminal: after a timeout or job_kill the remote process is terminated too; stderr is merged into stdout. A key limited by the restrict option allows this only together with the pty option.'),
    }),
    annotations: WRITE,
  }, async ({ host, command, timeout_s, wait_s, pty }) => formatJob(await readJob(startJob(cfg, host, command, { timeoutSec: timeout_s, pty }), wait_s)));

  tool('job_output', {
    description: 'Returns new output of a running or finished job; waits at most wait_s seconds for it to finish.',
    inputSchema: z.object({ job_id: z.string(), wait_s: z.number().min(0).max(120).default(20) }),
    annotations: { readOnlyHint: true },
  }, async ({ job_id, wait_s }) => formatJob(await readJob(getJob(job_id), wait_s)));

  tool('list_jobs', {
    description: 'Lists running and recently finished jobs.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
  }, async () => json(listJobs()));

  tool('job_kill', {
    description: 'Kills a running job (the SSH connection). The remote process is certain to end only for a job started with pty=true.',
    inputSchema: z.object({ job_id: z.string() }),
    annotations: { ...WRITE, idempotentHint: true },
  }, async ({ job_id }) => { const job = getJob(job_id); await killJob(job); return formatJob(await readJob(job, 0)); });

  tool('read_file', {
    description: `Reads a text file from a host (at most ${cfg.maxReadBytes} bytes). The path is absolute or relative to the home directory; on Windows in the form C:/path.`,
    inputSchema: z.object({ host, path: z.string().min(1) }),
    annotations: READ,
  }, async ({ host, path }) => text(await readFile(cfg, host, path)));

  tool('write_file', {
    description: 'Writes a text file to a host; an existing file is overwritten completely.',
    inputSchema: z.object({ host, path: z.string().min(1), content: z.string() }),
    annotations: { ...WRITE, idempotentHint: true },
  }, async ({ host, path, content }) => text(`Written: ${await writeFile(cfg, host, path, content)} bytes to ${host}:${path}`));

  const where = cfg.transferDir ? `in ${cfg.transferDir} on the computer running this server` : 'on the computer running this server';
  tool('upload_file', {
    description: `Copies a file (binary too) from a local path ${where} to a host; the destination is overwritten.`,
    inputSchema: z.object({ host, local_path: z.string().min(1), remote_path: z.string().min(1) }),
    annotations: { ...WRITE, idempotentHint: true },
  }, async ({ host, local_path, remote_path }) => text(`Uploaded: ${await upload(cfg, host, local_path, remote_path)} bytes to ${host}:${remote_path}`));

  tool('download_file', {
    description: `Copies a file (binary too) from a host to a local path ${where}; the destination is overwritten.`,
    inputSchema: z.object({ host, remote_path: z.string().min(1), local_path: z.string().min(1) }),
    annotations: { ...WRITE, idempotentHint: true },
  }, async ({ host, remote_path, local_path }) => text(`Downloaded: ${await download(cfg, host, remote_path, local_path)} bytes from ${host}:${remote_path}`));

  return server;
}
