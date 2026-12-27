import { env } from "cloudflare:workers";

import { isAdmin } from "./adminStats";
import { resolveConfig, type PhotoUploadSettings } from "./photoUploadCore";

export interface StoredPhotoSettings extends PhotoUploadSettings {
  enabled: boolean;
}

export const loadPhotoSettings = async (db: D1Database, userId: string): Promise<StoredPhotoSettings> => {
  const row = await db
    .prepare("SELECT photo_upload_enabled, photo_upload_url, photo_upload_key FROM users WHERE id = ?")
    .bind(userId)
    .first<{ photo_upload_enabled: number; photo_upload_url: string | null; photo_upload_key: string | null }>();
  return {
    enabled: row?.photo_upload_enabled === 1,
    url: row?.photo_upload_url ?? null,
    key: row?.photo_upload_key ?? null,
  };
};

export const photoConfig = (settings: PhotoUploadSettings, userId: string, ownHost?: string) =>
  resolveConfig(settings, env, isAdmin(userId, env.ADMIN_USER_IDS), {
    allowLocal: import.meta.env.DEV,
    ownHost,
  });
