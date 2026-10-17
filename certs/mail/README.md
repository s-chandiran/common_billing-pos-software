# Platform SMTP / WhatsApp: trusting an extra CA

If the API fails to boot in production with:

```
Signup email provider failed its SMTP login check: self-signed certificate in certificate chain
```

Node's default CA trust store rejected the TLS chain presented by `SMTP_HOST` (or, less often,
the WhatsApp Cloud API host). This is almost always one of:

- Your SMTP host's certificate is signed by an internal/corporate CA, not a public one.
- A proxy, firewall, or antivirus between the container and the internet is re-signing TLS with
  its own root (common on corporate networks) — in this case the "extra CA" you need to trust is
  that proxy's root cert, not anything from your mail provider.

## Fix

1. Obtain the CA's certificate in PEM format (ask your mail provider/IT, or export it from the
   proxy/antivirus that's intercepting traffic).
2. Save it here as `certs/mail/ca.pem` (gitignored — never commit it).
3. In the root `.env` (next to `docker-compose.yml`), set:
   ```
   NODE_EXTRA_CA_CERTS=/app/certs/mail/ca.pem
   ```
4. `docker compose up -d --build` (or just restart the `api` service if nothing else changed).

This directory is always mounted into the `api` container at `/app/certs/mail` (read-only) —
leaving it empty and `NODE_EXTRA_CA_CERTS` unset is the default and changes nothing.

Do not "fix" this by disabling TLS verification (`rejectUnauthorized: false`) in
`apps/local-server/src/infrastructure/email/smtp.ts` — that accepts certificates from anyone
sitting on the connection, not just your intended mail host.
