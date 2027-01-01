// A bookmark that runs on a post page on X, Reddit, Hacker News or Bluesky.
// Posts on X, HN and Bluesky load on this app's server with no key, so there it only opens the
// editor with the post's id.
//
// On a reddit.com post page Because it runs on reddit.com
// itself, the request for the post's JSON is an ordinary same-origin load with
// the visitor's own session, IP and user agent. It then hands the result to
// this app in a new window with postMessage, so nothing is fetched by a server.
//
// Each click carries a one-time nonce in the window's URL and in every message.
// The window is reused between clicks, and the page it is replacing can still
// answer for a moment; the nonce makes only the freshly loaded page accept data
// and acknowledge it, so the bookmark never stops sending too early.

export const BOOKMARK_MESSAGE = "threadshot:thread";
export const BOOKMARK_ACK = "threadshot:ack";
export const BOOKMARK_HANDOFF_TIMEOUT_MS = 20_000;

// Pages that may send a thread to the editor.
export const isRedditOrigin = (origin: string): boolean =>
  /^https:\/\/([a-z0-9-]+\.)?reddit\.com$/.test(origin);

export interface BookmarkAckSource {
  postMessage(message: unknown, options?: WindowPostMessageOptions): void;
}

export interface BookmarkMessageEvent {
  origin: string;
  data: unknown;
  source?: BookmarkAckSource | null;
}

export interface BookmarkMessageHandlerOptions<TThread, TIcons> {
  nonce: string;
  isOriginAllowed?: (origin: string) => boolean;
  isThread: (value: unknown) => value is TThread;
  parseIcons: (value: unknown) => TIcons;
  onThread: (thread: TThread, icons: TIcons) => void;
}

// Send both the nonce-verified object ACK (new clients) and the legacy string
// ACK (existing bookmarklets and Safari extensions) so every client stops retrying.
export const sendBookmarkAck = (
  source: BookmarkAckSource | null | undefined,
  targetOrigin: string,
  nonce: string
): void => {
  if (!source) {
    return;
  }
  source.postMessage({ type: BOOKMARK_ACK, nonce }, { targetOrigin });
  source.postMessage(BOOKMARK_ACK, { targetOrigin });
};

export const createBookmarkMessageHandler = <TThread, TIcons>({
  nonce,
  isOriginAllowed = (origin) => REDDIT_ORIGINS.has(origin),
  isThread,
  parseIcons,
  onThread,
}: BookmarkMessageHandlerOptions<TThread, TIcons>) => {
  let handled = false;
  return (event: BookmarkMessageEvent): boolean => {
    const payload =
      event.data && typeof event.data === "object"
        ? (event.data as Record<string, unknown>)
        : null;
    if (
      !isOriginAllowed(event.origin) ||
      payload?.type !== BOOKMARK_MESSAGE ||
      !nonce ||
      payload.nonce !== nonce ||
      !isThread(payload.data)
    ) {
      return false;
    }
    if (handled) {
      sendBookmarkAck(event.source, event.origin, nonce);
      return false;
    }
    handled = true;
    onThread(payload.data, parseIcons(payload.users));
    sendBookmarkAck(event.source, event.origin, nonce);
    return true;
  };
};

// The script the bookmark runs. The browser extensions run it too, with
// `control` naming their toolbar button in the hints.
export const bookmarkSource = (appOrigin: string, control = "this bookmark"): string => `(() => {
  const origin = ${JSON.stringify(appOrigin)};
  if (/(^|\\.)(x|twitter)\\.com$/.test(location.hostname)) {
    const post = /^\\/(?:\\w+|i(?:\\/web)?)\\/status(?:es)?\\/(\\d+)/.exec(location.pathname);
    if (!post) {
      alert("Open a post on X first, then click ${control} again.");
      return;
    }
    const url = origin + "/generate?x=" + post[1];
    if (!window.open(url, "threadshot")) location.href = url;
    return;
  }
  if (/^(www\\.)?bsky\\.app$/.test(location.hostname)) {
    const post = /^\\/profile\\/([^/]+)\\/post\\/([\\w.~-]+)/.exec(location.pathname);
    if (!post) {
      alert("Open a post on Bluesky first, then click ${control} again.");
      return;
    }
    const url = origin + "/generate?bsky=" + encodeURIComponent(decodeURIComponent(post[1]).toLowerCase() + "/" + post[2]);
    if (!window.open(url, "threadshot")) location.href = url;
    return;
  }
  if (/(^|\\.)ycombinator\\.com$/.test(location.hostname)) {
    const item = location.pathname === "/item" && /^\\d+$/.exec(new URLSearchParams(location.search).get("id") || "");
    if (!item) {
      alert("Open a story or comment on Hacker News first, then click ${control} again.");
      return;
    }
    const url = origin + "/generate?hn=" + item[0];
    if (!window.open(url, "threadshot")) location.href = url;
    return;
  }
  const host = location.hostname.toLowerCase();
  if (!/(^|\\.)reddit\\.com$/.test(host) || !/^\\/r\\/[\\w-]+\\/comments\\/\\w+/.test(location.pathname)) {
    const appHost = new URL(origin).hostname.toLowerCase();
    const isPublic =
      location.protocol === "https:" &&
      !location.port &&
      !/^https:\\/\\/[^/?#]*@/.test(location.href) &&
      /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host) &&
      !/(?:^|\\.)(?:localhost|local|internal|intranet|lan|home|corp|private|arpa|onion|test|example|invalid|threadshot\\.app|workers\\.dev)$/.test(host) &&
      host !== appHost &&
      !host.endsWith("." + appHost);
    const doc = typeof document === "object" && document;
    const isMastodon =
      isPublic &&
      Boolean(
        doc &&
          typeof doc.querySelector === "function" &&
          (doc.querySelector('#mastodon,script#initial-state,link[rel~="alternate"][type*="application/activity+json"]') ||
            /mastodon|pleroma|akkoma|gotosocial|fediverse/i.test(
              doc.querySelector('meta[name="generator"]')?.getAttribute("content") || ""
            ))
      );
    if (isMastodon) {
      const patterns = [
        /^\\/(?:web\\/)?@[\\w.-]+(?:@[\\w.-]+)?\\/(\\d{1,40})\\/?$/,
        /^\\/web\\/statuses\\/(\\d{1,40})\\/?$/,
        /^\\/users\\/[\\w.-]+\\/statuses\\/([0-9A-Za-z]{1,40})\\/?$/,
        /^\\/@[\\w.-]+(?:@[\\w.-]+)?\\/statuses\\/([0-9A-Za-z]{1,40})\\/?$/,
        /^\\/notice\\/([0-9A-Za-z]{1,40})\\/?$/,
      ];
      let id = null;
      for (const pattern of patterns) {
        const match = pattern.exec(location.pathname);
        if (match) {
          id = match[1];
          break;
        }
      }
      if (!id) {
        alert("Open a post on Mastodon first, then click ${control} again.");
        return;
      }
      const url = origin + "/generate?mastodon=" + encodeURIComponent(host + "/" + id);
      if (!window.open(url, "threadshot")) location.href = url;
      return;
    }
    alert("Open a post on Reddit, X, Hacker News, Bluesky or Mastodon first, then click ${control} again.");
    return;
  }
  const nonce = Math.random().toString(36).slice(2);
  const target = window.open(origin + "/generate?from=reddit&n=" + nonce, "threadshot");
  if (!target) {
    alert("Your browser blocked the pop-up. Allow pop-ups and try again. On an iPhone or iPad, turn off Block Pop-ups in Safari's settings.");
    return;
  }
  const path = location.pathname.replace(/\\/$/, "");
  fetch(path + ".json?raw_json=1&context=10000&limit=500&sr_detail=1")
    .then((response) => {
      if (!response.ok) throw new Error("Reddit answered " + response.status);
      return response.json();
    })
    .then((data) => {
      // Profile pictures are optional, so a failed lookup still sends the thread.
      const ids = new Set();
      const walk = (node) => {
        if (Array.isArray(node)) node.forEach(walk);
        else if (node && typeof node === "object") {
          if (typeof node.author_fullname === "string") ids.add(node.author_fullname);
          Object.values(node).forEach(walk);
        }
      };
      walk(data);
      const list = [...ids].slice(0, 500);
      const batches = [];
      for (let i = 0; i < list.length; i += 100) batches.push(list.slice(i, i + 100));
      return Promise.all(batches.map((batch) =>
        fetch("/api/user_data_by_account_ids.json?ids=" + batch.join(","))
          .then((response) => (response.ok ? response.json() : {}))
          .catch(() => ({}))
      )).then((parts) => {
        const users = {};
        parts.forEach((part) => Object.entries(part || {}).forEach(([id, user]) => {
          const picture = user && (user.profile_img || user.icon_img);
          if (typeof picture === "string" && picture.startsWith("https://")) {
            users[id] = picture.replaceAll("&amp;", "&");
          }
        }));
        return { data, users };
      });
    })
    .then(({ data, users }) => {
      const stop = () => {
        clearInterval(timer);
        clearTimeout(timeout);
        removeEventListener("message", onAck);
      };
      const onAck = (event) => {
        if (event.origin === origin && event.data && event.data.type === ${JSON.stringify(BOOKMARK_ACK)} && event.data.nonce === nonce) stop();
      };
      const send = () => {
        if (target.closed) {
          stop();
          return;
        }
        target.postMessage({ type: ${JSON.stringify(BOOKMARK_MESSAGE)}, nonce, data, users }, origin);
      };
      addEventListener("message", onAck);
      const timer = setInterval(send, 400);
      const timeout = setTimeout(() => {
        stop();
        alert("Threadshot did not respond in time. Try clicking ${control} again.");
      }, ${BOOKMARK_HANDOFF_TIMEOUT_MS});
      send();
    })
    .catch((error) => {
      target.close();
      alert("Could not read this page from Reddit: " + error.message);
    });
})();`;

export const bookmarkletHref = (appOrigin: string): string =>
  `javascript:${encodeURIComponent(bookmarkSource(appOrigin))}`;
