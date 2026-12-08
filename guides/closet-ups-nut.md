# Closet UPS & Safe Shutdown Guide (NUT on Proxmox Edition)

Move the loud UGREEN NAS (and the Beelink Proxmox host) off the desk into a storage closet, put both on their own UPS, and have them shut down **in the right order** when the power goes out: Proxmox guests first, then the NAS, then Proxmox itself. Every step sends an ntfy alert to your phone.

This guide builds on the [Home Media Server](home-media-server.md), [Torrent Client + PIA VPN](torrent-client-pia-vpn.md) (the NFS mount at `/mnt/media`), [Proxmox Backup & Recovery](proxmox-backup-recovery.md) and [Homelab Monitoring](homelab-monitoring.md) guides. The desk keeps its GoldenMate UPS for the fiber gateway and Google Wifi, as in the [Desk Cable Management guide](desk-cable-management.md).

> ❓ **Draft:** boxes marked **To confirm** are things that depend on the exact UPS model or on UGOS Pro features that couldn't be checked from the docs. Check them during setup.

---

## Architecture Overview

```mermaid
flowchart LR
    Wall["Wall outlet"] --> UPS["Closet UPS<br>(1500VA pure sine)"]

    subgraph Closet["Storage closet: all on UPS battery outlets"]
        UPS -->|power| NAS["UGREEN NAS<br>192.168.87.165<br>NUT client (secondary)"]
        UPS -->|power| PVE["Beelink / Proxmox<br>192.168.87.151<br>NUT server (primary)"]
        UPS -->|power| SW["Closet switch"]
        UPS -.->|"USB data cable"| PVE
        SW --- NAS & PVE
    end

    PVE -->|"status on TCP 3493"| NAS
    PVE -->|"status on TCP 3493"| HA["Home Assistant<br>NUT integration"]
    Gatus["Gatus (CT 106)"] -->|"TCP check 3493"| PVE
    PVE -->|alerts| Ntfy["ntfy.sh topic"] --> Phone["Your phone"]
    SW ---|"one Ethernet run"| Desk["Desk: GoldenMate UPS<br>gateway + Google Wifi"]
```

| Piece | Role |
|---|---|
| **Closet UPS** | Powers the NAS, the Beelink and the closet switch. A USB data cable goes to the Beelink. |
| **NUT on the Proxmox host** | [Network UPS Tools](https://networkupstools.org/). It reads the UPS over USB, shares the status on port `3493`, and runs the shutdown. |
| **NAS** | A NUT *secondary*. It shuts itself down when the Proxmox host tells it to. |
| **Home Assistant, Gatus** | Read-only views: battery and load graphs, and an alert if NUT stops answering. |

### Why the Proxmox host runs NUT (and not the NAS)

The order matters because of the NFS mount. `/mnt/media` is mounted `hard` ([Torrent guide](torrent-client-pia-vpn.md#move-media-to-a-nas-nfs)), so if the NAS disappears first, anything that's reading or writing media **freezes until the NAS comes back**. That includes Jellyfin, qBittorrent and the Proxmox host's own shutdown. The safe order is:

1. Stop every guest on Proxmox.
2. Unmount the NAS shares on the Proxmox host.
3. Shut down the NAS.
4. Shut down the Proxmox host. The UPS then turns its own outlets off, so everything restarts cleanly when the power comes back.

The machine with the USB cable is the only one that knows the UPS's state first-hand, so it has to drive the sequence. On the Proxmox host, NUT is a normal Debian package that you control completely. Whether UGOS Pro can act as a NUT *server* isn't documented, so the guide doesn't rely on it.

---

## 1. Pick the UPS

Your closet load is roughly:

| Device | Typical draw |
|---|---|
| UGREEN DXP4800 with 2 × 6 TB HDDs | ~30–45 W (more for a few seconds at drive spin-up) |
| Beelink N100-class mini PC | ~10–25 W |
| Small 1G/2.5G switch | ~5–10 W |
| **Total** | **~60–100 W** |

At that load a 1500VA unit gives roughly 40–60 minutes. You only need about 10 minutes (5 to wait out short outages, then 2–3 to shut down), so the rest is margin for an aging battery and extra devices later.

| Pick | Notes |
|---|---|
| **CyberPower CP1500PFCLCD** (1500VA / 1000W) | Recommended. Pure sine wave, USB HID, works with NUT's `usbhid-ups` driver, 10 outlets. |
| **APC Back-UPS Pro BR1500MS2** (1500VA / 900W) | Same features under the APC name. You can swap the battery yourself. |
| **Eaton 5S 1500LCD** | Well built; also USB HID with NUT support. |
| **CyberPower CP1000PFCLCD** (1000VA / 600W) | Smaller and cheaper, fine if it's only the NAS and the Beelink (~20–30 min). |

**What to require:**
- **Pure sine wave** output. Cheaper "simulated sine" units can upset some power supplies when they switch to battery.
- **A USB data port** (USB-B or USB-C), not just USB charging ports. This is what NUT reads.
- **Line-interactive** design (all of the above are). It corrects brownouts without draining the battery.

You don't need an SNMP network card. They cost hundreds more, and NUT on the Proxmox host shares the status over the network for free.

---

## 2. Move Into the Closet

### Heat is the main risk

A closet is a dead-air box, and a NAS, a mini PC and a UPS all make heat.
- **UPS batteries** lose about half their life for every ~8–10 °C above 25 °C.
- **Hard drives** are happiest below ~40 °C and should stay below ~45–50 °C.

So:
- Give the closet some air. A louvered door, a gap under the door, or a small vent fan all work.
- Leave a few inches around every vent. Don't put the UPS or NAS on carpet, and don't stack the NAS on the UPS.
- Add a temperature sensor and an alert (section 8). Scrutiny already tracks drive temperatures ([Monitoring guide](homelab-monitoring.md)), so watch them for the first week.

### Power: everything on battery outlets

Most UPSes have **battery + surge** outlets and **surge-only** outlets. In the closet, all of these go on **battery** outlets:
- the NAS
- the Beelink
- the closet switch
- anything powered from that switch over PoE, such as the SONOFF Zigbee coordinator if you move it there

> **The switch matters as much as the servers.** NUT sends "the power is out" over the network. If the switch between the Beelink and the NAS loses power first, the NAS never hears it and loses power when the battery dies.

### Network

One Ethernet run from the desk (or the router) to a small switch in the closet is enough. The NAS and the Beelink both plug into that switch. Use a 2.5G switch if the NAS and Beelink have 2.5G ports and you want faster transfers between them.

### Labels and the battery date

Do what the [Desk Cable guide](desk-cable-management.md) does for the desk UPS: label each outlet with the device it powers, and write the install date on the UPS. You'll want it in 3–5 years when the battery wears out.

### Make both machines turn on by themselves

When the power returns, nobody will be in the closet to press buttons.
- **Beelink BIOS:** set **Restore on AC power loss** (sometimes called *State after G3* or *AC Power Recovery*) to **Power On**.
- **NAS:** in UGOS Pro, turn on the option to power on automatically after a power failure.

> ❓ **To confirm:** where UGOS Pro keeps the "power on after power loss" setting. It's usually under **Control Panel → Hardware & Power** or similar.

The NFS mount and Proxmox's start order already cope with the NAS booting more slowly than the Beelink. The mount waits up to 3 minutes and Proxmox holds guest start-up until it finishes ([Torrent guide](torrent-client-pia-vpn.md#move-media-to-a-nas-nfs), [Backup guide start order](proxmox-backup-recovery.md#start-order-after-a-power-cut)).

---

## 3. Install NUT on the Proxmox Host

Plug the UPS's **USB data cable** into the Beelink, then in the Proxmox host shell:

```bash
apt update
apt install -y nut sudo         # sudo isn't installed on Proxmox by default; section 5 uses it
nut-scanner -U                  # should print a [nutdev1] block with driver = "usbhid-ups"
```

If `nut-scanner` finds nothing, check that the host sees the UPS with `lsusb` (look for CyberPower, APC or Eaton). If it's not there, the cable is probably a charge-only cable or plugged into a charging-only port on the UPS.

Debian keeps the drivers and `upsdrvctl` in `/lib/nut/`, which isn't on the `PATH`. That's normal.

---

## 4. Configure the NUT Server

All of these files live in `/etc/nut/`. Pick two passwords first, one for the host's own monitor and one for the NAS:

```bash
openssl rand -hex 12    # run twice; use one for upsmon_local and one for upsmon_nas
```

### `nut.conf`: run as a network server

```bash
sed -i 's/^MODE=.*/MODE=netserver/' /etc/nut/nut.conf
grep ^MODE /etc/nut/nut.conf    # MODE=netserver
```

### `ups.conf`: the UPS itself

```bash
cat > /etc/nut/ups.conf <<'EOF'
maxretry = 3

[ups]
  driver = usbhid-ups
  port = auto
  desc = "Closet UPS"
  # Seconds the UPS waits after the final shutdown command before cutting its outlets,
  # and before turning them back on. offdelay must cover the NAS's own shutdown (section 9).
  offdelay = 120
  ondelay = 180
EOF
```

The UPS is named plain **`ups`** on purpose. Some NAS UPS clients only work with that name.

> ❓ **To confirm:** that your UPS accepts these delays. Some CyberPower units round them to whole minutes or cap them. After section 4 is done, compare `upsc ups ups.delay.shutdown` with what you set.

### `upsd.conf`: listen on the LAN

```bash
cat > /etc/nut/upsd.conf <<'EOF'
LISTEN 0.0.0.0 3493
EOF
```

### `upsd.users`: who can log in

```bash
cat > /etc/nut/upsd.users <<'EOF'
[upsmon_local]
  password = <first-password>
  upsmon primary

[upsmon_nas]
  password = <second-password>
  upsmon secondary
EOF
chown root:nut /etc/nut/upsd.users
chmod 640 /etc/nut/upsd.users
```

NUT lets anyone on the LAN *read* the UPS status without a password, which is what Home Assistant and Gatus use. Only the logins above can take part in shutdowns.

### Start the driver and server

```bash
systemctl restart nut-driver-enumerator nut-server
upsc ups                 # prints battery.charge, battery.runtime, ups.load, ups.status ...
upsc ups ups.status      # OL = on line power; OB = on battery; LB = low battery
```

---

## 5. The Shutdown Scripts

Two small scripts do the work:

| Script | Runs as | Does |
|---|---|---|
| `/usr/local/bin/ups-event` | `nut` (called by NUT's `upssched` on each event) | Sends ntfy alerts; after 5 minutes on battery, starts the shutdown. |
| `/usr/local/sbin/ups-shutdown-prep` | `root` | Stops every guest, then unmounts every NFS share. Safe to run twice. |

> **DNS during a shutdown:** once AdGuard stops, alerts can only reach ntfy.sh if the Proxmox host has another resolver. Make sure `/etc/resolv.conf` on the host (**node → System → DNS** in the web UI) lists a public server such as `1.1.1.1` after AdGuard.

### Store the ntfy topic where NUT can read it

The topic from the [Monitoring guide](homelab-monitoring.md#1-pick-the-alert-channel-ntfy) lives in `/root/monitoring/`, which the `nut` user can't read. Copy it:

```bash
install -m 640 -o root -g nut /root/monitoring/ntfy-topic /etc/nut/ntfy-topic
```

### `ups-shutdown-prep` (root)

```bash
cat > /usr/local/sbin/ups-shutdown-prep <<'EOF'
#!/bin/bash
# Power-out shutdown, part 1: stop every guest, then unmount every NFS share,
# so the NAS can power off without freezing anything that uses /mnt/media.
# Runs once from the 5-minute timer and again from upsmon's SHUTDOWNCMD;
# the second run finds nothing left to do.
set -u
exec 9>/run/ups-shutdown-prep.lock
flock 9

# Alert first: once AdGuard (a guest) is stopped, the host can't resolve ntfy.sh.
if [ ! -e /run/ups-shutdown-prep.started ]; then
  touch /run/ups-shutdown-prep.started
  TOPIC=$(cat /etc/nut/ntfy-topic 2>/dev/null)
  [ -n "$TOPIC" ] && curl -s -m 5 -H "Title: Homelab shutting down" -H "Tags: zap" \
    -H "Priority: high" -d "Power is still out. Stopping guests, then the NAS, then Proxmox." \
    "https://ntfy.sh/$TOPIC" >/dev/null
fi

# Stop all running containers and VMs in parallel; force-stop any that hang.
for id in $(pct list | awk 'NR>1 && $2=="running" {print $1}'); do
  pct shutdown "$id" --timeout 90 --forceStop 1 &
done
for id in $(qm list | awk 'NR>1 && $3=="running" {print $1}'); do
  qm shutdown "$id" --timeout 120 --forceStop 1 &
done
wait

# pvestatd re-mounts Proxmox NFS storage (the backup share) on its own; stop it first.
systemctl stop pvestatd
findmnt -rn -t nfs,nfs4 -o TARGET | while read -r m; do
  umount "$m" 2>/dev/null || umount -f -l "$m"
done
logger -t ups-shutdown-prep "guests stopped, NFS unmounted"
EOF
chmod 755 /usr/local/sbin/ups-shutdown-prep
```

### `ups-event` (runs as `nut`)

```bash
cat > /usr/local/bin/ups-event <<'EOF'
#!/bin/bash
# Called by upssched with one argument: the event or timer that fired.
TOPIC=$(cat /etc/nut/ntfy-topic 2>/dev/null)
notify() {  # title, tags, priority, message
  [ -n "$TOPIC" ] && curl -s -m 5 -H "Title: $1" -H "Tags: $2" -H "Priority: $3" \
    -d "$4" "https://ntfy.sh/$TOPIC" >/dev/null
}

case "$1" in
  onbatt)   notify "UPS on battery" zap high \
              "Power is out. The homelab shuts down in 5 minutes unless it comes back." ;;
  online)   if [ -e /run/ups-shutdown-prep.started ]; then
              notify "UPS back on mains" white_check_mark default \
                "Power is back, but the shutdown already started. It will finish, and everything reboots when the UPS cycles power."
            else
              notify "UPS back on mains" white_check_mark default \
                "Power is back. The pending shutdown is cancelled."
            fi ;;
  lowbatt)  notify "UPS battery low" warning urgent "Low battery: shutting down now." ;;
  commbad)  notify "UPS not responding" electric_plug high \
              "Proxmox has lost contact with the UPS for 1 minute (USB cable or driver)." ;;
  replbatt) notify "Replace the UPS battery" battery high "The UPS reports its battery needs replacing." ;;
  shutdown-timer)
            sudo /usr/local/sbin/ups-shutdown-prep
            sudo /usr/sbin/upsmon -c fsd ;;    # tells the NAS to shut down, then this host
  *)        logger -t ups-event "unknown event: $1" ;;
esac
EOF
chmod 755 /usr/local/bin/ups-event

cat > /etc/sudoers.d/nut-ups <<'EOF'
nut ALL=(root) NOPASSWD: /usr/local/sbin/ups-shutdown-prep, /usr/sbin/upsmon -c fsd
EOF
chmod 440 /etc/sudoers.d/nut-ups
visudo -c                       # must say "parsed OK"
```

### `upssched.conf`: the 5-minute timer

```bash
cat > /etc/nut/upssched.conf <<'EOF'
CMDSCRIPT /usr/local/bin/ups-event
PIPEFN /run/nut/upssched.pipe
LOCKFN /run/nut/upssched.lock

AT ONBATT   * START-TIMER shutdown-timer 300
AT ONBATT   * EXECUTE onbatt
AT ONLINE   * CANCEL-TIMER shutdown-timer
AT ONLINE   * EXECUTE online
AT LOWBATT  * EXECUTE lowbatt
AT COMMBAD  * START-TIMER commbad 60
AT COMMOK   * CANCEL-TIMER commbad
AT REPLBATT * EXECUTE replbatt
EOF
```

`300` is 5 minutes on battery. Most outages are a few seconds long, so this rides through them without shutting anything down, and still leaves the battery mostly full for the shutdown itself.

### `upsmon.conf`: the monitor

```bash
cat > /etc/nut/upsmon.conf <<'EOF'
RUN_AS_USER nut
MONITOR ups@localhost 1 upsmon_local <first-password> primary
MINSUPPLIES 1

# Runs as root. The prep script makes the low-battery path stop guests first too.
SHUTDOWNCMD "/usr/local/sbin/ups-shutdown-prep; /sbin/shutdown -h +0"
NOTIFYCMD /usr/sbin/upssched
POWERDOWNFLAG /etc/killpower

POLLFREQ 5
POLLFREQALERT 5
HOSTSYNC 15
DEADTIME 15
FINALDELAY 5

NOTIFYFLAG ONBATT   SYSLOG+WALL+EXEC
NOTIFYFLAG ONLINE   SYSLOG+WALL+EXEC
NOTIFYFLAG LOWBATT  SYSLOG+WALL+EXEC
NOTIFYFLAG COMMBAD  SYSLOG+WALL+EXEC
NOTIFYFLAG COMMOK   SYSLOG+WALL+EXEC
NOTIFYFLAG REPLBATT SYSLOG+WALL+EXEC
EOF
chown root:nut /etc/nut/upsmon.conf
chmod 640 /etc/nut/upsmon.conf
systemctl restart nut-monitor
systemctl --no-pager status nut-server nut-monitor | grep -E 'Active|●'
```

### What happens in an outage

| Time | Event |
|---|---|
| 0:00 | UPS switches to battery. ntfy: **UPS on battery**. Power back before 5:00? ntfy: **back on mains**, and nothing shuts down. |
| 5:00 | `ups-shutdown-prep`: ntfy **Homelab shutting down**, guests stop, NFS shares unmount (about 1–2 min). |
| ~6:30 | `upsmon -c fsd`: the NAS sees "forced shutdown" and powers off. The Proxmox host waits up to 15 s for it to log out, then shuts itself down. |
| ~7:00 | As the host finishes shutting down, NUT tells the UPS to cut its outlets after `offdelay` (120 s). |
| ~9:00 | UPS outlets off. When mains power returns, the UPS waits `ondelay`, turns its outlets on, and both machines boot by themselves (section 2). |

The last step is what makes recovery automatic. If the power comes back *during* the shutdown, the machines would otherwise sit powered off forever, because they never saw the power drop. Cutting the outlets makes sure they do.

If the battery runs low before the timer (an old battery, or a heavier load than expected), NUT's own low-battery shutdown does the same thing, but the NAS starts its shutdown at the same time as the guests stop. That's the fallback, not the plan, which is why the timer is short.

---

## 6. Connect the NAS as a NUT Client

In UGOS Pro, open the UPS settings and choose a **network UPS** (also called *NUT server* or *UPS server*), then enter:

| Setting | Value |
|---|---|
| Server / IP | `192.168.87.151` |
| Port | `3493` |
| UPS name | `ups` |
| User | `upsmon_nas` |
| Password | the second password from section 4 |
| Shutdown when | **"Low battery"**, or the longest "on battery for N minutes" UGOS offers (at least 10) |

The NAS's own timer must be **longer** than the Proxmox host's 5 minutes. The Proxmox host decides when to shut down and tells the NAS with the forced-shutdown signal. The NAS's own rule is only a backup in case the Proxmox host is down.

Check from the Proxmox host that the NAS is connected:

```bash
upsc -c ups        # lists connected clients; 192.168.87.165 should be there
```

> ❓ **To confirm:** that UGOS Pro supports a network UPS (NUT) client, what it calls it, that it **shuts down when the server sends a forced shutdown** (test 4 in section 9 checks this), and whether it lets you type a user and password. If it only accepts fixed credentials (Synology uses `monuser` / `secret`), add that user to `upsd.users` as `upsmon secondary` instead. If UGOS Pro has no network UPS option at all, use the SSH fallback below.

### Fallback: shut the NAS down over SSH

If UGOS Pro can't be a NUT client, the Proxmox host can tell it to power off directly. Set up an SSH key from the Proxmox host's `root` to an admin account on the NAS, then add this to the end of `ups-shutdown-prep`:

```bash
ssh -o BatchMode=yes -o ConnectTimeout=5 <nas-admin>@192.168.87.165 'sudo -n poweroff' \
  || logger -t ups-shutdown-prep "NAS SSH poweroff failed"
sleep 120   # give the NAS time to finish before this host shuts down and the UPS cuts power
```

> ❓ **To confirm:** that the NAS admin account can run `sudo -n poweroff` without a password prompt, and that a UGOS update doesn't undo it. Re-test after each firmware update.

---

## 7. Optional: Watch It from Home Assistant and Gatus

### Home Assistant: battery and load graphs

**Settings → Devices & services → Add integration → Network UPS Tools (NUT).** Host `192.168.87.151`, port `3493`, no user or password needed. You get entities for battery charge, runtime, load and status, ready for a dashboard card. Graphing `ups.load` for a week tells you the real runtime to expect.

### Gatus: alert if NUT stops answering

Add this under `# --- Network & infrastructure ---` in the [Gatus config](homelab-monitoring.md#checks):

```yaml
  - name: UPS monitor (NUT)
    group: infrastructure
    url: tcp://192.168.87.151:3493
    interval: 2m
    conditions: ["[CONNECTED] == true"]
    alerts: [{type: ntfy, description: "NUT server on Proxmox isn't answering; power-out shutdown won't run"}]
```

---

## 8. Closet Temperature Alert

Pair a Zigbee temperature sensor in the closet ([Zigbee guide](home-assistant-zigbee.md)), then send an alert to ntfy when the closet stays hot.

In Home Assistant's `configuration.yaml` (store the topic URL in `secrets.yaml` as `ntfy_url: https://ntfy.sh/<your-topic>`):

```yaml
rest_command:
  ntfy_alert:
    url: !secret ntfy_url
    method: POST
    headers:
      Title: "{{ title }}"
      Tags: thermometer
      Priority: high
    payload: "{{ message }}"
```

Then an automation:

```yaml
alias: Closet too hot
triggers:
  - trigger: numeric_state
    entity_id: sensor.closet_temperature     # your sensor's entity ID
    above: 32
    for: {minutes: 15}
actions:
  - action: rest_command.ntfy_alert
    data:
      title: Closet is hot
      message: "Closet is {{ states('sensor.closet_temperature') }} °C. Check the door and airflow."
mode: single
```

32 °C is a reasonable starting point. If you see it often, the closet needs more airflow before summer.

---

## 9. Test It

Do these in order. The last test turns everything off for real, so pick a quiet time.

**1. Status and alerts (safe):**

```bash
upsc ups ups.status battery.charge battery.runtime ups.load
sudo -u nut /usr/local/bin/ups-event onbatt     # sends a test "UPS on battery" alert
sudo -u nut /usr/local/bin/ups-event online
```

**2. Short pull-the-plug test (safe):** unplug the UPS from the wall for about 30 seconds. You should get **UPS on battery**, then **UPS back on mains** when you plug it back in. Nothing shuts down.

**3. Time the NAS shutdown.** Shut the NAS down from its web UI and time how long it takes to power off. `offdelay` in `ups.conf` must be longer than that plus about 60 seconds. Raise it if needed and restart the driver: `systemctl restart nut-driver-enumerator nut-server`.

**4. Full test:** temporarily change `300` to `60` in `upssched.conf`, run `systemctl restart nut-monitor`, then unplug the UPS from the wall and **leave it unplugged**. Watch for:
- ntfy: **UPS on battery**, then **Homelab shutting down** a minute later
- the guests stopping (Proxmox web UI, while it's still up)
- the NAS powering off, then the Beelink
- **Pass/fail:** the NAS must start powering off within about 30–60 seconds of the **Homelab shutting down** alert's guest stop finishing. If it doesn't, UGOS isn't acting on the forced-shutdown signal, and the UPS will cut its power before the NAS's own timer fires. Plug the UPS back in right away and switch to the [SSH fallback](#fallback-shut-the-nas-down-over-ssh).
- a couple of minutes later, the UPS turning its outlets off

Plug the UPS back in. Both machines should boot by themselves, the NAS share should mount, and the guests should start in order. Check with `findmnt /mnt/media` and the Gatus status page. Then set the timer back to `300` and restart `nut-monitor`.

Repeat the short test once or twice a year. Repeat the full test after big changes, such as a new UPS, a UGOS update, or new guests.

---

## 10. Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `nut-scanner -U` finds nothing | Charge-only USB cable, or the cable is in a charging-only port on the UPS. Check `lsusb`. |
| `upsc ups` says *Driver not connected* | `systemctl restart nut-driver-enumerator nut-server`, then `journalctl -u 'nut-driver@*' -b`. USB power saving can drop the UPS; unplug and replug it. |
| ntfy alerts never arrive | Run `sudo -u nut /usr/local/bin/ups-event onbatt`. Check that `/etc/nut/ntfy-topic` is readable by `nut`. |
| Timer fires but nothing shuts down | `journalctl -t ups-event -t ups-shutdown-prep -t upsmon -b -1`. A `sudo` error means the paths in `/etc/sudoers.d/nut-ups` don't match the script exactly. |
| Proxmox shutdown hangs on `/mnt/media` | The NAS went away first. Check that the NAS's own UPS rule is set to low battery or more than 10 minutes, so it waits for the forced-shutdown signal. |
| NAS loses power abruptly in the full test | UGOS ignored the forced shutdown. Use the [SSH fallback](#fallback-shut-the-nas-down-over-ssh), or raise `offdelay` above the NAS's own on-battery timer. |
| Machines stay off after the power returns | The UPS didn't cut its outlets (check `ups.delay.shutdown` and that `/etc/killpower` gets created), or the BIOS / UGOS power-on setting is off. |
| `upsc -c ups` doesn't list the NAS | Wrong user, password or UPS name on the NAS, or the closet switch isn't passing traffic. Try `nc -vz 192.168.87.151 3493` from another machine. |

---

## Why not the PVE-UPS community script?

The [community-scripts](https://community-scripts.org/scripts/pve-ups) **PVE-UPS** container is a web UI for the same job. It reads the UPS over SNMP or **from a NUT server**, so it can sit on top of this setup if you want a dashboard later. With a single Proxmox host and a USB UPS, plain NUT does everything above with fewer moving parts, and you can see every step.
