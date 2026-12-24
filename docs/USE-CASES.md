# Use cases

Slovak version: [USE-CASES.sk.md](USE-CASES.sk.md)

Concrete situations where `ssh-mcp` is useful. Each one lists an example prompt, the MCP tools the AI client ends up calling, and what to watch out for.

The examples use three hosts from `config.example.json`: `nas`, `web1` and `db1`. Prompts can be written in any language; the tool descriptions and runtime messages of the server are in English.

Things that apply to every case:

- The client can only name hosts from your configuration. It cannot pass an address.
- `run_command` is one command on one host per call, and every call is a new SSH connection. There is no stdin, so interactive commands do not work.
- `run_command`, `write_file`, `upload_file`, `download_file` and `job_kill` are annotated as destructive. A client that honours the annotation may ask for confirmation on each call. The annotation is a hint for the client, not a protection.
- Command output and file contents are returned to the AI client and therefore to the model behind it. They are not written to `audit.log`, but they do leave the host.

## 1. Checking a home lab or several servers at once

**Situation.** You have a NAS and a few small servers and want one overview instead of logging in to each.

**Prompt.**

> Check nas, web1 and db1: free disk space, memory, load, and any failed systemd units. Give me one table and list only what needs attention.

**Tools.** `list_hosts` (a real test login per host, not a ping), then `run_command` per host with commands such as `df -h`, `free -m`, `uptime`, `systemctl --failed`.

**Watch out for.**

- At most 16 commands run at the same time; further ones are refused until some finish.
- A host that is offline or rejects the key shows up in `list_hosts` with the last line of the SSH error. An unknown or changed host key is always a refusal; the server never accepts a key by itself.
- Not every host has the same tools (`systemctl` is missing on some NAS systems). Expect the model to try alternatives; each attempt is another command in the audit log.

## 2. Reading logs while debugging a deployment

**Situation.** A deployment failed or a service keeps restarting and you want the model to read the logs and point at the cause.

**Prompt.**

> The app on web1 returns 502 since the last deploy. Look at the last 200 lines of the nginx error log and at the journal of app.service for the last 15 minutes, and tell me the most likely cause. Do not change anything.

**Tools.** `run_command` (`journalctl -u app.service --since "15 min ago" --no-pager`, `tail -n 200 /var/log/nginx/error.log`, `docker logs --tail 200 <container>`), `read_file` for small text files.

**Watch out for.**

- `read_file` downloads the whole file first and only then checks the size (limit `maxReadBytes`, default 512 KiB). For large logs use `run_command` with `tail`, `head` or `grep`.
- One response carries at most 60,000 characters per stream; the rest is read with `job_output`. Unread output above 2 MiB per stream is dropped, oldest first. Filter on the host instead of streaming everything.
- Logs contain tokens, e-mail addresses and other personal data more often than expected. Whatever the command prints goes to the model.
- "Do not change anything" in a prompt is a request, not a guarantee. If a host must be read-only, give the server an SSH user with limited rights on that host.

## 3. Docker and Compose housekeeping on a NAS

**Situation.** The NAS runs a dozen Compose stacks. You want to know what is unhealthy, what takes space and what can be updated.

**Prompt.**

> On nas, list containers that are restarting or unhealthy, show Docker disk usage, and list images no container uses. Do not delete anything yet, only report.

**Tools.** `run_command` (`docker ps -a`, `docker system df`, `docker compose ls`, `docker compose -f <file> pull`, `docker compose -f <file> up -d`), `read_file` for compose files.

**Watch out for.**

- With the forced-command wrapper installed (`ssh-mcp setup-host`), these are stopped on the host: `docker swarm`, `docker system|network|volume|image prune`, `docker volume rm`, `docker compose down -v`, recursive `rm` on `/`, `/volumeN` and `/volumeN/docker`, plus `reboot`, `shutdown`, `mkfs` and `dd` to a disk. Run those by hand when you really mean them.
- The wrapper guards against accidents, not intent. It is a text filter, it can be bypassed, and the commands run as root.
- On UGREEN UGOS the SFTP server only exposes shared folders. Set `"scpLegacy": true` for that host, otherwise `read_file`, `write_file` and the transfer tools cannot reach files such as compose files outside the shares.
- `docker compose pull` and `up -d` can take longer than the 30 seconds `run_command` waits by default; see case 5.

## 4. Editing a configuration file safely

**Situation.** You want one setting changed in a service configuration, without breaking the service.

**Prompt.**

> On web1, raise client_max_body_size to 50m in /etc/nginx/nginx.conf. Back the file up first, show me the diff, run nginx -t, and reload nginx only if the test passes.

**Tools.** `read_file` (current content), `run_command` (`cp -p` backup), `write_file` (new content), `run_command` (`diff -u`, `nginx -t`, then `systemctl reload nginx`).

**Watch out for.**

- `write_file` replaces the whole file. The model has to send the complete new content, so always ask for a backup and a diff before the reload.
- Validate before reloading: `nginx -t`, `sshd -t`, `docker compose config`, `visudo -c` and similar. Put this in the prompt; the server does not do it for you.
- `read_file` and `write_file` handle text only. A binary file is refused; use `download_file` and `upload_file`.
- A file that `write_file` creates is not private. For files that hold secrets, set the owner and mode with `run_command` afterwards.
- When editing `sshd` configuration, keep a second session open on the host until a new login works.

## 5. Long-running jobs

**Situation.** A backup, a build or a large `rsync` takes minutes or hours, far longer than one tool call.

**Prompt.**

> On nas, run /usr/local/bin/backup.sh with a 4 hour timeout and a terminal. Check on it every few minutes and tell me the exit code when it ends. If it prints "No space left", stop it.

**Tools.** `run_command` (with `timeout_s` and `pty`), `job_output` to read further output, `list_jobs`, `job_kill`.

**Watch out for.**

- `run_command` waits at most `wait_s` seconds (default 30, maximum 120). If the command is still running it continues as a job and the reply contains a `job_id`.
- The default timeout is `defaultTimeoutSec` (600 s). Set `timeout_s` for anything longer; the maximum is 86,400 s.
- Without `pty: true`, a timeout or `job_kill` only drops the SSH connection and the remote process may keep running. With `pty: true` the remote process is ended too, and stderr is merged into stdout.
- Jobs live in the memory of the server process. In stdio mode the server ends with the AI client, and its SSH connections end with it. A finished job is forgotten after 15 minutes.
- For a job that must survive the client, start it detached on the host (`nohup`, `systemd-run`, `tmux`) with output redirected to a file, and let the model read that file with `tail`.

## 6. Moving files between the client and a host

**Situation.** You need to push an archive to a server or fetch a dump from it.

**Prompt.**

> Upload C:/work/site.tar.gz to web1 as /tmp/site.tar.gz, then download /var/backups/db.sql.gz from db1 to C:/work/db.sql.gz and compare the sha256 on both sides.

**Tools.** `upload_file`, `download_file`, `run_command` (`sha256sum`, `tar`).

**Watch out for.**

- "Local" means the machine where the server runs, not necessarily the device you are typing on. Use absolute local paths.
- One file per call, and the target is overwritten without a question. Pack a directory with `tar` first.
- Without `transferDir`, the tools refuse local paths under `~/.ssh`, the server configuration folder, the folder of the audit log, the known-hosts file, the token file and the configured key files. If `transferDir` is set, nothing outside it is allowed; in HTTP mode this is always the case (default: `transfers` next to the configuration).
- A transfer is ended after `defaultTimeoutSec` (600 s by default). Raise it for large files on slow links.
- On UGOS set `"scpLegacy": true` so that files go through the remote `scp` command instead of SFTP.

## 7. Using it from another device over HTTP inside a tailnet

**Situation.** The server runs on your PC or in a container on the NAS and you want to use it from a laptop that is in the same tailnet.

**Setup on the machine with the server.**

```
ssh-mcp token
ssh-mcp http
tailscale serve --bg 8722
```

`ssh-mcp token` writes a new token to a file and does not print it. `ssh-mcp http` listens on `http://127.0.0.1:8722/mcp`; Tailscale then provides TLS and limits access to the tailnet. On the other device, register `https://<machine>.example.ts.net/mcp` with the header `Authorization: Bearer <token>` (see `examples/http.json`).

**Prompt.** The same as in the other cases, for example:

> List my hosts and tell me which ones are offline.

**Tools.** All nine; nothing changes for the client.

**Watch out for.**

- The token is mandatory and must have at least 32 characters. Without TLS the server only binds to loopback or to a Tailscale address (`100.64.0.0/10`); on any other address it refuses to start unless `http.tlsCert` and `http.tlsKey` are set.
- Anyone with the token and access to the tailnet has the rights of the configured SSH user on every host. Treat the token like a root password.
- Cloud services that connect from their own servers cannot reach a tailnet. Making the server reachable for them means exposing it to the internet, which this project deliberately does not do.
- File transfers land in `transferDir` on the server machine, not on the laptop.
- Failed logins are written to `audit.log` (at most one line per second).
- For the Docker/Coolify deployment the real `deploy/config.json` and `deploy/known_hosts` are not in the public repository. Copy `deploy/config.example.json` to `deploy/config.json` in a private fork and fill `deploy/known_hosts` with `ssh-keyscan` output you have verified.

## 8. A restricted, audit-logged key for an AI agent

**Situation.** You want an AI agent to work on your hosts, but not with your personal key, and you want a record of what it did.

**Setup.** Create a dedicated key (`ssh-keygen -t ed25519 -f ~/.ssh/ssh_mcp`), set it as `identityFile` for the host, then run on the client:

```
ssh-mcp setup-host nas | clip
```

(`clip` on Windows, `pbcopy` on macOS, `xclip` or `wl-copy` on Linux.) Paste the clipboard into a root shell on the host. It ends with `SSH_MCP_SETUP_OK`. The block installs the forced-command wrapper, adds the `authorized_keys` line (`restrict,pty,from=,command=`) and writes a `Match` block with `PermitRootLogin forced-commands-only` and `ForceCommand` into `/etc/ssh/sshd_config.d/`. The client address defaults to the Tailscale address of the client; pass another one as a second argument.

Cannot paste on the host? Send the block as a file and run it there as root: `ssh-mcp setup-host nas | ssh user@nas "tr -d '\r' > ssh-mcp-setup.sh"`, then `sudo bash ~user/ssh-mcp-setup.sh`.

**Prompt.**

> On nas, show the last 50 lines of /root/ai-ssh.log and list every request marked BLOCKED.

**Tools.** `run_command`.

**Watch out for.**

- Two logs exist. `audit.log` on the server machine has one JSON line before and after every command and transfer (time, host, client, command, exit code, duration), with common secret patterns masked on a best-effort basis. `/root/ai-ssh.log` on the host has every request in full text and is readable by root only.
- The key works only from the address in `from=`. Each client machine needs its own line; run `setup-host` again with the other address.
- Revoking access is deleting one line in `authorized_keys` and the file in `/etc/ssh/sshd_config.d/`.
- Systems with a global `ForceCommand` in `sshd_config` (UGREEN UGOS) silently override `command=` from the key. This is why `setup-host` enforces the wrapper with `ForceCommand` in a `Match` block.
- `PermitRootLogin no` is relaxed only for the client address and only for forced commands.
- The wrapper guards against accidents, not intent: the filter can be bypassed and the commands run as root. The host log can be changed by anything that runs as root, including the agent.

## When not to use it

- **Machines you do not own** or are not allowed to administer this way.
- **Production without change control.** The server has no approval step, no dry run and no rollback. What the model runs is run.
- **Anything where an AI running commands as root is unacceptable.** The allowlist, the restricted key and the wrapper reduce accidents. They do not make a root shell safe.
- **Commands that carry secrets on the command line.** They are visible in the process list on the host, are written in full to the host log of the wrapper, and the masking in `audit.log` is best effort only. Put secrets into files or environment files on the host instead.
- **Interactive work.** There is no stdin and no interactive shell.

## Quick start

Requirements: Node.js 20 or newer and the OpenSSH client (`ssh`, `scp`) on `PATH`. Hosts are reached with SSH keys only. Tested with a Windows 11 client against a UGOS host (Debian 12 based) and with the bundled local test SSH server; macOS and Linux clients are expected to work but are not tested.

1. Install:

   ```
   npm install -g github:MrDjrmx/guarded-ssh-mcp
   ```

2. Create the configuration and get the registration lines for your AI client:

   ```
   ssh-mcp init
   ```

   This creates `~/.config/ssh-mcp/config.json` from the example. In Windows PowerShell with script execution disabled, call `ssh-mcp.cmd` instead of `ssh-mcp`.

3. Create a dedicated key (`ssh-keygen -t ed25519 -f ~/.ssh/ssh_mcp`) and edit the configuration: host names, `target` (`user@address`) and `identityFile`.

4. For each host, run `ssh-mcp setup-host <host> | clip`, paste the result into a root shell on the host and wait for `SSH_MCP_SETUP_OK`. Make sure the host key is in your `known_hosts` (log in once by hand and confirm the fingerprint); the server never accepts an unknown key.

5. Verify and connect the client:

   ```
   ssh-mcp check
   ```

   Then register the server in your AI client with the line that `ssh-mcp init` printed.
