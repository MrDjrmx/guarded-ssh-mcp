import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { checkHost, download, getJob, killJob, listJobs, readFile, readJob, startJob, upload, writeFile } from './ssh.js';

const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });
const json = (o) => text(JSON.stringify(o, null, 1));

function formatJob(r) {
  const state = r.running ? 'beží' : `exit ${r.exit_code}${r.timed_out ? ' (timeout)' : ''}${r.killed ? ' (ukončené)' : ''}`;
  const parts = [`[job ${r.job_id} · ${r.host} · ${state} · ${r.seconds}s]`];
  if (r.dropped) parts.push(`(zahodených ${r.dropped} starších znakov výstupu)`);
  if (r.stdout) parts.push(`--- stdout\n${r.stdout}`);
  if (r.stderr) parts.push(`--- stderr\n${r.stderr}`);
  if (r.running || r.more) parts.push(`Ďalší výstup: job_output s job_id "${r.job_id}".`);
  return text(parts.join('\n'));
}

// Anotácie sú iba rady pre klienta (kedy si pýtať potvrdenie), nie ochrana; ochranou je zoznam strojov a audit.
const READ = { readOnlyHint: true, openWorldHint: true };
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

export function createServer(cfg) {
  const server = new McpServer({ name: 'ssh-mcp', version: '1.0.0' });
  const host = z.string().describe(`Meno stroja. Povolené: ${Object.keys(cfg.hosts).join(', ')}`);
  const tool = (name, config, fn) => server.registerTool(name, config, async (args) => {
    try { return await fn(args); } catch (e) { return text(e.message, true); }
  });

  tool('list_hosts', {
    description: 'Zoznam povolených strojov. S check=true (predvolené) overí každý skúšobným SSH prihlásením.',
    inputSchema: z.object({ check: z.boolean().default(true) }),
    annotations: READ,
  }, async ({ check }) => json(await Promise.all(Object.entries(cfg.hosts).map(async ([name, h]) => ({
    name, target: h.target, os: h.os, description: h.description, ...(check ? await checkHost(cfg, name) : {}),
  })))));

  tool('run_command', {
    description: 'Spustí príkaz na stroji cez SSH (v predvolenom shelli používateľa; na Windows cmd alebo PowerShell). '
      + 'Čaká najviac wait_s sekúnd; ak príkaz dovtedy neskončí, beží ďalej ako job a výstup sa číta cez job_output. '
      + 'Bez stdin: interaktívne príkazy nepoužívaj.',
    inputSchema: z.object({
      host,
      command: z.string().min(1).max(30000),
      timeout_s: z.number().int().min(1).max(86400).optional().describe(`Po koľkých sekundách sa príkaz ukončí (predvolene ${cfg.defaultTimeoutSec}).`),
      wait_s: z.number().min(0).max(120).default(30),
      pty: z.boolean().default(false).describe('Pridelí terminál: po timeoute alebo job_kill sa ukončí aj vzdialený proces; stderr sa zlúči do stdout. Kľúč obmedzený voľbou restrict to dovolí iba s voľbou pty.'),
    }),
    annotations: WRITE,
  }, async ({ host, command, timeout_s, wait_s, pty }) => formatJob(await readJob(startJob(cfg, host, command, { timeoutSec: timeout_s, pty }), wait_s)));

  tool('job_output', {
    description: 'Vráti nový výstup bežiaceho alebo dokončeného jobu; čaká najviac wait_s sekúnd na dokončenie.',
    inputSchema: z.object({ job_id: z.string(), wait_s: z.number().min(0).max(120).default(20) }),
    annotations: { readOnlyHint: true },
  }, async ({ job_id, wait_s }) => formatJob(await readJob(getJob(job_id), wait_s)));

  tool('list_jobs', {
    description: 'Zoznam bežiacich a nedávno dokončených jobov.',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
  }, async () => json(listJobs()));

  tool('job_kill', {
    description: 'Ukončí bežiaci job (SSH spojenie). Vzdialený proces sa ukončí iste iba pri jobe spustenom s pty=true.',
    inputSchema: z.object({ job_id: z.string() }),
    annotations: { ...WRITE, idempotentHint: true },
  }, async ({ job_id }) => { const job = getJob(job_id); await killJob(job); return formatJob(await readJob(job, 0)); });

  tool('read_file', {
    description: `Prečíta textový súbor zo stroja (najviac ${cfg.maxReadBytes} bajtov). Cesta absolútna alebo relatívna k domovskému priečinku; na Windows v tvare C:/cesta.`,
    inputSchema: z.object({ host, path: z.string().min(1) }),
    annotations: READ,
  }, async ({ host, path }) => text(await readFile(cfg, host, path)));

  tool('write_file', {
    description: 'Zapíše textový súbor na stroj; existujúci súbor prepíše celý.',
    inputSchema: z.object({ host, path: z.string().min(1), content: z.string() }),
    annotations: { ...WRITE, idempotentHint: true },
  }, async ({ host, path, content }) => text(`Zapísané: ${await writeFile(cfg, host, path, content)} bajtov do ${host}:${path}`));

  const where = cfg.transferDir ? `v priečinku ${cfg.transferDir} na počítači, kde beží tento server` : 'na počítači, kde beží tento server';
  tool('upload_file', {
    description: `Skopíruje súbor (aj binárny) z lokálnej cesty ${where} na stroj; cieľ prepíše.`,
    inputSchema: z.object({ host, local_path: z.string().min(1), remote_path: z.string().min(1) }),
    annotations: { ...WRITE, idempotentHint: true },
  }, async ({ host, local_path, remote_path }) => text(`Nahrané: ${await upload(cfg, host, local_path, remote_path)} bajtov do ${host}:${remote_path}`));

  tool('download_file', {
    description: `Skopíruje súbor (aj binárny) zo stroja na lokálnu cestu ${where}; cieľ prepíše.`,
    inputSchema: z.object({ host, remote_path: z.string().min(1), local_path: z.string().min(1) }),
    annotations: { ...WRITE, idempotentHint: true },
  }, async ({ host, remote_path, local_path }) => text(`Stiahnuté: ${await download(cfg, host, remote_path, local_path)} bajtov z ${host}:${remote_path}`));

  return server;
}
