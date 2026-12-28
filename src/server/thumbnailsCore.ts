// Thumbnail R2 deletion helpers with no Worker bindings, so tests can load them.

import { thumbnailKey, thumbnailPrefix } from "./historyCore.ts";

export interface ThumbnailListResult {
  objects: { key: string }[];
  truncated: boolean;
  cursor?: string;
}

export interface ThumbnailDeleteBucket {
  delete(keys: string | string[]): Promise<void>;
  list(options: { prefix: string; cursor?: string; limit: number }): Promise<ThumbnailListResult>;
}

export const deleteThumbnailsFromStore = async (
  store: Pick<ThumbnailDeleteBucket, "delete"> | null,
  userId: string,
  exportIds: string[]
) => {
  if (store && exportIds.length > 0) {
    await store.delete(exportIds.map((id) => thumbnailKey(userId, id)));
  }
};

// Every thumbnail the account has. History keeps at most 500 entries, so
// this is one or two pages.
export const deleteAllThumbnailsFromStore = async (
  store: ThumbnailDeleteBucket | null,
  userId: string
) => {
  if (!store) {
    return;
  }
  let cursor: string | undefined;
  do {
    const page = await store.list({ prefix: thumbnailPrefix(userId), cursor, limit: 1000 });
    if (page.objects.length > 0) {
      await store.delete(page.objects.map((object) => object.key));
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
};
