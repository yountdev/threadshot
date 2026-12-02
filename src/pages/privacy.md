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

## Usage counts

When you save or share an image, your browser tells the server a few facts
about the export so we can see which features get used: PNG, GIF or MP4; which
site the post came from; which built-in style and frame size you used; whether
it worked; whether you were signed in; and whether you're on a phone or a
computer. It never includes the post's link, title or text, your account, your
network address or a cookie, so a count can't be tied back to you or to a post.
Counts are kept by Cloudflare for three months, then deleted. If your browser
sends Global Privacy Control, nothing is sent.

The server also counts, without anything about you, how many posts are opened
from each site and how many GIF and MP4 exports are allowed or refused.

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
- **Saved styles:** up to 20 named sets of editor options, with the time each
  was saved. Delete one from the editor at any time.
- **Export history,** on by default (you can turn it off when you sign up or
  in your settings): each export's post link, title, type
  (PNG, GIF or MP4), time and the editor settings used. Never the full image or
  video, and never the thread's comments. A search index of each entry's
  title, site and X handle or subreddit (taken from the link) is kept with it
  and deleted with it. The latest 500 are kept, plus up to 50 you pin, and
  you can delete one entry or all of them on your history page. For posts sent
  with the Shortcut, the bookmark or the Safari extension, this means the
  post's link and title reach the server when you export while signed in with
  history on.
- **Pins and tags:** which history entries you pinned and when, and the tag
  names you add to entries (up to 30 per account). A tag goes when no entry
  has it any more, and clearing your history removes them all.
- **Thumbnails,** on with history for new accounts: a small, low-quality JPEG
  of the top of each export (at most 48 KB), visible only to you. You can turn
  them off in your settings at any time. Deleting an entry, clearing your
  history, turning thumbnails off or deleting your account deletes them.
- **GIF and MP4 export counts:** GIF and MP4 exports need an account, and the
  number each account makes per day is counted to keep within daily limits.
  The counts expire after two days. A one-way hash of your network address is
  also counted per day, to limit exports from one place, and expires after two
  days.

Your Reddit API key, if you use one, stays in your browser and is never saved
to your account.

## Deleting your account

**Download my data** on your account page gives you everything above as a
JSON file, except the thumbnails, which you can see on your history page. **Delete account** removes all of it at once.
Cloudflare keeps database backups for up to 30 days, so deleted data leaves
those backups within 30 days. Remove the passkey from your device or password
manager afterwards too.

## Who else sees it

threadshot.app runs on Cloudflare, which stores the account database, the
thumbnails and the usage counts. Nobody
else is involved in signing in: passkeys sync through your own iCloud Keychain,
Google Password Manager or password app.
