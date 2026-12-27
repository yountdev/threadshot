import type { APIRoute } from "astro";

import { requireUser, unavailable } from "../../../../server/accounts";
import { limitVisitor } from "../../../../server/edge";
import { fail, json } from "../../../../server/http";
import { readLimitedBody } from "../../../../server/img";
import { loadPhotoSettings, photoConfig } from "../../../../server/photoUpload";
import {
  IMAGE_MIME,
  parseUploadResponse,
  PHOTO_MAX_BYTES,
  PHOTO_TIMEOUT_MS,
  sniffImageType,
} from "../../../../server/photoUploadCore";
import { APP_VERSION } from "../../../../server/upstream";

export const prerender = false;

// The image is the request body. Answers with the link the service made.
export const POST: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  if ((await limitVisitor("PHOTO_UPLOAD_LIMIT", context, auth.userId)) > 0) {
    return fail(429, "Too many uploads at once. Try again in a minute.");
  }
  const length = Number(context.request.headers.get("Content-Length"));
  if (length > PHOTO_MAX_BYTES) {
    return fail(413, "That image is over the 25 MB limit.");
  }
  let config: ReturnType<typeof photoConfig>;
  try {
    const settings = await loadPhotoSettings(auth.db, auth.userId);
    if (!settings.enabled) {
      return fail(403, "Photo upload is off. Turn it on in your settings first.");
    }
    config = photoConfig(settings, auth.userId, context.url.hostname);
  } catch {
    return unavailable();
  }
  if (!config.url || !config.key) {
    return fail(503, "Photo upload isn't set up. Add an upload URL and key in your settings.");
  }
  const buffer = await readLimitedBody(context.request, PHOTO_MAX_BYTES).catch(() => null);
  if (buffer === null) {
    return fail(413, "That image is over the 25 MB limit.");
  }
  const bytes = new Uint8Array(buffer);
  if (!bytes.length) {
    return fail(400, "No image was sent.");
  }
  const type = sniffImageType(bytes);
  if (!type) {
    return fail(415, "Only PNG, JPEG, GIF and WebP images can be uploaded.");
  }
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: IMAGE_MIME[type] }), `threadshot.${type === "jpeg" ? "jpg" : type}`);
  try {
    const res = await fetch(config.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.key}`,
        "User-Agent": `threadshot/${APP_VERSION} (+https://threadshot.app)`,
      },
      body: form,
      redirect: "manual",
      signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS),
    });
    const resBuffer = await readLimitedBody(res, 64 * 1024).catch(() => null);
    const text = resBuffer ? new TextDecoder().decode(resBuffer).slice(0, 2000) : "";
    const result = parseUploadResponse(res.status, text);
    return result.ok ? json({ url: result.url }) : fail(502, result.message);
  } catch {
    return fail(502, "Couldn't reach the photo service.");
  }
};
