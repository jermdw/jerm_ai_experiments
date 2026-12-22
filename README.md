# jerm_ai_experiments

[![GitHub Pages](https://img.shields.io/badge/docs-GitHub_Pages-blue?style=flat-square&logo=github)](https://j3rmbadger.com/jerm_ai_experiments/)
[![Jellyfin](https://img.shields.io/badge/Media%20Server-Jellyfin-purple?style=flat-square&logo=jellyfin)](guides/home-media-server.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg?style=flat-square)](LICENSE)

A collection of AI experiments, homelab setup guides, and technical walkthroughs.

> 🌐 **Interactive Documentation Site**: Read with custom navigation, dark mode, and search at [j3rmbadger.com/jerm_ai_experiments](https://j3rmbadger.com/jerm_ai_experiments/)

---

## 📚 Guides & Walkthroughs

### 🎬 [Home Media Server Guide (Jellyfin on Proxmox Edition)](guides/home-media-server.md)
Jellyfin in an unprivileged Proxmox LXC, with the library on a NAS and a trusted HTTPS name.
- **Hardware Acceleration**: Intel Quick Sync (QSV) codec support by CPU generation, and passing `/dev/dri/renderD128` into the LXC with `dev0`.
- **NAS Storage**: The host's NFS mount at `/mnt/media`, bind-mounted read-only into Jellyfin.
- **Library Updates**: Sonarr and Radarr notifying Jellyfin, since NFS doesn't send change events.
- **HTTPS**: `jellyfin.lab.seavy.dev` through Nginx Proxy Manager, with Websockets and known-proxy settings.
- **Jellyseerr**: Household requests at `requests.lab.seavy.dev`, wired to Jellyfin sign-in, Sonarr and Radarr.
- **Remote Access**: The Tailscale subnet router, with no open ports.
- **Maintenance & Troubleshooting**: Updates, LXC backups, disk space, and common transcoding and proxy problems.

### 🌐 [Home Network Local DNS Guide (seavy.dev Edition)](guides/home-network-local-dns.md)
Reach every homelab service by name (`pve.lab.seavy.dev`) with trusted HTTPS and no open ports.
- **Why not `.local`**: mDNS conflicts and better suffix choices (`home.arpa`, owned domains).
- **AdGuard Home**: Proxmox LXC install with wildcard DNS rewrites.
- **Nginx Proxy Manager**: Hostname-based routing to services on any port.
- **Wildcard TLS**: Let's Encrypt via Cloudflare DNS-01 challenge (required for HSTS-preloaded `.dev`).
- **Resilience**: Redundant DNS, split-horizon privacy, and common client gotchas.
- **Troubleshooting**: Fixing AdGuard rate-limit drops and the router ↔ AdGuard reverse-DNS loop, with diagnostic commands.
- **Maintenance**: Limiting AdGuard's query log retention so it can't fill the container disk.
- **AdGuard static IP**: Pinning AdGuard's address in Proxmox so DNS can't break if DHCP moves it, and how to spot it when it does.

### 📡 [Home Assistant Zigbee Guide (SONOFF Dongle Max Edition)](guides/home-assistant-zigbee.md)
Add a Zigbee network to Home Assistant with a network-attached coordinator instead of a USB stick.
- **Network coordinator**: SONOFF Dongle-M (EFR32MG24) over Ethernet, no USB passthrough into the Proxmox VM.
- **ZHA vs Zigbee2MQTT**: Trade-offs, plus the EZSP / `ember` settings for each.
- **Setup**: IP reservation, web console firmware updates, and the `socket://` connection to ZHA.
- **Building the mesh**: Placement, router-first pairing, and Zigbee vs Wi-Fi channels.
- **Backups & troubleshooting**: Radio migration, the single-TCP-connection limit, and reboot-after-mode-change fixes.
- **Bluetooth passthrough**: Using a mini PC's built-in Intel Bluetooth in the Home Assistant VM, the host-driver firmware conflict, and ESPHome Bluetooth proxies for range.

### 🧲 [Torrent Client Behind PIA VPN (qBittorrent + Gluetun Edition)](guides/torrent-client-pia-vpn.md)
Run qBittorrent with all of its traffic sent through Private Internet Access, with a kill switch and automatic port forwarding.
- **Client choice**: qBittorrent vs Transmission, Deluge, and rTorrent.
- **Gluetun**: Shared network namespace kill switch and healthcheck-gated startup.
- **PIA port forwarding**: Non-US regions, plus UP/DOWN commands that keep qBittorrent's listening port in sync.
- **Proxmox VE**: No-subscription apt repositories, plus an unprivileged Docker LXC with TUN passthrough, nesting, and UID-mapped bind mounts.
- **Troubleshooting**: Fixing PIA port-forwarding certificate errors caused by a stale Gluetun server list.
- **Verification**: Public IP, port, kill switch, and torrent IP leak tests.
- **Storage checks**: Media and LXC disk usage, resizing the LXC root disk, Proxmox thin-pool headroom, and a weekly `fstrim` cron job.
- **Moving media to a NAS**: An NFS share mounted at the same `/mnt/media` path, a hardlink-preserving copy, boot-order safety, and a read-only Jellyfin mount.
- **Sonarr, Radarr & Prowlarr**: Compose services, a single `/mnt/media:/data` mount for hardlinked imports, download client and indexer sync setup, adding indexers with optional FlareSolverr for Cloudflare-protected sites, and an end-to-end test.

### 💾 [Proxmox Backup & Recovery Guide (vzdump + PBS Edition)](guides/proxmox-backup-recovery.md)
Back up every LXC, the Home Assistant VM, and the Proxmox host's own config to the NAS nightly, and restore any of it.
- **What's covered**: Guests vs host config, and why bind-mounted media is never in a vzdump backup.
- **NAS backup storage**: A dedicated NFS share added as Proxmox storage, with the root-squash setting vzdump needs.
- **Nightly job**: Snapshot mode, ZSTD, retention, failure notifications, fleecing, and DNS-first start order.
- **Home Assistant**: Whole-VM backups plus Home Assistant's own backups to the NAS, and the QEMU guest agent for clean snapshots.
- **Host config**: A nightly tarball of `/etc`, `/root` and `/usr/local` for the setup from the other guides.
- **Restores**: Safe test restores next to the originals, single-file extraction, and a full host rebuild in order.
- **Proxmox Backup Server**: Where to run it, a least-privilege user, encryption keys, and verify jobs.
- **Off-site copy**: 3-2-1 options for the backup share.

### 🩺 [Homelab Monitoring & Self-Healing Guide (Gatus + autoheal + ntfy)](guides/homelab-monitoring.md)
Get phone alerts before you notice a problem, and let the VPN fix itself.
- **Self-healing**: qBittorrent health check plus autoheal (behind a restart-only socket proxy) restarts gluetun and qBittorrent when the tunnel dies, tested end to end.
- **Monitoring**: A Gatus LXC checks Jellyfin, Seerr, the *arr apps, the NAS, NPM, AdGuard, Home Assistant and Tailscale, with a status page at `status.lab.seavy.dev`.
- **NAS heartbeat**: The Proxmox host opens real media files as the apps' user IDs every 5 minutes, catching UGOS ACL refusals that a ping can't.
- **Alerts**: ntfy push notifications from Gatus, autoheal, Sonarr/Radarr Connect and Proxmox's notification system.

### 🤖 [Always-On Claude Code Guide (Proxmox LXC + Remote Control Edition)](guides/claude-code-remote-lxc.md)
Run Claude Code 24/7 in an unprivileged LXC and drive it from the Claude app or claude.ai/code while the MacBook is closed.
- **One-command setup**: `scripts/claude-lxc-setup.sh` builds the container from the Proxmox host shell, and a helper finishes the sign-ins.
- **Remote Control server mode**: Outbound HTTPS only, with no open ports, router changes or Tailscale routes.
- **Container setup**: Debian 13 LXC sizing, AdGuard DNS, start order, and a non-root `claude` user with no `sudo`.
- **Sign-in on a headless box**: claude.ai login over SSH, GitHub via `gh`, and the API-key and `setup-token` traps that block Remote Control.
- **Permissions**: An `acceptEdits` default with allow and deny rules suited to approving from a phone.
- **Always running**: A systemd unit that starts a tmux session with a restart loop, so the server survives reboots and network drops.
- **Troubleshooting & maintenance**: Workspace trust, expired sign-ins, memory, logs, and weekly restarts for updates.

### 🔌 [Desk Cable Management Guide (Under-Desk UPS Edition)](guides/desk-cable-management.md)
A clean, traceable desk setup built around an under-desk GoldenMate UPS that keeps the internet up during outages.
- **Layout**: Separate power and data paths, right-angle crossings, and a single cable "spine" to the floor.
- **UPS outlets**: Battery vs surge-only outlets, what belongs on each, and loads to keep off the UPS.
- **Routing**: Cable trays, mounted power bricks, fiber bend radius, and service loops for standing desks.
- **Labels**: Placement, flag vs wrap labels, naming by device, and a UPS outlet map.
- **Checklist**: Order of work and a final check, including an unplug test of the UPS.

### 🔋 [Closet UPS & Safe Shutdown Guide (NUT on Proxmox Edition)](guides/closet-ups-nut.md)
Move the NAS and the Proxmox host into a closet on their own UPS, and shut them down in the right order when the power goes out.
- **Picking a UPS**: Load sizing, pure sine wave and USB HID, and why no SNMP card is needed.
- **Closet setup**: Heat and airflow, battery outlets (switch included), and power-on-after-outage settings.
- **NUT on the Proxmox host**: `usbhid-ups` driver, network server on port 3493, and the NAS as a secondary client.
- **Ordered shutdown**: A 5-minute timer that stops guests, unmounts the `hard` NFS shares, then powers off the NAS and Proxmox, with ntfy alerts at each step.
- **Automatic recovery**: Having the UPS cut its outlets so everything reboots when the power returns.
- **Monitoring & tests**: Home Assistant NUT integration, a Gatus check, a closet temperature alert, and a pull-the-plug test plan.

### 🍅 [TC002 Pomodoro Timer (AWTRIX NG + Session + Home Assistant)](guides/tc002-pomodoro-timer.md)
A Pomodoro timer for the Ulanzi TC002 (`52×16`) with two-way macOS **Session (`stayinsession.com`)** sync, rotary knob controls, chimes, and Home Assistant MQTT integration.
- **Native Berry script**: [`scripts/awtrix-tc002-pomodoro.be`](scripts/awtrix-tc002-pomodoro.be) with tomato/coffee pixel art, overtime `+MM:SS` counting, cycle dots, progress bar, and Web UI `@config` settings.
- **macOS Session bridge**: [`scripts/session-awtrix-bridge.py`](scripts/session-awtrix-bridge.py) watches Session's live `RunningSession` plist over `launchd`, publishes retained state to MQTT, and translates TC002/HA commands into background `session:///` URLs.
- **Home Assistant MQTT Discovery**: Auto-creates state/remaining/completed sensors and start/skip/reset buttons with zero YAML, plus desk-light automation YAML.

### 🎵 [TC002 Spotify Now Playing (AWTRIX NG + Home Assistant)](guides/tc002-now-playing.md)
Show the artist and title of whatever is playing on your Spotify account on the Ulanzi TC002, with no extra container or script.
- **Home Assistant Spotify integration**: Your own Spotify developer app (Premium required since 2026) gives one `media_player` that follows any device on the account.
- **AWTRIX Hub blueprint**: Pushes a `now_playing` app with a fixed icon while music plays and clears it on pause, alongside the Pomodoro app.
- **Retiring the old LXC**, combining several players with a Universal Media Player, and why Spotify's 2026 token changes broke the old script.

### 🖼️ [Family Dashboard on a Photo Frame (Pastigio FRAME156 + photo-frame-dashboard)](guides/family-dashboard-photo-frame.md)
Turn a 15.6" Frameo photo frame into a family wall dashboard with live calendars, weather, chores, shopping and home controls.
- **Frame takeover**: Frameo's built-in ADB toggle, the shipped root `su`, a verified read-only eMMC backup, and disabling Frameo and the vendor OTA app (all undoable).
- **Kiosk**: Wes Bos's Home HQ WebView app as the Home screen, with the two-finger escape menu checked before anything is locked down.
- **Live data server**: [`projects/family-dashboard`](projects/family-dashboard/) serves the dashboard at `family.lab.seavy.dev` with Google Calendar (secret iCal), Open-Meteo weather, Home Assistant presence and controls, chores and shopping on HA to-do lists, and NAS photos. Tokens stay on the server.
- **Security & undo**: Closing Wi-Fi ADB, why the no-prompt root matters, and an undo table.

### 🧭 [Three Dashboards: Salon, Office and Kitchen](guides/three-dashboards-plan.md)
The plan for three wall screens with their own content, all served by the one family dashboard server.
- **One server, separate screens**: Each has its own address, layout, calendars and devices, on its own domain such as `salon.lab.seavy.dev`.
- **Order of work and open questions** for the salon frame, the office frame and the Skylight in the kitchen.

---

## 🧪 Projects

Side projects that live in their own repositories.

### ⚽ [Matchday: Multi-League Score Ticker for the Ulanzi TC002](https://github.com/jermdw/matchday)
An AWTRIX NG app that shows today's soccer scores from the leagues you follow, as a scrolling ticker or one game per page, and hides itself on days with no games.

---

## 🛠 Project Structure

```text
.
├── index.html                  # Docsify single-page documentation app for GitHub Pages
├── _sidebar.md                 # Navigation sidebar for Docsify
├── .nojekyll                   # Bypasses Jekyll processing for GitHub Pages
├── guides/
│   ├── home-media-server.md    # Jellyfin on Proxmox media server guide
│   ├── home-network-local-dns.md # Local DNS + reverse proxy + wildcard TLS guide
│   ├── home-assistant-zigbee.md  # Zigbee coordinator (SONOFF Dongle Max) + ZHA guide
│   ├── torrent-client-pia-vpn.md # qBittorrent + Gluetun + PIA VPN guide
│   ├── proxmox-backup-recovery.md # vzdump / PBS backups and restores for Proxmox
│   ├── homelab-monitoring.md      # Gatus + autoheal + ntfy monitoring and self-healing
│   ├── claude-code-remote-lxc.md  # Always-on Claude Code (Remote Control) in a Proxmox LXC
│   ├── desk-cable-management.md   # Under-desk UPS and cable routing
│   ├── closet-ups-nut.md          # Closet UPS + NUT ordered shutdown for the NAS and Proxmox
│   ├── tc002-pomodoro-timer.md    # Ulanzi TC002 Pomodoro timer (AWTRIX NG Berry + HA MQTT)
│   ├── tc002-now-playing.md       # Ulanzi TC002 Spotify now playing (HA Spotify + AWTRIX NG blueprint)
│   ├── family-dashboard-photo-frame.md # Pastigio FRAME156 photo frame as a family dashboard kiosk
│   ├── salon-dashboard.md         # Salon screen: privacy, calendar, A/C, lights, Spotify
│   └── three-dashboards-plan.md   # Plan for the salon, office and kitchen dashboards
├── projects/
│   └── family-dashboard/        # Live-data server for the photo-frame dashboard (Docker)
├── scripts/
│   ├── claude-lxc-setup.sh      # Creates the always-on Claude Code LXC (run on the Proxmox host)
│   ├── awtrix-tc002-pomodoro.be # AWTRIX NG Berry Pomodoro app for Ulanzi TC002 with Session/HA MQTT sync
│   └── session-awtrix-bridge.py # macOS two-way Session (stayinsession.com) <-> MQTT bridge daemon
└── prompts/                    # Experiment prompt archives
```
