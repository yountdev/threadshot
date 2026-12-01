import type { HnThread } from "../types/hn";

// A made-up Hacker News thread, in the same woodworking world as the other
// samples. The people and the link in it are not real.
// Read per call: on Workers the clock is 0 while modules load.
const now = () => Math.floor(Date.now() / 1000);

export const sampleHnThread = (): HnThread => ({
  story: {
    id: 0,
    type: "story",
    title: "Show HN: I built a dovetail layout calculator for hand-cut joints",
    by: "plane_and_simple",
    time: now() - 3 * 3600,
    score: 412,
    comments: 96,
    url: "https://dovetail.example.com/",
  },
  comments: [
    {
      id: 1,
      by: "sharp_chisel",
      time: now() - 2 * 3600,
      html:
        "<p>Lovely. The part I always get wrong is the half pins at the edges, and this draws them first, which is exactly right.</p>" +
        "<p>Any chance of a print view at 1:1 so I can tape it straight to the board?</p>",
      replies: [
        {
          id: 2,
          by: "plane_and_simple",
          time: now() - 2 * 3600 + 900,
          html: "<p>Yes, that is next. Printers love to scale things by 97%, so it will print a 50 mm check square too.</p>",
          replies: [
            {
              id: 3,
              by: "sharp_chisel",
              time: now() - 2 * 3600 + 1500,
              html: "<p>The check square is the detail that tells me you have actually cut these by hand.</p>",
              replies: [],
            },
          ],
        },
      ],
    },
    {
      id: 4,
      by: "oak_and_iron",
      time: now() - 5000,
      html: "<p>Built something similar in a spreadsheet years ago. This is much nicer. <em>Please</em> keep it a single page with no sign-up.</p>",
      replies: [],
    },
  ],
});
