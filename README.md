# threadshot.app

Turn a Reddit post or comment thread, or a post on X, into a clean, shareable
screenshot at [threadshot.app](https://threadshot.app).

threadshot.app is a fork of [shareddit](https://github.com/logankuzyk/shareddit)
by [Logan Kuzyk](https://github.com/logankuzyk), who created the project and
built it through 2021 and 2022. This fork picks up where shareddit left off,
bringing the idea back online with a new stack and a new name. See
[Credits](#credits).

Built with [Astro](https://astro.build) (server output, on Cloudflare Workers),
[Tailwind CSS](https://tailwindcss.com) and a [Svelte](https://svelte.dev) island for the editor.

## Design

The app UI is deliberately plain: ink on white, one vermilion accent, 6px
radius, hairline borders, Archivo and IBM Plex Sans.

The exported image is a separate system (`.ap` in `src/styles/global.css`):
a 390px phone-width share card (480 or 600px for long text), exported at 3x, with large type, a compact
stats row and color-coded reply bars. It is modeled on the share-as-image
style of Apollo for Reddit, in iOS-style light and dark palettes, set in Inter
with Phosphor icons. Fonts are self-hosted so modern-screenshot can embed them in the PNG.

## Getting a post in

Reddit refuses most requests that do not come from an approved app or a normal
page, so nothing here uses anyone else's key. No key is the default: the home
page lists three ways to send a post, with the one that fits the visitor's
device first (`src/lib/device.ts`). All three read the post from the Reddit page
you have open, as an ordinary same-origin load with your own session, IP and
user agent.

1. **The Siri Shortcut.** iOS Safari won't run bookmarks like this, so iPhones
   and iPads get a Share sheet shortcut. It opens the editor in the same tab
   with the compressed thread in the URL fragment, which is never sent to a
   server. A link can't prove where it came from, so thread HTML is sanitized
   before it is shown. Rebuild `public/threadshot.shortcut` with
   `node scripts/build-shortcut.mjs` on a Mac. The shortcut checks
   `/shortcut.json` on each run and offers to update when it is behind, so raise
   `SHORTCUT_VERSION` in that script whenever the shortcut's behavior changes.
   **Express Mode**, a switch at the top of the shortcut, skips the editor:
   the shortcut posts the link (or the thread) to `/api/express` with a key
   made in Settings, and the Worker opens the editor in Browser Run with
   `?render=1`, collects the PNG and sends it back for the Share sheet.
   Signed-in accounts only, with daily caps in `src/server/exportQuota.ts`.
2. **The browser extension.** A toolbar button. Safari on a Mac installs it
   with a script (source in [extension/](extension/)). Chrome, Edge and Firefox
   get beta extensions built from the bookmark's own script (see
   [browser-extension/](browser-extension/)), downloaded from the latest GitHub
   release. See [threadshot.app/docs/install-extension](https://threadshot.app/docs/install-extension).
3. **The bookmark.** For every other desktop browser, including on Windows. Drag
   the "Send to threadshot.app" button to your bookmarks bar, open any Reddit
   post, and click it.

The bookmark and the extension hand the thread to this app in a new window with
`postMessage`. Only pages on reddit.com can send data, only well-formed threads
are accepted, and each click carries a one-time id so a window that is being
replaced cannot acknowledge it by mistake. Sorting then happens in the browser.

**Your own Reddit app** is the separate option for the few who have a key. The
home page asks for a client ID (and a client secret, only for script or web
apps). Create an app at
[reddit.com/prefs/apps](https://www.reddit.com/prefs/apps); an "installed app"
needs only the client ID. The key is kept in your browser's `localStorage`. It is
sent in the body of each request to this site's server over HTTPS so the server
can log in to Reddit for you; the server keeps only a short-lived token in memory
and never stores or logs the key. An app with no secret uses Reddit's
installed-client login; with a secret it uses the standard app login. Reddit may
need to approve your app first.

## Posts on X

Paste an x.com or twitter.com link on the home page, or swap the host of one for
threadshot.app. The bookmark, the browser extensions and the Siri Shortcut work on
X too, and since X posts need nothing from the page, they only pass the link:

- **Bookmark and extension:** on a post on x.com, they open the editor.
- **Siri Shortcut:** share a post from the X app (or anywhere) and choose
  threadshot. Run it with no input, from the Home Screen, a widget, Siri or the
  Action button, and it reads a copied link instead, so no Share sheet is
  needed. X links never run a script, so "Allow Running Scripts" is only for
  Reddit.
- **Android:** once the site is added to the Home screen, it appears in the
  Share sheet (`share_target` in `public/manifest.json`), so posts can be shared
  to it from the X app. X posts load without a key: the server reads them from X's
syndication endpoint, the one its embedded posts use (`src/server/x.ts`). That
endpoint includes the post being replied to and any quoted post, but not the
replies, so an X image shows one post in its conversation.

The sample links (`/generate?sample=1` for Reddit, `/generate?sample=x` for X)
need neither.

## Develop

Requires Node 22.23.4+ (26 recommended).

```sh
npm ci
npm run dev        # then open http://localhost:4321
```

`SITE_URL` is optional. Canonical links point at threadshot.app; set `SITE_URL`
to override that for a fork or a staging copy.

`REPO_HOST` is optional too. The site's Feedback and repository links, its
`git clone` commands, the `/extension.sh` installer and the version count all
use GitHub. A fork hosted on GitLab can set `REPO_HOST=gitlab` at build time
(`scripts/repository.mjs`).

`npm run dev` runs the server routes in workerd, Cloudflare's runtime, so they
behave as they do in production. Rate limits work locally too; the edge cache
does not.

### Test account sign-in

Automated checks can sign into one fixed test account (`dev-test-user`)
without a passkey. `POST /api/auth/dev-login` with
`Authorization: Bearer <DEV_LOGIN_TOKEN>` starts a session and sets the
`ts_session` cookie. It works only when all of these hold, and returns 404
otherwise:

- the build is `npm run dev`, or a Workers Builds build of a branch other
  than `main` (production builds compile the route out);
- the host isn't threadshot.app;
- `DEV_LOGIN_TOKEN` (32+ characters) is set: in `.dev.vars` locally, or as a
  Worker Preview secret (`npx wrangler preview secret put DEV_LOGIN_TOKEN --name dev`),
  never as a production secret.

```sh
curl -s -c cookies.txt -X POST https://dev.threadshot.app/api/auth/dev-login \
  -H "Authorization: Bearer $DEV_LOGIN_TOKEN"
curl -s -b cookies.txt -H "Sec-Fetch-Site: same-origin" https://dev.threadshot.app/api/me
```

Other `/api/me` calls need that header (or a matching `Origin` for writes).
For a browser test, add the cookie to the browser before opening the page.

## Deploy

The site is a Cloudflare Worker, configured in `wrangler.jsonc`. Cloudflare
Workers Builds deploys it from GitHub with `npm run build` then
`npx wrangler deploy`. To deploy by hand, sign in with `npx wrangler login`
and run `npm run deploy`.

- **Rate limits.** `/api/x` and `/api/x-replies` allow 30 requests a minute per
  visitor, using Cloudflare's rate-limit bindings (`X_POST_LIMIT`,
  `X_REPLIES_LIMIT`).
- **Caching.** X posts and proxied images are kept in Cloudflare's cache for
  as long as their `s-maxage` says (`src/server/edge.ts`), so repeat requests
  never reach X or Reddit. The cache only works on a custom domain, not on
  `*.workers.dev`.
- **Secrets.** All optional, set with `npx wrangler secret put <NAME>`.
  `TURNSTILE_SECRET_KEY` turns on Turnstile checks at sign-up (the public
  `TURNSTILE_SITE_KEY` is only sent to browsers when the secret is set).
  `RECOVERY_CODE_KEY` (a long random string) stores new recovery codes as
  HMAC-SHA-256 hashes keyed by it; codes made before it was set keep working.
  Changing or removing it later breaks codes made while it was set.
- **Types.** After changing `wrangler.jsonc`, run `npm run types` to update the
  binding types in `worker-configuration.d.ts`.

## Versions

The version in the footer is counted from conventional commits at build time
(`scripts/version.mjs`), so it is never set by hand. The first commit of this
fork is v2.0.0. After that, a breaking change bumps the major number, `feat` and
`fix` bump the minor, and anything else bumps the patch. As in semver, a bump
resets the numbers to its right, and merge commits don't count. Run
`node scripts/version.mjs` to print the current version.

If the checkout has only part of the history, as a CI build may, the script
clones the commits from GitHub to count them. If that fails too, the footer
shows the commit without a version.

## Scripts

- `npm run dev` / `npm run build` / `npm run preview`
- `npm run deploy` - build and deploy to Cloudflare
- `npm run types` - regenerate the Cloudflare binding types
- `npm test`
- `npm run check` - type-check Astro, TypeScript and Svelte
- `npm run lint`
- `npm run build:extensions` - zip the Chrome, Edge, Firefox and Safari
  extensions into `build/extensions/` for a GitHub release

## Routes

- `/` - choose Reddit or X and how to send a post; `/#x`, `/#no-key`,
  `/#shortcut`, `/#extension`, `/#bookmark` and `/#key` open an option
- `/docs` - the guides: `/docs/express-mode` (setting up the Siri Shortcut's
  Express Mode), `/docs/get-a-key` (creating a Reddit app and copying its
  client ID) and `/docs/install-extension` (the Safari extension and the beta
  Chrome, Edge and Firefox extensions). The old `/get-a-key` and
  `/install-extension` paths redirect there
- `/generate?sub=&postId=&commentId=` (or `sub=&share=`, `x=`, `sample=1`, `sample=x`, or `from=reddit`) - the editor
- `/r/{sub}/comments/{id}/...` and `/r/{sub}/s/{code}` - reddit URLs with the
  host swapped; redirect to the editor
- `/{user}/status/{id}` - x.com URLs with the host swapped; redirect to the editor
- `/open?url=` (or `text=`) - opens the first X or Reddit post link it finds in
  the editor; the Android share target
- `GET /api/x?id=` - fetches a post on X
- `POST /api/reddit` - fetches a post and its comments with the visitor's credentials
- `POST /api/resolve` - turns a `/s/` share link into a post
- `/api/img` - same-origin proxy for Reddit- and X-hosted images

## Credits

threadshot.app would not exist without
[shareddit](https://github.com/logankuzyk/shareddit). Logan Kuzyk came up with
the idea and wrote the original app, and their commits are preserved in this
repository's history. Thanks, Logan.

This project is released under the MIT License. The original copyright notice
is kept in [LICENSE](LICENSE).
