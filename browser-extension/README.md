# Threadshot for Chrome, Edge and Firefox (Beta)

End-user install steps live on the site:
[threadshot.app/docs/install-extension](https://threadshot.app/docs/install-extension).

The extensions are built, not written by hand. Clicking the toolbar button
runs the bookmark's own script (`bookmarkSource` in `src/lib/bookmarklet.ts`)
in the page, so the two never drift apart. `scripts/extensions.mjs` holds the
manifests and the zip writer; `tests/extensions.test.ts` checks them.

```sh
npm run build:extensions            # version counted from git, as the site's
npm run build:extensions -- 3.2.0   # or a version of your choosing
```

That writes to `build/extensions/`:

- `threadshot-chrome-extension-v<version>.zip`, `threadshot-edge-extension-v<version>.zip`
  and `threadshot-firefox-extension-v<version>.zip`, with `manifest.json` at the
  root, plus an unpacked folder for each (`chrome/`, `edge/`, `firefox/`) to load
  while developing
- `threadshot-safari-extension-v<version>.zip` and `safari/`, generated from
  the same pipeline alongside `extension/install.sh` and `extension/README.md`

Chrome and Edge run the background script as a service worker; Firefox, which
has no MV3 service workers, as an event page, with a fixed add-on id and
Firefox 128 as the minimum for `scripting`'s main world. The extensions ask
only for `activeTab` and `scripting`, so they can touch a page only after its
button is clicked.

`icons/` comes from `node scripts/favicon/build.mjs`.
