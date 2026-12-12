#!/usr/bin/env bash
# CodeArena backend - one-time setup for a NEW server (Ubuntu 22.04 / 24.04)
# Works on Oracle Cloud Always Free (Arm or AMD), AWS EC2, Google Cloud and Azure VMs.
#
# How to use (on the new server, after connecting with SSH):
#   nano setup-server.sh      -> paste this whole file, press Ctrl+O, Enter, Ctrl+X
#   bash setup-server.sh
#
# Before running:
#   - Cloud firewall must allow inbound ports 22 (SSH), 80 (HTTP) and 443 (HTTPS)
#       Oracle: Networking > Virtual cloud networks > your VCN > Security Lists > Default > Add Ingress Rules
#       AWS:    EC2 > Security Groups > Inbound rules
#   - Have ready: your new Groq API key, your DuckDNS token (duckdns.org, top of the page), an email for SSL
set -euo pipefail

REPO_URL="https://github.com/Pranjalsingh2609/codeArena.git"
APP_DIR="$HOME/codearena"
DUCKDNS_SUBDOMAIN="codearena123"
DOMAIN="${DUCKDNS_SUBDOMAIN}.duckdns.org"
APP_PORT=5000

echo "=== CodeArena server setup for ${DOMAIN} ==="
read -rp  "Email for the free SSL certificate: " SSL_EMAIL
read -rsp "Groq API key (input hidden): " GROQ_API_KEY; echo
read -rsp "DuckDNS token (input hidden): " DUCKDNS_TOKEN; echo

# 1. Swap (small EC2 servers have 1 GB RAM; Docker + C++/Java compiles need more)
if ! swapon --show | grep -q /swapfile; then
  echo ">>> Adding 2 GB swap"
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab > /dev/null
fi

# 2. System packages: Docker (runs user code), nginx (HTTPS + WebSocket proxy), certbot (SSL)
echo ">>> Installing packages"
sudo apt-get update -y
sudo apt-get install -y git curl docker.io nginx certbot python3-certbot-nginx
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"

# 2b. Oracle Cloud Ubuntu images block ports 80/443 inside the server itself (iptables).
#     Open them before the first REJECT rule. (Does nothing on AWS/Google/Azure.)
REJECT_LINE=$(sudo iptables -L INPUT --line-numbers -n 2>/dev/null | awk '$2=="REJECT" {print $1; exit}')
if [ -n "${REJECT_LINE:-}" ]; then
  echo ">>> Opening ports 80 and 443 in the server firewall (Oracle)"
  for p in 443 80; do
    sudo iptables -C INPUT -p tcp --dport "$p" -m state --state NEW -j ACCEPT 2>/dev/null \
      || sudo iptables -I INPUT "$REJECT_LINE" -p tcp --dport "$p" -m state --state NEW -j ACCEPT
  done
  sudo netfilter-persistent save 2>/dev/null || sudo sh -c 'iptables-save > /etc/iptables/rules.v4' || true
fi

# 3. Node.js 20 + pm2 (keeps the backend running and restarts it after reboot)
if ! command -v node > /dev/null || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 20 ]; then
  echo ">>> Installing Node.js 20"
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
sudo npm install -g pm2

# 4. Point DuckDNS at this server's public IP (and keep it updated every 5 minutes)
echo ">>> Updating DuckDNS"
DUCK_URL="https://www.duckdns.org/update?domains=${DUCKDNS_SUBDOMAIN}&token=${DUCKDNS_TOKEN}&ip="
RESULT=$(curl -fsS "$DUCK_URL")
if [ "$RESULT" != "OK" ]; then
  echo "DuckDNS update failed (got: $RESULT). Check the token and subdomain, then run this script again."
  exit 1
fi
mkdir -p "$HOME/duckdns"
echo "curl -fsS '${DUCK_URL}' -o $HOME/duckdns/duck.log" > "$HOME/duckdns/duck.sh"
chmod 700 "$HOME/duckdns/duck.sh"
( crontab -l 2>/dev/null | grep -v duckdns/duck.sh; echo "*/5 * * * * $HOME/duckdns/duck.sh" ) | crontab -

# 5. Get the code from GitHub
echo ">>> Getting code from GitHub"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull
else
  git clone "$REPO_URL" "$APP_DIR"
fi
cd "$APP_DIR/backend"
npm ci --omit=dev || npm install --omit=dev

# 6. Backend settings (.env stays only on the server, never on GitHub)
#    CODE_RUNNER=docker runs submitted code in locked-down Docker containers.
#    Without it, code would run directly on this server as your user (who can use sudo).
cat > .env <<EOF
PORT=${APP_PORT}
CODE_RUNNER=docker
GROQ_API_KEY=${GROQ_API_KEY}
EOF
chmod 600 .env

# 7. Download the Docker images Run Code uses (so the first run is not slow)
echo ">>> Downloading Docker images (takes a few minutes)"
for img in node:18 python:3.10 gcc:latest openjdk:17-jdk-slim; do
  sudo docker pull "$img" || echo "WARNING: could not download $img - that language will not run until fixed"
done

# 8. Start the backend with pm2 (inside the docker group so it can run containers)
echo ">>> Starting backend"
sg docker -c "pm2 delete codearena > /dev/null 2>&1 || true; cd '$APP_DIR/backend' && pm2 start server.js --name codearena"
pm2 save
sudo env PATH="$PATH:/usr/bin" pm2 startup systemd -u "$USER" --hp "$HOME" > /dev/null

# 9. nginx: forward HTTPS traffic and WebSockets (socket.io) to the backend
echo ">>> Configuring nginx"
sudo tee /etc/nginx/sites-available/codearena > /dev/null <<EOF
server {
    listen 80;
    server_name ${DOMAIN};

    location / {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 86400;
    }
}
EOF
sudo ln -sf /etc/nginx/sites-available/codearena /etc/nginx/sites-enabled/codearena
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx

# 10. Free SSL certificate (auto-renews)
echo ">>> Waiting 60s for DuckDNS to update, then getting SSL certificate"
sleep 60
sudo certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$SSL_EMAIL" --redirect

echo
echo "=== Done ==="
echo "Test it: open https://${DOMAIN}/ - it should say: CodeArena Backend is running!"
echo "Logs:    pm2 logs codearena"
