# Homelab Monitoring & Self-Healing (Gatus + autoheal + ntfy)

Know about failures before you notice them, and let the routine ones fix themselves. This guide adds three things to the stack from the [Home Media Server](home-media-server.md), [Torrent Client + PIA VPN](torrent-client-pia-vpn.md) and [Local DNS](home-network-local-dns.md) guides:

1. **Self-healing:** Docker restarts the VPN container and qBittorrent when their health checks fail.
2. **Monitoring:** a small Gatus LXC checks every service each minute and shows a status page.
3. **Alerts:** your phone gets a push notification through ntfy, from Gatus, autoheal, Sonarr/Radarr and Proxmox.

**Why this exists:** the PIA tunnel once failed a TLS handshake, OpenVPN exited, and gluetun stayed *unhealthy* for over 24 hours. Docker shows "unhealthy" but never acts on it, and nothing was watching, so downloads silently stopped.

---

## Architecture Overview

```mermaid
flowchart LR
    subgraph Docker["Docker LXC (CT 101)"]
        Proxy["socket-proxy<br>(list + restart only)"]
        Heal["autoheal"]
        Gluetun["gluetun<br>healthcheck"]
        QBT["qBittorrent<br>healthcheck"]
        Arr["Sonarr / Radarr<br>Connect: ntfy"]
    end

    subgraph Mon["Monitor LXC (CT 106)"]
        Gatus["Gatus<br>status.lab.seavy.dev"]
        Scrutiny["Scrutiny + InfluxDB<br>scrutiny.lab.seavy.dev"]
    end

    PVE["Proxmox host<br>media-heartbeat cron<br>+ notifications"]
    Services["Jellyfin, Seerr, NAS,<br>NPM, AdGuard, HA, Tailscale"]
    Ntfy["ntfy.sh<br>(private topic)"]
    Phone["ntfy app<br>on your phone"]

    Heal --> Proxy -->|"restart unhealthy"| Gluetun & QBT
    Gatus -->|"checks every 1–5 min"| Services & QBT & Arr
    PVE -->|"heartbeat every 5 min"| Gatus
    NASC["NAS: Scrutiny collector"] & PVE -->|"SMART data daily"| Scrutiny
    Gatus -->|"health check"| Scrutiny
    Gatus & Heal & Arr & PVE & Scrutiny --> Ntfy --> Phone
```

| What | Where | Address |
|---|---|---|
| Gatus status page | CT 106 `monitor` | `https://status.lab.seavy.dev` (`192.168.87.159:8080`) |
| autoheal + socket-proxy | CT 101 Docker compose | none (no ports) |
| NAS file-access heartbeat | Proxmox host cron | `/usr/local/sbin/media-heartbeat` |
| Scrutiny drive health | CT 106 `/opt/scrutiny` | `https://scrutiny.lab.seavy.dev` (`192.168.87.159:8081`) |
| SMART collectors | Proxmox host cron, NAS Docker container | daily, push to Scrutiny |
| Alert channel | ntfy.sh | `https://ntfy.sh/<your-topic>` |

---

## 1. Pick the Alert Channel (ntfy)

[ntfy](https://ntfy.sh) is a free push service: anything that can make an HTTP POST can notify your phone. No account is needed. A **topic** name acts as the password, so make it long and random:

```bash
# On the Proxmox host: create and keep the topic out of any git repo
mkdir -p /root/monitoring
umask 077
echo "homelab-$(tr -dc 'a-z0-9' </dev/urandom | head -c 24)" > /root/monitoring/ntfy-topic
cat /root/monitoring/ntfy-topic

# Send a test
curl -H "Title: Homelab alerts connected" -d "It works" "https://ntfy.sh/$(cat /root/monitoring/ntfy-topic)"
```

On your phone, install the **ntfy** app, tap **+**, and subscribe to that topic.

> **Privacy:** alert text (service names and short status messages) passes through the public ntfy.sh server. Keep secrets, IPs and log lines out of alert messages. If you want everything in-house, self-host ntfy later and change one URL in each tool.

---

## 2. Self-Healing for the VPN Pair

### Why gluetun's own retry wasn't enough

- gluetun has a built-in health check and `HEALTH_RESTART_VPN=on` (the default), which restarts OpenVPN *inside* the container. After a fatal TLS error, OpenVPN can exit for good, and the internal retry doesn't bring it back.
- Docker's `restart: unless-stopped` only restarts containers that **exit**. An *unhealthy* container keeps running forever.
- qBittorrent uses `network_mode: "service:gluetun"`. When gluetun restarts, qBittorrent stays attached to the **old, dead** network and must be restarted too.

### The fix

1. A **health check on qBittorrent** that tests real internet through the tunnel, plus its Web UI.
2. **autoheal** restarts any container labelled `autoheal=true` when it turns unhealthy. gluetun restarts first, then qBittorrent's check fails and it restarts onto the new network.
3. autoheal talks to Docker through a **socket proxy** that only allows listing and restarting containers, never creating, deleting or exec.
4. More **PIA port-forwarding regions**, so a reconnect can land on a working server.

Changes to `/root/torrent/docker-compose.yml` in the Docker LXC:

```yaml
  gluetun:
    # ...existing settings...
    environment:
      # ...
      - SERVER_REGIONS=CA Toronto,CA Montreal,CA Ontario,CA Vancouver   # all support port forwarding
    labels:
      - autoheal=true          # restarted by autoheal when unhealthy
    restart: unless-stopped

  qbittorrent:
    # ...existing settings...
    healthcheck:               # unhealthy when the VPN tunnel has no internet or the Web UI is down
      test: ["CMD-SHELL", "curl -fsS --max-time 10 -o /dev/null https://www.cloudflare.com/cdn-cgi/trace && curl -fsS --max-time 5 -o /dev/null http://localhost:8080/api/v2/app/version"]
      interval: 60s
      timeout: 20s
      retries: 3
      start_period: 120s
    labels:
      - autoheal=true
    restart: unless-stopped

  socket-proxy:                # Docker API for autoheal: list containers + restart only
    image: lscr.io/linuxserver/socket-proxy:latest
    container_name: socket-proxy
    environment:
      - CONTAINERS=1
      - POST=1
      - ALLOW_RESTARTS=1
      - LOG_LEVEL=warning
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
    read_only: true
    tmpfs:
      - /run
    restart: unless-stopped

  autoheal:                    # restarts containers labelled autoheal=true when their healthcheck fails
    image: willfarrell/autoheal:latest
    container_name: autoheal
    depends_on:
      - socket-proxy
    environment:
      - DOCKER_SOCK=tcp://socket-proxy:2375
      - AUTOHEAL_CONTAINER_LABEL=autoheal
      - AUTOHEAL_INTERVAL=30
      - AUTOHEAL_START_PERIOD=300
      - AUTOHEAL_DEFAULT_STOP_TIMEOUT=20
      - WEBHOOK_URL=https://ntfy.sh/<your-topic>
      - TZ=America/New_York
    restart: unless-stopped
```

Find PIA regions that support port forwarding in gluetun's server list:

```bash
python3 -c "
import json; d=json.load(open('/root/torrent/gluetun/servers/private internet access.json'))
print(sorted({s['region'] for s in d['servers'] if s.get('port_forward')}))"
```

Apply:

```bash
cd /root/torrent
docker compose pull gluetun socket-proxy autoheal
docker compose up -d
docker compose ps      # gluetun, qbittorrent and autoheal should show (healthy)
```

> **Why the localhost check works:** inside the shared network namespace, `localhost:8080` is qBittorrent's Web UI, and qBittorrent skips authentication for localhost. The Cloudflare trace URL is tiny and only reachable when the tunnel works, because gluetun's firewall blocks everything else.

### Test it: break the VPN on purpose

Wait 5 minutes after startup (autoheal's grace period), then drop all outbound traffic inside gluetun:

```bash
docker exec gluetun iptables -I OUTPUT 1 ! -o lo -j DROP
docker logs -f autoheal
```

What happened on this stack:

| Time | Event |
|---|---|
| 12:09:16 | Firewall rule added; tunnel dead |
| 12:10:41 | gluetun unhealthy → autoheal restarts it (the restart also wipes the test rule) |
| 12:12:11 | qBittorrent unhealthy (stuck on the old network) → autoheal restarts it |
| 12:12:32 | Both healthy, qBittorrent `connected`; two ntfy alerts sent |

About **3 minutes** from failure to full recovery, with no human involved.

> **Known limit:** autoheal has no restart cap. If the VPN is down for a reason a restart can't fix (PIA outage, expired credentials), it keeps restarting every few minutes. Gatus (next section) alerts after a few failures so you know to step in.

### Watch the watcher

**What went wrong (December 2026):** autoheal itself crashed on Dec 5, during the CT 101 memory crunch. Docker's `unless-stopped` policy couldn't bring it back: a crashed container can leave its runtime folder behind in `/run/containerd/…/moby/<container-id>`, and every restart then fails with `failed to create task … file exists`. Nothing noticed. Two days later the VPN pair broke, and with no autoheal it **stayed down for about 2.5 days**. Gatus sent exactly one alert.

Two fixes:

1. **A watchdog in CT 101**, run by cron every 5 minutes. If autoheal isn't running, it starts it. If that's blocked by a stale runtime folder, it removes the folder (only when the old process is gone) and recreates the container, which gets a new ID. You get an ntfy message either way.
2. **A heartbeat to Gatus.** Every run reports in, so if the watchdog can't restart autoheal, or the watchdog, cron, Docker or the whole LXC stops, Gatus alerts after 15 minutes of silence.

`/usr/local/sbin/autoheal-watchdog` (mode `755`) in CT 101:

```sh
#!/bin/sh
# Watchdog for autoheal (the container that restarts unhealthy gluetun/qBittorrent).
# Runs from cron every 5 minutes inside the Docker LXC (CT 101).
#  - autoheal not running -> recreate it (clearing a stale containerd task dir if that's what blocks it)
#    and send an ntfy message.
#  - Pushes a heartbeat to Gatus either way, so a dead watchdog (or dead LXC) also alerts.
COMPOSE_DIR=/root/torrent
GATUS=http://192.168.87.159:8080
KEY=downloads_docker-self-healing
TOKEN=$(cat /root/monitoring/heartbeat-token)
TOPIC=$(cat /root/monitoring/ntfy-topic)

report() { curl -s -m 10 -o /dev/null -X POST -H "Authorization: Bearer $TOKEN" \
  "$GATUS/api/v1/endpoints/$KEY/external?success=$1&error=$(echo "$2" | sed 's/ /%20/g')"; }
notify() { curl -s -m 10 -o /dev/null -H "Title: autoheal watchdog" -H "Tags: $2" -d "$1" "https://ntfy.sh/$TOPIC"; }
running() { [ "$(docker inspect -f '{{.State.Running}}' autoheal 2>/dev/null)" = "true" ]; }

if ! timeout 30 docker info >/dev/null 2>&1; then
  report false "Docker daemon not responding in CT 101"; exit
fi

if running; then report true ""; exit; fi

state=$(docker inspect -f '{{.State.Status}} exit={{.State.ExitCode}} {{.State.Error}}' autoheal 2>&1 | cut -c1-200)
cd "$COMPOSE_DIR" || exit 1
out=$(docker compose up -d autoheal 2>&1)
if ! running && echo "$out" | grep -q 'file exists'; then
  # Stale runtime dir left behind by a crash blocks this container ID; a fresh container gets a new ID.
  id=$(docker inspect -f '{{.Id}}' autoheal 2>/dev/null)
  dir=/run/containerd/io.containerd.runtime.v2.task/moby/$id
  pid=$(cat "$dir/init.pid" 2>/dev/null)
  if [ -n "$id" ] && [ -d "$dir" ] && ! kill -0 "${pid:-0}" 2>/dev/null; then rm -rf "$dir"; fi
  out=$(docker compose up -d --force-recreate autoheal 2>&1)
fi
sleep 5

if running; then
  notify "autoheal was down ($state). Watchdog restarted it." "wrench"
  logger -t autoheal-watchdog "restarted autoheal (was: $state)"
  report true ""
else
  notify "autoheal is down and the watchdog could NOT restart it: $(echo "$out" | tail -1 | cut -c1-200)" "rotating_light"
  logger -t autoheal-watchdog "restart failed: $out"
  report false "autoheal down, restart failed"
fi
```

```bash
# In CT 101. Same token and topic as the Proxmox heartbeat (mode 600).
mkdir -p /root/monitoring
#   /root/monitoring/heartbeat-token   = HEARTBEAT_TOKEN from /opt/gatus/.env on CT 106
#   /root/monitoring/ntfy-topic        = your ntfy topic
echo "*/5 * * * * root /usr/local/sbin/autoheal-watchdog" > /etc/cron.d/autoheal-watchdog
/usr/local/sbin/autoheal-watchdog
```

The matching Gatus external endpoint, under `external-endpoints:` (it alerts on the **first** missed or failed report):

```yaml
  - name: docker self-healing
    group: downloads
    token: "${HEARTBEAT_TOKEN}"
    heartbeat:
      interval: 15m
    alerts: [{type: ntfy, failure-threshold: 1, success-threshold: 1, description: "autoheal is down and the CT 101 watchdog could not restart it, or the watchdog stopped reporting"}]
```

**Test:** `docker stop autoheal`, then run the watchdog by hand. On this stack it was back to `Up (healthy)` within 5 seconds, logged `restarted autoheal (was: exited exit=139)` to `journalctl -t autoheal-watchdog`, and sent the ntfy message.

---

## 3. Gatus Monitoring LXC

[Gatus](https://github.com/TwiN/gatus) checks endpoints on a schedule and alerts when conditions fail. Its whole setup is one YAML file, so it can be rebuilt or versioned easily. It runs in **its own LXC**, so a dead Docker LXC or NAS can't take the monitor down with it.

### Create the LXC

On the Proxmox host:

```bash
pct create 106 local:vztmpl/debian-13-standard_13.6-1_amd64.tar.zst \
  --hostname monitor --cores 1 --memory 1024 --swap 512 --rootfs local-lvm:8 \
  --net0 name=eth0,bridge=vmbr0,ip=192.168.87.159/24,gw=192.168.87.1 \
  --nameserver 192.168.87.157 --searchdomain lab.seavy.dev \
  --unprivileged 1 --features nesting=1,keyctl=1 --onboot 1 \
  --timezone America/New_York --tags monitoring
pct start 106
pct exec 106 -- sh -c "apt-get update && apt-get install -y docker.io docker-compose curl"
```

### Compose and secrets

`/opt/gatus/docker-compose.yml`:

```yaml
services:
  gatus:
    image: ghcr.io/twin/gatus:stable
    container_name: gatus
    env_file: .env
    ports:
      - 8080:8080
    volumes:
      - ./config:/config:ro
      - ./data:/data
    cap_add:
      - NET_RAW        # ICMP checks
    restart: unless-stopped
```

`/opt/gatus/.env` (mode `600`). Gatus substitutes `${VAR}` in its config:

```bash
NTFY_TOPIC=<your-topic>
HEARTBEAT_TOKEN=<openssl rand -hex 24>
TZ=America/New_York
```

### Checks

`/opt/gatus/config/config.yaml`: each check alerts after 3 failures in a row, **repeats the alert every 6 hours** while it stays down, and sends an "all clear" after 2 successes.

```yaml
storage:
  type: sqlite
  path: /data/data.db

ui:
  title: Homelab status
  header: Homelab status

alerting:
  ntfy:
    url: https://ntfy.sh
    topic: "${NTFY_TOPIC}"
    priority: 4
    default-alert:
      enabled: true
      failure-threshold: 3
      success-threshold: 2
      send-on-resolved: true
      minimum-reminder-interval: 6h   # keep nagging while something stays down

endpoints:
  # --- Media ---
  - name: Jellyfin
    group: media
    url: http://192.168.87.161:8096/health
    interval: 1m
    conditions: ["[STATUS] == 200", "[BODY] == Healthy"]
    alerts: [{type: ntfy}]
  - name: Seerr
    group: media
    url: http://192.168.87.206:5055/api/v1/status
    interval: 1m
    conditions: ["[STATUS] == 200"]
    alerts: [{type: ntfy}]

  # --- Downloads ---
  - name: qBittorrent VPN connection
    group: downloads
    url: http://192.168.87.206:8080/api/v2/transfer/info
    interval: 2m
    conditions: ["[STATUS] == 200", "[BODY].connection_status == connected"]
    alerts: [{type: ntfy, failure-threshold: 5, description: "qBittorrent has no VPN connection (gluetun)"}]
  - name: Sonarr
    group: downloads
    url: http://192.168.87.206:8989/ping
    interval: 1m
    conditions: ["[STATUS] == 200"]
    alerts: [{type: ntfy}]
  - name: Radarr
    group: downloads
    url: http://192.168.87.206:7878/ping
    interval: 1m
    conditions: ["[STATUS] == 200"]
    alerts: [{type: ntfy}]
  - name: Prowlarr
    group: downloads
    url: http://192.168.87.206:9696/ping
    interval: 1m
    conditions: ["[STATUS] == 200"]
    alerts: [{type: ntfy}]

  # --- Storage ---
  - name: NAS reachable
    group: storage
    url: icmp://192.168.87.165
    interval: 1m
    conditions: ["[CONNECTED] == true"]
    alerts: [{type: ntfy}]
  - name: NAS web UI
    group: storage
    url: http://192.168.87.165:9999/
    interval: 5m
    client: {timeout: 15s}
    conditions: ["[STATUS] < 400"]
    alerts: [{type: ntfy}]

  # --- Network & infrastructure ---
  - name: Lab HTTPS (NPM + certificate)
    group: infrastructure
    url: https://jellyfin.lab.seavy.dev/health
    interval: 5m
    conditions: ["[STATUS] == 200", "[CERTIFICATE_EXPIRATION] > 168h"]
    alerts: [{type: ntfy, description: "NPM down or the *.lab certificate expires within 7 days"}]
  - name: AdGuard DNS answers lab names
    group: infrastructure
    url: 192.168.87.157
    dns:
      query-name: seerr.lab.seavy.dev
      query-type: A
    interval: 2m
    conditions: ["[DNS_RCODE] == NOERROR", "[BODY] == 192.168.87.158"]
    alerts: [{type: ntfy}]
  - name: Proxmox
    group: infrastructure
    url: https://192.168.87.151:8006/
    interval: 2m
    client: {insecure: true}
    conditions: ["[STATUS] == 200"]
    alerts: [{type: ntfy}]
  - name: Home Assistant
    group: infrastructure
    url: https://ha.lab.seavy.dev/
    interval: 2m
    conditions: ["[STATUS] == 200"]
    alerts: [{type: ntfy}]
  - name: Tailscale router
    group: infrastructure
    url: icmp://192.168.87.164
    interval: 2m
    conditions: ["[CONNECTED] == true"]
    alerts: [{type: ntfy}]

# Pushed from the Proxmox host every 5 minutes (section 4).
external-endpoints:
  - name: media files readable
    group: storage
    token: "${HEARTBEAT_TOKEN}"
    heartbeat:
      interval: 15m
    alerts: [{type: ntfy, failure-threshold: 2, success-threshold: 1, description: "Apps can't open files on the NAS (NFS/ACL), or the Proxmox heartbeat stopped"}]
```

Start it and confirm every check passes:

```bash
cd /opt/gatus && docker compose up -d
curl -s localhost:8080/api/v1/endpoints/statuses | python3 -c "
import sys,json; [print(e['group'], e['name'], e['results'][-1]['success']) for e in json.load(sys.stdin)]"
```

Then add `status.lab.seavy.dev` → `192.168.87.159:8080` in Nginx Proxy Manager, with the wildcard certificate and **Force SSL**. The `*.lab` wildcard DNS and the Tailscale route to NPM already cover it ([Local DNS guide](home-network-local-dns.md)).

> **Why reminders:** a single alert is easy to miss. During the December outage one message arrived at 7:37 PM and nothing followed for 2.5 days. `minimum-reminder-interval` (Gatus 5.x) re-sends the alert while the check is still failing. It can't be lower than `5m`.

> **Every Tailscale member can see the status page.** It shows service names and up/down states only, no secrets. Add an NPM access list if you'd rather keep it to yourself.

---

## 4. Heartbeat: Can the Apps Actually Open Media Files?

"Is the NAS up?" isn't enough. UGOS can stay reachable while refusing file opens for the apps' user IDs (see the [Media Server guide](home-media-server.md#_3-media-storage-the-nas-mount) and [Torrent guide §12](torrent-client-pia-vpn.md#move-media-to-a-nas-nfs)). That's when Jellyfin shows **Playback failed due to a fatal player error**. The Proxmox host tests exactly that, as the real user IDs, and pushes the result to Gatus:

`/usr/local/sbin/media-heartbeat` (mode `755`). It also **heals** one failure on its own: a permission denial that got stuck in the Proxmox NFS cache (see below).

```bash
#!/bin/bash
# Heartbeat to Gatus: can the media apps actually open files on the NAS?
# Every run (cron, every 5 min): opens 10 random media files as the app UID (101000)
# and Jellyfin's UID (100107, primary gid 101000).
# Hourly (minute < 5): opens EVERY library video as Jellyfin's UID.
#
# Self-heal: the NFS client caches "permission denied" per user until the file changes,
# so a refusal the NAS hands out under load (e.g. during a RAID reshape) can stick forever.
# On any refusal we evict the inode cache (drop_caches=2, at most every 10 min) and retry.
# Only refusals that survive the retry count against the heartbeat.
GATUS=http://192.168.87.159:8080
KEY=storage_media-files-readable
TOKEN=$(cat /root/monitoring/heartbeat-token)
TOPIC=$(cat /root/monitoring/ntfy-topic)
STAMP=/run/media-heartbeat.lastdrop
JF=100107:101000
APP=101000:101000

report() { curl -s -m 10 -o /dev/null -X POST -H "Authorization: Bearer $TOKEN" \
  "$GATUS/api/v1/endpoints/$KEY/external?success=$1&error=$(echo "$2" | sed 's/ /%20/g')"; }
notify() { curl -s -m 10 -o /dev/null -H "Title: NAS media access" -H "Priority: low" \
  -H "Tags: broom" -d "$1" "https://ntfy.sh/$TOPIC"; }

# can_open UID:GID < list  -> prints the files that could not be opened
can_open() {
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    timeout 15 setpriv --reuid="${1%:*}" --regid="${1#*:}" --clear-groups \
      dd if="$f" of=/dev/null bs=4k count=1 status=none 2>/dev/null || printf '%s\n' "$f"
  done
}

if ! timeout 20 mountpoint -q /mnt/media || ! timeout 20 ls /mnt/media/movies >/dev/null 2>&1; then
  report false "/mnt/media not mounted or not responding"; exit
fi

all=$(timeout 120 find /mnt/media/movies /mnt/media/tv -type f \( -name '*.mkv' -o -name '*.mp4' -o -name '*.m4v' -o -name '*.avi' \) 2>/dev/null)
sample=$(printf '%s\n' "$all" | shuf -n 10)
n=20
fails=$( { printf '%s\n' "$sample" | can_open $APP; printf '%s\n' "$sample" | can_open $JF; } | sort -u)

# Hourly full sweep as Jellyfin's UID
if [ "$(date +%M)" -lt 5 ] || [ -n "$FULL" ]; then
  fails=$(printf '%s\n%s\n' "$fails" "$(printf '%s\n' "$all" | can_open $JF)" | sed '/^$/d' | sort -u)
  n=$(( n + $(printf '%s\n' "$all" | grep -c .) ))
fi

before=$(printf '%s\n' "$fails" | grep -c .)
if [ "$before" -gt 0 ]; then
  last=$(cat "$STAMP" 2>/dev/null || echo 0)
  if [ $(( $(date +%s) - last )) -ge 600 ]; then
    sync; echo 2 > /proc/sys/vm/drop_caches; date +%s > "$STAMP"
    sleep 2
    fails=$( { printf '%s\n' "$fails" | can_open $APP; printf '%s\n' "$fails" | can_open $JF; } | sort -u)
    after=$(printf '%s\n' "$fails" | grep -c .)
    cleared=$(( before - after ))
    [ "$cleared" -gt 0 ] && notify "Cleared $cleared stuck permission denial(s) on /mnt/media by flushing the NFS inode cache. Still failing: $after."
    logger -t media-heartbeat "refused=$before cleared=$cleared still_failing=$after"
  fi
fi

bad=$(printf '%s\n' "$fails" | grep -c .)
if [ "$bad" -gt 2 ]; then report false "$bad of $n file opens refused by the NAS"; else report true ""; fi
```

```bash
# Same token as HEARTBEAT_TOKEN in /opt/gatus/.env
umask 077; echo "<token>" > /root/monitoring/heartbeat-token
echo "*/5 * * * * root /usr/local/sbin/media-heartbeat" > /etc/cron.d/media-heartbeat
/usr/local/sbin/media-heartbeat     # first run; takes a few seconds
FULL=1 /usr/local/sbin/media-heartbeat   # force the full-library sweep
```

The external endpoint's key is `<group>_<name>`, with spaces turned into dashes: `storage_media-files-readable`. Gatus alerts when the host reports a failure **or** when no report arrives for 15 minutes, which covers a dead Proxmox cron too.

> **Expect alerts during a RAID reshape.** While the NAS rebuilds its array, UGOS refuses some file opens under load. The heartbeat will (correctly) report it. Retrying playback usually works.

### Stuck denials and the self-heal

After the December 2026 RAID1→RAID5 reshape, 20 of 1,400 videos (most of the Curious George episodes) **still** wouldn't play days later, even with the NAS idle. The files and their UGOS ACLs were identical to working ones. The cause was on the client side:

- The Linux NFS client caches **"can this user open this file?" answers per user**. It only throws them out when the file's attributes change (or the inode is evicted).
- Finished videos never change. So a refusal the NAS handed out once under reshape load was cached **indefinitely** for Jellyfin's and the apps' user IDs.
- Root kept working the whole time (`no_root_squash` skips that check), which hides the problem if you test as root.

The fix is to evict the inode cache on the Proxmox host. That's harmless: it only drops unused directory and inode entries, not file data:

```bash
sync; echo 2 > /proc/sys/vm/drop_caches
```

The heartbeat does this automatically. Whenever any open is refused (the 5-minute sample or the hourly full sweep), it flushes the cache at most once every 10 minutes and retries just the failed files. Anything it clears shows up as a low-priority ntfy message (*Cleared N stuck permission denial(s)…*) and in `journalctl -t media-heartbeat`. Only refusals that survive the retry count against the Gatus check.

> **Test as the real identity.** The Jellyfin service runs as `jellyfin` with `Group=media` (gid 1000 → host 101000). The UGOS NFS server only honors the **primary** group, so `su jellyfin` (primary group `jellyfin`) is denied everything. Use `setpriv --reuid=107 --regid=1000 --init-groups …` inside CT 100, or `setpriv --reuid=100107 --regid=101000 --clear-groups …` on the host.

---

## 5. Built-in Alerts: Sonarr, Radarr and Proxmox

### Sonarr and Radarr

In each app: **Settings → Connect → + → ntfy**:

| Field | Value |
|---|---|
| Server URL | `https://ntfy.sh` |
| Topics | `<your-topic>` |
| Priority | High |
| Notification triggers | **On Health Issue** and **On Health Restored** only |
| Include Health Warnings | Off |

Health errors include **Unable to communicate with download client** (qBittorrent down) and **Missing root folder** (NAS mount problems), so these fire for exactly the failures that matter. Click **Test**, then **Save**.

### Proxmox

Proxmox VE 8.1+ has a notification system with a **webhook** target. Run on the host:

```bash
b(){ printf %s "$1" | base64 -w0; }
pvesh create /cluster/notifications/endpoints/webhook --name ntfy --method post \
  --url "https://ntfy.sh/{{ secrets.topic }}" \
  --body "$(b "{{ message }}")" \
  --header "name=Title,value=$(b "Proxmox: {{ title }}")" \
  --header "name=Tags,value=$(b "computer")" \
  --secret "name=topic,value=$(b "$(cat /root/monitoring/ntfy-topic)")"
pvesh create /cluster/notifications/matchers --name ntfy-warnings --target ntfy --match-severity "warning,error"
pvesh create /cluster/notifications/targets/ntfy/test
```

Failed backups ([Backup guide](proxmox-backup-recovery.md)), replication or fencing errors now reach your phone. The default `mail-to-root` route stays as it was.

---

## 6. Drive Health: Scrutiny

Gatus tells you a service is down; it can't tell you a disk is *about to* fail. [Scrutiny](https://github.com/AnalogJ/scrutiny) records every drive's SMART attributes each day, compares them against failure rates from Backblaze's drive statistics, and alerts on the trend. That matters here: the NAS runs **used enterprise drives** (the HGSTs have ~57,000 power-on hours) in a RAID5 that survives only one failure.

It's hub-and-spoke:

- **Hub** (web UI, API, InfluxDB history) runs on the monitor LXC next to Gatus.
- **Collectors** run wherever the disks are: the Proxmox host and the NAS. Each runs `smartctl` once a day and pushes the results to the hub. The NAS never has to accept connections.

> **Sizing.** InfluxDB needs more room than Gatus alone. CT 106 was grown to **1 GB RAM / 512 MB swap / 8 GB disk**: `pct set 106 -memory 1024 -swap 512 && pct resize 106 rootfs 8G` (both apply live).

### Hub on CT 106

`/opt/scrutiny/docker-compose.yml`:

```yaml
services:
  influxdb:
    image: influxdb:2.8
    restart: unless-stopped
    volumes:
      - ./influxdb:/var/lib/influxdb2
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8086/health"]
      interval: 30s
      timeout: 10s
      retries: 20
      start_period: 20s

  web:
    image: ghcr.io/analogj/scrutiny:v0.10.0-web
    restart: unless-stopped
    ports:
      - "8081:8080"   # Gatus already uses 8080 on this LXC
    volumes:
      - ./config:/opt/scrutiny/config
    environment:
      SCRUTINY_WEB_INFLUXDB_HOST: influxdb
      TZ: America/New_York
    depends_on:
      influxdb:
        condition: service_healthy
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8080/api/health"]
      interval: 30s
      timeout: 10s
      retries: 20
      start_period: 20s
```

InfluxDB isn't published on a port; only the web container talks to it. `/opt/scrutiny/config/scrutiny.yaml` (mode `600`, since it holds the ntfy topic):

```yaml
version: 1
web:
  listen: {port: 8080, host: 0.0.0.0, basepath: ''}
  database: {location: /opt/scrutiny/config/scrutiny.db}
  src: {frontend: {path: /opt/scrutiny/web}}
  influxdb: {host: influxdb, port: 8086, retention_policy: true}
log: {file: '', level: INFO}
notify:
  on_missed_upload: true     # alert if a collector stops reporting...
  upload_period: 24h         # ...for more than ~26 h (10% grace)
  on_smartctl_error: true
  urls:
    - "ntfy://ntfy.sh/<your-topic>?title=Scrutiny%20drive%20alert&tags=floppy_disk&priority=high"
```

```bash
cd /opt/scrutiny && docker compose up -d
curl -s localhost:8081/api/health                  # {"success":true}
curl -s -X POST localhost:8081/api/health/notify   # sends a test ntfy message
```

NPM proxy host `scrutiny.lab.seavy.dev` → `http://192.168.87.159:8081` (the `*.lab` wildcard in AdGuard already points at NPM). Gatus watches the hub itself:

```yaml
  - name: Scrutiny (drive health)
    group: storage
    url: http://192.168.87.159:8081/api/health
    interval: 5m
    conditions: ["[STATUS] == 200", "[BODY].success == true"]
    alerts: [{type: ntfy}]
```

### Collector on the Proxmox host

The host has one disk (the boot SSD). Use the release binary, and check it against the SHA-256 digest GitHub lists for the asset:

```bash
curl -fsSL -o /tmp/scrutiny-collector-metrics \
  https://github.com/AnalogJ/scrutiny/releases/download/v0.10.0/scrutiny-collector-metrics-linux-amd64
sha256sum /tmp/scrutiny-collector-metrics   # must match the release page
install -m 755 /tmp/scrutiny-collector-metrics /usr/local/bin/
```

`/etc/scrutiny/collector.yaml`:

```yaml
version: 1
host:
  id: pve
api:
  endpoint: http://192.168.87.159:8081
devices:
  # The boot SSD doesn't support the SCT temperature log (part of --xall): smartctl exits 4 and
  # Scrutiny would raise a smartctl-error alert every run. Everything else in --xall works.
  - device: /dev/sda
    type: sat
    commands:
      metrics_smart_args: "--all -l xerror -l xselftest -l devstat -l sataphy -l ssd --json -T permissive"
```

```bash
echo "15 3 * * * root /usr/local/bin/scrutiny-collector-metrics run --config /etc/scrutiny/collector.yaml >/var/log/scrutiny-collector.log 2>&1" \
  > /etc/cron.d/scrutiny-collector
/usr/local/bin/scrutiny-collector-metrics run --config /etc/scrutiny/collector.yaml   # first run
```

> **Check `smartctl`'s exit code on each new disk.** Run `smartctl --xall /dev/sdX; echo $?`. Anything other than `0` turns into a daily false alarm. Find the failing log by trying each `-l` option on its own, then drop it as above.

### Collector on the NAS

UGOS only lets root use Docker, so run this once over SSH (it prompts for your NAS password). The container then shows up in the UGOS **Docker** app and restarts with the NAS:

```bash
ssh -t <nas-user>@192.168.87.165 'sudo docker run -d --name scrutiny-collector --restart unless-stopped \
  --cap-add SYS_RAWIO -v /run/udev:/run/udev:ro \
  --device /dev/sda --device /dev/sdb --device /dev/sdc --device /dev/sdd \
  -e COLLECTOR_API_ENDPOINT=http://192.168.87.159:8081 -e COLLECTOR_HOST_ID=nas \
  -e COLLECTOR_CRON_SCHEDULE="30 3 * * *" -e COLLECTOR_RUN_STARTUP=true -e TZ=America/New_York \
  ghcr.io/analogj/scrutiny:v0.10.0-collector'
```

`COLLECTOR_RUN_STARTUP=true` uploads right away, so the drives appear in the dashboard within a minute. After that it runs daily at 03:30. A drive added later needs another `--device`: remove the container (`sudo docker rm -f scrutiny-collector`) and run the command again.

### Reading the dashboard

- **Passed / Failed** per drive comes from two checks: the drive's own SMART verdict, and Scrutiny comparing critical attributes against Backblaze failure rates. Under **Settings**, *Device status – thresholds* chooses which one triggers a failure (*Both* is the sensible default).
- The attributes that matter most on spinning disks are **5** (reallocated sectors), **197** (pending sectors), **198** (offline uncorrectable) and **199** (UDMA CRC errors, usually a cable or bay). Any of them **rising** is the signal to order a replacement, even if the drive still says *Passed*.
- Give each drive a friendly name (its bay, e.g. *Bay 3: sdc*) in its device settings, so alerts say which bay to pull.

---

## 7. What Gets Caught

| Failure | Detected by | Auto-fixed? |
|---|---|---|
| VPN tunnel dies (gluetun unhealthy) | gluetun healthcheck, Gatus "qBittorrent VPN connection" | **Yes**: autoheal restarts gluetun, then qBittorrent |
| qBittorrent stuck on a dead network | qBittorrent healthcheck | **Yes**: autoheal |
| autoheal itself stopped (crash, stale runtime dir) | CT 101 watchdog, Gatus "docker self-healing" heartbeat | **Yes**: watchdog restarts it; alert if it can't |
| Anything still failing hours later | Gatus reminders | No, repeats the alert every 6 h |
| Jellyfin, Seerr, *arr app down | Gatus | No, alert only |
| Apps can't reach qBittorrent / root folder missing | Sonarr/Radarr Connect | No, alert only |
| NAS refusing file opens (UGOS ACL) | Proxmox heartbeat | No, alert only |
| Refusal stuck in the NFS client cache | Proxmox heartbeat (hourly full sweep) | **Yes**: flushes the inode cache, low-priority ntfy |
| NAS, Proxmox, HA, Tailscale router offline | Gatus | No, alert only |
| DNS (AdGuard) or NPM broken, cert expiring | Gatus | No, alert only |
| Backup job failed | Proxmox notifications | No, alert only |
| Drive SMART failure or degrading attributes | Scrutiny | No, alert only (replace the drive) |
| A drive or host stops reporting SMART data | Scrutiny (missed upload after 24h) | No, alert only |
| Proxmox host or heartbeat cron dead | Gatus (heartbeat goes missing) | No, alert only |

Only the VPN pair restarts automatically, because a restart reliably fixes it and is harmless. Everything else alerts you, since restarting a NAS or Jellyfin blindly can make things worse.

---

## 8. Next Steps (Optional)

- **Watch the watcher:** a free [Healthchecks.io](https://healthchecks.io) check, pinged by a cron job on CT 106, alerts you if the monitor LXC itself dies.
- **An AI on-call layer:** a scheduled, headless Claude Code run (`claude -p`) in the [Always-On Claude Code LXC](claude-code-remote-lxc.md) can read the Gatus API and logs, try only allowlisted fixes (restart named containers, pause torrents), and send a summary to ntfy. Keep its credentials narrow, cap restarts (e.g. 2 per service per 4 hours), require your approval for anything else, and treat log text as untrusted input. Use it for diagnosis and summaries, not as the first line of defense; that's what sections 2–5 are for.

---

## 9. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| autoheal logs `Cannot connect to the Docker daemon` / 403 | socket-proxy missing `CONTAINERS=1`, `POST=1` or `ALLOW_RESTARTS=1` | Fix the env vars and `docker compose up -d socket-proxy` |
| qBittorrent never turns healthy | The check can't reach the internet (VPN still connecting) or the Web UI port changed | `docker inspect --format '{{json .State.Health}}' qbittorrent` shows the check's output |
| autoheal `Exited` and won't start: `failed to create task … mkdir /run/containerd/…/moby/<id>: file exists` | Leftover runtime folder from a crash | The watchdog handles it. By hand: check the PID in that folder's `init.pid` is gone, `rm -rf` the folder, then `docker compose up -d --force-recreate autoheal` |
| autoheal restarts gluetun every few minutes | The VPN can't connect at all (PIA outage, wrong credentials, no PF servers) | `docker logs gluetun`; check `OPENVPN_USER`, regions and PIA status |
| Gatus "media files readable" shows no data | Token mismatch or wrong key | Token in `/root/monitoring/heartbeat-token` must equal `HEARTBEAT_TOKEN`; key is `storage_media-files-readable` |
| Gatus ICMP checks fail | Container lacks raw-socket permission | Keep `cap_add: [NET_RAW]` in Gatus's compose |
| No phone notifications | App not subscribed to the exact topic, or iOS notifications off | `curl -d test https://ntfy.sh/<topic>` and check the app |
