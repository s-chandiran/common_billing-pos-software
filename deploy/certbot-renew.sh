#!/usr/bin/env bash
# Automated Let's Encrypt renewal for the production stack (VPS/Docker path only —
# see deploy/README.md; the live Hostinger deployment uses hPanel's own managed SSL
# and does not use this script at all).
#
# certbot renew only actually renews a cert inside its last 30 days of validity, so
# running this daily is normal and a no-op most days — the --deploy-hook only reloads
# nginx when a renewal really happened.
#
# Run from the repo root on the server (cron example — crontab -e):
#   0 3 * * * cd /opt/retail-pos && ./deploy/certbot-renew.sh >> /var/log/certbot-renew.log 2>&1
set -euo pipefail

certbot renew --webroot -w /var/www/certbot --deploy-hook \
  "docker compose -f docker-compose.yml -f docker-compose.prod.yml exec web nginx -s reload"
