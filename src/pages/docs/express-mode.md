---
layout: ../../layouts/Doc.astro
title: Set up Express Mode | Threadshot
steps: 4
description: How to turn on Express Mode in the Siri Shortcut, so a shared post comes back as a finished image without opening the editor.
---

# Set up Express Mode

With Express Mode on, the Siri Shortcut skips the editor. Share a post to
threadshot and the Share sheet opens with the finished image.

You need the [Siri Shortcut](/#shortcut) and a free threadshot.app account.

## Make a shortcut key

1. [Sign in or create an account](/account). Accounts use passkeys only, with
   no email or password.
2. In [Settings](/account#shortcut), find **Siri Shortcut key** and tap **Make a key**.
3. Tap **Copy key**. The key starts with `tsk_`.

Settings shows the key once. If you lose it, make a new one, which turns the
old one off. Anyone with the key can make images with your account, so keep it
to yourself.

## Open the shortcut in the Shortcuts app

1. Open the Shortcuts app.
2. Find **threadshot** and tap the **•••** button on it (on a Mac,
   double-click it) to open the shortcut editor.

At the top of the shortcut is a **Dictionary** with three rows: Express Mode,
Shortcut key and Style code.

## Fill in the dictionary

1. Tap the value next to **Shortcut key** and paste your key.
2. Set **Express Mode** to on (true).
3. Optional: paste a style code next to **Style code**. Leave it empty to use
   the default style.
4. Tap **Done**.

## Try it

Open a post on X, Hacker News, Bluesky or Mastodon, tap Share and choose
threadshot. After a few seconds the Share sheet opens with the image.

Reddit posts work from Safari only: open the post in Safari, tap Safari's Share
button and choose threadshot. The shortcut reads the thread from the page,
so **Allow Running Scripts** must be on in Settings → Shortcuts → Advanced.

With your export history on, each image is added to [History](/history) like
any other export.

## Where a style code comes from

A style code holds your editor settings, such as theme, frame and card width.

1. Open any post in the editor and set it up the way you like.
2. Below the styles in the editor, tap **Copy style link**. You get a link like
   `https://threadshot.app/style/…`.
3. Paste the link into **Style code**. The part after `/style/` on its own
   works too.

To change the style later, copy a new style link and paste it over the old one.

## Turn it off

Set **Express Mode** to off (false) in the dictionary. The shortcut opens the
editor again and keeps your key for later.

## If something goes wrong

When Express Mode can't make an image, the shortcut shows one of these
messages.

- **Express Mode needs your shortcut key:** the Shortcut key row is empty.
  Paste the key from Settings.
- **That shortcut key doesn't work any more:** the key was replaced or removed.
  Make a new one in [Settings](/account#shortcut) and paste it in.
- **The style code in the shortcut isn't valid:** copy the style link again
  and paste the whole link.
- **You've used Express Mode a lot today:** each account gets 20 Express Mode
  images a day. Turn it off and use the editor until tomorrow.
- **Reddit posts are read from the page:** share the post from Safari instead
  of the Reddit app.
