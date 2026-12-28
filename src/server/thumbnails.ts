import { env } from "cloudflare:workers";

import { deleteAllThumbnailsFromStore, deleteThumbnailsFromStore } from "./thumbnailsCore";

// A version without the R2 binding has no thumbnails; history still works.
export const thumbnailStore = () => (env.THUMBNAILS as R2Bucket | undefined) ?? null;

export const deleteThumbnails = (userId: string, exportIds: string[]) =>
  deleteThumbnailsFromStore(thumbnailStore(), userId, exportIds);

// Every thumbnail the account has. History keeps at most 500 entries, so
// this is one or two pages.
export const deleteAllThumbnails = (userId: string) =>
  deleteAllThumbnailsFromStore(thumbnailStore(), userId);
