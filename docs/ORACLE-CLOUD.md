# S-ERP on Oracle Cloud (Always Free) – hosted server with its own web address

S-ERP runs on one Oracle Cloud server, reachable at an https address from anywhere: the browser on any PC or phone, tills (which keep selling offline if the shop's internet drops), WhatsApp, and the customer portal. The installer sets up everything: Docker, MySQL 8, S-ERP, the https certificate, daily backups and the firewall.

## What Oracle gives for free (December 2026)

| | Always Free |
|---|---|
| Arm server (Ampere A1) | **2 OCPUs and 12 GB of memory** in total (Oracle halved this from 4 OCPUs / 24 GB in June 2026). Plenty for S-ERP: one server with 2 OCPUs and 12 GB. |
| Disk | 200 GB in total (boot + block volumes), 5 volume backups |
| Internet traffic out | 10 TB a month |

**Two things to know before you start**

* **Idle servers are taken back.** On free accounts Oracle treats a server as idle if, over 7 days, CPU (95th percentile), network and memory use all stay under 20% – and then reclaims it. A business system is quiet most of the day, so this can happen to S-ERP. The safe fix is to **upgrade the account to Pay As You Go** (*Billing → Upgrade*): Oracle does not charge for Always Free resources after an upgrade, and its idle reclaiming is aimed at free accounts. Upgrades are sometimes slow to go through (days, occasionally weeks) – start early. Add a budget alert of e.g. US$1 so you are told if anything ever costs money. Keep the daily backups (below) whatever you choose.
* **Choose the home region carefully** – it cannot be changed. **South Africa Central (Johannesburg)** is closest to Lesotho. It has a single availability domain, so if Oracle says *Out of host capacity* when creating the Arm server, try again at another time of day (free Arm capacity is often short).

## 1. Create the server (about 10 minutes)

1. Sign up at **cloud.oracle.com** (a card is needed for identity; nothing is charged on Always Free).
2. *Compute → Instances → Create instance*:
   * **Image:** Canonical Ubuntu 24.04. **Shape:** Ampere → `VM.Standard.A1.Flex`, **2 OCPUs, 12 GB**.
   * **Networking:** create a new virtual cloud network with a public subnet; **Assign a public IPv4 address**.
   * **SSH keys:** *Generate a key pair for me* and **save the private key** (you need it to sign in to the server).
   * *Optional – fully automatic:* *Show advanced options → Management → Paste cloud-init script* and paste `deploy/oracle/cloud-init.yaml`. S-ERP then installs itself at `https://<ip-with-dashes>.sslip.io` (go on at step 3).
3. **Open the web ports in Oracle's firewall** (not needed with Cloudflare Tunnel): *Networking → Virtual cloud networks → your network → Security → Security lists → Default security list → Add ingress rules*: source `0.0.0.0/0`, IP protocol TCP, destination port range `80,443`.

## 2. Install S-ERP (one command)

Sign in to the server from your PC (PowerShell): `ssh -i C:\path\to\ssh-key.key ubuntu@<public IP>` and run **one** of:

```bash
# A) Free address from the IP – no account needed (good for trying out):  https://141-147-1-2.sslip.io
curl -fsSL https://raw.githubusercontent.com/sepholokhabele-max/Maluti-ERP/main/deploy/oracle/install.sh | sudo bash

# B) Free named address:  https://mohale.duckdns.org   (sign in at duckdns.org, add the name, copy the token)
curl -fsSL https://raw.githubusercontent.com/sepholokhabele-max/Maluti-ERP/main/deploy/oracle/install.sh | sudo bash -s -- --duckdns mohale --duckdns-token YOUR-TOKEN

# C) Your own domain:  https://erp.mycompany.co.ls   (first add an A record erp → the server's IP at your domain provider)
curl -fsSL https://raw.githubusercontent.com/sepholokhabele-max/Maluti-ERP/main/deploy/oracle/install.sh | sudo bash -s -- --domain erp.mycompany.co.ls

# D) Cloudflare Tunnel with your own domain on Cloudflare – no open ports (skip step 1.3)
curl -fsSL https://raw.githubusercontent.com/sepholokhabele-max/Maluti-ERP/main/deploy/oracle/install.sh | sudo bash -s -- --tunnel YOUR-TUNNEL-TOKEN --domain erp.mycompany.co.ls
#    then in Cloudflare → Networks → Tunnels → your tunnel → Public hostname: erp.mycompany.co.ls → HTTP → app:8069
```

The installer prints the **address** and the **setup key**. Open the address, type the setup key, and the first-run wizard starts (or restore your existing data – section 4). The certificate for A–C comes from Let's Encrypt within a minute; with C the A record must already point at the server.

You can change the address any time by running the installer again with other options – the data is kept.

| Address | Cost | Notes |
|---|---|---|
| A) `…sslip.io` | free, no account | Made from the IP; changes if the IP changes. For trying out. |
| B) `name.duckdns.org` | free (DuckDNS account) | Easy to remember; the installer points it at the server. |
| C) own domain (`.co.ls`, `.com`) | yearly domain fee | Most professional; also needed for D. |
| D) Cloudflare Tunnel | free with a domain on Cloudflare | No open ports at all; Cloudflare hides the server's IP. |

All four are https, so WhatsApp, the customer portal and the till's offline mode (the app opening with no connection) work with any of them.

## 3. Day to day

* **Backups:** every day into `/opt/maluti-erp/backups` (30 kept). Back up now: `sudo /opt/maluti-erp/deploy/oracle/backup-now.sh`. **Copy backups off the server** regularly, from your PC: `scp -i key ubuntu@<ip>:/opt/maluti-erp/backups/*.gz .` – and in Oracle switch on a backup policy for the boot volume (*Block storage → Boot volumes → Backup policy*; 5 backups are free).
* **Updates:** publish the new version to GitHub (`publish.cmd`), then on the server: `sudo /opt/maluti-erp/deploy/oracle/update.sh` (backs up first; the database upgrades itself).
* **Logs:** `cd /opt/maluti-erp && sudo docker compose logs -f app`. **Restart:** `sudo docker compose restart app`.
* **Security:** everyone comes in "from outside" – keep two-step sign-in on for managers, accountants and auditors (*Settings → Access & security*). Ubuntu security updates install themselves.

## 4. Moving an existing business to the cloud

1. On the office PC: *Settings → Updates & backup → Back up now* (a `.sql` file).
2. Copy it to the server: `scp -i key maluti-20261216-1700.sql ubuntu@<ip>:/tmp/`
3. On the server: `sudo /opt/maluti-erp/deploy/oracle/restore.sh /tmp/maluti-20261216-1700.sql` (type YES; a safety backup of the server's data is made first).
4. Point the tills and staff at the new https address. Each browser till: open it once while connected so it can sell offline.

## Files

`deploy/oracle/install.sh` (installer, re-runnable), `update.sh`, `backup-now.sh`, `restore.sh`, `cloud-init.yaml`; `docker-compose.yml` (services `db`, `app`, `backup`, and `caddy` or `cloudflared`). Works on any Ubuntu 22.04 / 24.04 server, Arm or Intel – not only Oracle.
