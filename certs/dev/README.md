# Dev-only self-signed TLS cert

`dev-cert.pem` / `dev-key.pem` here (gitignored, generate per machine) let nginx
(`apps/web/nginx.conf`, the 443 server block) serve HTTPS on the LAN so a phone's
camera works with the Phone Scanner / product QR scan — `getUserMedia` refuses a
plain-`http://` origin. **Never use a self-signed cert like this for a real
deployment** — use a CA-issued certificate there instead.

Regenerate whenever the machine's LAN IP changes (it's baked into the cert's SAN) or
the cert expires (825 days):

```bash
cd certs/dev
MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
  -keyout dev-key.pem -out dev-cert.pem \
  -subj "/CN=<lan-ip>" \
  -addext "subjectAltName=DNS:localhost,IP:<lan-ip>,IP:127.0.0.1"
```

(`MSYS_NO_PATHCONV=1` is only needed on Git Bash for Windows, which otherwise mangles
the leading `/CN=...` as a filesystem path.)

After regenerating, restart the `web` container (`docker compose restart web` or
`docker compose up -d web`) so nginx picks up the new files — they're bind-mounted
read-only from this folder (`docker-compose.yml`), not baked into the image.

Every phone will show a one-time "connection isn't private" browser warning the first
time it visits — that's expected for a self-signed cert; tap Advanced → Proceed.
