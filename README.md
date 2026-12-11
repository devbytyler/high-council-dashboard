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
ends the current session. `ALLOWED_EMAILS` is a comma-separated Worker secret;
matching ignores case and whitespace. Removing an address blocks its next
protected API request, even with an existing session. The SPA shell is public;
keep private data behind authenticated APIs.

For local development, use `.dev.vars.example` as a reference for your ignored
`.dev.vars`. Set `ALLOWED_EMAILS`, a fresh `BETTER_AUTH_SECRET` (generate with
`openssl rand -hex 32`), `RESEND_API_KEY`, and `TURNSTILE_SECRET`. Set
`BETTER_AUTH_URL` to the exact origin you open in the browser (for example
`http://localhost:5173`, without a trailing slash). Include that hostname in
`TURNSTILE_HOSTNAMES` and in the widget configuration. Then apply the local D1
migration and start Vite:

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
3. Keep the existing `ALLOWED_EMAILS` Worker secret. Set fresh credentials with
   `pnpm exec wrangler secret put BETTER_AUTH_SECRET` and
   `pnpm exec wrangler secret put RESEND_API_KEY`. Revoke any exposed Resend
   key and rotate the Turnstile secret if it was previously committed.
   Never put replacements in source or frontend configuration.
4. Run `pnpm exec wrangler d1 migrations apply AUTH_DB --remote` before deploying
   the new Worker. Existing users will need a sign-in link on their first visit.
   After deploying, try sign-in from more than one email provider, check that an
   unapproved mailbox gets no message, and verify sign-out.

Install dependencies with the project's pinned pnpm version:

```bash
pnpm install
```

Start the development server with:

```bash
npm run dev
```

Your application will be available at [http://localhost:5173](http://localhost:5173).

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
