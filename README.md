# Threadshot

Turn posts and comment threads from X, Reddit, Hacker News, Bluesky and Mastodon
into clean, shareable images at [threadshot.app](https://threadshot.app).

Threadshot is a fork of [shareddit](https://github.com/logankuzyk/shareddit) by
[Logan Kuzyk](https://github.com/logankuzyk), who created the project and built
it through 2021 and 2022. This fork picks up where shareddit left off, bringing
the idea back online with a new stack and a new name. See [Credits](#credits).

Built with [Astro](https://astro.build) (SSR on Cloudflare Workers),
[Tailwind CSS](https://tailwindcss.com) and [Svelte 5](https://svelte.dev).

## How it works

- **X, Hacker News, Bluesky and Mastodon:** fetched on the server with no API
  key required. Host-swapping a post URL to `threadshot.app` (or sharing to the
  installed PWA on Android) opens it directly in the editor.
- **Reddit:** Reddit blocks most unauthenticated server requests, so the default
  flow reads the thread from the visitor's own open page and passes it to the
  editor:
  - **Siri Shortcut** on iOS/iPadOS (URL fragment, sanitized on load; rebuild
    `public/threadshot.shortcut` on macOS with `node scripts/build-shortcut.mjs`
    and bump `SHORTCUT_VERSION` when behavior changes). Also supports **Express
    Mode** (`/api/express`), which renders a PNG headlessly in Cloudflare
    Browser Rendering and returns it to the Share sheet.
  - **Browser extensions** for Safari ([extension/](extension/)) and Chrome,
    Edge and Firefox ([browser-extension/](browser-extension/)).
  - **Bookmarklet** for any desktop browser (`src/lib/bookmarklet.ts`).
  - **Bring-your-own Reddit app** (optional): visitors with a Reddit client ID
    can paste links directly; the key stays in `localStorage` and is never
    stored or logged on the server.
- **Editor & exports:** PNG at 3x (self-hosted fonts via `modern-screenshot`),
  animated GIF/MP4 exports (`gifenc`, `mediabunny`), alt text, redaction,
  splitting long posts, and shareable style codes (`/style/<code>`).
- **Accounts (optional):** passkey-only WebAuthn accounts with recovery codes,
  synced defaults, saved styles, searchable export history (with pins, tags and
  opt-in thumbnails), public share links (`/s/<id>`), and Siri Shortcut keys.

End-user setup guides live at
[threadshot.app/docs](https://threadshot.app/docs). UI tokens and component
conventions live in [DESIGN.md](DESIGN.md); logo assets and rebuild scripts live
in [design/logo/README.md](design/logo/README.md).

## Project layout

- `src/pages/` — Astro pages, host-swap redirects, and `/api/*` endpoints
- `src/server/` — Worker-side data fetchers, auth, storage, quotas and cleanup
- `src/components/` — Svelte editor, account UI, thread renderers and shared controls
- `src/lib/` — Platform parsers, capture/export logic, bookmarklet and helpers
- `migrations/` — Cloudflare D1 SQL migrations
- `extension/` — Safari extension source and installer (packaged into release zip)
- `browser-extension/` — Chrome, Edge and Firefox extension icons and build docs
- `scripts/` — Build helpers for extensions, Siri Shortcut, logo, favicons, OG images and versioning

## Develop

Requires **Node 26** (see `.nvmrc`).

```sh
npm ci
npx wrangler d1 migrations apply DB --local
npm run dev        # http://localhost:4321
```

`npm run dev` runs server routes in `workerd` (Cloudflare's runtime) so rate
limits and bindings behave like production; the edge cache does not run locally.

Optional configuration templates:

- Copy `.env.example` to `.env` for build-time overrides (`SITE_URL`,
  `REPO_HOST`).
- Copy `.dev.vars.example` to `.dev.vars` for local Worker secrets.

### Test account sign-in

Automated checks can sign into a fixed test account (`dev-test-user`) without a
passkey via `POST /api/auth/dev-login` with
`Authorization: Bearer <DEV_LOGIN_TOKEN>`, which sets the `ts_session` cookie.
It returns `404` unless all of these hold:

- running under `npm run dev` or a Workers Builds preview of a non-`main` branch
  (production builds compile the route out);
- the host is not `threadshot.app`;
- `DEV_LOGIN_TOKEN` (32+ characters) is set in `.dev.vars` locally or as a
  Worker Preview secret (`npx wrangler preview secret put DEV_LOGIN_TOKEN --name dev`),
  never in production.

```sh
curl -s -c cookies.txt -X POST https://dev.threadshot.app/api/auth/dev-login \
  -H "Authorization: Bearer $DEV_LOGIN_TOKEN"
curl -s -b cookies.txt -H "Sec-Fetch-Site: same-origin" https://dev.threadshot.app/api/me
```

Other `/api/me` calls require `Sec-Fetch-Site: same-origin` (or a matching
`Origin` for writes).

## Scripts

- `npm run dev` / `npm run build` / `npm run preview`
- `npm run deploy` — build and deploy to Cloudflare Workers
- `npm run types` — regenerate Cloudflare binding types in `worker-configuration.d.ts`
- `npm test` — run unit tests (`node --test`)
- `npm run check` — type-check Astro, TypeScript and Svelte
- `npm run lint` — run ESLint on `src/`
- `npm run build:extensions` — build Chrome, Edge, Firefox and Safari zips into `build/extensions/`

Asset & shortcut scripts (run directly with `node`):

- `scripts/build-shortcut.mjs` — build and sign `public/threadshot.shortcut` (macOS)
- `scripts/logo/build.mjs` / `scripts/logo/board.mjs` — regenerate logo SVGs and PNGs
- `scripts/design/board.mjs` — regenerate design system swatches and specimen board (`design/system/`)
- `scripts/favicon/build.mjs` — regenerate icons in `public/` and `browser-extension/icons/`
- `scripts/og-image/build.mjs` — regenerate Open Graph images
- `scripts/version.mjs` — print the current commit-derived version

## Deploy

The app runs on Cloudflare Workers, configured in [wrangler.jsonc](wrangler.jsonc).
Cloudflare Workers Builds deploys `main` with `npm run build` followed by
`npx wrangler deploy` (or run `npm run deploy` locally after `npx wrangler login`).

### Cloudflare bindings

See [wrangler.jsonc](wrangler.jsonc) for the full list of bindings and preview
namespaces:

- **D1 (`DB`)** — accounts, passkeys, sessions, recovery codes, settings, styles,
  history and share metadata (`migrations/`).
- **R2 (`THUMBNAILS`, `SHARES`)** — opt-in history thumbnails and public share
  link images.
- **KV (`LIMITS`)** — daily quotas (GIF/MP4 exports, Express Mode, share links)
  and cleanup cursors.
- **Analytics Engine (`EVENTS`)** — anonymous usage counts.
- **Browser Rendering (`BROWSER`)** — headless rendering for Express Mode.
- **Rate limits** — per-visitor and per-account bindings defined in `wrangler.jsonc`.
- **Cron trigger** — nightly sweep in `src/worker.ts` cleans up expired share
  links and orphaned thumbnails.
- **Edge cache** — X posts and proxied images cache via `s-maxage`
  (`src/server/edge.ts`) on custom domains (inactive on `*.workers.dev`).

After changing bindings in `wrangler.jsonc`, run `npm run types`.

### Worker secrets

All secrets are optional and set with `npx wrangler secret put <NAME>`:

| Secret | Purpose |
| --- | --- |
| `TURNSTILE_SECRET_KEY` | Enables Turnstile on passkey sign-up (`TURNSTILE_SITE_KEY` is only sent when set). |
| `RECOVERY_CODE_KEY` | Keys HMAC-SHA-256 hashes for new recovery codes. Do not rotate or remove once set. |
| `SHARE_REPORT_KEY` | Keys reporter IP hashes on public share reports (falls back to `TURNSTILE_SECRET_KEY`). |
| `ADMIN_USER_IDS` | Comma-separated user IDs allowed to access `/admin/*`. |
| `ANALYTICS_READ_TOKEN` | Cloudflare token with Account Analytics Read for `/admin/stats`. |
| `PHOTO_UPLOAD_URL` / `PHOTO_UPLOAD_KEY` | Default endpoint and key for admin photo-service uploads (beta). |
| `DEV_LOGIN_TOKEN` | Preview/local only. Enables `POST /api/auth/dev-login`. |

## Versioning

The footer version is derived from conventional commits at build time by
[scripts/version.mjs](scripts/version.mjs) starting from `v2.0.0`: breaking
changes bump major, `feat`/`fix` bump minor, and other commits bump patch
(merge commits are ignored). In shallow CI checkouts, the script fetches commit
history from the configured repository host (`REPO_HOST`, default `github`).

## Credits

Threadshot would not exist without
[shareddit](https://github.com/logankuzyk/shareddit). Logan Kuzyk came up with
the idea and wrote the original app, and their commits are preserved in this
repository's history. Thanks, Logan.

Released under the MIT License. The original copyright notice is kept in
[LICENSE](LICENSE).
