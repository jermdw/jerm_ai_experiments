# Home Media Server Guide (Jellyfin on Proxmox Edition)

Run Jellyfin in a small unprivileged LXC on the Proxmox host, with Intel Quick Sync transcoding, the media library on a NAS over NFS, and a trusted HTTPS address at `https://jellyfin.lab.seavy.dev`. Add Jellyseerr so the household can request shows and movies from one page. Nothing is opened to the internet: remote viewing goes through the Tailscale subnet router from the [Local DNS guide](home-network-local-dns.md#_15-remote-access-tailscale-subnet-router).

This guide is one piece of the lab. The [Local DNS guide](home-network-local-dns.md) covers AdGuard, Nginx Proxy Manager and the wildcard certificate. The [Torrent Client + PIA VPN guide](torrent-client-pia-vpn.md) covers the Docker LXC, Sonarr, Radarr, and moving `/mnt/media` onto the NAS.

> ❓ **Draft:** boxes marked **To confirm** are my best guesses about how the lab is actually built. Check them against the real setup before relying on them.

---

## Architecture Overview

```mermaid
flowchart TD
    subgraph Clients["Clients"]
        TV["TVs / streaming boxes"]
        Phone["Phones & tablets"]
        Browser["Browsers"]
    end

    subgraph LAN["Home Network (192.168.87.0/24)"]
        AdGuard["AdGuard Home (192.168.87.157)<br/>*.lab.seavy.dev → .158"]
        NPM["Nginx Proxy Manager (192.168.87.158)<br/>wildcard cert *.lab.seavy.dev"]
        NAS[("UGREEN NAS (192.168.87.165)<br/>NFS export /volume1/media")]
        TS["Tailscale subnet router (192.168.87.164)"]
        subgraph PVE["Proxmox VE on a Beelink mini PC (192.168.87.151)"]
            Mount[("/mnt/media<br/>NFS mount")]
            iGPU["Intel iGPU<br/>/dev/dri/renderD128"]
            JF["Jellyfin LXC, CT 100 (192.168.87.161:8096)"]
            subgraph Docker["Docker LXC, CT 120 (192.168.87.206)"]
                Arr["Sonarr / Radarr / qBittorrent"]
                Seerr["Jellyseerr (:5055)"]
            end
        end
    end

    Clients -->|"DNS"| AdGuard
    Clients -->|"https://jellyfin.lab.seavy.dev<br/>https://requests.lab.seavy.dev"| NPM
    Phone -.->|"away from home"| TS --> NPM
    NPM --> JF
    NPM --> Seerr
    NAS -->|NFS| Mount
    Mount -->|"mp0, read-only"| JF
    Mount -->|"mp0, read/write"| Arr
    iGPU -->|"dev0 passthrough"| JF
    Seerr -->|API| JF
    Seerr -->|API| Arr
```

### Addresses used in this guide

| Device | IP | Name | Port |
| :--- | :--- | :--- | :--- |
| Proxmox VE host | `192.168.87.151` | `pve.lab.seavy.dev` | `8006` |
| Jellyfin (LXC) | `192.168.87.161` | `jellyfin.lab.seavy.dev` | `8096` |
| Docker LXC (CT 120) | `192.168.87.206` | — | Jellyseerr `5055` |
| Jellyseerr | runs in the Docker LXC | `requests.lab.seavy.dev` | `5055` |
| UGREEN NAS (DXP4800 GT) | `192.168.87.165` | `nas.lab.seavy.dev` | NFS (v3) |
| Nginx Proxy Manager | `192.168.87.158` | `npm.lab.seavy.dev` | `81` |

These match the [Local DNS guide's network map](home-network-local-dns.md#network-map). Following along on a different network? Substitute your own addresses.

### Where commands run

| Place | How to open it | Prompt looks like | Used for |
| :--- | :--- | :--- | :--- |
| **Proxmox host shell** | Web UI → your node → **Shell** | `root@pve:~#` | `pct` commands, `/etc/pve/lxc/*.conf`, the NFS mount |
| **Inside the Jellyfin LXC** | `pct enter 100` | `root@jellyfin:~#` | `vainfo`, Jellyfin service and updates |
| **Inside the Docker LXC** | `pct enter 120` | `root@docker:~#` | Jellyseerr (`docker compose`) |

---

## 1. Why Jellyfin in an LXC on the Proxmox Host

- **The host's iGPU does the transcoding.** Intel Quick Sync on the Proxmox host is far better supported by Jellyfin than the AMD or ARM chip in most NAS boxes. An LXC shares the host kernel, so the iGPU can be handed to Jellyfin without dedicating it to a VM.
- **The NAS only stores files.** Compute stays on Proxmox, storage stays on the RAID 1 pool, and `/mnt/media` looks the same to every container.
- **A separate LXC from the Docker stack.** Jellyfin is the one service everyone in the house uses. Keeping it out of the Docker LXC means rebuilding the arr stack never interrupts a movie.

---

## 2. Hardware: Intel Quick Sync (QSV)

Proxmox runs on a **Beelink mini PC**. Most Beelink models use an Intel chip with Quick Sync, including the low-power N-series (N100, N150, N200, N305), which handles 4K HDR HEVC and AV1 decoding. To see which CPU yours has:

```bash
grep -m1 'model name' /proc/cpuinfo
```

> ❓ **To confirm:** the Beelink's exact CPU, so the settings in §7.3 can be tied to the right row below.

Quick Sync offloads video decoding and encoding to dedicated silicon on the Intel graphics die, so several 1080p or 4K transcodes run at a few percent CPU.

| Generation | Code Name | Example CPU | H.264 (AVC) | H.265 (HEVC) 8-bit | H.265 (HEVC) 10-bit | AV1 Decode |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: |
| **4th Gen** | Haswell | i7-4770, i7-4790 | Full | No | No | No |
| **6th Gen** | Skylake | i7-6700 | Full | Full (Decode/Encode) | No | No |
| **7th–10th Gen** | Kaby Lake / Comet Lake | i7-7700, i7-8700, i7-10700 | Full | Full | **Full (4K HDR)** | No |
| **11th+ Gen** | Tiger / Alder Lake | i7-11700, i7-12700 | Full | Full | Full | **Full** |
| **N-series** | Alder Lake-N / Twin Lake | N100, N150, N305 | Full | Full | Full | **Full** |

### BIOS settings on the Beelink

1. **Integrated graphics: Enabled.** Leave the iGPU on even if a discrete GPU is installed.
2. **Restore on AC Power Loss: Power On.** After a power cut, the host comes back by itself. Pair this with the boot-order fix in the torrent guide so containers wait for the NAS.
3. **ErP / EuP: Disabled**, so the NIC doesn't sleep.

### Check the iGPU on the host

> 📍 **Run on:** Proxmox host shell

```bash
ls -l /dev/dri
```

You should see `card0` (or `card1`) and `renderD128`. If `/dev/dri` is missing, the iGPU is disabled in the BIOS or the `i915` driver didn't load (`dmesg | grep -i i915`).

---

## 3. Media Storage: the NAS Mount

Jellyfin reads the same `/mnt/media` that Sonarr, Radarr and qBittorrent write to. On this lab, `/mnt/media` on the Proxmox host is an NFS mount of the NAS:

```text
NAS 192.168.87.165:/volume1/media  ──NFS──►  Proxmox host /mnt/media
                                              ├─ mp0 (read/write) ──►  Docker LXC /mnt/media
                                              └─ mp0 (read-only)  ──►  Jellyfin LXC /mnt/media
```

Setting up that mount (the NAS share, the `fstab` line, the `chattr +i` safeguard and the boot-order drop-in) is covered step by step in [Torrent guide §12: Move media to a NAS](torrent-client-pia-vpn.md#move-media-to-a-nas-nfs). Don't repeat it here. Just confirm it's in place:

> 📍 **Run on:** Proxmox host shell

```bash
findmnt /mnt/media           # SOURCE should be 192.168.87.165:/volume1/media
ls /mnt/media                # downloads  movies  tv
```

> [!NOTE]
> **Why the host mounts it, not Jellyfin:** unprivileged LXCs aren't allowed to mount NFS. The host mounts the share once and bind-mounts it into each container.

### Let Jellyfin past the NAS's ACL (UGREEN/UGOS)

Jellyfin runs as `jellyfin` (UID 107 inside the container), which reaches the NAS as UID `100107`. That works while the share uses plain Linux permissions. But UGOS can convert the share to its own ACL (see [Torrent guide §12, step 7a](torrent-client-pia-vpn.md#move-media-to-a-nas-nfs)), which allows only NAS users and the media apps' ID `101000`. Jellyfin is then locked out. The library still shows titles from its database, but every movie fails with **Playback failed due to a fatal player error**.

UGOS's NFS server **only checks a process's primary group** and ignores supplementary groups. So adding `jellyfin` to a group isn't enough: the Jellyfin service has to run with that group as its *primary* group. Container GID `1000` maps to host GID `101000`, which the ACL already allows:

> 📍 **Run on:** Jellyfin LXC shell

```bash
groupadd -g 1000 media
mkdir -p /etc/systemd/system/jellyfin.service.d
cat > /etc/systemd/system/jellyfin.service.d/nas-media-group.conf <<'EOF'
# UGOS NFS only honors the primary group; gid 1000 here = host gid 101000, which the NAS ACL allows.
[Service]
Group=media
EOF
systemctl daemon-reload && systemctl restart jellyfin
grep -E '^(Gid|Groups)' /proc/$(systemctl show -p MainPID --value jellyfin)/status   # Gid 1000; Groups still list video/render
```

`Group=` changes only the service's primary group. The supplementary groups still come from the `jellyfin` account, so `video` and `render` (for the iGPU) stay. FFmpeg inherits the same identity because Jellyfin starts it. The mount is read-only (`ro=1`), so this grants read access only.

If playback still fails for a minute right after the change, wait and retry. The host's NFS client caches recent "access denied" answers for a short time.

---

## 4. Create the Jellyfin LXC

> 📍 **Run on:** Proxmox host shell

The community [Proxmox VE Helper-Scripts](https://community-scripts.github.io/ProxmoxVE/) have a Jellyfin script that creates the container, installs Jellyfin from the official repository, and sets up iGPU access. Read the script before running it.

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/community-scripts/ProxmoxVE/main/ct/jellyfin.sh)"
```

- Keep the container **unprivileged** (the default).
- About **2 cores, 2–4 GB RAM and 16 GB disk**. The library database, poster artwork and the transcode cache live on this disk. The media itself doesn't.
- Give it the address `192.168.87.161`, either as a static IP in the script's advanced settings or with a DHCP reservation on the router, like the other LXCs.
- Note the container ID. On this lab it's `100`, which the commands below use.

> ❓ **To confirm:** that the existing Jellyfin LXC was made with this helper script, and is unprivileged. If it was installed by hand or in Docker, sections 5 and 6 still apply, but the package and service names differ.

---

## 5. Pass the iGPU into the LXC

The container needs the render node, `/dev/dri/renderD128`, and permission to use it. On Proxmox VE 8.2 and later, a `dev0` entry handles both the device and the group ownership, with no raw `lxc.cgroup2` lines.

### 5.1 Check what's already there

> 📍 **Run on:** Proxmox host shell

```bash
pct config 100 | grep -E '^dev|^lxc'
```

If the helper script already added a `dev0: /dev/dri/renderD128,...` line, skip to 5.3.

### 5.2 Add the render node

Find the `render` group's ID **inside** the container. It's often different from the host's:

```bash
pct exec 100 -- getent group render     # e.g. render:x:104:jellyfin
```

Then pass the device with that group ID and restart:

```bash
pct set 100 -dev0 /dev/dri/renderD128,gid=104    # use the number from above
pct reboot 100
```

You can do the same in the web UI: **CT → Resources → Add → Device Passthrough**, path `/dev/dri/renderD128`, GID in CT `104`.

### 5.3 Verify inside the container

> 📍 **Run on:** inside the Jellyfin LXC (`pct enter 100`)

```bash
ls -l /dev/dri/renderD128                  # group should be "render"
id jellyfin                                # should list the render group
```

If `jellyfin` isn't in the `render` group, add it and restart the service:

```bash
usermod -aG render,video jellyfin
systemctl restart jellyfin
```

Check that the driver sees Quick Sync, using the copy of `vainfo` that ships with Jellyfin's ffmpeg:

```bash
/usr/lib/jellyfin-ffmpeg/vainfo --display drm --device /dev/dri/renderD128
```

You should see entries like `VAProfileH264High : VAEntrypointVLD` (decode) and `VAEntrypointEncSlice` (encode). If it errors with `libva error: ... iHD_drv_video.so init failed`, install the Intel media driver inside the container: `apt install -y intel-media-va-driver-non-free` (needs the `non-free` component in `/etc/apt/sources.list`).

---

## 6. Give Jellyfin the Library (Read-Only)

> 📍 **Run on:** Proxmox host shell

```bash
pct set 100 -mp0 /mnt/media,mp=/mnt/media,ro=1
pct reboot 100
pct exec 100 -- ls /mnt/media
```

**Why read-only:** Jellyfin only needs to read the files. A read-only mount means nothing in Jellyfin (a plugin, a metadata setting, a mistaken delete in the UI) can change or remove media that Sonarr and Radarr manage.

**Permissions:** the files on the NAS are owned by `101000` (the Docker LXC's user 1000). Jellyfin runs as a different user, so it reads them through the "other" permission bits. Sonarr, Radarr and qBittorrent create files as `644` and folders as `755` by default, which is enough. If a library shows up empty, check with `ls -ln /mnt/media/movies` on the host.

---

## 7. Configure Jellyfin

Open `http://192.168.87.161:8096` the first time (the HTTPS name comes in §8).

### 7.1 Setup wizard and libraries

1. Pick a language and create the admin account.
2. Add libraries:

| Library | Content type | Folder |
| :--- | :--- | :--- |
| Movies | Movies | `/mnt/media/movies` |
| Shows | Shows | `/mnt/media/tv` |

3. Leave **Save artwork into media folders** and **NFO saving** **off**. The mount is read-only, so Jellyfin keeps metadata in its own database instead.

### 7.2 Library scans on NFS

NFS doesn't send file-change notifications, so Jellyfin's **Real time monitoring** won't notice new files. Two fixes, use both:

- **Let Sonarr and Radarr tell Jellyfin.** In each, go to **Settings → Connect → + → Emby / Jellyfin**. Host `192.168.87.161`, port `8096`, an API key from **Jellyfin Dashboard → API Keys**, and turn on **Update Library**. New episodes appear within seconds of import.
- **Keep the scheduled scan** (**Dashboard → Scheduled Tasks → Scan Media Library**, every 12 hours by default) as a backstop.

### 7.3 Hardware transcoding

**Dashboard → Playback → Transcoding:**

- **Hardware acceleration:** **Intel QuickSync (QSV)**. If QSV fails, **Video Acceleration API (VAAPI)** with device `/dev/dri/renderD128` is the fallback.
- **Enable hardware decoding for:** H.264, HEVC, and **HEVC 10bit** on 7th Gen or newer. VP9 and AV1 only where the table in §2 says your CPU supports them.
- **Enable hardware encoding:** on. **Allow encoding in HEVC format:** on if supported.
- **Enable VPP Tone mapping:** on, so HDR files look right when transcoded to SDR.
- Click **Save**.

**Test it:** play a high-bitrate file, then change the quality to **720p - 4 Mbps**. In **Dashboard**, the active session should say **Transcoding** with the video codec marked as hardware. On the Proxmox host, `apt install -y intel-gpu-tools && intel_gpu_top` shows the **Video** engine busy while CPU stays low.

> ❓ **To confirm:** the Jellyfin version on the LXC. These menu names match Jellyfin 10.10 and 10.11.

---

## 8. HTTPS Name Through Nginx Proxy Manager

The wildcard rewrite `*.lab.seavy.dev → 192.168.87.158` already sends `jellyfin.lab.seavy.dev` to Nginx Proxy Manager. The proxy host is listed in [Local DNS guide §10](home-network-local-dns.md#_10-add-proxy-hosts). If it isn't there yet, add it:

| Field | Value |
| :--- | :--- |
| Domain Names | `jellyfin.lab.seavy.dev` |
| Scheme | `http` |
| Forward Hostname / IP | `192.168.87.161` |
| Forward Port | `8096` |
| Websockets Support | ✅ **Required** for playback progress, SyncPlay and remote control |
| Block Common Exploits | ✅ |
| SSL tab | the `*.lab.seavy.dev` wildcard certificate, **Force SSL** ✅, **HTTP/2** ✅ |

Then tell Jellyfin about the proxy. **Dashboard → Networking:**

- **Known proxies:** `192.168.87.158`. Without it, Jellyfin logs every request as coming from NPM's address and can't tell LAN clients from each other.
- **Published server URIs** (optional): `all=https://jellyfin.lab.seavy.dev`, so the server advertises its HTTPS name to apps that discover it on the LAN.

Restart Jellyfin (`systemctl restart jellyfin` in the LXC), then open `https://jellyfin.lab.seavy.dev`. In the TV and phone apps, use that same address as the server.

---

## 9. Jellyseerr: Requests for the Household

Jellyseerr gives everyone one page to browse and request movies and shows. Users sign in with their **Jellyfin** accounts, and approved requests go straight to Sonarr or Radarr.

```mermaid
flowchart LR
    User["Family member<br/>https://requests.lab.seavy.dev"] --> NPM["Nginx Proxy Manager"] --> Seerr["Jellyseerr<br/>(Docker LXC :5055)"]
    Seerr -->|"sign-in, 'already have it?'"| JF["Jellyfin<br/>192.168.87.161:8096"]
    Seerr -->|"TV requests"| Sonarr["sonarr:8989"]
    Seerr -->|"movie requests"| Radarr["radarr:7878"]
```

It runs in the **Docker LXC** beside Sonarr and Radarr, so it can reach them by container name.

### 9.1 Add the service

> 📍 **Run on:** inside the Docker LXC (`pct enter 120`)

```bash
cd ~/torrent && nano docker-compose.yml
```

Add under `services:`, with the same indentation as `sonarr` and `radarr`:

```yaml
  jellyseerr:
    image: fallenbagel/jellyseerr:latest
    container_name: jellyseerr
    environment:
      - TZ=America/New_York
    volumes:
      - ./jellyseerr:/app/config
    ports:
      - 5055:5055
    restart: unless-stopped
```

```bash
docker compose up -d jellyseerr
docker compose logs -f jellyseerr        # wait for "Server ready on port 5055"
```

> ❓ **To confirm:** the Jellyseerr and Overseerr projects announced a merge under the name **Seerr**. Check the project's page for the current image name before you deploy. The settings below should be the same either way.

### 9.2 Proxy host

**Nginx Proxy Manager → Hosts → Proxy Hosts → Add Proxy Host:**

| Field | Value |
| :--- | :--- |
| Domain Names | `requests.lab.seavy.dev` |
| Scheme | `http` |
| Forward Hostname / IP | `192.168.87.206` |
| Forward Port | `5055` |
| Websockets Support | ✅ |
| Block Common Exploits | ✅ |
| SSL tab | `*.lab.seavy.dev` wildcard, **Force SSL** ✅ |

No DNS change is needed: the wildcard rewrite already covers the new name. It is listed in the Local DNS guide's **All proxy hosts** table.

### 9.3 First-time setup

Open `https://requests.lab.seavy.dev` and choose **Jellyfin** as the server type.

| Setting | Value | Why |
| :--- | :--- | :--- |
| Jellyfin URL | `http://192.168.87.161:8096` | Use the IP, not the `lab` name. The Docker LXC's DNS points at public resolvers ([torrent guide troubleshooting](torrent-client-pia-vpn.md#_11-troubleshooting)), which don't know `lab.seavy.dev`. |
| Email / username | your Jellyfin admin account | Becomes the Jellyseerr admin |
| External URL | `https://jellyfin.lab.seavy.dev` | Used for the "Play on Jellyfin" links people click |

Then **Sync Libraries**, tick **Movies** and **Shows**, and run a **Manual Library Scan**, so Jellyseerr knows what you already have.

**Services → Add Radarr Server:**

| Field | Value |
| :--- | :--- |
| Hostname | `radarr` |
| Port | `7878` |
| API Key | Radarr → **Settings → General → API Key** |
| Quality Profile | your usual one |
| Root Folder | `/data/movies` |
| Default Server | ✅ |

**Services → Add Sonarr Server:** the same, with hostname `sonarr`, port `8989`, root folder `/data/tv`, and **Season Folders** ✅.

Click **Test** on each before saving. `radarr` and `sonarr` resolve because all the containers share the compose file's network.

### 9.4 Users

- **Settings → Users → Import Jellyfin Users** brings in the household's accounts.
- Give family members **Request** permission. Leave **Auto-Approve** off at first, so you see what's being requested and how much NAS space it'll take. Turn it on per user once you trust the pattern.
- **Settings → General → Application URL:** `https://requests.lab.seavy.dev`, so links in notifications point to the right place.

---

## 10. Remote Access

Away from home, use the **Tailscale subnet router** from [Local DNS guide §15](home-network-local-dns.md#_15-remote-access-tailscale-subnet-router). It routes AdGuard and Nginx Proxy Manager, so every `lab` name, including `jellyfin.lab.seavy.dev` and `requests.lab.seavy.dev`, works on a phone with the same certificate as at home. No changes to Jellyfin, Jellyseerr or Tailscale are needed for new proxy hosts.

> [!NOTE]
> Through the subnet router, remote viewers look like LAN clients to Jellyfin, so its **Internet streaming bitrate limit** doesn't apply. To save mobile data, set a maximum bitrate in the phone app. The Local DNS guide explains how to keep real `100.x` addresses if you want server-side limits.

Don't forward port 8096 or 5055 on the router.

---

## 11. Maintenance

### Update Jellyfin

> 📍 **Run on:** inside the Jellyfin LXC

```bash
apt update && apt upgrade -y
```

The helper-script containers also accept `update` at the shell prompt, which runs the script's own update routine.

### Update Jellyseerr

> 📍 **Run on:** inside the Docker LXC

```bash
cd ~/torrent && docker compose pull jellyseerr && docker compose up -d jellyseerr
```

### Back up the Jellyfin LXC

**Datacenter → Backup → Add**, select `100`, mode **Snapshot**. Bind mounts (`mp0`) are **not** included in Proxmox backups, so the backup holds only Jellyfin's config and database: small and quick. Snapshots on the NAS look after the media.

### Check disk space

```bash
pct exec 100 -- df -h /          # container disk: database, artwork, transcode cache
pct resize 100 rootfs +8G        # if it's getting full
```

A large library's artwork and the transcode cache can outgrow 16 GB. **Dashboard → Playback → Transcoding → Delete segments** on (the default) keeps the cache from piling up.

---

## 12. Troubleshooting

| Symptom | Likely cause | Fix |
| :--- | :--- | :--- |
| Every title fails with **Playback failed due to a fatal player error**; `FFmpeg exited with code 243`, and the `FFmpeg.Transcode-*.log` shows `Error opening input: Permission denied` | The NAS's ACL doesn't allow Jellyfin's user ID (common on UGOS after a NAS restart) | Run the Jellyfin service with GID 1000 as its primary group (§3, **Let Jellyfin past the NAS's ACL**). |
| Playback fails as soon as it transcodes; log shows `Failed to initialise VAAPI` or `No VA display found` | Render node not passed through, or wrong GID | §5: `pct config` should show `dev0: /dev/dri/renderD128,gid=<render gid in CT>`, and `id jellyfin` should list `render` |
| `vainfo` works as root but transcoding still fails | `jellyfin` user isn't in the `render` group | `usermod -aG render,video jellyfin && systemctl restart jellyfin` |
| Session shows **Transcoding** but CPU is at 100% | Hardware decoding on, but the codec isn't supported by this CPU generation, so it falls back to software | Untick codecs your CPU can't do (§2 table) |
| Libraries empty after a reboot | Proxmox started the Jellyfin LXC before the NAS was mounted | On the host: `mount /mnt/media && pct reboot 100` ([torrent guide §12, step 7](torrent-client-pia-vpn.md#move-media-to-a-nas-nfs)) |
| New episodes don't show up until the next scan | NFS doesn't send change notifications | Add the **Emby / Jellyfin** connection in Sonarr and Radarr (§7.2) |
| `https://jellyfin.lab.seavy.dev` loads, but playback progress doesn't save or the remote-control button is missing | Websockets off in the NPM proxy host | Turn on **Websockets Support** (§8) |
| Jellyseerr: `Failed to connect to Jellyfin` during setup | Used the `lab` name, which the Docker LXC can't resolve | Use `http://192.168.87.161:8096` (§9.3) |
| Jellyseerr: Radarr or Sonarr test fails | Wrong hostname or API key | Use `radarr` / `sonarr` (container names), not `localhost` |
| Jellyseerr says a movie isn't available, but it plays in Jellyfin | Library not synced | **Settings → Jellyfin → Sync Libraries**, then **Manual Library Scan** |

---

## Appendix: Plain Ubuntu and Docker Host

The earlier version of this guide ran Jellyfin on a dedicated Ubuntu Server 24.04 box with Docker. If you're not using Proxmox, the short version is:

```bash
# Docker Engine and the Compose plugin from Docker's apt repository
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt update && sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker $USER && newgrp docker
```

```yaml
services:
  jellyfin:
    image: jellyfin/jellyfin:latest
    container_name: jellyfin
    user: 1000:1000
    network_mode: host
    group_add:
      - "107"                 # getent group render | cut -d: -f3
    devices:
      - /dev/dri:/dev/dri
    volumes:
      - ./config:/config
      - ./cache:/cache
      - /mnt/media:/mnt/media:ro
    environment:
      - TZ=America/New_York
    restart: unless-stopped
```

Mount the media drive at `/mnt/media` in `/etc/fstab` first, then follow §7 onward. Libraries are still `/mnt/media/movies` and `/mnt/media/tv`.
