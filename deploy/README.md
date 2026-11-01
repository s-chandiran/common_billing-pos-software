# Production deployment (Hostinger VPS)

Needs a **VPS** with root access (Docker). Shared/web hosting cannot run this stack.
Files here: `nginx.prod.conf`, `admin-allow.conf`, `backup.sh`; overlay: `../docker-compose.prod.yml`.

## One-time setup
1. Point a DNS **A record** for `srpmedical.shopmysrp.com` at the VPS. Firewall (Hostinger panel + `ufw`): allow 22, 80, 443 only.
2. Install Docker + Compose (>= 2.24), `git`, `certbot`.
3. `git clone` the repo at a **committed, tagged** revision (never deploy uncommitted state).
4. `deploy/nginx.prod.conf` is configured for `srpmedical.shopmysrp.com`.
5. Certificate: `mkdir -p /var/www/certbot`, then run certbot in standalone mode once
   (`certbot certonly --standalone -d srpmedical.shopmysrp.com`, nothing else may hold port 80) so
   `/etc/letsencrypt/live/srpmedical.shopmysrp.com/` exists. Renewal is automated via `deploy/certbot-renew.sh`
   (same cron convention as the backup script below) — add once via `crontab -e`:
   `0 3 * * * cd /opt/retail-pos && ./deploy/certbot-renew.sh >> /var/log/certbot-renew.log 2>&1`.
   certbot only actually renews within the last 30 days of validity, so a daily run is a
   no-op most days; the script's `--deploy-hook` reloads nginx only on a real renewal.
6. `cp .env.example .env` and fill **every** value (see below). Set `FRONTEND_ORIGIN` and `PUBLIC_BASE_URL` to `https://srpmedical.shopmysrp.com`.
7. Edit `deploy/admin-allow.conf` to your office/VPN IP(s). Until you do, the vendor portal returns 403 to everyone.

## Required `.env` values
`DB_PASSWORD`, `MYSQL_ROOT_PASSWORD`, `JWT_SECRET`, `SETTINGS_ENCRYPTION_KEY` (64 hex — **back it up**),
`SEED_ADMIN_PASSWORD`, `SEED_VENDOR_ADMIN_PASSWORD`, `FRONTEND_ORIGIN`, `PUBLIC_BASE_URL`.
Generate each secret separately: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
Set `NOTIFY_MODE=live` together with working `SMTP_*` credentials for signup email. A failed SMTP login is logged at startup and does not stop the API. Then, in the vendor portal → Notifications, switch on Email (enabled + live) and the signup OTP and welcome email events; they default to off.

## Start / update
```
docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env up -d --build
```
Adminer is off. If you must use it: add `--profile tools`, reach it over an SSH tunnel to `127.0.0.1:8088`, stop it afterwards.

## Backups
`BACKUP_ROOT=/var/backups/retail-pos RCLONE_REMOTE=<remote:bucket> ./deploy/backup.sh`, daily from cron.
Do one **restore drill** on a scratch machine before go-live: `gunzip -c db.sql.gz | docker exec -i retail-pos-db mysql -uroot -p… pos_hospital`.

## Go-live gate (all must be true)
- [ ] `npm run build`, `npm run typecheck`, `npm test` pass; tenant-isolation suite (`tenant-isolation.test.ts`) ran against a scratch MySQL and passed.
- [ ] From outside: only 80/443 answer; `3311`, `3005`, `8088` are closed.
- [ ] `http://<domain>` redirects to https; response has `Strict-Transport-Security`.
- [ ] `/admin.html` and `/v1/admin/` return 403 from a non-allow-listed IP.
- [ ] Existing `admin` / `vendor-admin` rows (if the DB predates the fail-closed seed) had their passwords reset.
- [ ] Smoke test over https: login, sale, print bill, return, phone-scan camera, product QR label.
- [ ] A backup ran and was restored once.
- [ ] Decision recorded on `POST /v1/auth/signup`: left open (OTP + IP limit, no CAPTCHA) or closed via the commented block in `nginx.prod.conf`.
