import type { BskyThread } from "../types/bsky";

// A made-up Bluesky post and replies, in the same woodworking world as the
// other samples. The people in it are not real. The photo is the sample
// Reddit thread's workbench picture.
// Read per call: on Workers the clock is 0 while modules load.
const now = () => Math.floor(Date.now() / 1000);

const person = (name: string, handle: string, avatar?: string) => ({
  name,
  handle,
  avatar,
  isSquare: false,
  verified: null,
});

export const sampleBskyThread = (): BskyThread => ({
  post: {
    id: "sample",
    author: person("Ines Varga", "planeandsimple.bsky.social", "/sample/x-maker.svg"),
    createdUtc: now() - 2 * 3600,
    html:
      "<p>Picked up a pair of old spring dividers at a flea market. Cleaned them up and they still hold a setting all day.</p>" +
      "<p>Laying out dovetails with them tonight. <a>#woodworking</a></p>",
    likes: 1290,
    replies: 64,
    reposts: 118,
    media: [
      {
        type: "photo",
        url: "/sample/workbench.jpg",
        width: 1280,
        height: 960,
        alt: "Steel spring dividers lying on a worn wooden workbench, next to a leather tool roll.",
      },
    ],
  },
  replies: [
    {
      id: "sample-1",
      author: person("Sharp Chisel Co.", "sharpchisel.co", "/sample/x-tools.svg"),
      createdUtc: now() - 90 * 60,
      html: "<p>Those are the good ones, with the screw adjuster. Keep the points sharp and they'll outlast us all.</p>",
      likes: 86,
      replies: 2,
      reposts: 3,
      media: [],
    },
    {
      id: "sample-2",
      author: person("Tomas Lind", "tomaslind.bsky.social"),
      createdUtc: now() - 45 * 60,
      html: "<p>Dividers changed how I lay out joints. No more measuring, just step it off.</p>",
      likes: 41,
      replies: 1,
      reposts: 0,
      media: [],
    },
  ],
});
