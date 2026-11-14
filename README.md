<p align="center">
  <img src="apps/web/public/brand/logo-horizontal.svg" alt="Toplegen" width="260">
</p>

<p align="center">
  <b>Open-source order management for small trading companies.</b><br>
  Requests for quotation → quotes → orders → purchasing → shipments → stock → who owes whom.<br>
  Self-hosted. AI optional. A clean API for your own AI agents.
</p>

<p align="center">
  <a href="#try-it-in-5-minutes">Try it</a> ·
  <a href="docs/API_EXTERNAL_AI.en.md"><b>API for AI agents</b></a> ·
  <a href="#what-works-and-what-does-not">What works</a> ·
  <a href="https://github.com/manya4ello/toplegen-oms/discussions">Discussions</a>
</p>

![Dashboard](docs/screenshots/dashboard.png)

## Who it is for

Small B2B trading companies: importers, distributors and wholesalers — the kind
of business that buys industrial tools, parts or consumables from manufacturers
and resells them to factories and dealers. Typically 3–30 people, running the
business on email, spreadsheets and an accounting package, and losing track of
which quote turned into which order, what is still in transit and who has not
paid.

Toplegen is used every day by the author's own trading company. Its data is not
in this repository; everything you see here runs on an invented demo company.

## What it does

- **Sales**: RFQs from customers, quotations with revisions and price
  calculation, sales orders, direct trades, trials (equipment on test), claims
  and returns.
- **Purchasing**: unsourced demand, supplier inquiries, comparing supplier
  offers, purchase orders, landed cost (freight and customs spread over lines).
- **Logistics and stock**: inbound and outbound shipments, warehouse receipts,
  an inventory movement ledger with batch and serial numbers.
- **Money**: receivables and payables per company kept apart (no silent
  netting), reconciliation corrections, multi-currency with daily exchange
  rates, reports, QuickBooks CSV export.
- **Communication**: a shared inbox (Google and Microsoft 365 OAuth, or
  SMTP/IMAP), Telegram notifications, documents in English, Russian and Hebrew
  (PDF quotations, invoices, packing lists, ...), a customer portal.
- **People**: roles and permissions, tasks and hand-offs between roles,
  alerts, an audit log.

## API for AI agents

Every business object is reachable through a documented REST API and a remote
**MCP server**, so an AI assistant (Claude, ChatGPT, your own agent) can read
and change data **as a specific user, with that user's permissions**. Writes go
through *prepare → show the preview to a human → confirm*, with idempotency keys
so a retried request never creates a second order.

➡️ **[docs/API_EXTERNAL_AI.en.md](docs/API_EXTERNAL_AI.en.md)** — how to connect
an agent, the auth model, and the contracts for RFQs, quotations, inventory and
more. The OpenAPI contract is served at `/api/v1/openapi.json`.

The idea behind it: back-office systems are turning into "headless" databases
that people *and* agents work in. If that is what you are building, we would
especially like to hear from you.

## Try it in 5 minutes

You need Docker (Docker Desktop on Windows/macOS, or Docker Engine with the
compose plugin on Linux) and about 4 GB of free disk.

```bash
git clone https://github.com/manya4ello/toplegen-oms.git
cd toplegen-oms
docker compose up -d
```

The first start downloads the images (roughly 1 GB) and prepares the database;
on a normal connection it takes a few minutes. Then open
**<http://localhost:3000>** and sign in:

| Login | Password |
|---|---|
| `demo` | `demo-password-change-me` |

The first sign-in opens a four-step setup: click **Continue**, **Continue**,
**Skip for now**, **Go to dashboard**. The demo company "Northwind Tools Demo"
comes with a few customers, suppliers, products, an RFQ, a quotation, an order,
a shipment and open balances.

- Port 3000 taken? `TOPLEGEN_PORT=3080 docker compose up -d` and open
  <http://localhost:3080>.
- Stop: `docker compose down`. Start over with an empty demo:
  `docker compose down -v`.
- Logs: `docker compose logs api web --tail=100`.

The demo uses publicly known passwords and keys. Keep it on your own machine.
For a real installation see [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md).

### AI is optional

Everything above works without any AI provider. If you set `OPENAI_API_KEY`
before `docker compose up -d`, you also get the built-in assistant, AI drafting
of emails and RFQs, and help search. The API for external agents does not need
a key at all — the agent brings its own model.

## Screenshots

| | |
|---|---|
| ![Balances](docs/screenshots/balances.png) | ![Purchasing](docs/screenshots/procurement.png) |
| Receivables and payables, kept apart per company | Purchasing: demand, supplier inquiries, offers |
| ![Shipments](docs/screenshots/shipments.png) | ![Login](docs/screenshots/login.png) |
| Shipments with customs and delivery stages | Sign-in (English, Russian, Hebrew) |

## What works and what does not

Honest status of version 0.1:

**In daily production use** (at the author's company): CRM, RFQs, quotations,
sales orders, purchasing, shipments, inventory with batches and serial numbers,
balances, claims, trials, document generation, the shared inbox, Telegram
notifications, the customer portal, the API and MCP server.

**Rough edges you will notice:**

- The interface is translated into English, Russian and Hebrew, but the
  English is incomplete: some buttons, notifications and demo records are still
  in Russian. The product grew up in a Russian-speaking team.
- The demo data set is small.
- After the first sign-in the dashboard says "You have real data — ready to
  remove demo data?" even though everything is demo data.
- One company per installation. The data model is multi-tenant inside, but a
  shared multi-company setup is not supported.
- The API must run as **one instance**: several modules keep a warm in-memory
  cache. Fine for a small company, not for horizontal scaling.
- Email OAuth (Google, Microsoft) needs your own app registration with those
  providers. Without it you can use SMTP/IMAP.
- The detailed operations handbook (backups, restore, upgrades) exists only in
  Russian and is not in this repository yet. Ask in Discussions if you need it.

**Not there:** a hosted cloud version, a mobile app, payroll or general ledger
accounting (Toplegen works next to your accounting package, it does not replace
it).

## Technology

TypeScript everywhere: NestJS 11 API, Next.js 16 / React 19 web app,
PostgreSQL 16 with Prisma, an MCP server in `packages/mcp`. Docker images are
built by GitHub Actions and published to GHCR for `linux/amd64` and
`linux/arm64`.

Development setup: `corepack pnpm install`, a local PostgreSQL, then
`pnpm dev`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Feedback and contact

This is an experiment: we are publishing Toplegen to find out whether it is
useful to anyone outside the company it was built for.

- Installed it? Please open an issue with the
  **["I installed it — here is what I saw"](https://github.com/manya4ello/toplegen-oms/issues/new?template=installed.yml)**
  template. Even "it did not start" helps.
- Questions and ideas: [Discussions](https://github.com/manya4ello/toplegen-oms/discussions).
- Security problems: privately, see [SECURITY.md](SECURITY.md).

There is no paid support at the moment, and answers can take a few days.

## License

[GNU AGPL-3.0](LICENSE). You may use, change and self-host Toplegen freely. If
you offer a modified Toplegen to others as a network service, you must publish
your changes under the same license.
