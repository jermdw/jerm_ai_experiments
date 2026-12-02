#!/usr/bin/env bash
# Always-on Claude Code LXC for Proxmox VE.
# Companion to guides/claude-code-remote-lxc.md: does sections 2, 3, 5 and 7 of the guide.
# The sign-ins (Claude, GitHub) and the first Remote Control run need you, so the script
# leaves those to ~/bin/finish-setup.sh inside the container and prints the steps at the end.
#
# Run on the Proxmox host as root:
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/jermdw/jerm_ai_experiments/main/scripts/claude-lxc-setup.sh)"
#
# Override any setting with an environment variable, for example:
#   CTID=131 CT_IP=192.168.87.170 bash -c "$(curl -fsSL …/claude-lxc-setup.sh)"
set -euo pipefail

CTID="${CTID:-130}"
CT_HOSTNAME="${CT_HOSTNAME:-claude}"
CT_IP="${CT_IP:-192.168.87.163}"
CT_CIDR="${CT_CIDR:-24}"
GATEWAY="${GATEWAY:-192.168.87.1}"
DNS="${DNS:-192.168.87.157}"                 # AdGuard
SEARCHDOMAIN="${SEARCHDOMAIN:-lab.seavy.dev}"
BRIDGE="${BRIDGE:-vmbr0}"
CORES="${CORES:-4}"
MEMORY="${MEMORY:-6144}"
SWAP="${SWAP:-2048}"
DISK_GB="${DISK_GB:-32}"
STORAGE="${STORAGE:-local-lvm}"
TEMPLATE_STORAGE="${TEMPLATE_STORAGE:-local}"
START_ORDER="${START_ORDER:-3}"
CT_TIMEZONE="${CT_TIMEZONE:-America/New_York}"
INSTALL_NODE="${INSTALL_NODE:-1}"            # 1 = also install nodejs + npm for projects
RC_NAME="${RC_NAME:-Proxmox LXC}"            # label shown for the server in the Claude app
WEEKLY_RESTART="${WEEKLY_RESTART:-1}"        # 1 = restart Monday 04:15 to pick up updates

die()  { echo "ERROR: $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }

# ---------------------------------------------------------------- checks
[[ $EUID -eq 0 ]] || die "run this as root on the Proxmox host"
command -v pct >/dev/null || die "pct not found: this must run on the Proxmox host, not in a container"
if pct status "$CTID" >/dev/null 2>&1; then
  die "CT $CTID already exists. Pick another with CTID=<id>, or remove it first"
fi
if ping -c1 -W1 "$CT_IP" >/dev/null 2>&1; then
  die "$CT_IP answers ping, so something already uses it. Pick another with CT_IP=<ip>"
fi

cat <<EOF
About to create:
  CT $CTID ($CT_HOSTNAME) at $CT_IP/$CT_CIDR, gateway $GATEWAY, DNS $DNS
  $CORES cores, ${MEMORY} MB RAM + ${SWAP} MB swap, ${DISK_GB} GB on $STORAGE
  Unprivileged, nesting=1, starts on boot (order $START_ORDER)
EOF
read -rp "Continue? [y/N] " ok </dev/tty
[[ $ok =~ ^[Yy]$ ]] || die "cancelled"

# ---------------------------------------------------------------- template
step "Finding the newest Debian 13 template"
pveam update >/dev/null
TEMPLATE="$(pveam available --section system | awk '/debian-13-standard/ {print $2}' | sort -V | tail -n1)"
[[ -n $TEMPLATE ]] || die "no debian-13-standard template listed by 'pveam available'"
if ! pveam list "$TEMPLATE_STORAGE" | grep -q "$TEMPLATE"; then
  pveam download "$TEMPLATE_STORAGE" "$TEMPLATE"
fi
echo "Using $TEMPLATE"

# ---------------------------------------------------------------- container
step "Creating CT $CTID"
pct create "$CTID" "$TEMPLATE_STORAGE:vztmpl/$TEMPLATE" \
  --hostname "$CT_HOSTNAME" --cores "$CORES" --memory "$MEMORY" --swap "$SWAP" \
  --rootfs "$STORAGE:$DISK_GB" --unprivileged 1 --features nesting=1 \
  --net0 "name=eth0,bridge=$BRIDGE,gw=$GATEWAY,ip=$CT_IP/$CT_CIDR,type=veth" \
  --nameserver "$DNS" --searchdomain "$SEARCHDOMAIN" \
  --onboot 1 --startup "order=$START_ORDER" --tags claude
pct start "$CTID"

step "Waiting for the container's network"
for _ in $(seq 1 30); do
  if pct exec "$CTID" -- getent hosts deb.debian.org >/dev/null 2>&1; then break; fi
  sleep 2
done
pct exec "$CTID" -- getent hosts deb.debian.org >/dev/null 2>&1 \
  || die "CT $CTID can't resolve deb.debian.org. Check DNS ($DNS) and the gateway, then rerun the inside steps by hand"

# ---------------------------------------------------------------- inside the container
step "Installing packages, the claude user, Claude Code and the service"
# Written to a file and pushed in (rather than piped to bash) so nothing that reads
# stdin, such as a dpkg config-file prompt, can swallow the rest of the script.
WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT
cat > "$WORKDIR/inside.sh" <<'INSIDE'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
APT_OPTS=(-yq -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)

apt-get update -q
apt-get full-upgrade "${APT_OPTS[@]}"
apt-get install "${APT_OPTS[@]}" curl ca-certificates git gh tmux ripgrep jq python3 python3-venv \
  build-essential unzip locales cron
if [ "$INSTALL_NODE" = 1 ]; then apt-get install "${APT_OPTS[@]}" nodejs npm; fi

sed -i 's/^# *en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen
locale-gen >/dev/null
update-locale LANG=en_US.UTF-8
timedatectl set-timezone "$CT_TIMEZONE" 2>/dev/null || ln -sf "/usr/share/zoneinfo/$CT_TIMEZONE" /etc/localtime

id claude >/dev/null 2>&1 || adduser --disabled-password --gecos "Claude Code" claude

# Everything in this file runs as the claude user (no sudo).
cat > /tmp/claude-user-setup.sh <<'AS_CLAUDE'
set -euo pipefail
curl -fsSL https://claude.ai/install.sh | bash
grep -q '.local/bin' ~/.bashrc || echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
mkdir -p ~/code ~/bin ~/.claude

if [ ! -f ~/.claude/settings.json ]; then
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
fi

cat > ~/bin/rc-loop.sh <<SH
#!/bin/bash
# Keeps Claude Code's Remote Control server running. Started inside tmux by claude-rc.service.
export PATH="\$HOME/.local/bin:\$PATH"
cd "\$HOME/code" || exit 1
while true; do
  claude remote-control --name "$RC_NAME"
  rc=\$?
  echo "\$(date -Is) remote-control exited with \$rc; restarting in 30 s" | tee -a "\$HOME/rc-restarts.log"
  sleep 30
done
SH
chmod +x ~/bin/rc-loop.sh

cat > ~/bin/finish-setup.sh <<SH
#!/bin/bash
# The interactive half of the setup: sign-ins and the first Remote Control run.
export PATH="\$HOME/.local/bin:\$PATH"
set -u

if env | grep -qE '^ANTHROPIC_(API_KEY|AUTH_TOKEN)=|^CLAUDE_CODE_OAUTH_TOKEN='; then
  echo "An ANTHROPIC_* or CLAUDE_CODE_OAUTH_TOKEN variable is set. Remote Control needs a claude.ai sign-in instead."
  echo "Remove it from ~/.bashrc or ~/.profile, log out and back in, then run this again."
  exit 1
fi

echo "== 1/4  Sign in to Claude =="
echo "Copy the URL it prints into a browser, sign in, then paste the code back here."
claude auth login || { echo "Sign-in failed. Run ~/bin/finish-setup.sh again."; exit 1; }
claude auth status --text

echo
echo "== 2/4  Git identity =="
if [ -z "\$(git config --global user.name || true)" ]; then
  read -rp "Name for git commits: " gname
  read -rp "Email for git commits (GitHub noreply address is fine): " gmail
  git config --global user.name "\$gname"
  git config --global user.email "\$gmail"
fi
git config --global init.defaultBranch main
echo "git: \$(git config --global user.name) <\$(git config --global user.email)>"

echo
echo "== 3/4  GitHub =="
if ! gh auth status >/dev/null 2>&1; then
  gh auth login --hostname github.com --git-protocol https --web
fi
gh auth setup-git

echo
echo "== 4/4  First Remote Control run =="
cat <<'TXT'
Claude will ask two one-time questions:
  Enable Remote Control? (y/n)  -> y
  Trust /home/claude/code? [y/N] -> y
Then open the Claude app -> Code. The server should show up with a green dot.
Start a session and ask it to run "hostname && pwd" to check it works.
When you're done, press Ctrl-C here, type exit twice, and on the Proxmox host run:
  pct exec $CTID -- systemctl enable --now claude-rc
TXT
read -rp "Press Enter to start Remote Control... "
cd "\$HOME/code"
exec claude remote-control --name "$RC_NAME"
SH
chmod +x ~/bin/finish-setup.sh
AS_CLAUDE
chmod 644 /tmp/claude-user-setup.sh
su - claude -c "env RC_NAME='$RC_NAME' CTID='$CTID' bash /tmp/claude-user-setup.sh" </dev/null
rm -f /tmp/claude-user-setup.sh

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
# Not enabled yet: the first run in finish-setup.sh has to answer two questions first.

if [ "$WEEKLY_RESTART" = 1 ]; then
  echo '15 4 * * 1 root systemctl is-enabled --quiet claude-rc && systemctl restart claude-rc' \
    > /etc/cron.d/claude-rc-restart
fi

echo "Claude Code version: $(su - claude -c '~/.local/bin/claude --version' </dev/null)"
INSIDE

pct push "$CTID" "$WORKDIR/inside.sh" /root/claude-lxc-inside.sh
pct exec "$CTID" -- env CT_TIMEZONE="$CT_TIMEZONE" INSTALL_NODE="$INSTALL_NODE" CTID="$CTID" \
  RC_NAME="$RC_NAME" WEEKLY_RESTART="$WEEKLY_RESTART" bash /root/claude-lxc-inside.sh </dev/null
pct exec "$CTID" -- rm -f /root/claude-lxc-inside.sh

# ---------------------------------------------------------------- next steps
cat <<EOF

============================================================================
CT $CTID is ready at $CT_IP. The rest needs you, about 5 minutes:

  pct enter $CTID
  su - claude
  ~/bin/finish-setup.sh        # Claude sign-in, git name, GitHub sign-in, first run
  # check the Claude app shows the server, then Ctrl-C, then:
  exit
  exit

Then, back on this host:

  pct exec $CTID -- systemctl enable --now claude-rc
  pct reboot $CTID             # optional: the green dot should come back by itself

Also add a DHCP reservation for $CT_IP on the router.
Guide: https://j3rmbadger.com/jerm_ai_experiments/#/guides/claude-code-remote-lxc
============================================================================
EOF
