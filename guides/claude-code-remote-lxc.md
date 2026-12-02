# Always-On Claude Code Guide (Proxmox LXC + Remote Control Edition)

Run Claude Code around the clock in a small unprivileged LXC on the Proxmox host, and drive it from the Claude mobile app or `claude.ai/code` even when the MacBook is closed. It uses Claude Code's **Remote Control** server mode, which only makes outbound HTTPS connections. No ports are opened, no Tailscale route is added, and nothing changes on the router.

Cloud sessions are still the right tool for quick work on a GitHub repo. This container is for everything they can't do: reaching LAN services (Proxmox API, AdGuard, the NAS, Home Assistant), long jobs that outlive a cloud session, and repos or tools you only want on your own hardware.

> ❓ **Draft:** boxes marked **To confirm** are best guesses: the container ID, the address, and a few Remote Control details the docs don't spell out yet. Check them against the real setup.

---

## Architecture Overview

```mermaid
flowchart LR
    subgraph Clients["You, anywhere"]
        Phone["Claude app<br/>(Code tab)"]
        Web["claude.ai/code"]
        Mac["MacBook<br/>(optional SSH)"]
    end

    Anthropic["Anthropic<br/>(session relay + transcripts)"]

    subgraph LAN["Home Network (192.168.87.0/24)"]
        subgraph PVE["Proxmox VE (192.168.87.151)"]
            subgraph CT["Claude LXC, CT 130 (192.168.87.163)"]
                Svc["systemd: claude-rc.service"]
                Tmux["tmux session 'rc'"]
                RC["claude remote-control<br/>in ~/code"]
                Repos[("~/code/*<br/>git repos")]
            end
        end
        LANsvc["LAN services<br/>(PVE API, NAS, HA, AdGuard)"]
    end

    Phone --> Anthropic
    Web --> Anthropic
    RC -->|"outbound HTTPS only"| Anthropic
    Svc --> Tmux --> RC --> Repos
    RC -.->|"tools it runs"| LANsvc
    Mac -.->|"ssh root@pve → pct enter 130"| CT
```

### Addresses used in this guide

| Item | Value | Notes |
| :--- | :--- | :--- |
| Proxmox VE host | `192.168.87.151` | `pve.lab.seavy.dev` |
| Claude LXC | CT `130`, `192.168.87.163` | Hostname `claude` |
| Linux user that runs Claude | `claude` | No `sudo` (see [§3](#_3-create-the-claude-user)) |
| Working folder | `/home/claude/code` | Every repo gets cloned under here |
| Service | `claude-rc.service` | Starts the tmux session at boot |

> ❓ **To confirm:** CT `130` and `.163` are free. The [Local DNS network map](home-network-local-dns.md#network-map) shows `.163` unused, and the other guides use CT 100, 109 and 120. Check with `pct list` and pick something else if either is taken.

### Where commands run

| Place | How to open it | Prompt looks like | Used for |
| :--- | :--- | :--- | :--- |
| **Proxmox host shell** | `ssh root@192.168.87.151`, or Web UI → node → **Shell** | `root@pve:~#` | `pct` commands |
| **Container as root** | `pct enter 130` | `root@claude:~#` | apt packages, the systemd unit |
| **Container as `claude`** | `pct enter 130`, then `su - claude` | `claude@claude:~$` | Installing and signing in to Claude Code, git, tmux |

> [!TIP]
> SSH into the Proxmox host from the Mac's Terminal for the sign-in steps rather than using the web console. You'll need to copy a long URL out and paste a code back in, and a real terminal makes that easy.

---

## Quick Setup with the Script

[`scripts/claude-lxc-setup.sh`](https://github.com/jermdw/jerm_ai_experiments/blob/main/scripts/claude-lxc-setup.sh) does sections 2, 3, 5 and 7 for you: it creates the container, installs the packages and Claude Code as the `claude` user, writes the permissions file, the restart loop and the systemd unit, and adds the weekly restart. Read it before running it.

> 📍 **Run on:** Proxmox host shell

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/jermdw/jerm_ai_experiments/main/scripts/claude-lxc-setup.sh)"
```

It shows the settings and asks before creating anything. It stops if CT `130` already exists or `.163` answers ping. Change any setting with a variable in front, for example `CTID=131 CT_IP=192.168.87.170 MEMORY=8192 bash -c "$(curl …)"`. The variables are listed at the top of the script.

The sign-ins can't be scripted, so finish with the helper it leaves in the container (the script prints these steps too):

```bash
pct enter 130
su - claude
~/bin/finish-setup.sh      # Claude sign-in, git name, GitHub sign-in, then the first Remote Control run
# once the Claude app shows the server: Ctrl-C, exit, exit
pct exec 130 -- systemctl enable --now claude-rc
```

Then skip to [§8](#_8-using-it-day-to-day). The sections below explain each piece and are what to follow if you'd rather do it by hand.

---

## 1. Before You Start

- **Plan.** Remote Control needs a Claude **Pro, Max, Team or Enterprise** subscription and a claude.ai sign-in. API keys (`ANTHROPIC_API_KEY`), Console billing and the one-year `claude setup-token` token can't open Remote Control sessions.
- **Team or Enterprise only:** an Owner has to switch on **Remote Control** at `claude.ai/admin-settings/claude-code`. It's off by default.
- **Why an LXC and not the Mac:** the Mac sleeps when the lid closes. A container on the Proxmox host is up whenever the host is, uses a few hundred MB when idle, and is covered by the [nightly backup job](proxmox-backup-recovery.md#_4-create-the-nightly-backup-job).
- **Why not root:** Claude Code refuses to bypass permission prompts when run as root, and a plain user with no `sudo` means a bad command can only damage its own home folder.

---

## 2. Create the Container

> 📍 **Run on:** Proxmox host shell

```bash
pveam update
pveam list local | grep debian-13      # use whatever debian-13-standard version you have

pct create 130 local:vztmpl/debian-13-standard_13.6-1_amd64.tar.zst \
  --hostname claude --cores 4 --memory 6144 --swap 2048 \
  --rootfs local-lvm:32 --unprivileged 1 --features nesting=1 \
  --net0 name=eth0,bridge=vmbr0,gw=192.168.87.1,ip=192.168.87.163/24,type=veth \
  --nameserver 192.168.87.157 --searchdomain lab.seavy.dev \
  --onboot 1 --startup order=3 --tags claude
pct start 130
```

| Setting | Why |
| :--- | :--- |
| `--memory 6144 --swap 2048` | Claude Code wants 4 GB or more. The rest is headroom for `npm install`, test runs and builds. Installs that run out of memory fail with a bare `Killed`. |
| `--rootfs local-lvm:32` | Repos, `node_modules` and git worktrees add up. Grow it later with `pct resize 130 rootfs +16G`. Check the thin pool has room first: `lvs` on the host, `Data%` column. |
| `--features nesting=1` | Debian 13's systemd needs it in an unprivileged container. |
| `--nameserver 192.168.87.157` | AdGuard, so `*.lab.seavy.dev` names resolve and Claude can reach your services by name. |
| `--startup order=3` | Starts after AdGuard (`1`) and NPM (`2`), per the [backup guide's start order](proxmox-backup-recovery.md#start-order-after-a-power-cut). |

Add a **DHCP reservation** for `.163` on the router too, as in [Local DNS §5](home-network-local-dns.md#_5-reserve-ip-addresses), so nothing else is ever handed that address.

---

## 3. Create the `claude` User

> 📍 **Run on:** container as root (`pct enter 130`)

```bash
apt update && apt full-upgrade -y
apt install -y curl ca-certificates git gh tmux ripgrep jq python3 python3-venv \
  build-essential unzip locales
sed -i 's/^# *en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen && locale-gen
timedatectl set-timezone America/New_York

adduser --disabled-password --gecos "Claude Code" claude
```

`claude` gets no password and no `sudo`. When a project needs a system package, Claude will tell you. Install it yourself as root with `apt install`.

Optional, if your projects use Node: install it once for everyone (Claude Code itself doesn't need Node).

```bash
apt install -y nodejs npm
```

---

## 4. Install Claude Code and Sign In

> 📍 **Run on:** container as `claude` (`su - claude`)

```bash
curl -fsSL https://claude.ai/install.sh | bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
source ~/.bashrc
claude --version
```

The native installer puts the binary at `~/.local/bin/claude` and keeps it up to date in the background. New versions take effect the next time Claude starts.

Sign in with your claude.ai account:

```bash
claude auth login
```

1. It prints a long sign-in URL. Copy it and open it in a browser on the Mac or phone.
2. Sign in and approve. The browser shows a code.
3. Paste the code back at `Paste code here if prompted`. You should see `Login successful`.

```bash
claude auth status --text      # shows the account, the plan, and a "Sign-in ends:" date
claude doctor                  # checks the install, including whether Remote Control is allowed
```

> [!WARNING]
> Make sure no `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` is set anywhere in `claude`'s environment (`env | grep ANTHROPIC` should print nothing). Either one takes priority over the claude.ai sign-in, and Remote Control then refuses to start.

### GitHub access

```bash
git config --global user.name  "<Your Name>"
git config --global user.email "<your GitHub email or noreply address>"
gh auth login          # GitHub.com → HTTPS → "Login with a web browser": enter the one-time code on the Mac
gh auth setup-git      # lets plain `git push` use the gh login
```

> [!TIP]
> For a box that's always on, consider a **fine-grained personal access token** limited to the repos you'll work on here (`gh auth login --with-token`), rather than full access to your whole account.

Then make the working folder and clone into it:

```bash
mkdir -p ~/code && cd ~/code
gh repo clone jermdw/jerm_ai_experiments
```

---

## 5. Default Permissions

Remote sessions are driven from a phone, where approving every file edit gets old fast. Set a sensible default once in `~/.claude/settings.json`:

```bash
mkdir -p ~/.claude
cat > ~/.claude/settings.json <<'JSON'
{
  "permissions": {
    "defaultMode": "acceptEdits",
    "allow": [
      "Bash(git status:*)", "Bash(git diff:*)", "Bash(git log:*)",
      "Bash(git add:*)", "Bash(git commit:*)", "Bash(git checkout:*)",
      "Bash(gh pr view:*)", "Bash(gh pr list:*)",
      "Bash(ls:*)", "Bash(cat:*)", "Bash(rg:*)",
      "Bash(npm test:*)", "Bash(npm run:*)"
    ],
    "deny": [
      "Read(~/.claude/.credentials.json)",
      "Read(~/.config/gh/**)",
      "Bash(git push --force:*)"
    ]
  }
}
JSON
```

- **`acceptEdits`** lets Claude edit files in the working folder without asking. Other shell commands still ask unless they match `allow`. You approve them from the app.
- **`deny` always wins**, in every mode. These rules keep Claude's file tools away from the sign-in and GitHub tokens, and block force-pushes. They aren't a hard wall (a shell command could still `cat` a file), so treat them as guard rails, not a sandbox.
- Add more `allow` rules as you notice yourself approving the same command over and over.

---

## 6. First Run of Remote Control

The first run asks two one-time questions, so do it by hand inside tmux before handing it to systemd.

> 📍 **Run on:** container as `claude`

```bash
tmux new -s setup
cd ~/code
claude remote-control --name "Proxmox LXC"
```

1. `Enable Remote Control? (y/n)` → `y`
2. `Trust /home/claude/code? [y/N]` → `y`. Without a terminal to answer it, this question makes the server exit with `Workspace not trusted`, which is why it has to be answered here first.
3. It prints a URL and waits. Press the **spacebar** for a QR code you can scan with the phone.

On the phone, open the **Claude** app → **Code**. The container shows up with a computer icon and a green dot. Start a session, ask it to run `hostname && pwd`, and you should get back `claude` and `/home/claude/code`.

Press `Ctrl-C` to stop the server, then `exit` to leave tmux.

> ❓ **To confirm:** the exact name the app shows for the machine. By default sessions are prefixed with the container's hostname (`claude`), and `--name` labels the server. Rename either if it's confusing next to your Mac.

---

## 7. Keep It Running: systemd + tmux

Remote Control has no built-in background mode. The docs suggest tmux, and the server **exits by itself after about 10 minutes without network**, so it also needs restarting. A small loop inside tmux, started by systemd at boot, covers both:

- **tmux** gives Claude a real terminal, so you can attach and answer a prompt if one ever appears.
- **The loop** restarts the server 30 seconds after it exits for any reason.
- **systemd** starts the tmux session at boot, as the `claude` user.

### The restart loop

> 📍 **Run on:** container as `claude`

```bash
mkdir -p ~/bin
cat > ~/bin/rc-loop.sh <<'SH'
#!/bin/bash
# Keeps Claude Code's Remote Control server running. Started inside tmux by claude-rc.service.
export PATH="$HOME/.local/bin:$PATH"
cd "$HOME/code" || exit 1
while true; do
  claude remote-control --name "Proxmox LXC"
  rc=$?
  echo "$(date -Is) remote-control exited with $rc; restarting in 30 s" | tee -a "$HOME/rc-restarts.log"
  sleep 30
done
SH
chmod +x ~/bin/rc-loop.sh
```

### The service

> 📍 **Run on:** container as root

```bash
cat > /etc/systemd/system/claude-rc.service <<'UNIT'
[Unit]
Description=Claude Code Remote Control server (tmux session "rc")
After=network-online.target
Wants=network-online.target

[Service]
Type=forking
User=claude
WorkingDirectory=/home/claude/code
ExecStart=/usr/bin/tmux new-session -d -s rc /home/claude/bin/rc-loop.sh
ExecStop=/usr/bin/tmux kill-session -t rc
Restart=on-failure
RestartSec=30

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now claude-rc.service
systemctl status claude-rc.service --no-pager
```

### Look at it

```bash
su - claude -c 'tmux attach -t rc'     # watch the live server; detach again with Ctrl-b then d
```

Don't press `Ctrl-C` while attached unless you mean it: the loop will restart the server 30 seconds later anyway.

### Test a reboot

> 📍 **Run on:** Proxmox host shell

```bash
pct reboot 130
```

Within a minute the green dot should come back in the app without you touching anything.

---

## 8. Using It Day to Day

- **New work:** in the Claude app or `claude.ai/code`, pick the container and start a session. It opens in `~/code`. Tell it which repo to work in ("work in `~/code/jerm_ai_experiments`").
- **New repo:** ask the session to `gh repo clone` it into `~/code`, or do it yourself as `claude`.
- **Several at once:** the server takes many sessions at the same time. If two sessions might edit the same repo, start the server with `--spawn worktree` in a repo folder instead, so each session gets its own git worktree.
- **Picking up after a restart:** sessions can be resumed for about four hours after the server stops.
- **Cloud vs this box:** use a cloud session for quick, self-contained GitHub work. Use this container when the task needs your LAN, runs for hours, or uses tools and secrets that should stay at home.

> ❓ **To confirm:** whether the container also appears as a folder a cloud session on `claude.ai/code` can attach to. That option is documented for folders served from the Claude desktop app, not clearly for a CLI-only Linux box.

---

## 9. Security Notes

- **Nothing is exposed.** The server only makes outbound HTTPS connections. No port forward, no NPM proxy host, no Tailscale route.
- **What leaves the house:** conversation transcripts are stored by Anthropic while sessions are connected, as with any Claude Code session. Files and commands stay in the container.
- **Anyone signed in to your Claude account can run commands here.** Keep two-step verification on for the Claude account, and keep `claude` out of `sudo`.
- **The container can reach the LAN.** That's the point, but don't put the Proxmox root password or NAS admin credentials in `~/code`. If a project needs the Proxmox API, create a token with only the privileges that project needs.
- **Backups contain the sign-in tokens.** `~/.claude/.credentials.json` and `~/.config/gh/` are inside the nightly vzdump archive on the NAS. That's fine as long as the backup share stays private. If a backup ever leaks, sign out everywhere from claude.ai and revoke the GitHub token.

---

## 10. Troubleshooting

| Symptom | Cause | Fix |
| :--- | :--- | :--- |
| `Workspace not trusted` in `~/rc-restarts.log`, server keeps restarting | The working folder was never trusted, or it was changed | Attach to tmux (`tmux attach -t rc`) and answer the trust question, or stop the service and repeat [§6](#_6-first-run-of-remote-control) |
| `Remote Control requires a full-scope login token` | Signed in with `claude setup-token` or `CLAUDE_CODE_OAUTH_TOKEN` | `unset CLAUDE_CODE_OAUTH_TOKEN`, then `claude auth logout && claude auth login` |
| Remote Control says it isn't available | An `ANTHROPIC_*` key is set, a variable such as `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` is set, or the Team/Enterprise toggle is off | `env \| grep -E 'ANTHROPIC\|CLAUDE_CODE'`, then `claude doctor` |
| Green dot gone; sessions disconnect | The claude.ai sign-in expired | `claude auth status --text`, then `claude auth login` and `systemctl restart claude-rc` |
| `Killed` during install or a build | Out of memory | `pct set 130 --memory 8192` on the host (no reboot needed) |
| Restarts every few minutes in `~/rc-restarts.log` | Network or DNS problems in the container | `pct exec 130 -- ping -c3 1.1.1.1` and `pct exec 130 -- getent hosts claude.ai` |
| Service shows `active` but no tmux session | The loop script failed straight away | `su - claude -c '~/bin/rc-loop.sh'` to see the error directly |

Logs:

```bash
journalctl -u claude-rc -b --no-pager          # the service itself
tail -n 20 /home/claude/rc-restarts.log         # each time the server exited
su - claude -c 'tmux capture-pane -pt rc -S -50' # the last 50 lines on the server's screen
```

---

## 11. Maintenance

| How often | Task | Command |
| :--- | :--- | :--- |
| Automatic | Claude Code updates | Background, applied the next time the server restarts |
| Weekly | Pick up the latest Claude Code | `systemctl restart claude-rc` (or add the cron line below) |
| Monthly | Debian updates | `pct exec 130 -- bash -c 'apt update && apt full-upgrade -y'` |
| Monthly | Check the sign-in date | `su - claude -c 'claude auth status --text'` |
| As needed | Disk space | `pct exec 130 -- df -h /`, and prune old worktrees with `git worktree prune` |

Optional weekly restart, early Monday morning, so updates apply without you remembering. Any session that's running at that moment is interrupted, but can be resumed.

```bash
# Run on: container as root
echo '15 4 * * 1 root systemctl restart claude-rc' > /etc/cron.d/claude-rc-restart
```

> ❓ **To confirm:** how long a claude.ai sign-in lasts before `claude auth login` is needed again. Check the `Sign-in ends:` date after the first sign-in and put a reminder on the calendar a few days before it.
