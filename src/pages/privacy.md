---
layout: ../layouts/Guide.astro
title: Privacy
description: What threadshot.app keeps when you use it, with or without an account.
---

# Privacy

You don't need an account to use threadshot.app. Without one, nothing about you
is stored on the server. "Save as default" keeps your settings in your browser's
local storage, and threads sent with the Shortcut, the bookmark or the Safari
extension never reach the server.

## Accounts

Accounts are optional and use passkeys only. There is no email address, name or
password. An account holds:

- **Passkeys:** the public half of each passkey, the name you gave it, and when
  it was added and last used. The private half stays on your device or in your
  password manager.
- **Recovery codes:** stored only as one-way hashes.
- **Sign-in sessions:** a random token in a cookie, stored as a hash, for up to
  60 days.
- **Default settings:** the editor options you saved, so they follow you to
  other devices.
- **Export history,** if you turn it on: each export's post link, title, type
  and time. Never the image or video itself. History is coming soon.

Your Reddit API key, if you use one, stays in your browser and is never saved
to your account.

## Deleting your account

**Delete account** on your account page removes everything above at once.
Cloudflare keeps database backups for up to 30 days, so deleted data leaves
those backups within 30 days. Remove the passkey from your device or password
manager afterwards too.

## Who else sees it

threadshot.app runs on Cloudflare, which stores the account database. Nobody
else is involved in signing in: passkeys sync through your own iCloud Keychain,
Google Password Manager or password app.
