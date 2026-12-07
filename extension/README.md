# Threadshot for Safari

End-user install steps live on the site:
[threadshot.app/docs/install-extension](https://threadshot.app/docs/install-extension).

This folder is the extension source and the install scripts those steps run.
The Chrome, Edge and Firefox extensions are built separately; see
[../browser-extension/](../browser-extension/).

## Layout

- `install.sh` / `../src/pages/extension.sh.ts` — install into Safari's extension
  database (Safari 27+, Full Disk Access for the terminal, Safari quit).
- `background.js` — toolbar button; mirrors `src/lib/bookmarklet.ts`. Change
  both together, then re-run the install script. The site address is set at the
  top of the injected script.
