#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 || ! "$1" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*[a-zA-Z0-9]$ ]]; then
  echo "Usage: ./setup-vps.sh <public-domain>" >&2
  exit 2
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose is required on this server." >&2
  exit 1
fi
if [[ -e .env ]]; then
  if ! grep -Fxq "PUBLIC_DOMAIN=$1" .env; then
    echo "Existing .env uses another domain; update PUBLIC_DOMAIN there before restarting." >&2
    exit 1
  fi
  echo ".env already exists; leaving the existing credentials unchanged." >&2
else
  if ! command -v openssl >/dev/null 2>&1; then
    echo "OpenSSL is required to generate the admin key." >&2
    exit 1
  fi
  umask 077
  cat > .env <<EOF
PUBLIC_DOMAIN=$1
ADMIN_KEY=$(openssl rand -hex 32)
VPN_UUID=$(cat /proc/sys/kernel/random/uuid)
EOF
  echo "Created .env with a new admin key and VPN UUID. Keep this file private."
fi

docker compose up -d --build
echo "Panel: https://$1/"
echo "Read ADMIN_KEY from .env on this server to sign in."
