---
layout: ../../layouts/Doc.astro
title: Install the browser extension | Threadshot
description: How to install the Threadshot extension in Safari on a Mac, or the beta extensions for Chrome, Edge and Firefox.
---

# Install the browser extension

The extension adds a toolbar button that sends the post you are reading to
[threadshot.app](https://threadshot.app). It does what the bookmark does, but
you don't need a bookmarks bar.

- [Safari](#safari) on a Mac, for Reddit, X, Hacker News, Bluesky and Mastodon
  posts
- [Chrome and Edge](#chrome-and-edge-beta) (Beta), for the same sites
- [Firefox](#firefox-beta) (Beta), for the same sites

## Chrome and Edge (Beta)

The Chrome and Edge extensions are not in the Chrome Web Store or Edge Add-ons
yet, so you load them yourself in developer mode.

1. Download `threadshot-chrome-extension-….zip` (or the `edge` one) from the
   [latest release](REPO_RELEASES_URL) and unzip it. Put the folder somewhere
   you will keep it: the browser loads the extension from it.
2. Open `chrome://extensions` (in Edge, `edge://extensions`) and turn on
   Developer mode.
3. Click Load unpacked and choose the unzipped folder.
4. Pin Threadshot from the puzzle-piece Extensions menu so it stays in the
   toolbar.

To update, unzip the new release over the same folder and click the reload
button on Threadshot's card in the extensions page.

## Firefox (Beta)

Needs Firefox 128 or later. The Firefox extension is not signed by Mozilla yet,
and regular Firefox only runs an unsigned extension until it restarts.

1. Download `threadshot-firefox-extension-….zip` from the
   [latest release](REPO_RELEASES_URL).
2. Open `about:debugging#/runtime/this-firefox`.
3. Click Load Temporary Add-on and choose the zip.

To keep it across restarts, use Firefox Developer Edition or Nightly: set
`xpinstall.signatures.required` to `false` in `about:config`, then install the
zip from the gear menu in `about:addons` with Install Add-on From File.

## Use it in Chrome, Edge or Firefox

Open a post on Reddit, X, Hacker News, Bluesky or Mastodon and click the
Threadshot button in the toolbar. If the browser blocks the new window, allow
pop-ups for that site and click again.

## Safari

You need Safari 27 or later on a Mac. This is not a normal App Store or signed
extension: the install script writes into Safari the way Apple's "Describe an
Extension" flow does. Apple does not officially support that path, so a Safari
update can break it.

### Install

1. Give your terminal app Full Disk Access in System Settings → Privacy &
   Security, then restart the terminal.
2. Quit Safari.
3. Run either of these:

   ```sh
   # curl: unpacks the built Safari extension and runs install.sh
   curl -fsSL https://threadshot.app/extension.sh | sh
   ```

   ```sh
   # git clone
   git clone REPO_CLONE_URL && cd threadshot && npm run build:extensions && build/extensions/safari/install.sh
   ```

4. Open Safari, go to Safari → Settings → Extensions, and turn on Threadshot.

If the script says Safari has no extension database yet, run Describe an
Extension in Safari once, then run the script again. The script also saves a
copy of the database in a folder on your Desktop.

### Use it in Safari

Open a post on Reddit, X, Hacker News, Bluesky or Mastodon and click the
Threadshot button in the toolbar. If Safari blocks the new window, allow pop-ups
for that site and click again.

Installed an older version? Run the install script again to update it.

If a Safari update removes the extension, run the install script again.
