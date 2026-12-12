# React + Vite + Hono + Cloudflare Workers

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cloudflare/templates/tree/main/vite-react-template)

This template provides a minimal setup for building a React application with TypeScript and Vite, designed to run on Cloudflare Workers. It features hot module replacement, Oxlint and Oxfmt integration, and the flexibility of Workers deployments.

![React + TypeScript + Vite + Cloudflare Workers](https://imagedelivery.net/wSMYJvS3Xw-n339CbDyDIA/fc7b4b62-442b-4769-641b-ad4422d74300/public)

<!-- dash-content-start -->

🚀 Supercharge your web development with this powerful stack:

- [**React**](https://react.dev/) - A modern UI library for building interactive interfaces
- [**Vite**](https://vite.dev/) - Lightning-fast build tooling and development server
- [**Hono**](https://hono.dev/) - Ultralight, modern backend framework
- [**Cloudflare Workers**](https://developers.cloudflare.com/workers/) - Edge computing platform for global deployment

### ✨ Key Features

- 🔥 Hot Module Replacement (HMR) for rapid development
- 📦 TypeScript support out of the box
- 🛠️ Oxlint and Oxfmt configuration included
- ⚡ Zero-config deployment to Cloudflare's global network
- 🎯 API routes with Hono's elegant routing
- 🔄 Full-stack development setup
- 🔎 Built-in Observability to monitor your Worker

Get started in minutes with local development or deploy directly via the Cloudflare dashboard. Perfect for building modern, performant web applications at the edge.

<!-- dash-content-end -->

## Getting Started

To start a new project with this template, run:

```bash
npm create cloudflare@latest -- --template=cloudflare/templates/vite-react-template
```

A live deployment of this template is available at:
[https://react-vite-template.templates.workers.dev](https://react-vite-template.templates.workers.dev)

## Development

### Passwordless sign-in

Approved users enter their email and open the one-time link Resend sends them.
Open the link within five minutes and in the browser you want to stay signed in
to. Better Auth stores sessions in D1 and renews them with use, so a browser can
stay signed in for 90 days after its last authenticated request. Sign-out
ends the current session. Access comes from D1 calling assignments, matched
against the verified email without regard to case or surrounding whitespace.
Removing the last assignment blocks the next protected API request, even with
an existing session. The SPA shell is public; keep private data behind
authenticated APIs.

For local development, use `.dev.vars.example` as a reference for your ignored
`.dev.vars`. Set a fresh `BETTER_AUTH_SECRET` (generate with
`openssl rand -hex 32`), `RESEND_API_KEY`, and `TURNSTILE_SECRET`. Set
`BETTER_AUTH_URL` to the exact origin you open in the browser (for example
`http://localhost:5173`, without a trailing slash). Local HTTP requests may use
any port on that same loopback hostname, including the port Vite selects if its
default is occupied. Include the hostname in `TURNSTILE_HOSTNAMES` and in the
widget configuration. Then apply the local D1 migrations, provision access as
described below, and start Vite:

```bash
pnpm exec wrangler d1 migrations apply AUTH_DB --local
pnpm dev
```

The `onboarding@resend.dev` sender only delivers to your Resend account email
address. Automated tests (`pnpm test`) use local D1 and fake Resend delivery.

Before deploying:

1. Verify a [sending domain in Resend](https://resend.com/docs/dashboard/domains/introduction)
   and set `RESEND_FROM` in the Worker configuration to an address on that
   domain. Leave click tracking off for sign-in emails.
2. The `AUTH_DB` binding in `wrangler.json` points to the production D1 database.
   If setting up another Cloudflare account, create a database with
   `pnpm exec wrangler d1 create high-council-auth` and use its `database_id`.
   Keep the production `BETTER_AUTH_URL` at the exact HTTPS dashboard origin
   and only production hostnames in `TURNSTILE_HOSTNAMES`.
3. Set credentials with
   `pnpm exec wrangler secret put BETTER_AUTH_SECRET` and
   `pnpm exec wrangler secret put RESEND_API_KEY`. Revoke any exposed Resend
   key and rotate the Turnstile secret if it was previously committed.
   Never put replacements in source or frontend configuration.
4. Apply migrations with `pnpm exec wrangler d1 migrations apply AUTH_DB --remote`.
   Before deploying this version, provision the unit tree, callings, and explicit
   assignments in production D1 and verify a trusted root manager. The old
   `ALLOWED_EMAILS` secret does not supply unit or calling information and is
   not imported. After deployment, verify approved and unapproved sign-in,
   scoped dashboard access, revocation, and sign-out.

### Provisioning access

Only trusted operators should modify the D1 access tables. Use the Cloudflare D1
console or `pnpm exec wrangler d1 execute AUTH_DB --local --command 'SQL'`
(`--remote` for production). Assignments may be added before users sign in.
For example, replace the names and email with actual values:

```sql
INSERT INTO unit (id, name, parent_id) VALUES (1, 'Stake', NULL), (2, '1st', 1);
INSERT INTO calling (id, title, can_manage) VALUES
  (1, 'Stake President', 1), (2, 'Consultant', 0);
INSERT INTO assignment (calling_id, unit_id, email) VALUES (1, 1, 'manager@example.com');
```

Email addresses must be valid ASCII, trimmed and lowercase. An assignment grants
read access to its unit and descendants; `can_manage = 1` designates assignment
management rights for that subtree. Assignment management is currently done
through trusted SQL operators, not the application. Multiple assignments
combine. Deleting the last assignment revokes access. A user can also view
aggregate totals for ancestors without seeing sibling people or unit options.
The read-only Unit Info panel shows the calling and email for assignments directly
in the selected unit, only when the user has full access to that unit.
It does not include assignments from child units.
The dashboard opens the user's assigned unit automatically when there is one;
users assigned to multiple units choose one before dashboard data is loaded.
Callings are shared across units, so changing a calling's permissions affects
every assignment to it.

Migration `0003` combines callings with the same title. If a title has different
`can_manage` values in different units, the migration fails without merging
them; reconcile those definitions first. Applying `0003` also requires deploying
the updated Worker: the preceding Worker version cannot use the new schema.

Use exactly one root and an acyclic, connected unit tree. Each leaf name must
be unique and match the spreadsheet's trimmed ward column exactly. Coordinate
leaf renames with the sheet. The application validates the hierarchy on access
checks and validates every spreadsheet record before returning a report; errors
fail closed. Operators can check the graph with these queries:

```sql
WITH RECURSIVE reachable(id) AS (
  SELECT id FROM unit WHERE parent_id IS NULL
  UNION
  SELECT u.id FROM unit u JOIN reachable r ON u.parent_id = r.id
)
SELECT (SELECT count(*) FROM unit WHERE parent_id IS NULL) AS roots,
       (SELECT count(*) FROM unit) AS units,
       (SELECT count(*) FROM reachable) AS reachable;

SELECT name, count(*) AS leaves FROM unit u
WHERE NOT EXISTS (SELECT 1 FROM unit child WHERE child.parent_id = u.id)
GROUP BY name HAVING count(*) > 1;
```

Expect one root, equal nonzero `units` and `reachable` counts, and no duplicate
leaf rows. Verify every sheet ward against a leaf and verify the intended root
manager before switching. If rolling back the Worker, note that the previous
version uses the old secret and may restore permissions since revoked in D1;
reconcile that secret first.

Install dependencies with the project's pinned pnpm version:

```bash
pnpm install
```

Start the development server with:

```bash
pnpm dev
```

Open the local URL printed by Vite.

### Validation

Run `pnpm validate` (or `npm run validate` with pnpm installed) to run formatting, lint, type-checking, Knip, and tests in parallel.

Run `npm run lint` to lint with Oxlint and `npm run lint:fix` to apply automatic fixes.
Run `npm run fmt` to format with Oxfmt or `npm run fmt:check` to check formatting without writing files.

Installing dependencies enables a Husky pre-commit hook. It auto-fixes lint and formatting on staged files, then runs type-checking, Knip, and tests in parallel.

## Production

Build your project for production:

```bash
npm run build
```

Preview your build locally:

```bash
npm run preview
```

Deploy your project to Cloudflare Workers:

```bash
npm run build && npm run deploy
```

Monitor your workers:

```bash
npx wrangler tail
```

## Additional Resources

- [Cloudflare Workers Documentation](https://developers.cloudflare.com/workers/)
- [Vite Documentation](https://vitejs.dev/guide/)
- [React Documentation](https://reactjs.org/)
- [Hono Documentation](https://hono.dev/)
