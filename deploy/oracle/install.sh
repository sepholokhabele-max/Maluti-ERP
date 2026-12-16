#!/usr/bin/env bash
# S-ERP (Maluti ERP) on a hosted server – Oracle Cloud Always Free, or any Ubuntu 22.04 / 24.04 server (Arm or Intel).
#
# One command on the new server (over SSH):
#   curl -fsSL https://raw.githubusercontent.com/sepholokhabele-max/Maluti-ERP/main/deploy/oracle/install.sh | sudo bash
#
# Choose the web address (run again any time to change it – data is kept):
#   (nothing)                                 free address from the server's IP, e.g. https://141-147-1-2.sslip.io   (no account; for trying out)
#   --duckdns NAME --duckdns-token TOKEN      free address https://NAME.duckdns.org                               (free account at duckdns.org)
#   --domain erp.mycompany.co.ls              your own domain; first point its A record at this server's IP
#   --tunnel TOKEN --domain erp.mycompany.co.ls   Cloudflare Tunnel: no open ports; domain on Cloudflare
# Other options:
#   --repo URL   --branch main   --dir /opt/maluti-erp   --zip /path/maluti-erp-source-x.y.z.zip (instead of GitHub)
set -euo pipefail

REPO="https://github.com/sepholokhabele-max/Maluti-ERP.git"; BRANCH="main"; DIR="/opt/maluti-erp"; ZIP=""
DOMAIN=""; DUCK=""; DUCK_TOKEN=""; TUNNEL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2;;
    --duckdns) DUCK="${2%.duckdns.org}"; shift 2;;
    --duckdns-token) DUCK_TOKEN="$2"; shift 2;;
    --tunnel) TUNNEL="$2"; shift 2;;
    --repo) REPO="$2"; shift 2;;
    --branch) BRANCH="$2"; shift 2;;
    --dir) DIR="$2"; shift 2;;
    --zip) ZIP="$2"; shift 2;;
    -h|--help) echo "See the top of install.sh, or docs/ORACLE-CLOUD.md"; exit 0;;
    *) echo "Unknown option: $1 (see --help)"; exit 1;;
  esac
done

say() { printf '\n\033[1;34m▶ %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31m✖ %s\033[0m\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "Run with sudo:  curl -fsSL …/install.sh | sudo bash"
. /etc/os-release 2>/dev/null || true
[ "${ID:-}" = "ubuntu" ] || echo "Note: made for Ubuntu (found ${PRETTY_NAME:-unknown}); continuing."

# ---------- memory: the 1 GB "Micro" servers need swap ----------
MEM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [ "$MEM_MB" -lt 1800 ]; then echo "Warning: only ${MEM_MB} MB of memory. Use an Ampere A1 server (2 OCPUs, 12 GB is free)."; fi
if [ "$(swapon --show --noheadings | wc -l)" = 0 ] && [ ! -f /swapfile ]; then
  say "Adding 2 GB of swap (safety for building and backups)"
  if fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile; then echo '/swapfile none swap sw 0 0' >> /etc/fstab
  else rm -f /swapfile; echo "(swap not possible here – skipped)"; fi
fi

# ---------- Docker ----------
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  say "Installing Docker"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl git openssl unzip >/dev/null
  if ! apt-get install -y -qq docker.io docker-compose-v2 >/dev/null 2>&1; then curl -fsSL https://get.docker.com | sh; fi
  systemctl enable --now docker
fi
command -v git >/dev/null || apt-get install -y -qq git >/dev/null
command -v openssl >/dev/null || apt-get install -y -qq openssl >/dev/null

# ---------- the program ----------
if [ -n "$ZIP" ]; then
  say "Unpacking $ZIP into $DIR"
  command -v unzip >/dev/null || apt-get install -y -qq unzip >/dev/null
  mkdir -p "$DIR"; unzip -oq "$ZIP" -d "$DIR"
elif [ -d "$DIR/.git" ]; then
  say "Getting the newest version"; git -C "$DIR" pull --ff-only
else
  say "Downloading S-ERP from $REPO"
  if [ -d "$DIR" ] && [ -f "$DIR/.env" ]; then mv "$DIR" "$DIR.old.$(date +%s)"; echo "(previous folder kept aside)"; fi
  git clone --depth 1 -b "$BRANCH" "$REPO" "$DIR"
fi
cd "$DIR"
[ -f docker-compose.yml ] || die "docker-compose.yml not found in $DIR"
# published from Windows: make sure the scripts are runnable and have Unix line endings
sed -i 's/\r$//' deploy/oracle/*.sh docker-compose.yml 2>/dev/null || true; chmod +x deploy/oracle/*.sh 2>/dev/null || true
mkdir -p backups; chmod 700 backups

# ---------- this server's public IP ----------
IP="${SERP_PUBLIC_IP:-}"
[ -n "$IP" ] || IP=$(curl -fsS -m 5 -H "Authorization: Bearer Oracle" http://169.254.169.254/opc/v2/vnics/ 2>/dev/null | grep -o '"publicIp" *: *"[0-9.]*"' | head -1 | grep -o '[0-9.]\{7,\}' || true)
[ -n "$IP" ] || IP=$(curl -fsS -m 5 https://api.ipify.org 2>/dev/null || curl -fsS -m 5 https://ifconfig.me 2>/dev/null || true)
[ -n "$IP" ] || die "Could not find this server's public IP address."

# ---------- the address ----------
MODE="https"
if [ -n "$TUNNEL" ]; then
  MODE="tunnel"; [ -n "$DOMAIN" ] || die "With --tunnel also give --domain (the public hostname set in Cloudflare)."
elif [ -n "$DUCK" ]; then
  [ -n "$DUCK_TOKEN" ] || die "--duckdns needs --duckdns-token (shown at the top of duckdns.org after signing in)."
  DOMAIN="$DUCK.duckdns.org"
  say "Pointing $DOMAIN at $IP"
  r=$(curl -fsS -m 15 "https://www.duckdns.org/update?domains=$DUCK&token=$DUCK_TOKEN&ip=$IP" || true)
  [ "$r" = "OK" ] || die "DuckDNS did not accept the update (answer: ${r:-none}). Check the name and token."
elif [ -z "$DOMAIN" ]; then
  # keep an address chosen before
  if [ -f .env ] && grep -q '^PUBLIC_DOMAIN=..*' .env; then DOMAIN=$(grep '^PUBLIC_DOMAIN=' .env | cut -d= -f2-); fi
  [ -n "$DOMAIN" ] || DOMAIN="$(echo "$IP" | tr . -).sslip.io"
fi
DOMAIN=$(echo "$DOMAIN" | sed -E 's#^https?://##; s#/.*$##' | tr 'A-Z' 'a-z')

if [ "$MODE" = "https" ] && [[ "$DOMAIN" != *.sslip.io ]]; then
  RES=$(getent ahostsv4 "$DOMAIN" | awk '{print $1; exit}' || true)
  if [ "$RES" != "$IP" ]; then
    echo "Warning: $DOMAIN points to '${RES:-nothing}', not this server ($IP). HTTPS works once the DNS record points here (it can take a few minutes)."
  fi
fi

# ---------- settings (.env): secrets made once and kept ----------
rand() { openssl rand -base64 32 | tr -dc 'A-Za-z0-9' | head -c "${1:-28}"; }
setenv() { if grep -q "^$1=" .env; then sed -i "s#^$1=.*#$1=$2#" .env; else echo "$1=$2" >> .env; fi; }
if [ ! -f .env ]; then
  say "Creating settings with new passwords (.env)"
  cp .env.example .env
  setenv DB_ROOT_PASSWORD "$(rand)"; setenv DB_PASSWORD "$(rand)"; setenv MALUTI_SETUP_KEY "$(rand 20)"
fi
chmod 600 .env
setenv PUBLIC_DOMAIN "$DOMAIN"; setenv PUBLIC_URL "https://$DOMAIN"; setenv TRUST_PROXY 1
setenv TUNNEL_TOKEN "${TUNNEL}"
setenv COMPOSE_PROFILES "$MODE"

# ---------- firewall: Oracle's Ubuntu images block everything but SSH inside the server too ----------
if [ "$MODE" = "https" ]; then
  say "Opening ports 80 and 443 on this server"
  for p in 80 443; do
    iptables -C INPUT -p tcp --dport $p -m state --state NEW -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport $p -m state --state NEW -j ACCEPT 2>/dev/null || echo "(could not change iptables – open port $p yourself if needed)"
  done
  if command -v netfilter-persistent >/dev/null; then netfilter-persistent save >/dev/null 2>&1 || true; fi
  if command -v ufw >/dev/null && grep -q 'Status: active' <<<"$(ufw status 2>/dev/null)"; then ufw allow 80/tcp; ufw allow 443/tcp; fi
fi

# ---------- start ----------
say "Building and starting S-ERP ($MODE) – the first time takes a few minutes"
docker compose --profile "$MODE" up -d --build --remove-orphans
# a profile no longer used is stopped
if [ "$MODE" = "https" ]; then docker compose --profile tunnel rm -sf cloudflared >/dev/null 2>&1 || true; else docker compose --profile https rm -sf caddy >/dev/null 2>&1 || true; fi

say "Waiting for S-ERP to answer"
for _ in $(seq 1 60); do curl -fsS -m 3 http://127.0.0.1:8069/api/status >/dev/null 2>&1 && break; sleep 3; done
curl -fsS -m 3 http://127.0.0.1:8069/api/status >/dev/null 2>&1 || die "S-ERP did not start. See: cd $DIR && docker compose logs app"

# ---------- daily update check of the OS (security) ----------
if [ -d /etc/apt/apt.conf.d ] && ! dpkg -s unattended-upgrades >/dev/null 2>&1; then apt-get install -y -qq unattended-upgrades >/dev/null 2>&1 || true; fi

KEY=$(grep '^MALUTI_SETUP_KEY=' .env | cut -d= -f2-)
cat <<EOF

────────────────────────────────────────────────────────────────────
  ✅  S-ERP is running

  Address:      https://$DOMAIN
  Setup key:    $KEY     (asked once, in the first-run wizard)
  Server IP:    $IP
  Backups:      $DIR/backups  (every day, 30 kept)

  $( [ "$MODE" = https ] && echo "In the Oracle Cloud console also open ports 80 and 443:
    Networking → Virtual cloud networks → your VCN → Security Lists → Default
    → Add Ingress Rules: source 0.0.0.0/0, TCP, destination ports 80,443" )
  $( [ "$MODE" = tunnel ] && echo "In Cloudflare, point the public hostname $DOMAIN at  http://app:8069" )

  Update later:   sudo $DIR/deploy/oracle/update.sh
  Back up now:    sudo $DIR/deploy/oracle/backup-now.sh
  Change address: sudo $DIR/deploy/oracle/install.sh --duckdns NAME --duckdns-token TOKEN   (or --domain …)
────────────────────────────────────────────────────────────────────
EOF
