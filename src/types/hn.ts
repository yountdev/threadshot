import type { Poll } from "./poll";

// A Hacker News story and its comments, as /api/hn sends them. Text is HTML
// from Hacker News, cleaned again in the browser before it is shown.

export interface HnComment {
  id: number;
  // Missing for a deleted comment that is kept for its replies.
  by?: string;
  time: number;
  html: string;
  replies: HnComment[];
}

export interface HnStory {
  id: number;
  type: "story" | "job" | "poll";
  title: string;
  by?: string;
  time: number;
  score: number;
  comments: number;
  url?: string;
  html?: string;
  poll?: Poll;
}

export interface HnThread {
  story: HnStory;
  comments: HnComment[];
  // Set when the link was to a comment: the comments are only that one and
  // its replies.
  focus?: number;
}
