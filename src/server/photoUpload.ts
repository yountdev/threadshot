import { env } from "cloudflare:workers";

import { resolveConfig, type PhotoUploadSettings } from "./photoUploadCore";

export const loadPhotoSettings = async (db: D1Database, userId: string): Promise<PhotoUploadSettings> => {
  const row = await db
    .prepare("SELECT photo_upload_url, photo_upload_key FROM users WHERE id = ?")
    .bind(userId)
    .first<{ photo_upload_url: string | null; photo_upload_key: string | null }>();
  return { url: row?.photo_upload_url ?? null, key: row?.photo_upload_key ?? null };
};

export const photoConfig = (settings: PhotoUploadSettings) => resolveConfig(settings, env);
