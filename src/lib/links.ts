// Turns a link to a post on X, Reddit, Hacker News, Bluesky or a well-known
// Mastodon server into the editor address that loads it.
// Shared by the home page's link fields and /open (the share target).

import { isKnownMastodonHost, mastodonEditorPath, mastodonStatusFrom } from "./mastodon.ts";
import type { Platform } from "./platforms.ts";

const X_HOSTS =
  /^(?:www\.|mobile\.|m\.)?(?:x|twitter|fxtwitter|vxtwitter|fixupx|fixvx)\.com$/i;
// This site, so an X link with its host swapped for threadshot.app works too.
const OWN_HOSTS = /(?:^|\.)threadshot\.app$/i;
const X_STATUS_PATH =
  /^\/(?:\w+|i(?:\/web|\/communities\/\d+)?)\/status(?:es)?\/(\d{1,25})(?:\/|$)/i;

const HN_HOSTS = /^(?:news\.)?ycombinator\.com$/i;
const HN_ITEM_ID = /^\d{1,10}$/;

const BSKY_HOSTS = /^(?:www\.)?bsky\.app$/i;
// A handle (alice.bsky.social) or a DID, then the post's record key.
// Shared with the Bluesky API and /profile/[actor]/post/[rkey] route.
export const BSKY_ACTOR =
  /^(?:did:(?:plc|web):[a-zA-Z0-9._:%-]{1,200}|[a-zA-Z0-9-]{1,63}(?:\.[a-zA-Z0-9-]{1,63}){1,10})$/;
export const BSKY_RKEY = /^[a-zA-Z0-9._~-]{1,64}$/;
const BSKY_POST_PATH = /^\/profile\/([^/]+)\/post\/([^/]+)(?:\/|$)/;

const REDDIT_POST_PATH = /^\/r\/([\w-]+)\/comments\/(\w+)(?:\/[^/]*)?(?:\/(\w+))?/;
const REDDIT_USER_POST_PATH = /^\/u(?:ser)?\/([\w-]+)\/comments\/(\w+)(?:\/[^/]*)?(?:\/(\w+))?/;
const REDDIT_SHARE_PATH = /^\/r\/([\w-]+)\/s\/([\w-]+)/;
const REDDIT_SHORT_HOSTS = /^(?:www\.)?redd\.it$/i;
const REDDIT_SHORT_PATH = /^\/(\w+)\/?$/;

// Redirect target for an X status pathname (/{user}/status/{id},
// /i/web/status/{id}, /{user}/statuses/{id}, etc.), or null if invalid.
export const xStatusRedirectPath = (pathname: string): string | null => {
  const id = X_STATUS_PATH.exec(pathname)?.[1];
  return id ? `/generate?${new URLSearchParams({ x: id })}` : null;
};

// The editor redirect path for an x.com or twitter.com link, or null.
// `ownHost` is the host this page is served from (a preview or local copy).
const xRedirectPathFrom = (url: URL, ownHost?: string): string | null =>
  X_HOSTS.test(url.hostname) ||
  OWN_HOSTS.test(url.hostname) ||
  (ownHost !== undefined && url.host === ownHost)
    ? xStatusRedirectPath(url.pathname)
    : null;

// The item id in a news.ycombinator.com/item?id= link, or null. A story and a
// comment both use it.
const hnItemIdFrom = (url: URL, ownHost?: string): string | null => {
  const isHnHost =
    HN_HOSTS.test(url.hostname) ||
    OWN_HOSTS.test(url.hostname) ||
    (ownHost !== undefined && url.host === ownHost);
  const id = url.searchParams.get("id") ?? "";
  const isItemPath = url.pathname === "/item" || url.pathname === "/item/";
  return isHnHost && isItemPath && HN_ITEM_ID.test(id) ? id : null;
};

// "alice.bsky.social/3kxyz" for a bsky.app/profile/{actor}/post/{rkey} link,
// or null. The actor may be a handle or a DID.
export const bskyRefFrom = (url: URL, ownHost?: string): string | null => {
  const isBskyHost =
    BSKY_HOSTS.test(url.hostname) ||
    OWN_HOSTS.test(url.hostname) ||
    (ownHost !== undefined && url.host === ownHost);
  const match = isBskyHost ? BSKY_POST_PATH.exec(url.pathname) : null;
  if (!match) {
    return null;
  }
  let actor: string;
  try {
    actor = decodeURIComponent(match[1]).toLowerCase();
  } catch {
    return null;
  }
  return BSKY_ACTOR.test(actor) && BSKY_RKEY.test(match[2])
    ? `${actor}/${match[2]}`
    : null;
};

export interface LinkTarget {
  platform: Platform;
  path: string;
}

export const editorTargetFor = (
  url: URL,
  ownHost?: string
): LinkTarget | null => {
  const xPath = xRedirectPathFrom(url, ownHost);
  if (xPath) {
    return {
      platform: "x",
      path: xPath,
    };
  }
  const hnId = hnItemIdFrom(url, ownHost);
  if (hnId) {
    return {
      platform: "hn",
      path: `/generate?${new URLSearchParams({ hn: hnId })}`,
    };
  }
  const bskyRef = bskyRefFrom(url, ownHost);
  if (bskyRef) {
    return {
      platform: "bsky",
      path: `/generate?${new URLSearchParams({ bsky: bskyRef })}`,
    };
  }
  // Any host, so reddit links with the host swapped for this site work too.
  const post = REDDIT_POST_PATH.exec(url.pathname);
  const userPost = post ? null : REDDIT_USER_POST_PATH.exec(url.pathname);
  const share = post || userPost ? null : REDDIT_SHARE_PATH.exec(url.pathname);
  const short =
    !post && !userPost && !share && REDDIT_SHORT_HOSTS.test(url.hostname)
      ? REDDIT_SHORT_PATH.exec(url.pathname)
      : null;
  const params = new URLSearchParams();
  if (post) {
    params.set("sub", post[1]);
    params.set("postId", post[2]);
    if (post[3]) {
      params.set("commentId", post[3]);
    }
  } else if (userPost) {
    params.set("sub", `u_${userPost[1]}`);
    params.set("postId", userPost[2]);
    if (userPost[3]) {
      params.set("commentId", userPost[3]);
    }
  } else if (share) {
    params.set("sub", share[1]);
    params.set("share", share[2]);
  } else if (short) {
    params.set("postId", short[1]);
  } else {
    return mastodonTargetFor(url, true, ownHost);
  }
  return { platform: "reddit", path: `/generate?${params}` };
};

// A post on any server that speaks Mastodon's API. Other hosts are only
// tried when the visitor asks (`isKnownOnly` false), since most links aren't.
export const mastodonTargetFor = (
  url: URL,
  isKnownOnly = false,
  ownHost?: string
): LinkTarget | null => {
  const ref = mastodonStatusFrom(url, ownHost);
  if (!ref || (isKnownOnly && !isKnownMastodonHost(ref.host))) {
    return null;
  }
  return { platform: "mastodon", path: mastodonEditorPath(ref) };
};

const URL_IN_TEXT =
  /https?:\/\/[^\s<>"']+|(?<![\w@./-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}(?::\d{1,5})?\/[^\s<>"']+/gi;
const HAS_SCHEME = /^https?:\/\//i;
// Punctuation that ends a sentence rather than the link: "see x.com/a/status/1."
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]+$/;

const linksIn = (text: string): URL[] =>
  [...text.matchAll(URL_IN_TEXT)].flatMap(([match]) => {
    try {
      const cleaned = match.replace(TRAILING_PUNCTUATION, "");
      const href = HAS_SCHEME.test(cleaned) ? cleaned : `https://${cleaned}`;
      return [new URL(href)];
    } catch {
      return [];
    }
  });

// The first link in the text shaped like a post on a server off the known
// list, for "Try as Mastodon".
export const mastodonTargetInText = (text: string, ownHost?: string): LinkTarget | null => {
  for (const url of linksIn(text)) {
    const target = mastodonTargetFor(url, false, ownHost);
    if (target) {
      return target;
    }
  }
  return null;
};

// The first link in some shared or pasted text that points at a post.
export const editorTargetInText = (
  text: string,
  ownHost?: string
): LinkTarget | null => {
  for (const url of linksIn(text)) {
    const target = editorTargetFor(url, ownHost);
    if (target) {
      return target;
    }
  }
  return null;
};
