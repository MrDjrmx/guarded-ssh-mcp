# guarded-ssh-mcp (`ssh-mcp`)

An MCP server that lets an MCP client such as Claude control your own machines over SSH: run commands (including long-running ones), read and write files, transfer files and report host status. It exists because a server with that much power should be small enough to read in full and strict by default: it only talks to hosts on an allowlist, authenticates with SSH keys only, refuses unknown or changed host keys, and writes every action to an audit log.

Slovak version: [README.sk.md](README.sk.md) · Use cases: [docs/USE-CASES.md](docs/USE-CASES.md) · Security policy: [SECURITY.md](SECURITY.md)

The server runs on **one machine only** (your PC next to the client, or a container). Nothing is installed on the controlled hosts: they need an SSH server and a public key in `authorized_keys`.

Runtime messages, tool descriptions and code comments are in English.

## Features

- Host allowlist: the client picks a host by its name in the configuration and cannot supply an address.
- SSH keys only. Passwords are rejected in the configuration and disabled on the SSH command line.
- Strict host key checking (`StrictHostKeyChecking=yes`); an unknown host key is never accepted automatically.
- Uses the system OpenSSH client (`ssh`, `scp`). The server process never reads a private key.
- Audit log in JSON lines, written before a command or transfer starts; if it cannot be written, the action does not run.
- Long-running commands continue as jobs whose output is read in parts.
- Two transports: stdio (started by the client) and Streamable HTTP with a mandatory bearer token.
- Optional per-host hardening: a restricted key with a forced-command wrapper, installed with `ssh-mcp setup-host`.
- Docker Compose deployment with a Tailscale sidecar, reachable only inside your tailnet.

## Requirements

- Node.js >= 20
- The OpenSSH client (`ssh`, `scp`) on `PATH`
- Hosts reachable with SSH keys (no passwords)

Tested with a Windows 11 client against a UGREEN UGOS host (Debian 12 based), and with the bundled local test SSH server. macOS and Linux clients are expected to work but are not tested.

## Install

The package is not published on the npm registry; install it straight from GitHub:

```
npm install -g github:MrDjrmx/guarded-ssh-mcp
```

```
ssh-mcp init
```

`ssh-mcp init` creates `~/.config/ssh-mcp/config.json` from the example (if it does not exist yet) and prints the registration snippets for clients. Then:

1. Edit `~/.config/ssh-mcp/config.json`: hosts, users and the key path.
2. Log in to each host once by hand (`ssh user@address`) and confirm the host key fingerprint. The server never accepts an unknown host key by itself.
3. Verify: `ssh-mcp check`

In Windows PowerShell with script execution disabled, call `ssh-mcp.cmd` instead of `ssh-mcp`.

Give the server its own key, not your personal one (it can be revoked by deleting one line on the host):

```
ssh-keygen -t ed25519 -f ~/.ssh/ssh_mcp -C ssh-mcp
```

SSH runs with `BatchMode`, so it never asks for a key passphrase: the key must have no passphrase or be loaded in an agent.

Commands:

| Command | What it does |
|---|---|
| `ssh-mcp init` | creates the configuration from the example and prints client registration snippets |
| `ssh-mcp stdio` | MCP over stdio (default; started by the client) |
| `ssh-mcp http` | MCP over Streamable HTTP on `/mcp` (token required) |
| `ssh-mcp check` | lists the configured hosts and whether a login to each succeeds |
| `ssh-mcp token` | generates a new HTTP token into the token file (does not print it) |
| `ssh-mcp setup-host <host> [client address]` | prints a block to paste into a root shell on the host; it sets up this server's key there |

## Configuration

One file, `~/.config/ssh-mcp/config.json`. The `SSH_MCP_CONFIG` environment variable selects a different path. A template is in [`config.example.json`](config.example.json):

```json
{
  "hosts": {
    "nas": { "target": "root@100.64.0.10", "identityFile": "~/.ssh/ssh_mcp", "os": "linux", "description": "NAS" },
    "web1": { "target": "deploy@100.64.0.11", "identityFile": "~/.ssh/ssh_mcp", "os": "linux" },
    "db1": { "target": "root@db1.example.ts.net", "port": 22, "identityFile": "~/.ssh/ssh_mcp", "os": "linux" }
  },
  "defaultTimeoutSec": 600,
  "http": { "host": "127.0.0.1", "port": 8722 }
}
```

| Key | Default | Meaning |
|---|---|---|
| `hosts` | required | Object of allowed hosts; must not be empty. The key is the host name the client uses (letters, digits, `_`, `-`). |
| `hosts.<name>.target` | required | `[user@]address`. Only letters, digits, `.`, `_`, `-` are allowed. |
| `hosts.<name>.port` | `22` | SSH port. |
| `hosts.<name>.identityFile` | none | Private key path, passed to `ssh -i` with `IdentitiesOnly=yes`. Without it, OpenSSH uses `~/.ssh/config` and the agent. Required for `setup-host`. |
| `hosts.<name>.scpLegacy` | `false` | `true`: files are transferred through the remote `scp` command (`scp -O`) instead of SFTP. Needed where SFTP does not see the whole disk (UGOS). |
| `hosts.<name>.os`, `hosts.<name>.description` | none | Informational; returned by `list_hosts`. |
| `knownHostsFile` | OpenSSH default | Passed as `UserKnownHostsFile`. |
| `sshConfigFile` | OpenSSH default | Passed as `ssh -F`. |
| `auditLog` | `audit.log` | Audit log path. |
| `transferDir` | none (stdio); `transfers` next to the configuration (HTTP) | If set, `upload_file` and `download_file` cannot leave this directory. Always set in HTTP mode. |
| `connectTimeoutSec` | `10` | SSH `ConnectTimeout`. |
| `defaultTimeoutSec` | `600` | Default command timeout; also the timeout of a file transfer. |
| `maxReadBytes` | `524288` (512 KiB) | Largest file `read_file` returns. |
| `http.host` | `127.0.0.1` | Listen address. |
| `http.port` | `8722` | Listen port. |
| `http.tokenFile` | `token` | File with the bearer token. |
| `http.tlsCert`, `http.tlsKey` | none | PEM certificate and key; with both set the server speaks HTTPS. |
| `http.behindProxy` | `false` | `true`: TLS ends on a proxy in front of the server (the Tailscale sidecar). See HTTP mode. |

Relative paths are resolved from the directory of the configuration file; a leading `~/` is expanded to the home directory. A host entry containing `password` or `passphrase` is rejected.

## Registering in clients

`ssh-mcp init` prints the exact path to `src/index.js` of your installation; use it in place of the placeholder below.

**Claude Code**

```
claude mcp add --scope user ssh -- node "/path/to/ssh-mcp/src/index.js"
```

**Claude Desktop and other MCP clients with stdio** (for example `claude_desktop_config.json`; template in [`examples/stdio.json`](examples/stdio.json))

```json
{ "mcpServers": { "ssh": { "command": "node", "args": ["/path/to/ssh-mcp/src/index.js"] } } }
```

**Remote client over Streamable HTTP** (template in [`examples/http.json`](examples/http.json))

```json
{ "mcpServers": { "ssh": { "type": "http", "url": "https://ssh-mcp.example.ts.net/mcp", "headers": { "Authorization": "Bearer ${SSH_MCP_TOKEN}" } } } }
```

Claude Code, PowerShell syntax for the token variable:

```
claude mcp add --scope user --transport http ssh-remote https://ssh-mcp.example.ts.net/mcp --header "Authorization: Bearer $env:SSH_MCP_TOKEN"
```

The client must be in your tailnet. Cloud services that connect from their own servers cannot reach a tailnet; exposing the server to them would mean opening it to the internet, which this project deliberately does not do.

## Setting up a host with a restricted key

Give the server its own key, not your personal one: it can be revoked by deleting one line. On the host, the key is restricted in `authorized_keys`:

```
restrict,pty,from="100.64.0.1",command="/root/.ssh/ai-ssh-wrapper" ssh-ed25519 AAAA... ssh-mcp
```

- `from=` accepts the key from one address only (the address the server connects from). Each client gets its own line.
- `restrict,pty` turns off port, agent and X11 forwarding and keeps the terminal, which `run_command` with `pty: true` needs.
- `command=` forces [`deploy/ai-ssh-wrapper`](deploy/ai-ssh-wrapper). The wrapper writes every request to `/root/ai-ssh.log` on the host, gives no interactive shell, lets SFTP through (file transfers) and stops known accidents: `shutdown`, `reboot`, `poweroff`, `halt`, `systemctl reboot|poweroff|halt|kexec`, `init 0|6`, `mkfs*`, `dd` onto a disk device, `rm -r` of `/`, `/*` or `/volumeN`, `docker swarm`, `docker system|network|volume|image prune`, `docker volume rm`, `docker compose down -v`. If the log cannot be written, nothing runs.

The whole host setup is one command on the client and one paste on the host:

```
ssh-mcp setup-host nas | clip
```

`clip` is the Windows clipboard; use `pbcopy` on macOS and `xclip` or `wl-copy` on Linux. The host must be in the configuration with an `identityFile`, and `<identityFile>.pub` must exist. Paste the block into a root shell on the host; it ends with the line `SSH_MCP_SETUP_OK`.

If pasting is awkward (a web console, a terminal that mangles long pastes), send the block as a file instead. Use any account you can already log in with, then run the file as root on the host (with `sudo`, or in a root shell without it):

```
ssh-mcp setup-host nas | ssh user@nas "tr -d '\r' > ssh-mcp-setup.sh"
```

```
sudo bash ~user/ssh-mcp-setup.sh
```

`tr -d '\r'` removes the carriage returns that Windows PowerShell adds to piped text. The file holds the wrapper and the public key, no secret; delete it afterwards. Either way, run `ssh-mcp setup-host` on the client, never on the host: the host does not have the command.

The client address defaults to the Tailscale IPv4 address of the machine you run the command on (`tailscale ip -4`). Without Tailscale, or when the server connects from somewhere else, pass the address as the second argument: `ssh-mcp setup-host nas 100.64.0.1`.

### What changes on the host

1. `/root/.ssh/ai-ssh-wrapper` is written (mode 700).
2. `/root/.ssh/authorized_keys` is copied to `authorized_keys.bak`, any existing line with the same key is removed and the restricted line above is appended.
3. If `/etc/ssh/sshd_config` includes `/etc/ssh/sshd_config.d/`, the file `/etc/ssh/sshd_config.d/10-ssh-mcp-<client address>.conf` is written:

   ```
   Match User root Address 100.64.0.1
       PermitRootLogin forced-commands-only
       ForceCommand /root/.ssh/ai-ssh-wrapper
   ```

   The configuration is validated with `sshd -t` (on failure the file is removed again) and sshd is reloaded with `systemctl reload ssh` or `sshd`.
4. If `sshd_config` does not include that directory, no sshd file is written. The block then stops with an error when root login is disabled or another `ForceCommand` applies for that client address.

The block can be run repeatedly. It is written for a `root` target on a Linux host with bash and systemd; the wrapper expects the SFTP server at `/usr/lib/openssh/sftp-server` (the Debian path).

### How to undo it

As root on the host:

1. Remove the key's line from `/root/.ssh/authorized_keys` (the state before the last run is in `authorized_keys.bak`).
2. Delete `/etc/ssh/sshd_config.d/10-ssh-mcp-<client address>.conf`, run `sshd -t`, then `systemctl reload ssh` (or `sshd`).
3. Delete `/root/.ssh/ai-ssh-wrapper` and, if you do not need it, `/root/ai-ssh.log`.

### Pitfalls

- **Global `ForceCommand`.** Systems with a global `ForceCommand` in `sshd_config` (UGREEN UGOS NAS) silently override `command=` from the key. That is why `setup-host` enforces the wrapper with `ForceCommand` in a `Match` block as well.
- **SFTP on UGOS.** The SFTP server there only exposes shared folders. Set `"scpLegacy": true` for that host so files go through the remote `scp` command.
- **`PermitRootLogin no`.** It has to be relaxed, but only for the client address and only for forced commands; this is what the `Match` block does. Do not change it globally.
- **The `Match` block applies to every root login from that address**, not just to this key. An interactive root SSH session from the same client address stops working, because the wrapper gives no shell. Use another user or another address for your own administration.

The wrapper guards against accidents, not intent: a text filter can be bypassed and commands run as root. The log on the host contains commands in full, which is why only root can read it.

## HTTP mode

```
ssh-mcp token
```

```
ssh-mcp http
```

`ssh-mcp token` writes a new token to `~/.config/ssh-mcp/token` without printing it. `ssh-mcp http` then listens on `http://127.0.0.1:8722/mcp`.

- **Token.** Always required, at least 32 characters, sent as `Authorization: Bearer <token>`. It is read from the `SSH_MCP_TOKEN` environment variable or, if that is not set, from `http.tokenFile`. Without a valid token the server answers 401; failed attempts are written to the audit log, at most one line per second.
- **TLS / Tailscale rule.** Without TLS the server only listens on loopback (`127.0.0.0/8`, `::1`) or on a Tailscale address (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`), where WireGuard encrypts the traffic. On any other address it refuses to start unless `http.tlsCert` and `http.tlsKey` are set.
- **`behindProxy`.** `http.behindProxy: true` lifts that rule for a container with no published port whose TLS ends on the Tailscale sidecar in front of it. The audit log then takes the client address from `X-Forwarded-For` and the user from `Tailscale-User-Login`. Do not set it on a server that is reachable directly.
- **Local files.** In HTTP mode `upload_file` and `download_file` are always confined to `transferDir`.

Recommended in a tailnet: keep `127.0.0.1` and run `tailscale serve --bg 8722`; Tailscale then provides TLS and restricts access to the tailnet.

## Docker / Coolify deployment with the Tailscale sidecar

[`docker-compose.coolify.yml`](docker-compose.coolify.yml) starts two services: `ssh-mcp` and a `tailscale` sidecar. No port is published. Inbound traffic arrives through `tailscale serve` on the sidecar (`https://<TS_HOSTNAME>.<tailnet>.ts.net/mcp`, for example `https://ssh-mcp.example.ts.net/mcp`); outbound SSH leaves through the sidecar's SOCKS5 proxy ([`deploy/ssh_config`](deploy/ssh_config)).

The real `deploy/config.json` and `deploy/known_hosts` are not in this repository (they are gitignored), but the image build needs both. Keep them in a private fork:

1. Fork the repository privately. Copy `deploy/config.example.json` to `deploy/config.json` and fill in your hosts. Keep `identityFile` at `/data/id_ed25519`.
2. Fill `deploy/known_hosts` with `ssh-keyscan` output for the same addresses you used in `target`, after verifying the fingerprints yourself. Commit both files to the private fork (they are gitignored, so add them with `git add -f`, or remove the two lines from `.gitignore` there).
3. In Coolify create an application from the fork: build pack Docker Compose, file `docker-compose.coolify.yml`.
4. Set the `TS_AUTHKEY` variable (an auth key from the Tailscale admin console; needed for the first start only). `TS_HOSTNAME` defaults to `ssh-mcp`. Coolify generates the token `SERVICE_PASSWORD_64_SSHMCP` itself; it is passed to the server as `SSH_MCP_TOKEN` and you find it among the application's variables.
5. After the first start, the log of the `ssh-mcp` service shows the container's public key. Add it to `authorized_keys` on the hosts it should control, preferably as the restricted line described above, with `from=` set to the sidecar's tailnet address.

The private key is generated in the `data` volume on first start and never leaves it. The container runs as a non-root user with a read-only root filesystem, all capabilities dropped and `no-new-privileges`. The audit log (`/data/audit.log`) and the transfer directory (`/data/transfers`) are in the same volume.

The compose file pins the internal network to `10.213.77.0/28`; change it if that range collides with one of yours.

## Tools

| Tool | What it does | Annotation |
|---|---|---|
| `list_hosts` | Lists the allowed hosts; with `check` (default `true`) verifies each with a test SSH login. | read-only, open world |
| `run_command` | Runs a command on a host. Parameters: `host`, `command`, `timeout_s`, `wait_s` (default 30, max 120), `pty`. No stdin. | destructive, open world |
| `job_output` | Returns new output of a running or finished job; waits up to `wait_s` (default 20) for completion. | read-only |
| `list_jobs` | Lists running and recently finished jobs. | read-only |
| `job_kill` | Ends a running job (its SSH connection). | destructive, idempotent, open world |
| `read_file` | Reads a text file from a host (up to `maxReadBytes`). | read-only, open world |
| `write_file` | Writes a text file to a host; an existing file is replaced in full. | destructive, idempotent, open world |
| `upload_file` | Copies a file (binary too) from the machine running the server to a host; overwrites the target. | destructive, idempotent, open world |
| `download_file` | Copies a file (binary too) from a host to the machine running the server; overwrites the target. | destructive, idempotent, open world |

`run_command` waits at most `wait_s` seconds. If the command has not finished by then, it keeps running as a job and its output is read in parts with `job_output`. After `timeout_s` (default `defaultTimeoutSec`, max 86400) it is ended. The remote process is reliably terminated after a timeout or `job_kill` only with `pty: true`; without it only the connection is cut. With `pty: true`, stderr is merged into stdout.

Limits: at most 16 commands run at once; a finished job is forgotten after 15 minutes (and at most 50 finished jobs are kept); up to 2 MiB of unread output per stream is buffered, older output is dropped and the drop is reported; one response carries at most 60,000 characters per stream.

### How destructive tools are marked

MCP annotations (`readOnlyHint`, `destructiveHint`) are hints for the client, which can use them to decide when to ask for confirmation. They are not a protection, and a client may ignore them.

- `run_command` is always marked destructive. The server does not try to sort commands into safe and dangerous: such a filter can be bypassed (`sh -c`, variables, redirections) and would give a false sense of safety. The consequence is that a client may ask before every command; most clients let you allow a specific tool permanently.
- Tools that only read are marked `readOnlyHint`, so a client can run them without asking.
- Writes and transfers are destructive because they overwrite the target.

The real boundaries are elsewhere: the host allowlist, the rights of the SSH user on each host, and the audit log. If you want a host to be read-only, give the server a user with limited rights there.

## Security model and limits

- **Keys only.** SSH runs with `BatchMode=yes`, `PasswordAuthentication=no` and `KbdInteractiveAuthentication=no`; a configuration with a `password` or `passphrase` key is rejected.
- **The server does not read keys.** It calls the system OpenSSH client, which handles the key or the agent itself.
- **Host keys.** `StrictHostKeyChecking=yes`: an unknown or changed host key means refusal.
- **Allowed hosts.** The host name is looked up in the configuration; the client cannot supply an address.
- **Audit.** Every command, transfer, host check and failed HTTP authentication is one JSON line in the audit log: time, event, client (`stdio` or `http:<address>`), host, command, exit code, duration. For a command or a transfer a line is written before it starts (`exec_start`, `..._start`) and another after it; if the first write fails, nothing runs. A host check is one line, written after the check. Command output and file contents are never logged. Common shapes of secrets in a command (`TOKEN=...`, `--password ...`, `Bearer ...`, a password in a URL, a private key body) are masked; this is best effort, not a guarantee. Each command line also carries the `sha256` and length of the original text, so what exactly ran can be verified later.
- **HTTP.** Always a token; without TLS only loopback or Tailscale.
- **Local files.** Without `transferDir`, `upload_file` and `download_file` can touch any local path except `~/.ssh`, the configuration directory, the directory of the audit log, the known-hosts file, the token file and the configured identity files. With `transferDir` they cannot leave it at all. Symbolic links inside `transferDir` are not resolved.

Limits you should know:

- Anyone who can reach this server has the rights of the configured SSH user on every host. Protect the token and access to your tailnet like a root password.
- The forced-command wrapper guards against accidents, not intent: a text filter can be bypassed and commands run as root.
- The server is not a sandbox and does not judge commands. What a command may do is decided by the SSH user's rights on the host.
- The audit log on the server and `/root/ai-ssh.log` on a host are plain files. They record what happened; they are not tamper-proof against someone who already has root there.
- Secret masking in the audit log is pattern-based and will miss unusual formats. Do not put secrets on command lines if you can avoid it.

How to report a vulnerability: [SECURITY.md](SECURITY.md).

## Development and tests

```
npm ci
```

```
npm test
```

The tests start their own SSH server on `127.0.0.1` ([`test/sshd.js`](test/sshd.js), the `ssh2` library) with throwaway keys and call the real `ssh` and `scp` against it. They do not touch your hosts and do not read `~/.ssh`. The wrapper and `setup-host` tests need `bash` and are skipped where it is not available.

`npm run install:global` installs the version from the working directory globally and runs `ssh-mcp init`.

## Why not an existing SSH MCP server

Existing open-source SSH MCP servers each met only part of the requirements when this one was written: some accept an unknown host key on first connection, some support passwords, some have no audit log or no token-protected HTTP transport. A server with full power over all your machines is also code you should read in full; this one is under 600 lines of JavaScript on top of the official MCP SDK and the system OpenSSH client.

## License

[MIT](LICENSE)
