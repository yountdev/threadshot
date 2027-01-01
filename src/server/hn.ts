import { htmlToText } from "../lib/altText.ts";
import type { HnComment, HnStory, HnThread } from "../types/hn";
import type { Poll, PollChoice } from "../types/poll";
import { JSON_HEADERS, readUpstreamJson, UpstreamError } from "./upstream.ts";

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

const MAX_FIREBASE_ITEM_BYTES = 1 * 1024 * 1024;
const MAX_ALGOLIA_TREE_BYTES = 8 * 1024 * 1024;
const NO_ANSWER = "Hacker News did not answer. Try again in a moment.";

const getJson = async <T>(url: string, maxBytes: number): Promise<T | null> => {
  let res: Response;
  try {
    res = await fetch(url, { headers: JSON_HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new UpstreamError(502, NO_ANSWER);
  }
  if (res.status === 404) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new UpstreamError(502, NO_ANSWER);
  }
  return readUpstreamJson<T | null>(res, { maxBytes, message: NO_ANSWER });
};

const algoliaItem = (id: number) =>
  getJson<AlgoliaItem>(`${ALGOLIA_URL}${id}`, MAX_ALGOLIA_TREE_BYTES).catch(() => null);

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
    const item = await getJson<FirebaseItem>(
      `${FIREBASE_URL}${id}.json`,
      MAX_FIREBASE_ITEM_BYTES
    );
    if (item && typeof item.id === "number") {
      this.items.set(id, item);
      return item;
    }
    return null;
  };

  // Reads comments level by level in HN's order until the budget (minus any
  // reserved slots) runs out. Returns whether the whole subtree was read and
  // any unfinished frontier IDs so the caller can resume later.
  readTree = async (
    kids: number[],
    reserved = 0
  ): Promise<{ isWholeTree: boolean; remaining: number[] }> => {
    let level = kids;
    while (level.length) {
      const available = Math.max(0, this.left - reserved);
      if (available === 0) {
        return { isWholeTree: false, remaining: level };
      }
      const batch = level.slice(0, available);
      const read = await Promise.all(batch.map(this.read));
      const next = read.flatMap((item) => item?.kids ?? []);
      if (batch.length < level.length) {
        return { isWholeTree: false, remaining: [...level.slice(batch.length), ...next] };
      }
      level = next;
    }
    return { isWholeTree: true, remaining: [] };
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

interface DraftComment {
  id: number;
  by: string | null | undefined;
  time: number | undefined;
  text: string | null | undefined;
  isGone: boolean;
  children: DraftComment[];
}

const prune = (nodes: DraftComment[]): HnComment[] => {
  const out: HnComment[] = [];
  for (const node of nodes) {
    const replies = prune(node.children);
    const comment = commentOf(node.id, node.by, node.time, node.text, node.isGone, replies);
    if (comment) {
      out.push(comment);
    }
  }
  return out;
};

class TreeBuilder {
  private count = 0;
  private readonly items: Map<number, FirebaseItem>;

  constructor(items: Map<number, FirebaseItem>) {
    this.items = items;
  }

  private get isFull() {
    return this.count >= MAX_COMMENTS;
  }

  fromFirebase = (ids: number[], startDepth = 0): HnComment[] => {
    if (startDepth >= MAX_DEPTH) {
      return [];
    }
    const roots: DraftComment[] = [];
    let level: { target: DraftComment[]; ids: number[] }[] = [{ target: roots, ids }];
    for (let depth = startDepth; depth < MAX_DEPTH && level.length && !this.isFull; depth += 1) {
      const nextLevel: { target: DraftComment[]; ids: number[] }[] = [];
      for (const group of level) {
        if (this.isFull) {
          break;
        }
        for (const id of group.ids) {
          if (this.isFull) {
            break;
          }
          const item = this.items.get(id);
          if (!item || (item.type && item.type !== "comment")) {
            continue;
          }
          this.count += 1;
          const draft: DraftComment = {
            id: item.id,
            by: item.by,
            time: item.time,
            text: item.text,
            isGone: Boolean(item.deleted || item.dead),
            children: [],
          };
          group.target.push(draft);
          if (depth + 1 < MAX_DEPTH && item.kids?.length) {
            nextLevel.push({ target: draft.children, ids: item.kids });
          }
        }
      }
      level = nextLevel;
    }
    return prune(roots);
  };

  fromAlgolia = (nodes: AlgoliaItem[], kids?: number[], startDepth = 0): HnComment[] => {
    if (startDepth >= MAX_DEPTH) {
      return [];
    }
    const roots: DraftComment[] = [];
    let level: { target: DraftComment[]; nodes: AlgoliaItem[]; kids?: number[] }[] = [
      { target: roots, nodes, kids },
    ];
    for (let depth = startDepth; depth < MAX_DEPTH && level.length && !this.isFull; depth += 1) {
      const nextLevel: { target: DraftComment[]; nodes: AlgoliaItem[]; kids?: number[] }[] = [];
      for (const group of level) {
        if (this.isFull) {
          break;
        }
        for (const node of ranked(group.nodes, group.kids)) {
          if (this.isFull) {
            break;
          }
          if (typeof node.id !== "number" || node.type !== "comment") {
            continue;
          }
          this.count += 1;
          const draft: DraftComment = {
            id: node.id,
            by: node.author,
            time: node.created_at_i,
            text: node.text,
            isGone: Boolean(node.deleted || node.dead),
            children: [],
          };
          group.target.push(draft);
          if (depth + 1 < MAX_DEPTH && node.children?.length) {
            nextLevel.push({
              target: draft.children,
              nodes: node.children,
              kids: this.items.get(node.id)?.kids,
            });
          }
        }
      }
      level = nextLevel;
    }
    return prune(roots);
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
    if (!reader.hasBudget && !reader.items.has(item.parent)) {
      throw new UpstreamError(502, NO_ANSWER);
    }
    item = await reader.read(item.parent);
  }
  if (item?.type === "comment" && item.parent) {
    throw new UpstreamError(502, NO_ANSWER);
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
  let isWholeTree: boolean;

  const poll = item.type === "poll" ? await pollOfParts(item, reader) : undefined;
  if (item.type === "comment") {
    root = item;
    isAlgoliaRead = true;
    const resolveStory = async (): Promise<{
      algolia: AlgoliaItem | null;
      story: FirebaseItem | null;
    }> => {
      const fetchedAlgolia = await algoliaItem(id);
      const storyId = await storyIdFor(item, fetchedAlgolia, reader);
      const resolvedStory = storyId === null ? null : await reader.read(storyId);
      return { algolia: fetchedAlgolia, story: resolvedStory };
    };
    const [resolved, treeResult] = await Promise.all([
      resolveStory(),
      reader.readTree(item.kids ?? [], MAX_PARENT_HOPS),
    ]);
    algolia = resolved.algolia;
    story = resolved.story;
    if (!story || story.deleted || !STORY_TYPES.has(story.type ?? "")) {
      throw new UpstreamError(404, NOT_FOUND);
    }
    if (!treeResult.isWholeTree && treeResult.remaining.length && reader.hasBudget) {
      ({ isWholeTree } = await reader.readTree(treeResult.remaining));
    } else {
      isWholeTree = treeResult.isWholeTree;
    }
  } else if (item.type === "pollopt") {
    if (typeof item.poll !== "number") throw new UpstreamError(404, NOT_FOUND);
    story = await reader.read(item.poll);
    if (!story || story.type !== "poll" || story.deleted || story.dead) throw new UpstreamError(404, NOT_FOUND);
    root = story;
    ({ isWholeTree } = await reader.readTree(root.kids ?? []));
  } else if (!STORY_TYPES.has(item.type)) {
    throw new UpstreamError(404, NOT_FOUND);
  } else {
    const needsAlgolia =
      (root.descendants ?? 0) >= MAX_FIREBASE_ITEMS ||
      (root.kids?.length ?? 0) >= MAX_FIREBASE_ITEMS;
    if (needsAlgolia) {
      isAlgoliaRead = true;
      const [treeResult, algoliaResult] = await Promise.all([
        reader.readTree(root.kids ?? []),
        algoliaItem(root.id),
      ]);
      isWholeTree = treeResult.isWholeTree;
      algolia = algoliaResult;
    } else {
      ({ isWholeTree } = await reader.readTree(root.kids ?? []));
    }
  }

  const resolvedPoll = poll ?? (story === item ? undefined : await pollOfParts(story, reader));
  const startDepth = root === story ? 0 : 1;
  const builder = new TreeBuilder(reader.items);
  let replies: HnComment[];
  if (isWholeTree) {
    replies = builder.fromFirebase(root.kids ?? [], startDepth);
  } else {
    if (!isAlgoliaRead) {
      algolia = await algoliaItem(root.id);
    }
    replies = algolia?.children
      ? builder.fromAlgolia(algolia.children, root.kids, startDepth)
      : builder.fromFirebase(root.kids ?? [], startDepth);
  }

  if (root === story) {
    return { story: storyOf(story, resolvedPoll), comments: replies };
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
    story: storyOf(story, resolvedPoll),
    comments: focused ? [focused] : [],
    focus: root.id,
  };
};
