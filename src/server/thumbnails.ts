import { thumbnailKey, thumbnailPrefix } from "./historyCore.ts";
import { workerEnv } from "./workerEnv.ts";

// A version without the R2 binding has no thumbnails; history still works.
export const thumbnailStore = () => (workerEnv().THUMBNAILS as R2Bucket | undefined) ?? null;

export const deleteThumbnails = async (userId: string, exportIds: string[]) => {
  const store = thumbnailStore();
  if (store && exportIds.length > 0) {
    await store.delete(exportIds.map((id) => thumbnailKey(userId, id)));
  }
};

// Every thumbnail the account has. History keeps at most 500 entries, so
// this is one or two pages.
export const deleteAllThumbnails = async (userId: string) => {
  const store = thumbnailStore();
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
