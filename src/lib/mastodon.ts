// Links to posts on Mastodon and servers that speak its API. Shared by the
// link fields, /open, history and the Worker.

// Well-known servers open right away. Any other host is only tried when the
// visitor asks, since most links on the web are not Mastodon posts.
const MASTODON_HOSTS = new Set([
  "mastodon.social",
  "mastodon.online",
  "mastodon.world",
  "mastodon.cloud",
  "mastodon.art",
  "mastodon.green",
  "mastodon.ie",
  "mastodon.nl",
  "mastodon.nu",
  "mastodon.scot",
  "mastodon.uno",
  "mastodon.au",
  "mastodon.de",
  "mstdn.social",
  "mstdn.ca",
  "mstdn.jp",
  "mas.to",
  "masto.ai",
  "fosstodon.org",
  "hachyderm.io",
  "infosec.exchange",
  "ioc.exchange",
  "techhub.social",
  "universeodon.com",
  "sigmoid.social",
  "chaos.social",
  "social.vivaldi.net",
  "journa.host",
  "newsie.social",
  "toot.community",
  "toot.cafe",
  "aus.social",
  "mindly.social",
  "social.coop",
  "tech.lgbt",
  "front-end.social",
  "indieweb.social",
  "ruby.social",
  "phpc.social",
  "mathstodon.xyz",
  "scholar.social",
  "wandering.shop",
  "kolektiva.social",
  "piaille.fr",
  "troet.cafe",
  "norden.social",
  "det.social",
  "social.linux.pizza",
  "todon.eu",
  "pawoo.net",
  "defcon.social",
  "social.lol",
  "c.im",
  "fediscience.org",
  "masto.nu",
]);

// A public DNS name with a letter-led top-level label, so no IP addresses,
// ports or user info. Names that only resolve on a private network are out.
const HOST_NAME =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PRIVATE_SUFFIXES =
  /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|private|arpa|onion|test|example|invalid|threadshot\.app|workers\.dev)$/;

export const isPublicHost = (host: string, ownHost?: string): boolean => {
  if (!HOST_NAME.test(host) || PRIVATE_SUFFIXES.test(host)) {
    return false;
  }
  const own = ownHost?.toLowerCase().split(":")[0];
  return !own || (host !== own && !host.endsWith(`.${own}`));
};

export const isKnownMastodonHost = (host: string) => MASTODON_HOSTS.has(host);

// Mastodon ids are numbers; Pleroma, Akkoma and GoToSocial use letters too.
const MASTODON_STATUS_ID = /^[0-9A-Za-z]{1,40}$/;

// Where a server puts one post:
//   /@user/123 and /@user@other.server/123 (Mastodon)
//   /web/@user/123, /web/statuses/123 (older Mastodon)
//   /users/user/statuses/123 (Mastodon's ActivityPub address)
//   /@user/statuses/01H… (GoToSocial)
//   /notice/AbC… (Pleroma and Akkoma)
const STATUS_PATHS = [
  /^\/(?:web\/)?@[\w.-]+(?:@[\w.-]+)?\/(\d{1,40})\/?$/,
  /^\/web\/statuses\/(\d{1,40})\/?$/,
  /^\/users\/[\w.-]+\/statuses\/([0-9A-Za-z]{1,40})\/?$/,
  /^\/@[\w.-]+(?:@[\w.-]+)?\/statuses\/([0-9A-Za-z]{1,40})\/?$/,
  /^\/notice\/([0-9A-Za-z]{1,40})\/?$/,
];

export interface MastodonRef {
  host: string;
  id: string;
}

// The server and post id in a link shaped like a post on any server, or null.
export const mastodonStatusFrom = (url: URL, ownHost?: string): MastodonRef | null => {
  if (url.protocol !== "https:" || url.port || url.username) {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!isPublicHost(host, ownHost)) {
    return null;
  }
  for (const path of STATUS_PATHS) {
    const id = path.exec(url.pathname)?.[1];
    if (id) {
      return { host, id };
    }
  }
  return null;
};

// "mastodon.social/123", the editor's ?mastodon= value.
export const mastodonParam = ({ host, id }: MastodonRef) => `${host}/${id}`;

export const parseMastodonParam = (value: string | null): MastodonRef | null => {
  const slash = value?.indexOf("/") ?? -1;
  if (!value || slash < 0) {
    return null;
  }
  const host = value.slice(0, slash).toLowerCase();
  const id = value.slice(slash + 1);
  return isPublicHost(host) && MASTODON_STATUS_ID.test(id) ? { host, id } : null;
};

export const mastodonEditorPath = (ref: MastodonRef) =>
  `/generate?${new URLSearchParams({ mastodon: mastodonParam(ref) })}`;
