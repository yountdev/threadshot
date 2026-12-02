// "Choose" mode: the replies kept by hand instead of by count. Each source is
// first turned into a plain tree, so picking works the same everywhere.

export interface PickNode<T> {
  id: string;
  item: T;
  children: PickNode<T>[];
}

export type PickEntry<T> =
  | { kind: "comment"; id: string; item: T; isKept: boolean; replies: PickEntry<T>[] }
  | { kind: "gap"; id: string; count: number };

export interface CountLimits {
  topLevel: number;
  replies: number;
  depth: number;
}

// The ids the count settings show, which is where picking starts from.
export const countShownIds = <T>(nodes: PickNode<T>[], limits: CountLimits) => {
  const ids = new Set<string>();
  const walk = (siblings: PickNode<T>[], level: number) => {
    if (level > limits.depth) {
      return;
    }
    for (const node of siblings.slice(0, level === 0 ? limits.topLevel : limits.replies)) {
      ids.add(node.id);
      walk(node.children, level + 1);
    }
  };
  walk(nodes, 0);
  return ids;
};

const countAll = <T>(nodes: PickNode<T>[]): number =>
  nodes.reduce((total, node) => total + 1 + countAll(node.children), 0);

// While choosing, every reply shows with its state. Otherwise dropped runs
// collapse into one gap that counts them and everything under them.
export const pickEntries = <T>(
  nodes: PickNode<T>[],
  kept: ReadonlySet<string>,
  isChoosing: boolean
): PickEntry<T>[] => {
  const entries: PickEntry<T>[] = [];
  let gap: { id: string; count: number } | null = null;
  for (const node of nodes) {
    const isKept = kept.has(node.id);
    if (isKept || isChoosing) {
      if (gap) {
        entries.push({ kind: "gap", ...gap });
        gap = null;
      }
      entries.push({
        kind: "comment",
        id: node.id,
        item: node.item,
        isKept,
        replies: pickEntries(node.children, kept, isChoosing),
      });
    } else {
      gap ??= { id: `gap-${node.id}`, count: 0 };
      gap.count += 1 + countAll(node.children);
    }
  }
  if (gap) {
    entries.push({ kind: "gap", ...gap });
  }
  return entries;
};

const pathTo = <T>(nodes: PickNode<T>[], id: string): PickNode<T>[] | null => {
  for (const node of nodes) {
    if (node.id === id) {
      return [node];
    }
    const below = pathTo(node.children, id);
    if (below) {
      return [node, ...below];
    }
  }
  return null;
};

// Keeping a reply keeps the comments above it, so it never shows without its
// context. Dropping one drops everything under it.
export const togglePick = <T>(
  nodes: PickNode<T>[],
  kept: ReadonlySet<string>,
  id: string
): Set<string> => {
  const next = new Set(kept);
  const path = pathTo(nodes, id);
  if (!path) {
    return next;
  }
  if (kept.has(id)) {
    const drop = (node: PickNode<T>) => {
      next.delete(node.id);
      node.children.forEach(drop);
    };
    drop(path.at(-1)!);
  } else {
    path.forEach((node) => next.add(node.id));
  }
  return next;
};

export const keptTopLevel = <T>(nodes: PickNode<T>[], kept: ReadonlySet<string>) =>
  nodes.filter((node) => kept.has(node.id)).map((node) => node.item);

export const moreLabel = (count: number, noun: "comment" | "reply") =>
  `… ${count} more ${count === 1 ? noun : noun === "reply" ? "replies" : "comments"}`;
