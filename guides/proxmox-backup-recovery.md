# Proxmox Backup & Recovery Guide (vzdump + PBS Edition)

Back up everything on the Proxmox host (every LXC, the Home Assistant VM, and the host's own configuration) to the NAS every night, and know exactly how to get it back. The guide starts with Proxmox's built-in **vzdump** backups to an NFS share, which needs nothing new to install, then covers **Proxmox Backup Server (PBS)** as an upgrade for deduplicated, incremental backups.

---

## Architecture Overview

```mermaid
flowchart LR
    subgraph LAN["Home Network (192.168.87.0/24)"]
        subgraph PVE["Proxmox VE (192.168.87.151)"]
            LXC["LXCs<br/>AdGuard, NPM, Docker (120), Jellyfin, …"]
            HA["Home Assistant VM (192.168.87.148)"]
            Host["Host config<br/>/etc, /usr/local/sbin, /root"]
            Job["Nightly vzdump job<br/>+ host config script"]
        end
        subgraph NAS["NAS (192.168.87.165), RAID 5"]
            Media[("media share<br/>/mnt/media library")]
            Backup[("proxmox-backup share<br/>dump/ + host/")]
        end
        PBS["Optional: Proxmox Backup Server<br/>(separate box)"]
    end
    Offsite[("Optional off-site copy<br/>cloud bucket or second NAS")]

    LXC --> Job
    HA --> Job
    Host --> Job
    Job -->|"NFS"| Backup
    Job -.->|"instead of NFS, later"| PBS
    Backup -.-> Offsite
    PBS -.-> Offsite
```

### Network Map Addition

| Item | Where | Notes |
|---|---|---|
| Backup share on the UGREEN NAS (UGOS Pro, 4 × 6 TB in RAID 5) | `192.168.87.165:/volume1/proxmox-backup` | Same NAS as the media share in the [Torrent guide](torrent-client-pia-vpn.md#move-media-to-a-nas-nfs) |
| Proxmox storage ID | `nas-backup` | Mounted on the host at `/mnt/pve/nas-backup` |
| Proxmox Backup Server (optional) | `<pbs-ip>` | Only if you do [Section 9](#_9-optional-proxmox-backup-server) |

> UGOS Pro usually names the first storage pool's volume `volume1`. Check the real export path with `showmount -e 192.168.87.165` from the Proxmox host once the share exists.
>
> **NAS not set up yet?** Do step 1, *Prepare the NAS*, in the Torrent guide's [Move media to a NAS](torrent-client-pia-vpn.md#move-media-to-a-nas-nfs) first: an extended SMART test on each 6 TB drive, a RAID 1 pool, and a static IP. Then come back here.

---

## 1. What Needs Backing Up (and What Doesn't)

A Proxmox backup job backs up **guests**: containers and VMs. It does **not** back up the Proxmox host itself, and it skips anything bind-mounted into a container.

| What | Lives on | Backed up by |
|---|---|---|
| LXC containers (AdGuard, Nginx Proxy Manager, Docker `120`, Jellyfin, Tailscale, …) | `local-lvm` | The nightly vzdump job ([Section 4](#_4-create-the-nightly-backup-job)) |
| Home Assistant VM | `local-lvm` | The nightly vzdump job, **plus** Home Assistant's own backups ([Section 5](#_5-home-assistant-two-kinds-of-backup)) |
| Proxmox host config (network, fstab, Bluetooth blacklist, cron scripts, guest configs) | Host system disk | A small script ([Section 6](#_6-back-up-the-proxmox-host-itself)) |
| Zigbee network key, PAN ID, channel | The coordinator and Home Assistant | Home Assistant's backups (ZHA includes it, see the [Zigbee guide](home-assistant-zigbee.md#_9-backups)) |
| Media library (`/mnt/media`) | The NAS | **Not covered here.** It's a bind mount, so vzdump never includes it |

> [!IMPORTANT]
> **Bind mounts are never in a vzdump backup.** The `mp0 /mnt/media` line in the Docker and Jellyfin containers is saved as a line in the container's config, but none of the files behind it are. That's what you want for a multi-terabyte library, but it means the media's only protection is the NAS's RAID 5 array and its snapshots. RAID isn't a backup: a deleted file is gone from every drive at once. Turn on **scheduled snapshots** for the media share on the NAS (UGOS Pro's **Snapshots** feature, which needs a Btrfs volume), and see [Section 10](#_10-off-site-copy-3-2-1) for an off-site copy of anything you can't re-download.

### How much space it takes

vzdump writes a **full, compressed copy** of each guest every time. There's no deduplication between runs (PBS adds that, [Section 9](#_9-optional-proxmox-backup-server)). With the retention in Section 4 you keep about 14 copies of each guest, so budget roughly:

```text
space needed ≈ (used disk of all guests, compressed) × 14
```

For a lab of small LXCs and a Home Assistant VM, one night's backup is usually a few GB to a few tens of GB. Run the first backup ([Section 4](#_4-create-the-nightly-backup-job)) and check its total size before you trust the estimate.

---

## 2. vzdump to the NAS vs Proxmox Backup Server

| | **vzdump to NFS** ⭐ (start here) | **Proxmox Backup Server** |
|---|---|---|
| Extra hardware | None, uses the existing NAS | A second machine (or a VM somewhere other than this host) |
| Each backup | Full copy | Incremental, deduplicated |
| Space for 14 copies | ~14 full copies | Close to 1 full copy plus changes |
| Restore a single file | Extract it from the archive by hand | Browse and download files in the web UI |
| Encryption | None (the NAS share is the boundary) | Client-side, key stays with you |
| Verifies backups | No | Scheduled verify jobs |
| Setup effort | 15 minutes | An hour or two |

**This guide sets up vzdump first.** It works tonight with what you already have. If the backup share starts filling the NAS, or you want file-level restores, move to PBS later. The backup job and restore steps barely change.

---

## 3. Add the NAS as Backup Storage

### 3.1 Create the share on the NAS

> 📍 **Run on:** the UGREEN NAS's web UI (UGOS Pro)

- **Turn on NFS first** in UGOS Pro's file service settings (the menu location varies a little between UGOS versions).
- Create a **new shared folder** `proxmox-backup`, separate from `media`. Keeping them apart means a full backup share can't stop downloads, and the NAS's media indexing apps never touch backups.
- Turn on **NFS** for it with one rule, the same as the media share:

| Setting | Value |
| :--- | :--- |
| Client | The Proxmox host's IP only (`192.168.87.151`) |
| Access | Read/write |
| Squash | **No mapping** (some UGOS versions call it *No squash*). vzdump writes as `root`, and a root-squashed share fails with `Permission denied` |
| Async | On |

- **Snapshots:** optional on this share. Each backup file is already a point-in-time copy.

> 🔒 The backups contain everything in your containers, including AdGuard and NPM settings, the Cloudflare API token in NPM, and Home Assistant's secrets. Limiting the NFS rule to the Proxmox host's IP is what keeps other devices on the network from reading them.

### 3.2 Add it to Proxmox

> 📍 **Run on:** Proxmox web UI (`https://pve.lab.seavy.dev`)

**Datacenter → Storage → Add → NFS**:

| Field | Value |
|---|---|
| ID | `nas-backup` |
| Server | `192.168.87.165` |
| Export | pick `/volume1/proxmox-backup` from the list |
| Content | **Backup** only (untick Disk image and Container) |
| NFS Version | **3** (UGOS Pro rejects an NFSv4 mount of a `/volume1/...` path) |
| Nodes | your node (`pve`) |

**Backup Retention** tab: leave it empty. Retention is set on the job in Section 4, so it's all in one place.

Or from the host shell:

```bash
pvesm add nfs nas-backup --server 192.168.87.165 --export /volume1/proxmox-backup --content backup --options vers=3
pvesm status                      # nas-backup should be "active"
df -h /mnt/pve/nas-backup         # shows the NAS's free space
```

### 3.3 Give vzdump a local temp folder (unprivileged containers)

```bash
mkdir -p /var/tmp/vzdump
echo "tmpdir: /var/tmp/vzdump" >> /etc/vzdump.conf
```

**Don't skip this.** Every container here is **unprivileged**, so vzdump runs its `tar` as the container's mapped root user (`100000` on the host), not as real root. That user writes the temporary archive, and UGOS refuses it on the NFS share even though the folder looks `777` from Proxmox. Without a local `tmpdir`, the first real run backed up the Home Assistant VM fine and failed **every container** within a second:

```text
tar: /mnt/pve/nas-backup/dump/vzdump-lxc-104-….tmp: Cannot open: Permission denied
```

With `tmpdir` set, the archive is built on the host's own disk and then copied to the NAS as root. The host needs free space for the largest compressed container (about 3 GB here; `/` has over 80 GB free).

> 💡 **Why not reuse `/mnt/media`?** That share is mounted through `/etc/fstab` for the bind mounts. Proxmox storage entries are mounted and checked by Proxmox itself: a backup job sees straight away when the NAS is offline and fails with a clear error, instead of writing into an empty folder.

---

## 4. Create the Nightly Backup Job

> 📍 **Run on:** Proxmox web UI

**Datacenter → Backup → Add**:

**General tab**

| Field | Value | Why |
|---|---|---|
| Node | `pve` | |
| Storage | `nas-backup` | |
| Schedule | `02:30` | Before the weekly trim (Sun 03:30) and after the house is quiet |
| Selection mode | **All** | New containers are included automatically |
| Mode | **Snapshot** | No downtime. `local-lvm` supports snapshots, so containers keep running |
| Compression | **ZSTD** | Fast and small. The default |
| Notification | **Always** at first, **On failure only** once it's reliable | See below |

**Retention tab** (untick **Keep all backups**):

| Keep | Count |
|---|---|
| Last | `3` |
| Daily | `7` |
| Weekly | `4` |
| Monthly | `3` |

That gives a week of nightly restore points, a month of weekly ones, and three months of monthly ones: about 14 copies per guest. Older backups are pruned automatically after each run.

**Note Template tab:** `{{guestname}}`. The guest's name then shows next to each backup in the list, which helps when you restore.

**Advanced tab, optional:** set **Fleecing** to `local-lvm`. During a VM backup, Proxmox has to read each block before the VM can write over it. Over NFS that can make the Home Assistant VM sluggish while it backs up. Fleecing buffers those blocks on the fast local disk instead. It needs free space in the thin pool while the job runs.

Click **Create**, then select the job and click **Run now** to take the first backup. Watch it in the task log at the bottom of the screen.

### Check the first run

```bash
ls -lh /mnt/pve/nas-backup/dump/
du -sh /mnt/pve/nas-backup/dump/
```

You should see one archive per guest:

```text
vzdump-lxc-157-2026_11_29-02_30_02.tar.zst      # a container
vzdump-qemu-<ha-vmid>-2026_11_29-02_31_40.vma.zst  # the Home Assistant VM
vzdump-lxc-157-2026_11_29-02_30_02.log          # its log
```

> [!TIP]
> **Getting the failure email.** Proxmox 8.1 and later sends job results through **Datacenter → Notifications**. The default target emails `root@pam`, so set an address on that user (**Datacenter → Permissions → Users → root → Edit → E-Mail**). Many home ISPs block outbound mail on port 25, so if nothing arrives, add an **SMTP** target there that uses your mail provider, or a **Gotify** or **webhook** target that notifies your phone.

### Start order after a power cut

Not a backup setting, but it matters when you restore. Make DNS come up first and the rest after:

```bash
pct set <adguard-ctid> --onboot 1 --startup order=1,up=15
pct set <npm-ctid>     --onboot 1 --startup order=2
qm  set <ha-vmid>      --onboot 1 --startup order=3
```

Guests without an order start after these.

---

## 5. Home Assistant: Two Kinds of Backup

The Proxmox job backs up the whole VM. Home Assistant also makes its own backups. Keep both, because they recover different things:

| | **Proxmox VM backup** | **Home Assistant backup** |
|---|---|---|
| Contains | The whole disk: Home Assistant OS, every add-on, every file | Config, add-ons, history database, ZHA network backup |
| Restore when | The VM won't boot, an update broke the OS, or the host died | Moving to new hardware or a fresh install, undoing a bad config change |
| Restore takes | A few minutes, VM comes back exactly as it was | Install Home Assistant OS, then upload the backup during onboarding |
| Runs on another platform | Proxmox only | Any Home Assistant install |

### Snapshot mode needs the guest agent

For a clean VM backup, Proxmox asks the VM to pause disk writes for a moment (**fs-freeze**) while the snapshot is taken. Home Assistant OS includes the **QEMU guest agent**, but the VM option must be on:

**Home Assistant VM → Options → QEMU Guest Agent → Edit → Use QEMU Guest Agent ✅**, then shut the VM down and start it again (a reboot from inside isn't enough).

```bash
qm agent <ha-vmid> ping && echo "agent OK"
```

Without the agent the backup still works, but it captures the disk as if the power were pulled, which the history database usually survives but doesn't always.

### Send Home Assistant's backups to the NAS too

> 📍 **Run on:** Home Assistant web UI

1. On the NAS, create a folder `ha-backup` and share it over **SMB** or **NFS** to `192.168.87.148`.
2. **Settings → System → Storage → Add network storage**: name `nas`, usage **Backup**, the NAS's IP and share.
3. **Settings → System → Backups → Backup settings**: turn on **automatic backups**, daily, keep `7`, and tick both **This system** and **nas** as locations.
4. **Download the backup emergency kit** when Home Assistant offers it, and save the **encryption key** in your password manager. Without it, Home Assistant's backups can't be restored, from any location.

> 💡 A Home Assistant backup saved to the VM's own disk is also inside every Proxmox backup of the VM. The `nas` location is what still exists if the VM and its Proxmox backups are both lost.

---

## 6. Back Up the Proxmox Host Itself

vzdump backs up guests, not the host. If the host's SSD dies, you'd reinstall Proxmox and restore the guests, but you'd lose the host-level setup from the other guides:

| File | From |
|---|---|
| `/etc/network/interfaces` | Proxmox install (host IP, `vmbr0`) |
| `/etc/fstab`, plus the `chattr +i` on `/mnt/media` | [Torrent guide §4.4 and §12](torrent-client-pia-vpn.md#_44-bind-mount-the-download-storage) |
| `/etc/systemd/system/pve-guests.service.d/wait-media.conf` | Torrent guide, *Move media to a NAS* |
| `/etc/modprobe.d/blacklist-btusb-passthrough.conf` | [Zigbee guide §12](home-assistant-zigbee.md#_12-optional-bluetooth-from-the-proxmox-hosts-built-in-adapter) |
| `/usr/local/sbin/pve-fstrim-all`, `/etc/cron.d/pve-fstrim` | Torrent guide, *Trim thin-pool space weekly* |
| `/etc/apt/sources.list.d/` | Torrent guide §4.1 (no-subscription repo) |
| `/etc/pve/` (guest configs, storage, backup jobs) | Proxmox itself |

A nightly tarball of `/etc`, `/root` and `/usr/local` covers all of it in a few MB.

> 📍 **Run on:** Proxmox host shell (`root@pve`)

```bash
cat > /usr/local/sbin/pve-host-backup <<'SCRIPT'
#!/bin/sh
# Nightly copy of the Proxmox host's own config to the NAS. vzdump only backs up guests.
# Output goes to syslog (journalctl -t pve-host-backup).
DEST=/mnt/pve/nas-backup/host
if ! mountpoint -q /mnt/pve/nas-backup; then
  echo "nas-backup not mounted, skipping" | logger -t pve-host-backup
  exit 1
fi
mkdir -p "$DEST"
FILE="$DEST/$(hostname)-config-$(date +%Y%m%d).tar.gz"
tar --warning=no-file-changed -czf "$FILE" /etc /root /usr/local 2>&1 | logger -t pve-host-backup
echo "wrote $FILE ($(du -h "$FILE" | cut -f1))" | logger -t pve-host-backup
find "$DEST" -name "$(hostname)-config-*.tar.gz" -mtime +30 -delete
SCRIPT
chmod 700 /usr/local/sbin/pve-host-backup
echo '15 4 * * * root /usr/local/sbin/pve-host-backup' > /etc/cron.d/pve-host-backup
```

Run it once and check the result:

```bash
/usr/local/sbin/pve-host-backup
journalctl -t pve-host-backup --since "-1h"
tar -tzf /mnt/pve/nas-backup/host/pve-config-*.tar.gz | grep -E 'etc/network/interfaces|etc/fstab|etc/pve/lxc/'
```

- **`mountpoint -q`** stops it writing to the bare `/mnt/pve/nas-backup` folder on the host's own disk if the NAS is down.
- **It keeps 30 days** of tarballs, each a few MB.
- **`/etc/pve/priv/` is in it**, which holds the host's private keys and API tokens. That's why `chmod 700` on the script, and why the NFS rule in Section 3 only allows the Proxmox host.

> 💡 **Why not just copy `/etc` back after a reinstall?** Don't. A fresh install has its own certificates, SSH host keys and cluster database. The tarball is for **picking out** the files above, not for restoring wholesale. [Section 8.3](#_83-the-host-died-rebuild-from-scratch) shows which ones.

---

## 7. Test a Restore

A backup you've never restored is a guess. Do this once after setting up, then every few months. It restores a copy next to the original, so nothing running is touched.

> 📍 **Run on:** Proxmox host shell (`root@pve`)

Helper to find a guest's latest backup:

```bash
latest() { ls -1t /mnt/pve/nas-backup/dump/vzdump-*-"$1"-*.zst | head -1; }
latest <adguard-ctid>
```

### 7.1 A container (AdGuard)

```bash
pct restore 999 "$(latest <adguard-ctid>)" --storage local-lvm --unique
pct set 999 --delete net0 --onboot 0     # no network: the copy has AdGuard's static IP
pct start 999
pct exec 999 -- ls -l /opt/AdGuardHome/   # helper-script install path
pct exec 999 -- head /opt/AdGuardHome/AdGuardHome.yaml
pct stop 999 && pct destroy 999
```

> [!IMPORTANT]
> **Always remove the network before starting a test copy.** AdGuard has a static IP (`192.168.87.157`), and `--unique` only changes the MAC address. A copy that comes up with the same IP fights the real AdGuard, and DNS for the whole house becomes unreliable until you stop it.

### 7.2 The Home Assistant VM

```bash
qmrestore "$(latest <ha-vmid>)" 998 --storage local-lvm --unique
qm set 998 --net0 virtio,bridge=vmbr0,link_down=1 --delete usb0 --onboot 0
qm start 998
```

- **`link_down=1`** keeps the copy off the network. Otherwise it would connect to the Zigbee coordinator, which only accepts [one TCP connection](home-assistant-zigbee.md#_8-optional-zigbee2mqtt-instead-of-zha), and could knock the real Home Assistant off it.
- **`--delete usb0`** drops the Bluetooth passthrough. The real VM is already using that USB port, so the copy can't have it.

Open the VM's **Console** in the web UI. Home Assistant OS should boot to its `ha >` prompt and show `Home Assistant Core: started` after a minute or two. That's the test passed. Then:

```bash
qm stop 998 && qm destroy 998 --purge
```

### 7.3 Pull a single file out of a backup

Without PBS there's no file browser, but a container backup is just a compressed tar:

```bash
mkdir -p /root/restore && cd /root/restore
tar -I zstd -xf "$(latest <npm-ctid>)" ./data/database.sqlite   # NPM helper-script data path; list the archive if yours differs
ls -l /root/restore/data/
```

Paths inside the archive start with `./`. List them with `tar -I zstd -tf <file> | less`.

---

## 8. Recovery Scenarios

### 8.1 A container broke (bad update, bad config change)

Restore it **over itself**. The container is replaced with the backup.

1. **Container → Backup** in the web UI, pick the backup from before the problem, **Restore**.
2. Leave **Unique** unticked (keep the same MAC address, so DHCP reservations still match) and tick **Start after restore**.

Or from the host shell:

```bash
pct stop <ctid>
pct restore <ctid> /mnt/pve/nas-backup/dump/<backup-file>.tar.zst --storage local-lvm --force
pct config <ctid> | grep -E '^mp|^net'    # check the bind mount and network are still there
pct start <ctid>
```

> Bind-mount lines (`mp0: /mnt/media,mp=/mnt/media`) are stored in the backup's config and should come back with it. If `pct config` doesn't show them, add them back with the `pct set <ctid> -mp0 …` line from the [Torrent guide §4.4](torrent-client-pia-vpn.md#_44-bind-mount-the-download-storage). The files on the NAS are never touched by a restore.

### 8.2 Home Assistant broke

- **It still boots** but a config change or add-on update broke something: restore a **Home Assistant backup** (**Settings → System → Backups → ⋮ → Restore**). It's faster and you can restore just one add-on or just the config.
- **It won't boot**, or Home Assistant OS itself is broken: restore the **VM** over itself, the same as 8.1: **VM → Backup → Restore**, or `qmrestore <backup-file>.vma.zst <ha-vmid> --storage local-lvm --force`. The Bluetooth `usb0` line comes back with it.

Either way, Zigbee devices keep working: the network key is in the restored backup, and the coordinator didn't change.

### 8.3 The host died: rebuild from scratch

The SSD failed, or the box is gone. The NAS still has everything.

> [!TIP]
> **DNS is down while AdGuard is.** Every device in the house uses AdGuard through the router. Until it's restored, set the router's DNS back to automatic in the **Google Home app** (**Wi-Fi → Settings → Advanced networking → DNS**), and switch it back after step 6. See §12, *Gotchas & Resilience*, in the [Local DNS guide](home-network-local-dns.md).

**1. Reinstall Proxmox VE** on the new disk or machine, with the **same hostname (`pve`), IP (`192.168.87.151/24`) and gateway (`192.168.87.1`)**. Use the same major version you had, or newer.

**2. Fix the apt repositories** ([Torrent guide §4.1](torrent-client-pia-vpn.md#_41-fix-the-proxmox-apt-repositories)), then `apt update && apt full-upgrade`.

**3. Add the NAS backup storage** with the **same ID**, `nas-backup` ([Section 3.2](#_32-add-it-to-proxmox)). The old backups appear in **nas-backup → Backups** straight away.

**4. Unpack the host config** somewhere temporary:

```bash
mkdir -p /root/old && cd /root/old
tar -xzf "$(ls -1t /mnt/pve/nas-backup/host/pve-config-*.tar.gz | head -1)"
```

**5. Copy back only the host setup files**, comparing each first:

```bash
diff /root/old/etc/network/interfaces /etc/network/interfaces   # only copy if the NIC names match (e.g. enp1s0)

# NAS media mount, with the protected empty folder underneath (Torrent guide)
apt install -y nfs-common
mkdir -p /mnt/media && chattr +i /mnt/media
grep ' /mnt/media ' /root/old/etc/fstab >> /etc/fstab
mkdir -p /etc/systemd/system/pve-guests.service.d
cp /root/old/etc/systemd/system/pve-guests.service.d/wait-media.conf /etc/systemd/system/pve-guests.service.d/
systemctl daemon-reload && mount /mnt/media

# Bluetooth blacklist, trim and host-backup scripts
cp /root/old/etc/modprobe.d/blacklist-btusb-passthrough.conf /etc/modprobe.d/
cp /root/old/usr/local/sbin/pve-fstrim-all /root/old/usr/local/sbin/pve-host-backup /usr/local/sbin/
cp /root/old/etc/cron.d/pve-fstrim /root/old/etc/cron.d/pve-host-backup /etc/cron.d/
```

Leave `/etc/pve` alone: the guest configs come back with each guest in the next step. To get the backup job back, copy its `vzdump:` block from `/root/old/etc/pve/jobs.cfg` into `/etc/pve/jobs.cfg`, or recreate it from [Section 4](#_4-create-the-nightly-backup-job).

**6. Restore the guests, DNS first, with their original IDs:**

```bash
latest() { ls -1t /mnt/pve/nas-backup/dump/vzdump-*-"$1"-*.zst | head -1; }

pct restore <adguard-ctid> "$(latest <adguard-ctid>)" --storage local-lvm && pct start <adguard-ctid>
pct restore <npm-ctid>     "$(latest <npm-ctid>)"     --storage local-lvm && pct start <npm-ctid>
qmrestore "$(latest <ha-vmid>)" <ha-vmid> --storage local-lvm
pct restore 120 "$(latest 120)" --storage local-lvm
# …then each remaining container: Jellyfin, Tailscale, go2rtc, and the rest
```

Don't use `--unique`: keeping each guest's MAC address means the router's DHCP reservations still give every container its usual IP.

**7. Check what changed with the hardware.** On a different machine:

- **Bluetooth passthrough:** the USB port path (`host=3-10`) may be different. Find the new one ([Zigbee guide §12](home-assistant-zigbee.md#_12-optional-bluetooth-from-the-proxmox-hosts-built-in-adapter), step 1) and `qm set <ha-vmid> -usb0 host=<new-port>`. If the new box has no Bluetooth, `qm set <ha-vmid> -delete usb0` or the VM won't start.
- **Jellyfin's iGPU:** check `/dev/dri` exists on the new host and that the container's device passthrough matches it.
- **Network interface name:** if it changed, `vmbr0` in `/etc/network/interfaces` needs the new name.

Then start everything (`qm start <ha-vmid>`, `pct start …`), and set the router's DNS back to AdGuard.

---

## 9. Optional: Proxmox Backup Server

PBS stores backups in chunks and only sends chunks that changed, so nightly backups take seconds to minutes, and 14 restore points take little more space than one. It also adds client-side encryption, scheduled verification, and a file browser for restores.

### Where to run it

| Option | Protects against | Notes |
|---|---|---|
| **A separate small PC or old laptop** ⭐ | Host failure, guest mistakes | The standard setup. Install the PBS ISO on it, with a disk large enough for the datastore |
| **A VM on the UGREEN NAS** | Host failure, guest mistakes | UGOS Pro's **Virtual Machine** app runs on the Intel-based DXP models. Give PBS 2 GB RAM or more and put its datastore on the RAID 5 pool. Keeps the hardware count down, but check how much RAM your model has first |
| **An LXC or VM on this Proxmox host** | Guest mistakes only | If the host dies, the backup server dies with it. Only worth it with an off-site sync ([Section 10](#_10-off-site-copy-3-2-1)) |

### Setup outline

1. **Install PBS** from the ISO at [proxmox.com/downloads](https://www.proxmox.com/en/downloads), give it a reserved IP, and open `https://<pbs-ip>:8007`.
2. **Fix its apt repositories** the same way as Proxmox VE (the repo name is `pbs-no-subscription`).
3. **Create a datastore:** **Datastore → Add Datastore**, name `homelab`, on a local disk. A datastore on an NFS share works, but PBS reads and writes lots of small chunk files, and that's slow over NFS.
4. **Create a user for Proxmox VE:** **Configuration → Access Control → Add**, user `pve@pbs`, then **Datastore → homelab → Permissions → Add**: that user, role **DatastoreBackup**. Proxmox VE can then add backups but can't delete old ones, so a compromised host can't wipe its own history.
5. **Add it to Proxmox VE:** **Datacenter → Storage → Add → Proxmox Backup Server**:

| Field | Value |
|---|---|
| ID | `pbs` |
| Server | `<pbs-ip>` |
| Username | `pve@pbs` |
| Datastore | `homelab` |
| Fingerprint | From the PBS dashboard → **Show Fingerprint** |
| Encryption tab | **Auto-generate a client encryption key**, then **download it and save it in your password manager**. Without that key the backups can't be restored if the host dies |

6. **Point the backup job at `pbs`** (**Datacenter → Backup → Edit → Storage**). Move retention to PBS: **Datastore → homelab → Prune & GC**, with the same Keep counts as Section 4, and schedule **Garbage collection** daily and a **Verify job** weekly.
7. **Back up the host config to PBS too,** instead of the tarball script:

```bash
# PBS_PASSWORD can be an API token secret; keep it in a root-only file, not in the cron line
PBS_REPOSITORY='pve@pbs@<pbs-ip>:homelab' PBS_PASSWORD="$(cat /root/.pbs-pass)" \
  proxmox-backup-client backup pve-etc.pxar:/etc pve-root.pxar:/root pve-local.pxar:/usr/local
```

**Restores** work the same as before (**Storage → pbs → Backups → Restore**), plus **File Restore**, which lets you browse any container or VM backup and download single files or folders.

---

## 10. Off-site Copy (3-2-1)

The rule of thumb: **3** copies, on **2** kinds of storage, **1** somewhere else. Right now the backups are on the NAS, in the same house as the Proxmox host. A fire, a burst pipe, a power surge or ransomware on the network could take both.

Pick one:

- **The NAS's own backup app** (UGOS Pro's **Sync & Backup**) sends the `proxmox-backup` and `ha-backup` shares to a cloud bucket such as Backblaze B2 nightly, encrypted. Backing up only the last few days (or the weekly backups) keeps the cost to a few dollars a month.
- **A second NAS or USB disk at a relative's house** over Tailscale ([Local DNS guide §15](home-network-local-dns.md#_15-remote-access-tailscale-subnet-router)).
- **With PBS:** a second PBS somewhere else, using **Remotes** and a **Sync Job** to pull a copy of the datastore. Encrypted backups stay encrypted on the remote.

Home Assistant can also send its own backups to **Home Assistant Cloud** (Nabu Casa), if you subscribe.

---

## 11. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Job fails: `storage 'nas-backup' is not online` | NAS off, asleep, or its IP changed | Check the NAS is up at `192.168.87.165`, then `pvesm status`. Turn off disk hibernation for the backup volume if the NAS sleeps |
| `Permission denied` or `unable to create temporary directory` on the share | NFS rule squashes root | Set the backup share's NFS squash to **No mapping** ([Section 3.1](#_31-create-the-share-on-the-nas)) |
| VMs back up, but every **container** fails at once: `tar: …/dump/vzdump-lxc-….tmp: Cannot open: Permission denied` | Unprivileged containers write as uid `100000`, which the NAS refuses | Set `tmpdir: /var/tmp/vzdump` in `/etc/vzdump.conf` ([Section 3.3](#_33-give-vzdump-a-local-temp-folder-unprivileged-containers)) |
| VM backup log: `guest-fsfreeze-freeze failed - got timeout` | Guest agent option off, or not restarted since turning it on | Turn on **QEMU Guest Agent** in the VM's Options, then **shut down and start** the VM ([Section 5](#snapshot-mode-needs-the-guest-agent)) |
| Container shows a lock icon; `CT is locked (backup)` | A backup job was interrupted | `pct unlock <ctid>` (`qm unlock <vmid>` for a VM) |
| Container backup falls back to `suspend mode` | The container has a disk on storage without snapshots | Move that disk to `local-lvm`, or mark the mount point as not backed up |
| Backup fails partway with `no space left on device` | The NAS share is full, or the thin pool filled during fleecing or snapshots | Check `df -h /mnt/pve/nas-backup` and `lvs pve`. Lower retention, or turn off fleecing |
| Home Assistant slow or unresponsive during the backup | VM backup over NFS holding up writes | Turn on **Fleecing** to `local-lvm` ([Section 4](#_4-create-the-nightly-backup-job)) or move the schedule |
| Restored container has a new IP | Restored with **Unique** ticked, so it has a new MAC | Restore again without Unique, or update the router's DHCP reservation to the new MAC |
| Restored HA VM won't start: USB device not found | Bluetooth passthrough port missing on this hardware | `qm set <ha-vmid> -delete usb0`, or set the new port ([Section 8.3](#_83-the-host-died-rebuild-from-scratch), step 7) |
| No email after backup jobs | Mail on port 25 blocked by the ISP, or no address set for root | Add an SMTP target under **Datacenter → Notifications**, then **Test** it |

### Read a job's log

> 📍 **Run on:** Proxmox host shell

```bash
ls -1t /mnt/pve/nas-backup/dump/*.log | head -5     # newest logs
journalctl -u pvescheduler --since "-1d" | grep -i vzdump
```

Or click the job's entry in **Datacenter → Tasks** (bottom panel) and **Output**.

---

## 12. Maintenance

- **After each night:** nothing, if notifications are set to **On failure only** and none arrive.
- **Monthly:** glance at **nas-backup → Backups** to check every guest has a recent backup, and `df -h /mnt/pve/nas-backup` for space.
- **Every few months:** run the [test restore](#_7-test-a-restore) for AdGuard and Home Assistant.
- **Before a Proxmox major upgrade** (for example 8 → 9): run the backup job by hand (**Run now**) and `/usr/local/sbin/pve-host-backup`, and check both finished.
- **Before a risky change to one guest:** **Container → Backup → Backup now** to `nas-backup`, or a quick **Snapshot** if you'll roll back within a day (snapshots live on `local-lvm`, so they're not a backup).
- **New container or VM:** with **Selection mode: All**, it's included automatically. Check it shows up after the next run.
