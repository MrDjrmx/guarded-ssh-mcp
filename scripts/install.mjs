// Development: installs ssh-mcp globally from this folder (a package, not a link: no node_modules appear in the repository).
import { execSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const sh = (cmd, opts) => execSync(cmd, { cwd: repo, encoding: 'utf8', ...opts });

const tgz = join(tmpdir(), sh(`npm pack --silent --pack-destination "${tmpdir()}"`).trim().split('\n').pop());
sh(`npm install -g "${tgz}"`, { stdio: 'inherit' });
rmSync(tgz);
sh('ssh-mcp init', { stdio: 'inherit' });
