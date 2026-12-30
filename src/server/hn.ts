import { htmlToText } from "../lib/altText.ts";
import type { HnComment, HnStory, HnThread } from "../types/hn";
import type { Poll, PollChoice } from "../types/poll";
import { JSON_HEADERS, UpstreamError } from "./upstream.ts";

// Hacker News's own API has every item in its ranked order, one item per
// request. Workers Free allows 50 requests out per visit, so a big thread's
// tree comes from Algolia's HN search API in one request, and the items
// fetched from HN only put it in HN's order.
const FIREBASE_URL = "https://hacker-news.firebaseio.com/v0/item/";
const ALGOLIA_URL = "https://hn.algolia.com/api/v1/items/";
const TIMEOUT_MS = 5000;

export const HN_ITEM_ID = /^\d{1,10}$/;
// Items read from HN's API for one thread, leaving room under the 50.
export const MAX_FIREBASE_ITEMS = 40;
// Cap poll option fetches so comment loading keeps room to fall back cleanly.
export const MAX_POLL_OPTIONS = 20;
// The editor shows at most 50 top-level comments with 50 replies each.
const MAX_COMMENTS = 1500;
// How far up a comment link walks to find its story without Algolia.
const MAX_PARENT_HOPS = 10;

interface FirebaseItem {
  id: number;
  type?: string;
  by?: string;
  time?: number;
  text?: string;
  title?: string;
  url?: string;
  score?: number;
  descendants?: number;
  kids?: number[];
  parts?: number[];
  poll?: number;
  parent?: number;
  deleted?: boolean;
  dead?: boolean;
}

interface AlgoliaItem {
  id: number;
  type?: string;
  author?: string | null;
  created_at_i?: number;
  text?: string | null;
  story_id?: number | null;
  deleted?: boolean;
  dead?: boolean;
  children?: AlgoliaItem[];
}

const getJson = async <T>(url: string): Promise<T | null> => {
  let res: Response;
  try {
    res = await fetch(url, { headers: JSON_HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new UpstreamError(502, "Hacker News did not answer. Try again in a moment.");
  }
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new UpstreamError(502, "Hacker News did not answer. Try again in a moment.");
  }
  return (await res.json()) as T | null;
};

const algoliaItem = (id: number) =>
  getJson<AlgoliaItem>(`${ALGOLIA_URL}${id}`).catch(() => null);

// HN separates paragraphs with a bare <p> and leaves the first unwrapped. Its
// italics are <i>, which the browser's cleaner doesn't keep.
export const hnHtml = (text: string | null | undefined): string => {
  if (!text) {
    return "";
  }
  const html = text.replace(/<(\/?)i>/g, "<$1em>");
  return html.startsWith("<p>") || html.startsWith("<pre>") ? html : `<p>${html}`;
};

class ItemReader {
  private left = MAX_FIREBASE_ITEMS;
  readonly items = new Map<number, FirebaseItem>();

  get hasBudget() {
    return this.left > 0;
  }

  read = async (id: number): Promise<FirebaseItem | null> => {
    const known = this.items.get(id);
    if (known) {
      return known;
    }
    if (this.left <= 0) {
      return null;
    }
    this.left -= 1;
    const item = await getJson<FirebaseItem>(`${FIREBASE_URL}${id}.json`);
    if (item && typeof item.id === "number") {
      this.items.set(id, item);
      return item;
    }
    return null;
  };

  // Reads comments level by level in HN's order until the budget runs out.
  // True when every comment under `kids` was read.
  readTree = async (kids: number[]): Promise<boolean> => {
    let level = kids;
    while (level.length) {
      const batch = level.slice(0, this.left);
      const read = await Promise.all(batch.map(this.read));
      const next = read.flatMap((item) => item?.kids ?? []);
      if (batch.length < level.length) {
        return false;
      }
      level = next;
    }
    return true;
  };
}

// Children in HN's ranked order where the parent was read from HN, otherwise
// oldest first, as Algolia lists them.
const ranked = <T extends { id: number }>(children: T[], kids?: number[]) => {
  if (!kids) {
    return children;
  }
  const rank = new Map(kids.map((id, index) => [id, index]));
  return children.toSorted(
    (a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || a.id - b.id
  );
};

// A deleted or flagged comment stays only to hold up its replies.
const commentOf = (
  id: number,
  by: string | null | undefined,
  time: number | undefined,
  text: string | null | undefined,
  isGone: boolean,
  replies: HnComment[]
): HnComment | null => {
  if (isGone || !by) {
    return replies.length ? { id, time: time ?? 0, html: "", replies } : null;
  }
  return { id, by, time: time ?? 0, html: hnHtml(text), replies };
};

const MAX_DEPTH = 100;

class TreeBuilder {
  private count = 0;
  private readonly items: Map<number, FirebaseItem>;

  constructor(items: Map<number, FirebaseItem>) {
    this.items = items;
  }

  private get isFull() {
    return this.count >= MAX_COMMENTS;
  }

  fromFirebase = (ids: number[], depth = 0): HnComment[] => {
    if (depth >= MAX_DEPTH) {
      return [];
    }
    const out: HnComment[] = [];
    for (const id of ids) {
      const item = this.items.get(id);
      if (this.isFull || !item || (item.type && item.type !== "comment")) {
        continue;
      }
      this.count += 1;
      const comment = commentOf(
        item.id,
        item.by,
        item.time,
        item.text,
        Boolean(item.deleted || item.dead),
        this.fromFirebase(item.kids ?? [], depth + 1)
      );
      if (comment) {
        out.push(comment);
      }
    }
    return out;
  };

  fromAlgolia = (nodes: AlgoliaItem[], kids?: number[], depth = 0): HnComment[] => {
    if (depth >= MAX_DEPTH) {
      return [];
    }
    const out: HnComment[] = [];
    for (const node of ranked(nodes, kids)) {
      if (this.isFull || typeof node.id !== "number" || node.type !== "comment") {
        continue;
      }
      this.count += 1;
      const comment = commentOf(
        node.id,
        node.author,
        node.created_at_i,
        node.text,
        Boolean(node.deleted || node.dead),
        this.fromAlgolia(node.children ?? [], this.items.get(node.id)?.kids, depth + 1)
      );
      if (comment) {
        out.push(comment);
      }
    }
    return out;
  };
}

const STORY_TYPES = new Set(["story", "job", "poll"]);

const storyOf = (item: FirebaseItem, poll?: Poll): HnStory => ({
  id: item.id,
  type: item.type as HnStory["type"],
  title: item.title ?? "",
  by: item.dead ? undefined : item.by,
  time: item.time ?? 0,
  score: item.score ?? 0,
  comments: item.descendants ?? 0,
  url: item.url?.startsWith("http") ? item.url : undefined,
  html: hnHtml(item.text) || undefined,
  ...(poll ? { poll } : {}),
});

const pollOfParts = async (story: FirebaseItem, reader: ItemReader): Promise<Poll | undefined> => {
  if (story.type !== "poll" || !Array.isArray(story.parts) || !story.parts.length) {
    return undefined;
  }
  const uniquePartIds = [...new Set(story.parts.filter((id) => typeof id === "number"))];
  const isCapped = uniquePartIds.length > MAX_POLL_OPTIONS;
  const partIds = uniquePartIds.slice(0, MAX_POLL_OPTIONS);
  const items = await Promise.all(partIds.map((id) => reader.read(id).catch(() => null)));
  const choices: PollChoice[] = [];
  let hasFailedRead = false;
  for (const part of items) {
    if (!part) {
      hasFailedRead = true;
      continue;
    }
    if (part.deleted || part.dead || part.type !== "pollopt") {
      continue;
    }
    const label = part.text ? htmlToText(part.text) : "";
    if (!label) {
      continue;
    }
    const votes =
      typeof part.score === "number" && Number.isFinite(part.score)
        ? Math.max(0, part.score)
        : undefined;
    choices.push(votes !== undefined ? { label, votes } : { label });
  }
  if (!choices.length) {
    return undefined;
  }
  const hasVotes = choices.some((choice) => choice.votes !== undefined);
  const hasAllVotes = choices.every((choice) => choice.votes !== undefined);
  const isPartial = isCapped || hasFailedRead || (hasVotes && !hasAllVotes);
  const totalVotes =
    !isPartial && hasVotes
      ? choices.reduce((sum, choice) => sum + (choice.votes ?? 0), 0)
      : undefined;
  return {
    choices,
    ...(totalVotes !== undefined ? { totalVotes } : {}),
    ...(isPartial ? { isPartial: true } : {}),
  };
};

const NOT_FOUND = "That Hacker News post doesn't exist or was deleted.";

// The story a comment belongs to: Algolia knows it at once, HN's API only by
// walking up the parents.
const storyIdFor = async (
  comment: FirebaseItem,
  algolia: AlgoliaItem | null,
  reader: ItemReader
): Promise<number | null> => {
  if (typeof algolia?.story_id === "number") {
    return algolia.story_id;
  }
  let item: FirebaseItem | null = comment;
  for (let hop = 0; hop < MAX_PARENT_HOPS && item?.type === "comment" && item.parent; hop += 1) {
    item = await reader.read(item.parent);
  }
  return item && STORY_TYPES.has(item.type ?? "") ? item.id : null;
};

export const fetchHnThread = async (id: number): Promise<HnThread> => {
  const reader = new ItemReader();
  const item = await reader.read(id);
  if (!item || item.deleted || !item.type) {
    throw new UpstreamError(404, NOT_FOUND);
  }

  let story: FirebaseItem | null = item;
  let root = item;
  let algolia: AlgoliaItem | null = null;
  let isAlgoliaRead = false;

  if (item.type === "comment") {
    algolia = await algoliaItem(id);
    isAlgoliaRead = true;
    const storyId = await storyIdFor(item, algolia, reader);
    story = storyId === null ? null : await reader.read(storyId);
    root = item;
  } else if (item.type === "pollopt") {
    story = typeof item.poll === "number" ? await reader.read(item.poll) : null;
    if (!story || story.deleted || story.type !== "poll") {
      throw new UpstreamError(404, NOT_FOUND);
    }
    root = story;
  } else if (!STORY_TYPES.has(item.type)) {
    throw new UpstreamError(404, NOT_FOUND);
  }
  if (!story || story.deleted || !STORY_TYPES.has(story.type ?? "")) {
    throw new UpstreamError(404, NOT_FOUND);
  }

  const poll = await pollOfParts(story, reader);
  const isWholeTree = await reader.readTree(root.kids ?? []);
  const builder = new TreeBuilder(reader.items);
  let replies: HnComment[];
  if (isWholeTree) {
    replies = builder.fromFirebase(root.kids ?? []);
  } else {
    if (!isAlgoliaRead) {
      algolia = await algoliaItem(root.id);
    }
    replies = algolia?.children
      ? builder.fromAlgolia(algolia.children, root.kids)
      : builder.fromFirebase(root.kids ?? []);
  }

  if (root === story) {
    return { story: storyOf(story, poll), comments: replies };
  }
  const focused = commentOf(
    root.id,
    root.by,
    root.time,
    root.text,
    Boolean(root.dead),
    replies
  );
  return {
    story: storyOf(story, poll),
    comments: focused ? [focused] : [],
    focus: root.id,
  };
};
