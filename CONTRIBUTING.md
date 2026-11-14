# Contributing

Thanks for looking at Toplegen.

## The most useful thing you can do

Install the demo and tell us what you saw: open an issue with the
**"I installed it — here is what I saw"** template. Good or bad, it helps.

## Bugs and questions

- Bugs: use the bug report template. Include the version and the steps.
- Questions and ideas: [Discussions](https://github.com/manya4ello/toplegen-oms/discussions).
- Security problems: report them privately, see [SECURITY.md](SECURITY.md).

## Pull requests

This repository is published from the maintainer's working repository, where
the product is developed and used every day. Small, focused pull requests are
welcome; the maintainer applies accepted changes upstream and they come back
here with the next sync, so your commit may land under a sync commit with you
credited in the message.

Before you open a pull request:

```bash
corepack pnpm install
pnpm --filter @toplegen/api exec jest path/to/changed.spec.ts
pnpm --filter @toplegen/web exec jest path/to/changed.test.tsx
```

Some API tests (`*.pg.spec.ts`, `*.e2e-spec.ts`) need a disposable PostgreSQL 16.

By contributing you agree that your contribution is licensed under the
[GNU AGPL-3.0](LICENSE), the license of this project.

## No support promise

Toplegen is maintained by one person alongside a running business. Answers may
take a few days, and there is no commercial support offering at the moment.
