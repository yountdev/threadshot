import type { MastodonThread } from "../types/mastodon";
import type { XPost } from "../types/x";
import { sampleXPost } from "./sampleXPost";

// The sample X post again, as it would look on a made-up Mastodon server,
// with a few replies. The people in it are not real.
const SERVER = "workshop.example";
const now = () => Math.floor(Date.now() / 1000);

const onServer = (post: XPost): XPost => ({
  ...post,
  author: { ...post.author, handle: `${post.author.handle}@${SERVER}`, isSquare: true },
  parent: post.parent && onServer(post.parent),
});

const reply = (id: string, name: string, handle: string, html: string, likes: number, ago: number): XPost => ({
  id,
  author: { name, handle: `${handle}@${SERVER}`, isSquare: true, verified: null },
  createdUtc: now() - ago,
  html,
  likes,
  replies: 0,
  media: [],
});

export const sampleMastodonThread = (): MastodonThread => ({
  post: onServer(sampleXPost()),
  replies: [
    reply("sample-1", "Ruth Okafor", "ruth_turns", "<p>That fit is tight. Did you saw to the line or leave it?</p>", 64, 1500),
    reply("sample-2", "Sharp Chisel Co.", "sharp_chisel_co", "<p>Told you the knife was worth it. Lovely work.</p>", 41, 1200),
    reply("sample-3", "Tomasz Lis", "tlis", "<p>Saving this for my first box next month.</p>", 12, 900),
  ],
  sourceUrl: `https://${SERVER}/@plane_and_simple/sample`,
});
