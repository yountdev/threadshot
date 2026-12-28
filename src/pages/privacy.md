---
layout: ../layouts/Guide.astro
title: Privacy
description: What Threadshot keeps when you use it, with or without an account.
---

# Privacy

You don't need an account to use Threadshot. Without one, nothing about you
is stored on the server. "Save as default" keeps your settings in your browser's
local storage, and threads sent with the Shortcut, the bookmark or a browser
extension never reach the server, except in the Shortcut's Express Mode, which
needs an account.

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
  with the Shortcut, the bookmark or a browser extension, this means the
  post's link and title reach the server when you export while signed in with
  history on.
- **Siri Shortcut key,** if you make one for Express Mode: a hash of the key,
  when it was made and when it was last used. Removing it, making a new one or
  deleting your account deletes it. In Express Mode, the shortcut sends the
  post's link, or for Reddit the thread it read in Safari, to the server, which
  opens it in a browser run by Cloudflare (Browser Run) to make the image. The
  thread and the image aren't kept. The export goes into your history like any
  other when history is on.
- **Pins and tags:** which history entries you pinned and when, and the tag
  names you add to entries (up to 30 per account). A tag goes when no entry
  has it any more, and clearing your history removes them all.
- **Thumbnails,** on with history for new accounts: a small, low-quality JPEG
  of the top of each export (at most 48 KB), visible only to you. You can turn
  them off in your settings at any time. Deleting an entry, clearing your
  history, turning thumbnails off or deleting your account deletes them.
- **Photo service,** off unless you turn it on in your settings: the upload
  URL and key you enter. The key is never shown again or included in
  **Download my data**. When you press **Upload to photo service**, the image
  goes through Threadshot to that URL and isn't kept. What that service does
  with it is up to whoever runs it.
- **GIF and MP4 export counts:** GIF and MP4 exports need an account, and the
  number each account makes per day is counted to keep within daily limits.
  The counts expire after two days. A one-way hash of your network address is
  also counted per day, to limit exports from one place, and expires after two
  days.

- **Public links,** only when you press **Get a link**: the image, its alt
  text, the post's title and link, and when the link was made. Anyone with the
  link can see the image and alt text at threadshot.app/s/…, and the page asks
  search engines not to list it. A link stops working after 30 days, or as
  soon as you delete it from your history or account page, and its image is
  deleted. A short record that the link existed (without the image) is kept for
  another 30 days, so the page can say it expired or was deleted, and so
  deleted links still count toward the day's limit. Deleting the history
  entry or clearing your history deletes the link too; deleting your account
  deletes the links and their records at once. You can make up to 10 links a
  day and have 50 up at once. A link someone has reported is kept, hidden from
  the public, until it has been reviewed, even if you delete it.

Your Reddit API key, if you use one, stays in your browser and is never saved
to your account.

## Reports and takedowns

Anyone can report a public link from its page. A report holds the reason you
pick, anything you write, the time, and a one-way, keyed hash of your network
address and the link, so the same person only counts once per link. Nothing
else about you is kept, and you don't need an account. Reports are deleted
with the link's record.

A link that several people report, or that is reported as harming a child, is
hidden until it has been reviewed. If a link is removed for breaking the
rules, a record of the removal (without the image) and a fingerprint of the
image, so it can't be shared again, are kept for a year, along with the
account it came from, even if that account is deleted. If an image appears
to show child sexual abuse, it is kept out of public view for a year and
reported to the US National Center for Missing & Exploited Children, as US
law requires.

## Deleting your account

**Download my data** on your account page gives you everything above as a
JSON file, except the thumbnails, which you can see on your history page. **Delete account** removes all of it at once.
Cloudflare keeps database backups for up to 30 days, so deleted data leaves
those backups within 30 days. Remove the passkey from your device or password
manager afterwards too.

## Who else sees it

Threadshot runs on Cloudflare, which stores the account database, the
thumbnails, public link images and the usage counts. Sites you post a public
link to (such as iMessage, Slack, Discord or X) may keep their own copy of
the preview image, which deleting the link can't remove. When you create an
account or report a link, a Cloudflare Turnstile check loads from
challenges.cloudflare.com to tell people from bots. Nobody else is involved in
signing in: passkeys sync through your own iCloud Keychain, Google Password
Manager or password app.
