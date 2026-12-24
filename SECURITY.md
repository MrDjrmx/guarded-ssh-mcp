# Security

`ssh-mcp` gives an AI client the rights of an SSH user on your machines. Read this before you connect it to anything you care about.

## Threat model

**Trusted**

- The operator: the person who writes the configuration and owns the hosts.
- The machine and the OS account the server runs under, including its OpenSSH client, `known_hosts` and key files.
- The hosts listed in the configuration.

**Not trusted to be careful**

- The AI client and the model behind it. They are authorized to act, but they make mistakes, and text they read on a host (a log, a file) can steer them. Assume they may run any command the SSH user is allowed to run.

**What the server protects**

- Only hosts from the configuration can be reached. The client passes a host name, never an address.
- Keys only. SSH runs with `BatchMode=yes`, `PasswordAuthentication=no` and `StrictHostKeyChecking=yes`; a configuration with a `password` or `passphrase` key is rejected, and an unknown or changed host key is a refusal.
- The server never reads private keys. The system OpenSSH client handles them.
- Every command and transfer is written to `audit.log` before it starts and after it ends. If the first line cannot be written, nothing runs. Host checks and failed HTTP logins are written as well.
- HTTP mode always requires a bearer token of at least 32 characters. Without TLS it binds only to loopback or a Tailscale address (`100.64.0.0/10`).
- Without `transferDir`, `upload_file` and `download_file` refuse local paths under `~/.ssh`, the server configuration folder, the folder of the audit log, the known-hosts file, the token file and the configured key files. With `transferDir` set (always in HTTP mode) they cannot leave that folder.

**What it does not protect**

- It does not filter commands. `run_command` runs whatever it is given with the rights of the SSH user.
- MCP annotations (`readOnlyHint`, `destructiveHint`) are hints for the client. A client may ignore them.
- The forced-command wrapper (`deploy/ai-ssh-wrapper`) guards against accidents, not intent: it is a text filter, it can be bypassed, and the commands run as root.
- Masking of secrets in `audit.log` is best effort. The wrapper log on the host (`/root/ai-ssh.log`) contains commands in full text.
- Command output and file contents are sent to the AI client and its model provider.
- Anyone who has the HTTP token and network access to the server has the rights of the configured SSH user on every host.
- Symbolic links inside `transferDir` are not resolved. Do not let anyone else write into that folder.
- A compromised machine or account that runs the server is out of scope: it already holds the keys.

## What never goes into the repository or logs

Repository (covered by `.gitignore`, check before every commit in a fork):

- real `config.json`, `deploy/config.json` and `deploy/known_hosts`
- tokens, private and public key files, `.env` files, `audit.log`

Only the example files with placeholder hosts (`config.example.json`, `deploy/config.example.json`, `examples/*.json`) are public.

Logs:

- `audit.log` never contains command output or file contents. It does contain host names, client addresses and commands (masked on a best-effort basis), so keep it private and do not attach it to public issues.
- The HTTP token is never printed. `ssh-mcp token` writes it to a file.

## Reporting a vulnerability

Use GitHub private vulnerability reporting: open the **Security** tab of <https://github.com/MrDjrmx/guarded-ssh-mcp> and choose **Report a vulnerability**. Do not open a public issue for a security problem.

Include the version or commit, the mode (stdio or HTTP), and the steps to reproduce. Do not include real host names, addresses, keys, tokens or unredacted logs.

Fixes are made on the default branch; older versions are not maintained.

## Hardening checklist

- [ ] The server has its own key (for example `~/.ssh/ssh_mcp`), not your personal one.
- [ ] Each host was set up with `ssh-mcp setup-host <host>` and the paste ended with `SSH_MCP_SETUP_OK`.
- [ ] The `authorized_keys` line has `from="<client address>"`; every client machine has its own line.
- [ ] Host keys in `known_hosts` were verified by you, not accepted blindly.
- [ ] Where root is not needed, `target` uses a user with limited rights.
- [ ] The HTTP token has at least 32 characters (`ssh-mcp token` generates one) and is stored only in the token file or in `SSH_MCP_TOKEN`.
- [ ] HTTP listens only on loopback or inside the tailnet; no port is exposed to the internet.
- [ ] `transferDir` is set if the client should not reach the rest of the local disk.
- [ ] The AI client still asks for confirmation before `run_command` on hosts where a mistake is expensive.
- [ ] You review `audit.log` on the server machine and `/root/ai-ssh.log` on the hosts.
- [ ] You know how to revoke access: delete the key line in `authorized_keys` and the file in `/etc/ssh/sshd_config.d/` on the host.
