export type Platform = "x" | "reddit" | "hn" | "bsky" | "mastodon";

export const PLATFORM_NAMES: Record<Platform, string> = {
  x: "X",
  reddit: "Reddit",
  hn: "Hacker News",
  bsky: "Bluesky",
  mastodon: "Mastodon",
};
