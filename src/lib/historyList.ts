// Ordering for history lists: pinned entries first, newest pin on top, then
// the rest newest first. Kept free of Svelte so the tests can load it.

interface Listed {
  id: string;
  createdAt: number;
  pinnedAt: number | null;
  tags: string[];
}

interface TagCount {
  name: string;
  count: number;
}

const newestFirst = (a: number, b: number, aId: string, bId: string) => b - a || (bId < aId ? -1 : bId > aId ? 1 : 0);

export const orderEntries = <T extends Listed>(entries: T[]): T[] =>
  [...entries].sort((a, b) => {
    if ((a.pinnedAt === null) !== (b.pinnedAt === null)) {
      return a.pinnedAt === null ? 1 : -1;
    }
    return a.pinnedAt !== null && b.pinnedAt !== null
      ? newestFirst(a.pinnedAt, b.pinnedAt, a.id, b.id)
      : newestFirst(a.createdAt, b.createdAt, a.id, b.id);
  });

// Adds a page of older entries, skipping any already shown, such as one
// unpinned after the first page loaded.
export const appendEntries = <T extends Listed>(entries: T[], page: T[]): T[] => {
  const shown = new Set(entries.map((entry) => entry.id));
  return [...entries, ...page.filter((entry) => !shown.has(entry.id))];
};

const sameTag = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// The tag counts after one entry's tags went from `before` to `after`.
export const retally = (tags: TagCount[], before: string[], after: string[]): TagCount[] => {
  const next = tags.map((tag) => ({
    ...tag,
    count:
      tag.count -
      (before.some((name) => sameTag(name, tag.name)) ? 1 : 0) +
      (after.some((name) => sameTag(name, tag.name)) ? 1 : 0),
  }));
  for (const name of after) {
    if (!next.some((tag) => sameTag(tag.name, name))) {
      next.push({ name, count: 1 });
    }
  }
  return next.filter((tag) => tag.count > 0).sort((a, b) => a.name.localeCompare(b.name));
};

export const hasTag = (entry: Listed, name: string) => entry.tags.some((tag) => sameTag(tag, name));
