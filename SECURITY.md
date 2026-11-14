# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub:
**Security → Report a vulnerability** on this repository
(<https://github.com/manya4ello/toplegen-oms/security/advisories/new>).

Do not open a public issue for a vulnerability. Include what you found, how to
reproduce it and what an attacker could do with it. You should get a first
answer within a week.

## Scope

- The code in this repository: the API (`apps/api`), the web app (`apps/web`)
  and the MCP server (`packages/mcp`).
- The demo `docker-compose.yml` uses publicly known demo secrets and is meant
  for a local machine only. Running it on the internet unchanged is not a
  vulnerability in Toplegen.

## Supported versions

Only the latest release receives fixes.
