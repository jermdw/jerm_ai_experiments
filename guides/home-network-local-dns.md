# Home Network Local DNS Guide (seavy.dev Edition)

Type `pve.lab.seavy.dev` instead of `https://192.168.87.151:8006` for every service on the home network. This guide uses AdGuard Home for local DNS and Nginx Proxy Manager as a reverse proxy. A wildcard Let's Encrypt certificate is issued through Cloudflare's DNS API, so every service gets a trusted HTTPS padlock and no ports are opened to the internet.

---

## Architecture Overview

```mermaid
flowchart TD
    Client["Browser: https://pve.lab.seavy.dev"]

    subgraph LAN["Home Network"]
        AdGuard["AdGuard Home LXC (192.168.87.157)<br/>rewrite: *.lab.seavy.dev → 192.168.87.158"]
        NPM["Nginx Proxy Manager LXC (192.168.87.158)<br/>wildcard cert *.lab.seavy.dev"]
        PVE["Proxmox VE (192.168.87.151:8006)"]
        HA["Home Assistant (192.168.87.148:8123)"]
    end

    subgraph Cloud["Internet (certificate issuance only)"]
        CF["Cloudflare DNS (seavy.dev)"]
        LE["Let's Encrypt"]
    end

    Client -->|1. DNS query| AdGuard
    Client -->|2. HTTPS request| NPM
    NPM -->|pve.lab.seavy.dev| PVE
    NPM -->|ha.lab.seavy.dev| HA
    NPM -.->|DNS-01 TXT record via API| CF
    LE -.->|verifies TXT record| CF
```

### Network Map

This guide uses the real addresses on my network: a Google Wifi router (`192.168.87.0/24`) behind an AT&T Fiber gateway. Every address below has a **DHCP reservation** so it never changes (see [Section 5](#_5-reserve-ip-addresses)).

| Device | IP | Local name | Reached at |
|---|---|---|---|
| Google Wifi router | `192.168.87.1` | — | Google Home app |
| Proxmox VE host | `192.168.87.151` | `pve.lab.seavy.dev` | `https://…:8006` |
| Home Assistant | `192.168.87.148` | `ha.lab.seavy.dev` | `http://…:8123` |
| AdGuard Home (LXC) | `192.168.87.157` | `adguard.lab.seavy.dev` | `http://…:80` (setup wizard on `:3000`) |
| Nginx Proxy Manager (LXC) | `192.168.87.158` | `npm.lab.seavy.dev` | `http://…:81` |
| Netronome (LXC) | `192.168.87.159` | — | |
| VictoriaLogs (LXC) | `192.168.87.160` | — | |
| Jellyfin (LXC) | `192.168.87.161` | `jellyfin.lab.seavy.dev` | `http://…:8096` |
| Docker LXC (qBittorrent, Sonarr, Radarr, Jellyseerr) | `192.168.87.206` | `requests.lab.seavy.dev` (Jellyseerr) | Jellyseerr `http://…:5055` |
| go2rtc (LXC) | `192.168.87.162` | — | |
| Claude Code (LXC) | `192.168.87.163` | — | Claude app / claude.ai/code via Remote Control ([guide](claude-code-remote-lxc.md)) |
| Tailscale subnet router (LXC) | `192.168.87.164` | — | Tailscale admin console ([Section 15](#_15-remote-access-tailscale-subnet-router)) |
| UGREEN NAS (DXP4800 GT) | `192.168.87.165` | `nas.lab.seavy.dev` | `http://…:9999` (UGOS Pro; NFS share for `/mnt/media`, [torrent guide](torrent-client-pia-vpn.md#move-media-to-a-nas-nfs)) |
| TC002 Now Playing (LXC) | `192.168.87.146` | — | |
| AWTRIX clock (Ulanzi TC002) | `192.168.87.141` | — | `http://…:80` |
| SONOFF Dongle Max (Zigbee) | `192.168.87.195` | `zigbee.lab.seavy.dev` | `http://…:80`, Zigbee TCP `6638` ([Zigbee guide](home-assistant-zigbee.md)) |

> Following along on a different network? Substitute your own addresses everywhere `192.168.87.x` appears.

---

## 1. Why Not `.local`?

`.local` is reserved for **mDNS** (Bonjour/Avahi, RFC 6762). macOS, iOS, and most Linux systems send any `*.local` lookup to multicast instead of your DNS server. The result is inconsistent: names work on some devices, fail on others, or take several seconds to resolve.

| Suffix | Verdict |
|---|---|
| `.local` | ❌ Conflicts with mDNS |
| `home.arpa` | ✅ The official reserved name for home networks (RFC 8375), but you can't get trusted certificates for it |
| `.internal` / `.lan` | ⚠️ They resolve fine, but you can't get trusted certificates for them |
| **A subdomain of a domain you own** (`lab.seavy.dev`) | ✅ **Best option:** real, publicly trusted HTTPS certificates |

### Why a subdomain (`lab.`) instead of the bare domain?

Putting home services under `*.lab.seavy.dev` keeps `seavy.dev` and `www.seavy.dev` free for anything public later. A local wildcard on the bare domain (`*.seavy.dev`) would override any public subdomains for devices on your network.

---

## 2. Comparing Local DNS Options

| Option | Pros | Cons |
|---|---|---|
| **Router DNS** (UniFi, OPNsense, pfSense, OpenWrt) | Nothing new to run | Most ISP routers don't support it |
| **Pi-hole** | Popular, blocks ads | Wildcards need a manual dnsmasq config file |
| **AdGuard Home** ⭐ | Clean UI, **wildcard DNS rewrites** built in, encrypted upstreams | One more service to keep running |
| **Technitium DNS** | Full authoritative DNS server, good for learning | More than most home labs need |
| `/etc/hosts` | Zero setup | Edited per machine, doesn't work on phones |
| **Tailscale MagicDNS** | Works away from home | Only covers devices on your Tailscale network |

**This guide uses AdGuard Home** because of its wildcard rewrites: a single rule covers every current and future service.

---

## 3. Important: `.dev` Is HTTPS-Only

Every `.dev` domain is on the browser **HSTS preload list**. Chrome, Firefox, Safari, and Edge refuse to load any `.dev` site over plain `http://`. Valid TLS certificates are a requirement here, not an extra. The reverse proxy and wildcard certificate below handle this.

---

## 4. Create a Cloudflare API Token

Nginx Proxy Manager uses this token to create temporary TXT records that prove to Let's Encrypt you own the domain.

1. Cloudflare dashboard → **My Profile** → **API Tokens** → **Create Token**
2. Choose the **Edit zone DNS** template
3. Configure it:
   - **Permissions:** `Zone` → `DNS` → `Edit`
   - **Zone Resources:** `Include` → `Specific zone` → `seavy.dev`
4. Create the token and **copy it somewhere safe**. Cloudflare only shows it once.

> 🔒 Scoping the token to a single zone means a leaked token can only edit DNS for `seavy.dev`, not your whole Cloudflare account.

---

## 5. Reserve IP Addresses

DNS records and proxy hosts point at fixed IPs, so a device that gets a new address from DHCP after a reboot breaks them. Give every homelab device a **DHCP reservation** on the router.

**Google Wifi / Nest Wifi:** Google Home app → **Wi-Fi** → **Settings** → **Advanced networking** → **DHCP IP reservations** → **+**, choose the device, keep its current IP, and save.

- Match devices by **MAC address**. Proxmox VMs and containers all start with `bc:24:11`. ESP32 devices like the AWTRIX clock often show up unnamed.
- Leave most Proxmox containers on **DHCP** in the helper scripts and reserve them here, so every address is managed in one place. **AdGuard is the exception:** give it a static IP in Proxmox too (below).
- The Proxmox host sets its own static IP during install. Reserve it anyway so the router never hands `.151` to another device.
- Reserve **AdGuard (`.157`) and Nginx Proxy Manager (`.158`) first**. If either moves, DNS or the proxy breaks for the whole house.

**Pin AdGuard with a static IP as well.** The router sends every DNS query to AdGuard's address, so if AdGuard ever comes back from DHCP with a different one (a lost reservation, a router reset, a replaced router), every lookup on the network fails. Setting the IP in Proxmox means AdGuard keeps it no matter what the router does. After installing AdGuard (§6), run on the Proxmox host:

```bash
pct config <adguard-ctid> | grep ^net0      # note the hwaddr (MAC address)
cp /etc/pve/lxc/<adguard-ctid>.conf /root/<adguard-ctid>.conf.bak
pct set <adguard-ctid> -net0 name=eth0,bridge=vmbr0,hwaddr=<MAC>,ip=192.168.87.157/24,gw=192.168.87.1,type=veth
pct reboot <adguard-ctid>                    # drops any old DHCP address; DNS is down ~10 s
pct exec <adguard-ctid> -- ip -4 addr show eth0
```

Keep the **DHCP reservation** for the same MAC and IP on the router anyway. The router doesn't know about the static IP, and without the reservation it could hand `.157` to another device, which would then clash with AdGuard.
- If a device uses a randomized ("private") Wi-Fi MAC address, turn that off or the reservation won't stick.

---

## 6. Install AdGuard Home (Proxmox LXC)

Run this from the Proxmox host shell (**Datacenter → your node → Shell**). It uses the community-maintained [Proxmox VE Helper-Scripts](https://community-scripts.github.io/ProxmoxVE/). Read the script before running it.

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/community-scripts/ProxmoxVE/main/ct/adguard.sh)"
```

- Accept the defaults (DHCP), then reserve the container's IP on the router. Here it's `192.168.87.157`. Every device will use this address for DNS, so it must never change.
- Open `http://192.168.87.157:3000` to run the setup wizard:
  - **Admin web interface:** all interfaces, port **80**
  - **DNS server:** all interfaces, port **53**
  - Create an admin username and password
- After setup the dashboard moves to `http://192.168.87.157`, and port 3000 stops responding.
- **Set Query logs retention to 7 days** under **Settings → General settings → Query logs**. AdGuard keeps 90 days by default, and on a busy network the log grows to around 1 GB. The helper script's default disk is only 2 GB, so it can fill up (§14).

### Recommended upstream DNS servers

**Settings → DNS settings → Upstream DNS servers:**

```text
https://dns.cloudflare.com/dns-query
https://dns.quad9.net/dns-query
```

- Choose **Parallel requests**.
- **Bootstrap DNS servers:** `1.1.1.1` and `9.9.9.9`. AdGuard uses these to look up the DoH servers' own hostnames.
- Click **Test upstreams**, then **Apply**.

### ⚠️ Two required settings when the router forwards DNS

Google Wifi (and many ISP routers) never hands AdGuard's address to devices. It gives them **itself** (`192.168.87.1`) as their DNS server and forwards every query to AdGuard. AdGuard's defaults assume each device talks to it directly, so two settings need to change. Without them, DNS for the whole house becomes slow and unreliable.

**Settings → DNS settings:**

| Section | Setting | Value | Why |
|---|---|---|---|
| DNS server configuration | **Rate limit** | **`0`** | The default limit is 20 queries per second per `/24` subnet. Every query in the house arrives from the router's one address, so normal traffic goes over the limit and AdGuard silently drops UDP queries. |
| Private reverse DNS servers | **Use private reverse DNS resolvers** | **unchecked** | Otherwise AdGuard sends private reverse lookups to the router (its own DNS server from DHCP), and the router sends them straight back to AdGuard. That's a **DNS loop** (see below). |

Each section on that page has its **own Save button**. Saving one section doesn't save the others.

Equivalent lines in `/opt/AdGuardHome/AdGuardHome.yaml`:

```yaml
dns:
  ratelimit: 0
  use_private_ptr_resolvers: false
```

#### The DNS loop, explained

```text
Mac asks: "lb._dns-sd._udp.0.87.168.192.in-addr.arpa?"   (Bonjour service discovery)
  → Google Wifi router: "don't know, ask my upstream"          → AdGuard
  → AdGuard: "private IP range, ask the private PTR resolver"  → router (from /etc/resolv.conf)
  → router: "don't know, ask my upstream"                       → AdGuard → …
```

Apple devices send these Bonjour lookups (`b._dns-sd._udp…`, `lb._dns-sd._udp…`, private `ip6.arpa` lookups) constantly. Each one bounces back and forth until it times out after about 2 seconds. The looping queries fill AdGuard's 300 worker slots (`max_goroutines`), so it stops reading its UDP socket, and the kernel drops ordinary lookups like `github.com`. On this network that meant about **80 dropped queries per second** with the CPU almost idle. Unchecking the setting makes AdGuard answer private reverse lookups itself with NXDOMAIN, which breaks the loop.

> The only cost: AdGuard can't show device names in its logs. With Google Wifi that costs nothing, because every query appears to come from `192.168.87.1` anyway.

---

## 7. Add the Wildcard DNS Rewrite

**Filters → DNS rewrites → Add DNS rewrite:**

| Domain | Answer |
|---|---|
| `*.lab.seavy.dev` | `192.168.87.158` (Nginx Proxy Manager IP) |
| `lab.seavy.dev` | `192.168.87.158` |

Every `*.lab.seavy.dev` name now resolves to the reverse proxy, which routes each request to the right service by hostname.

> 💡 **Why DNS alone isn't enough:** DNS maps a name to an IP address, never to a port. Proxmox is on `:8006` and Home Assistant is on `:8123`, so without a proxy you would still be typing ports. The proxy reads the requested hostname and forwards to the correct port.

---

## 8. Install Nginx Proxy Manager (Proxmox LXC)

From the Proxmox host shell:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/community-scripts/ProxmoxVE/main/ct/nginxproxymanager.sh)"
```

- Accept the defaults (DHCP), then reserve the container's IP on the router. Here it's `192.168.87.158`.
- Open the admin UI at `http://192.168.87.158:81`. Port 3000 on this container is NPM's internal API, not the UI. Check the helper script's output for the default login, then change it right away.

---

## 9. Issue the Wildcard Certificate

**SSL Certificates → Add SSL Certificate → Let's Encrypt:**

1. **Domain Names:** `*.lab.seavy.dev` and `lab.seavy.dev`
2. Turn on **Use a DNS Challenge**
3. **DNS Provider:** Cloudflare
4. **Credentials File Content:**
   ```ini
   dns_cloudflare_api_token = <your-token-here>
   ```
5. Agree to the Let's Encrypt terms and save. Issuance takes about 30 to 60 seconds.

Nginx Proxy Manager renews the certificate automatically before its 90-day expiry using the same token.

> 💡 **Why this works for private services:** the DNS-01 challenge only checks a TXT record in public DNS. Let's Encrypt never connects to your server, so a service that's only reachable on your home network still gets a publicly trusted certificate.

---

## 10. Add Proxy Hosts

**Hosts → Proxy Hosts → Add Proxy Host.** Repeat for each service.

### Proxmox VE

| Field | Value |
|---|---|
| Domain Names | `pve.lab.seavy.dev` |
| Scheme | `https` (Proxmox serves its own self-signed certificate) |
| Forward Hostname / IP | `192.168.87.151` (your Proxmox host) |
| Forward Port | `8006` |
| Websockets Support | ✅ **Required** for the noVNC/xterm.js console |
| Block Common Exploits | ✅ |

**SSL tab:** select the `*.lab.seavy.dev` certificate and turn on **Force SSL** and **HTTP/2 Support**.

### Home Assistant

| Field | Value |
|---|---|
| Domain Names | `ha.lab.seavy.dev` |
| Scheme | `http` (Home Assistant serves plain HTTP; `https` here causes a **502 Bad Gateway**) |
| Forward Hostname / IP | `192.168.87.148` |
| Forward Port | `8123` |
| Websockets Support | ✅ **Required.** Without it HA loads but shows "Unable to connect" |
| Block Common Exploits | ✅ |

**SSL tab:** the same wildcard certificate, with **Force SSL** and **HTTP/2 Support** on.

Home Assistant rejects proxied requests with **400: Bad Request** until it trusts the proxy. Add this to `configuration.yaml` (the **File editor** add-on is the easiest way), then restart HA:

```yaml
http:
  use_x_forwarded_for: true
  trusted_proxies:
    - 192.168.87.158   # Nginx Proxy Manager
```

> 💡 **Scheme rule of thumb:** the Scheme setting is the protocol between NPM and the service, not between your browser and NPM. Set it to whatever the service itself uses when you visit it directly by IP. Proxmox uses `https`; Home Assistant, AdGuard and NPM use `http`. The browser side is always HTTPS because of the certificate and Force SSL.

### All proxy hosts

| Hostname | Scheme | Forward to |
|---|---|---|
| `pve.lab.seavy.dev` | https | `192.168.87.151:8006` |
| `ha.lab.seavy.dev` | http | `192.168.87.148:8123` |
| `adguard.lab.seavy.dev` | http | `192.168.87.157:80` |
| `npm.lab.seavy.dev` | http | `192.168.87.158:81` |
| `zigbee.lab.seavy.dev` | http | `192.168.87.195:80` |
| `jellyfin.lab.seavy.dev` | http | `192.168.87.161:8096` (Websockets ✅ for playback sync and remote control) |
| `requests.lab.seavy.dev` | http | `192.168.87.206:5055` (Jellyseerr, [Home Media Server §9](home-media-server.md#_9-jellyseerr-requests-for-the-household)) |
| `nas.lab.seavy.dev` | http | `192.168.87.165:9999` (UGOS Pro web UI; it redirects `:80` to `:9999`, so point NPM at `9999` directly) |

Adding a new service later only takes a new proxy host here. DNS and certificates already cover it.

---

## 11. Point the Network at AdGuard

In your router's **DHCP settings**, set the **DNS server** handed out to clients to `192.168.87.157`. Devices pick it up the next time they renew their DHCP lease. Reconnecting to Wi-Fi forces a renewal.

**Google Wifi / Nest Wifi (this network):** Google Home app → **Wi-Fi** → **Settings** → **Advanced networking** → **DNS** → **Custom**
- Primary: `192.168.87.157`
- Secondary: **leave blank.** Google Wifi spreads queries across both servers, so a public secondary like `1.1.1.1` makes `lab` names fail at random.
- **IPv6 primary:** AdGuard's IPv6 address, `2600:1700:617f:300f:be24:11ff:fe9f:1902`. **IPv6 secondary:** leave blank.

> 💡 **IPv6 matters here.** AT&T gives this network IPv6, and devices send DNS queries over IPv6 as well as IPv4. If the IPv6 fields keep Google's defaults, those queries skip AdGuard and `lab` names fail intermittently.
>
> AdGuard's IPv6 address has two halves. The last half (`be24:11ff:fe9f:1902`) is built from the container's MAC address, so it's permanent. The first half (`2600:1700:617f:300f`) is the network prefix AT&T assigns, which is usually stable but can change. If `lab` names start failing on some devices, check whether the prefix changed (`ifconfig | grep 'inet6 2'`) and update this field. Turning IPv6 off in the Google Home app is the fallback.
>
> To check the address: `ping6 -c1 2600:1700:617f:300f:be24:11ff:fe9f:1902` and `dig +short pve.lab.seavy.dev @2600:1700:617f:300f:be24:11ff:fe9f:1902`.

**Other routers:**
- **UniFi:** Settings → Networks → (your LAN) → DHCP Service Management → DNS Server
- **OPNsense:** Services → ISC DHCPv4 → LAN → DNS servers (or the Kea DHCP equivalent)
- **pfSense:** Services → DHCP Server → LAN → DNS servers
- **ISP routers:** look for "LAN DNS" or "DHCP DNS". If you can't change it, set DNS manually on each device or let AdGuard serve DHCP instead.

### Verify

```bash
# Asking AdGuard directly: should return 192.168.87.158 (Nginx Proxy Manager)
dig +short pve.lab.seavy.dev @192.168.87.157

# Through the router (the path devices actually use): same answer, in a few ms
dig pve.lab.seavy.dev @192.168.87.1 | grep -E 'status|Query time'

# Reliability: 20 queries through the router should all succeed
n=0; for i in $(seq 1 20); do dig +time=2 +tries=1 +short github.com @192.168.87.1 | grep -qE '^[0-9]' && n=$((n+1)); done; echo "$n/20"

# The loop check: should be a fast NXDOMAIN, not a ~2 s SERVFAIL
dig lb._dns-sd._udp.0.87.168.192.in-addr.arpa PTR @192.168.87.1 | grep -E 'status|Query time'

# Ad blocking: should return 0.0.0.0
dig +short doubleclick.net @192.168.87.1

# Privacy: public DNS must NOT know lab names (expect NXDOMAIN)
dig pve.lab.seavy.dev @1.1.1.1 | grep status

# Which DNS servers your Mac is using
scutil --dns | grep nameserver | head -3
```

Then browse to `https://pve.lab.seavy.dev`. You should see the Proxmox login page with a valid padlock.

> Run the reliability check again a few minutes later. A problem like the rate limit or the DNS loop can look fine right after a restart and only show up once household traffic builds.

---

## 12. Gotchas & Resilience

- **Don't add `lab` records in Cloudflare's public DNS.** Only the temporary challenge TXT records go there. Your internal hostnames stay invisible to the public internet (split-horizon DNS).
- **DNS is a single point of failure.** If the Proxmox host is down, AdGuard is down too, and so is name resolution for the whole house. Options:
  - Run a **second AdGuard Home** on separate hardware (a Raspberry Pi works well) and hand out both IPs over DHCP. [adguardhome-sync](https://github.com/bakito/adguardhome-sync) keeps the two configs in sync.
  - Avoid a public secondary DNS like `1.1.1.1`. Routers and clients use the secondary at random, not only when the primary fails, so `lab` names would fail intermittently.
- **macOS Local Network permission:** on macOS Sequoia and later, Chrome and other apps need **System Settings → Privacy & Security → Local Network** turned on to reach `192.168.x.x` addresses. Without it, Chrome shows `ERR_ADDRESS_UNREACHABLE` even though the server is up.
- **Scrambled text in the browser** (every letter shifted, like `Fmkc` for `Home`) usually means two different versions of a font are installed, for example Roboto in both `/Library/Fonts` and `~/Library/Fonts`. Remove one copy, clear the font cache with `sudo atsutil databases -remove`, and restart.
- **Bookmark the raw IPs** (`https://192.168.87.151:8006`) as a fallback for when DNS or the proxy is broken.
- **iCloud Private Relay / browser "Secure DNS"** can bypass AdGuard. If a single device can't resolve `lab` names, check the Private Relay setting on Apple devices and Chrome's "Use secure DNS" setting.
- **Double NAT with AT&T Fiber:** if the Google Wifi WAN IP in the Google Home app starts with `192.168.1.`, both boxes are acting as routers. Turn on **IP Passthrough** on the AT&T gateway (`http://192.168.1.254` → Firewall → IP Passthrough → Passthrough, DHCPS-fixed, select the Google Wifi WAN MAC) so Google Wifi gets the public IP. `traceroute` still shows `192.168.1.254` as hop 2 afterwards, which is normal: the gateway still forwards traffic, it just stops translating addresses.
- **Keep the containers' boot order sensible:** in Proxmox, set AdGuard and NPM to **Start at boot** with a low startup order number so DNS is up before other guests start.

---

## 13. Troubleshooting: Slow or Failing DNS

**Symptoms:** websites take 1–2 seconds before they start loading, `dig` through the router returns `SERVFAIL` after about 1 second, or lookups sometimes time out.

### Step 0: Is AdGuard still at its address?

**Symptoms:** *every* lookup through the router fails or times out, not just slow ones. Apps report DNS errors such as `lookup ... on 192.168.87.1:53: i/o timeout`, `ERR_NAME_NOT_RESOLVED`, or "indexers unavailable" in Prowlarr, while lookups sent straight to a public resolver work.

Compare the router, AdGuard's expected address, and a public resolver from any machine:

```bash
dig +short +time=2 +tries=1 example.com @192.168.87.1      # router
dig +short +time=2 +tries=1 example.com @192.168.87.157    # AdGuard
dig +short +time=2 +tries=1 example.com @1.1.1.1           # public
```

If the router and `.157` both fail but `1.1.1.1` works, AdGuard has moved. Find where it went, from the Proxmox host:

```bash
pct exec <adguard-ctid> -- ip -4 addr show eth0
```

An address other than `.157` (marked `dynamic`) means DHCP gave it a new one. Pin it back with the static IP steps in §5, then add or fix the router's DHCP reservation. As soon as AdGuard answers on `.157` again, the router's DNS starts working for every device.

> [!NOTE]
> Afterwards, apps that gave up while DNS was down may stay in a failed state for a while. Prowlarr, for example, disables indexers for hours after repeated failures. Run their tests again (in Prowlarr: **Indexers → Test All**) to clear it.

### Step 1: UDP vs TCP

```bash
for p in "" +tcp; do n=0; for i in $(seq 1 20); do dig $p +time=1 +tries=1 +short github.com @192.168.87.157 | grep -qE '^[0-9]' && n=$((n+1)); done; echo "${p:-udp}: $n/20"; done
```

If **UDP fails but TCP succeeds 20/20** and ping shows no loss, the network is fine and AdGuard is dropping UDP queries. That means either the rate limit or a clogged receive queue.

### Step 2: Look at AdGuard's socket (from the Proxmox host)

```bash
# Recv-Q near the rb value and a growing d<number> = queries being dropped right now
pct exec <adguard-ctid> -- ss -ulnm sport = :53

# Lifetime count of UDP packets the kernel discarded
pct exec <adguard-ctid> -- grep -A1 '^Udp:' /proc/net/snmp
```

A **full queue with an idle CPU** (`top` shows AdGuard at a few percent) means AdGuard is stuck waiting on something. That points to the DNS loop, not overload.

### Step 3: Find the slow queries

```bash
# Elapsed is in nanoseconds; queries over 1 s that went to 192.168.87.1:53 = DNS loop
pct exec <adguard-ctid> -- sh -c "tail -n 20000 /opt/AdGuardHome/data/querylog.json" \
  | python3 -c "import sys,json; [print(round(r['Elapsed']/1e6),'ms',r['QH'],r.get('Upstream','')) for r in map(json.loads,sys.stdin) if r.get('Elapsed',0)>1e9]" | head -20
```

If the slow entries are `*.in-addr.arpa` / `*.ip6.arpa` lookups sent to `192.168.87.1:53`, turn off **Use private reverse DNS resolvers** (Section 6).

### Other checks

- **Is the setting actually saved?** `pct exec <adguard-ctid> -- grep -nE 'ratelimit:|use_private_ptr' /opt/AdGuardHome/AdGuardHome.yaml`
- **AdGuard keeps restarting** (`journalctl -u AdGuardHome` shows `status=1/FAILURE` over and over): usually a typo from editing `AdGuardHome.yaml` by hand. Restore a backup or fix the YAML indentation.
- **Back up the config before editing:** `cp -p AdGuardHome.yaml AdGuardHome.yaml.bak-$(date +%Y%m%d)`

---

## 14. Maintenance & Useful Commands

### Update the containers

The helper scripts add an `update` command inside each LXC:

```bash
# From the Proxmox host
pct enter <adguard-ctid>
update
```

### Keep the query log from filling the disk

AdGuard writes every DNS query to `/opt/AdGuardHome/data/querylog.json` and keeps **90 days** by default. A household network easily reaches **~1 GB** in that time, which is half of the helper script's 2 GB container disk. When the disk fills, AdGuard can't write its log or settings, and DNS for the whole network can become unreliable.

**Check the size and the current setting** from the Proxmox host:

```bash
pct exec <adguard-ctid> -- df -h /
pct exec <adguard-ctid> -- sh -c "ls -lh /opt/AdGuardHome/data/; grep -A4 '^querylog:' /opt/AdGuardHome/AdGuardHome.yaml"
```

**Lower the retention.** The easy way is **Settings → General settings → Query logs → Query logs retention → 7 days → Save**. From the shell, stop AdGuard first: it writes its settings back to the YAML file when it shuts down, so an edit made while it's running is overwritten.

```bash
pct exec <adguard-ctid> -- sh -c '
  cd /opt/AdGuardHome
  cp AdGuardHome.yaml AdGuardHome.yaml.bak-$(date +%Y%m%d)
  systemctl stop AdGuardHome
  sed -i "/^querylog:/,/^[a-z]/ s/^  interval: .*/  interval: 168h/" AdGuardHome.yaml
  systemctl start AdGuardHome
  grep -A4 "^querylog:" AdGuardHome.yaml'
```

AdGuard saves `168h` back as `7d`, which confirms it read the new setting.

**Free the space now (optional).** AdGuard rotates the log into `querylog.json.1` and deletes that file at the next rotation, so the old log can stay on disk for up to a week. To free it immediately, delete it. This permanently erases the query history before the rotation:

```bash
pct exec <adguard-ctid> -- sh -c "systemctl stop AdGuardHome; rm -f /opt/AdGuardHome/data/querylog.json.1; systemctl start AdGuardHome"
pct fstrim <adguard-ctid>    # return the freed blocks to the local-lvm thin pool
```

> [!NOTE]
> Each stop and start of AdGuard interrupts DNS for a few seconds. **Statistics** (the dashboard graphs) are stored separately in `stats.db`, which stays a few MB, so its default retention is fine.

If the disk is still tight, grow it from the host with `pct resize <adguard-ctid> rootfs +2G`. It works while the container is running.

### Check the certificate's expiry date

```bash
echo | openssl s_client -connect pve.lab.seavy.dev:443 -servername pve.lab.seavy.dev 2>/dev/null \
  | openssl x509 -noout -dates
```

### Clear the macOS DNS cache after changes

```bash
sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder
```

---

## 15. Remote Access (Tailscale Subnet Router)

Away from home, every `*.lab.seavy.dev` name keeps working, with the same HTTPS padlock and no open ports. A small Tailscale container acts as a **subnet router**. It lets devices on your tailnet reach just two LAN addresses: AdGuard (so names resolve) and Nginx Proxy Manager (so requests reach the right service).

```mermaid
flowchart LR
    Phone["Phone on cellular<br/>(Tailscale app)"]
    subgraph LAN["Home Network"]
        TS["Tailscale LXC (192.168.87.164)<br/>routes .157/32 and .158/32"]
        AdGuard["AdGuard (192.168.87.157)"]
        NPM["Nginx Proxy Manager (192.168.87.158)"]
        Jellyfin["Jellyfin (192.168.87.161:8096)"]
    end
    Phone -->|"DNS: lab.seavy.dev (Split DNS)"| TS --> AdGuard
    Phone -->|"HTTPS: jellyfin.lab.seavy.dev"| TS --> NPM --> Jellyfin
```

**Why this design:**

- **One router covers every service.** Every lab name already points at NPM, so remote devices only need AdGuard and NPM. A new proxy host works remotely with no Tailscale changes.
- **Two `/32` routes, not the whole `/24`.** Tailnet devices can reach only AdGuard and NPM, and both sit behind logins. Every other device on the LAN stays unreachable.
- **The certificate stays valid.** Split DNS gives remote devices the same answer as at home, and the browser checks the certificate against the name it typed, not against the network the request came from.
- **A dedicated container keeps Tailscale off the Proxmox host** and out of the service containers.

### Create the container (Proxmox host)

```bash
pct create 109 local:vztmpl/debian-13-standard_13.6-1_amd64.tar.zst \
  --hostname tailscale --cores 1 --memory 512 --swap 256 \
  --rootfs local-lvm:2 --unprivileged 1 --features nesting=1,keyctl=1 \
  --net0 name=eth0,bridge=vmbr0,gw=192.168.87.1,ip=192.168.87.164/24,type=veth \
  --nameserver "1.1.1.1 9.9.9.9" --onboot 1 --tags tailscale

# Pass the TUN device through (the same two lines Gluetun's container uses)
cat >> /etc/pve/lxc/109.conf <<'CONF'
lxc.cgroup2.devices.allow: c 10:200 rwm
lxc.mount.entry: /dev/net/tun dev/net/tun none bind,create=file
CONF
pct start 109
```

A 2 GB disk is plenty, since Tailscale and Debian use under 1 GB. It also keeps the combined size of all thin volumes below the size of the `local-lvm` pool, so the pool can never overfill. Add a **DHCP reservation** for `.164` on the router as well (see [Section 5](#_5-reserve-ip-addresses)).

### Install Tailscale and enable forwarding (inside the container)

```bash
pct enter 109
apt update && apt install -y curl ethtool
. /etc/os-release
curl -fsSL https://pkgs.tailscale.com/stable/debian/$VERSION_CODENAME.noarmor.gpg \
  -o /usr/share/keyrings/tailscale-archive-keyring.gpg
curl -fsSL https://pkgs.tailscale.com/stable/debian/$VERSION_CODENAME.tailscale-keyring.list \
  -o /etc/apt/sources.list.d/tailscale.list
apt update && apt install -y tailscale

printf "net.ipv4.ip_forward = 1\nnet.ipv6.conf.all.forwarding = 1\n" > /etc/sysctl.d/99-tailscale.conf
sysctl -p /etc/sysctl.d/99-tailscale.conf
```

Tailscale traffic is UDP. Turning on UDP GRO forwarding lets the kernel batch it, which raises throughput on a small CPU. Tailscale warns about subnet routers that don't have it. Make the setting survive reboots:

```bash
cat > /etc/systemd/system/udp-gro-forwarding.service <<'UNIT'
[Unit]
Description=Enable UDP GRO forwarding on eth0 for Tailscale subnet routing
After=network-online.target
Wants=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/sbin/ethtool -K eth0 rx-udp-gro-forwarding on rx-gro-list off
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload && systemctl enable --now udp-gro-forwarding.service
```

Start Tailscale as a subnet router, then open the login link it prints:

```bash
tailscale up --hostname=tailscale-lab \
  --advertise-routes=192.168.87.157/32,192.168.87.158/32 --accept-dns=false
```

`--accept-dns=false` keeps the router on its own DNS (`1.1.1.1`). The router is what forwards remote lookups to AdGuard, so it shouldn't send its own lookups back through the tailnet.

### Tailscale admin console

1. **Machines → tailscale-lab → ⋯ → Edit route settings:** approve `192.168.87.157/32` and `192.168.87.158/32`.
2. **Machines → tailscale-lab → ⋯ → Disable key expiry.** Otherwise the router logs out after 180 days and remote access stops without warning.
3. **DNS → Nameservers → Add nameserver → Custom:** `192.168.87.157`, with **Restrict to domain** turned on and `lab.seavy.dev` entered. This is Split DNS: only lab names go to AdGuard. Leave **Override DNS servers** off.
4. Install the Tailscale app on each remote device and sign in. In the app's settings, make sure **Use Tailscale DNS settings** is on.

### Verify

```bash
# On the router: both routes approved, key expiry off, Split DNS published
pct exec 109 -- tailscale status --json | python3 -c \
  "import sys,json; s=json.load(sys.stdin)['Self']; print(s.get('PrimaryRoutes'), s.get('KeyExpiry','no expiry'))"
pct exec 109 -- tailscale dns status | grep -A3 "Split DNS"

# Direct (peer-to-peer) vs relayed path to a device
pct exec 109 -- tailscale ping <device-tailscale-ip>
```

Then, on a phone with Wi-Fi **off** and Tailscale connected, open `https://jellyfin.lab.seavy.dev`. In NPM's access log, requests show up as `[Client 192.168.87.164]`:

```bash
pct exec <npm-ctid> -- grep -c 192.168.87.164 /data/logs/proxy-host-<id>_access.log
```

### Gotchas

- **Every remote viewer looks local to Jellyfin.** The router rewrites each remote device's source address to its own LAN address (`.164`), and NPM then proxies the request. Jellyfin therefore treats remote clients as LAN clients, and its **Internet streaming bitrate limit** (server-wide or per user) never applies. With a fiber upload (about 90–140 Mbps measured) this rarely matters. To save mobile data, set a maximum bitrate in the client app instead. For server-side remote limits, run the router with `--snat-subnet-routes=false` and add a route to `100.64.0.0/10` via `192.168.87.164` on the AdGuard and NPM containers. Remote devices then arrive with their real `100.x` addresses.
- **TVs that can't run Tailscale** (Roku, Samsung, LG) can't use this remotely. Apple TV, Android TV / Google TV and Fire TV can run Tailscale.
- **Relayed connections** (`via DERP(...)` in `tailscale ping`) still work, but they're slower. The router's `tailscale netcheck` should show `UDP: true`, which makes direct connections possible from most networks.
