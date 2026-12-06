// Pages with their own social preview image at /og/<slug>.png. Rebuild the
// images with scripts/og-image/build.mjs after changing this list.
export interface OgPage {
  kicker: string;
  title: string;
  summary: string;
}

export const OG_PAGES: Record<string, OgPage> = {
  "/docs": {
    kicker: "Docs",
    title: "Guides for threadshot.app",
    summary: "The Siri Shortcut, the browser extension and Reddit API keys.",
  },
  "/docs/express-mode": {
    kicker: "Docs",
    title: "Set up Express Mode",
    summary: "Have the Siri Shortcut hand you a finished image instead of opening the editor.",
  },
  "/docs/install-extension": {
    kicker: "Docs",
    title: "Install the browser extension",
    summary: "Safari on a Mac, plus the beta extensions for Chrome, Edge and Firefox.",
  },
  "/docs/get-a-key": {
    kicker: "Docs",
    title: "Get a Reddit API key",
    summary: "Create a Reddit app so you can paste any Reddit link.",
  },
  "/privacy": {
    kicker: "Privacy",
    title: "What we keep, and what we don't",
    summary: "What threadshot.app stores when you use it, with or without an account.",
  },
  "/whats-new": {
    kicker: "What's new",
    title: "Threadshot 3",
    summary: "Bluesky, Mastodon and Hacker News posts, GIF and MP4 export, a saved history and shareable styles.",
  },
};

export function ogSlug(path: string): string {
  return path.replace(/\/$/, "").slice(1).replaceAll("/", "-");
}
