# Running Toplegen for real

The `docker-compose.yml` in the repository root is a **demo**: fixed passwords,
plain HTTP, an invented company. This page lists what to change before real
people and real data go into it. It is a short checklist, not a full
operations handbook.

## 1. Start from the demo compose file

Copy `docker-compose.yml` and `deploy/demo/Caddyfile` to your server and pin an
image version instead of `latest`:

```bash
export TOPLEGEN_VERSION=0.1.0
```

## 2. Replace every demo secret

Generate new values (for example `openssl rand -hex 32`) and put them in an
`.env` file next to the compose file instead of the inline demo values:

| Variable | What it is |
|---|---|
| `POSTGRES_PASSWORD` and the password inside `DATABASE_URL` | Database password |
| `AUTH_SESSION_SECRET` | Signs user sessions |
| `INTEGRATION_SECRET` | Signs integration callbacks |
| `AUTH_CLIENT_IP_SECRET` | 64 hex characters; shared by the ingress, web and API (see 4) |
| `EMAIL_CREDENTIAL_CURRENT_KEY_ID`, `EMAIL_CREDENTIAL_KEYS_JSON` | Encrypts stored mailbox credentials. The key is base64 of 32 random bytes: `openssl rand -base64 32` |
| `AUTH_BOOTSTRAP_LOGIN`, `AUTH_BOOTSTRAP_PASSWORD`, `AUTH_BOOTSTRAP_NAME` | First administrator, created once on an empty database |

Keep `EMAIL_RESTORE_GENERATION=1` until you restore a database backup; the API
refuses to start when the database and this number disagree, which prevents a
restored old database from silently reusing newer mailbox credentials.

## 3. Your company, without demo data

- `SINGLE_COMPANY_TENANT_NAME`, `SINGLE_COMPANY_TENANT_SLUG`,
  `SINGLE_COMPANY_TENANT_COUNTRY`, `SINGLE_COMPANY_TENANT_CURRENCY`,
  `SINGLE_COMPANY_TENANT_LOCALE` (`en`, `ru` or `he`).
- `DATABASE_BASELINE_SEED: "false"` so no demo records are created.
- `APP_URL` = the public address users open, e.g. `https://ops.example.com`.

## 4. TLS and the ingress

Login and password reset only accept requests that come through an ingress
which (a) removes any incoming `X-Auth-Client-IP` / `X-Auth-Client-Proof`
headers and (b) sets them to the real client address and the shared secret.
The demo `deploy/demo/Caddyfile` does exactly that on plain HTTP. For
production, give Caddy your domain instead of `:3000` and remove
`auto_https off`; Caddy then obtains certificates automatically:

```caddyfile
ops.example.com {
    request_header -X-Auth-Client-IP
    request_header -X-Auth-Client-Proof
    reverse_proxy web:3000 {
        header_up X-Auth-Client-IP {http.request.remote.host}
        header_up X-Auth-Client-Proof {$AUTH_CLIENT_IP_SECRET}
    }
}
```

If something sits in front of Caddy (a load balancer, Cloudflare), the client
address must be taken from that proxy's trusted header instead.

## 5. Optional integrations

- **AI**: `OPENAI_API_KEY` (and optionally `OPENAI_BASE_URL`, `OPENAI_MODEL`
  for a compatible provider).
- **Email**: SMTP/IMAP works out of the box from Settings → Email. Google or
  Microsoft 365 need `EMAIL_GOOGLE_ENABLED=true` + `GOOGLE_CLIENT_ID/SECRET`,
  or `EMAIL_MICROSOFT_ENABLED=true` + `MICROSOFT_CLIENT_ID/SECRET/TENANT_ID`,
  from your own app registration.
- **Telegram**: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_URL`,
  `TELEGRAM_WEBHOOK_SECRET`.
- **External AI agents (MCP)**: run the MCP server from the API image with
  `node /app/packages/mcp/dist/http.js` and `TOPLEGEN_BASE_URL=http://api:3001`;
  see [API_EXTERNAL_AI.en.md](API_EXTERNAL_AI.en.md).
- **Supplier document scanning**: the upstream installation adds a sandboxed
  PDF worker and a ClamAV scanner for uploaded supplier files. They are not part
  of the demo; ask in Discussions if you need that setup.

## 6. Backups

Everything lives in two volumes: `postgres-data` and `uploads`. At minimum,
run `pg_dump` daily and copy it off the machine together with the uploads
volume. Test a restore before you rely on it.

## 7. Limits to know

- Run exactly **one** `api` container.
- Upgrades: pull the new image tag and run `docker compose up -d`; the `migrate`
  service applies database migrations before the API starts. Read the release
  notes first.
