import type { APIRoute } from "astro";

import { requireUser, unavailable } from "../../../../server/accounts";
import { limitVisitor } from "../../../../server/edge";
import { fail, json, readJson } from "../../../../server/http";
import { loadPhotoSettings, photoConfig } from "../../../../server/photoUpload";
import { validateUploadKey, validateUploadUrl } from "../../../../server/photoUploadCore";

export const prerender = false;

const view = (settings: Awaited<ReturnType<typeof loadPhotoSettings>>, userId: string, ownHost: string) => {
  const config = photoConfig(settings, userId, ownHost);
  return {
    url: config.url,
    usingDefaultUrl: config.usingDefaultUrl,
    hasKey: config.key !== null,
    defaultUrl: config.defaultUrl,
    usingDefaultKey: config.usingDefaultKey,
  };
};

export const GET: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    return json(view(await loadPhotoSettings(auth.db, auth.userId), auth.userId, context.url.hostname));
  } catch {
    return unavailable();
  }
};

// null or "" puts a value back to the Worker's default; the key is write-only.
export const PUT: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if ((await limitVisitor("ACCOUNT_LIMIT", context, `account:${auth.userId}`)) > 0) {
    return fail(429, "Too many changes at once. Try again in a minute.");
  }
  const body = await readJson(context.request);
  if (body instanceof Response) {
    return body;
  }
  const changes: string[] = [];
  const values: (string | null)[] = [];
  if ("url" in body) {
    if (body.url === null || (typeof body.url === "string" && !body.url.trim())) {
      values.push(null);
    } else {
      const checked = validateUploadUrl(body.url, {
        allowLocal: import.meta.env.DEV,
        ownHost: context.url.hostname,
      });
      if (!checked.ok) {
        return fail(400, checked.error);
      }
      values.push(checked.url);
    }
    changes.push("photo_upload_url = ?");
  }
  if ("key" in body) {
    if (body.key === null || (typeof body.key === "string" && !body.key.trim())) {
      values.push(null);
    } else {
      const checked = validateUploadKey(body.key);
      if (!checked.ok) {
        return fail(400, checked.error);
      }
      values.push(checked.key);
    }
    changes.push("photo_upload_key = ?");
  }
  if (!changes.length) {
    return fail(400, "Nothing to change.");
  }
  try {
    await auth.db
      .prepare(`UPDATE users SET ${changes.join(", ")} WHERE id = ?`)
      .bind(...values, auth.userId)
      .run();
    return json(view(await loadPhotoSettings(auth.db, auth.userId), auth.userId, context.url.hostname));
  } catch {
    return unavailable();
  }
};
