import type { APIContext, APIRoute } from "astro";

import { edgeCached } from "../../server/edge";
import {
  CACHED,
  json,
  NOT_CACHED,
  NOT_FOUND_CACHE,
  refuseXClient,
  refuseXRateLimit,
} from "../../server/xApi";
import { fetchXTranslation, TRANSLATE_LANG, X_POST_ID, XApiError } from "../../server/x";

// A translation is kept in Cloudflare's cache for an hour, like the post.

export const GET: APIRoute = async (context) => {
  const refused = refuseXClient(context);
  if (refused) {
    return refused;
  }

  const id = context.url.searchParams.get("id") ?? "";
  const lang = context.url.searchParams.get("lang") ?? "";
  if (!X_POST_ID.test(id) || !TRANSLATE_LANG.test(lang)) {
    return json({ error: "Invalid post id or language" }, 400, NOT_CACHED);
  }

  return edgeCached(context, () => load(id, lang, context));
};

const load = async (id: string, lang: string, context: APIContext) => {
  const refused = await refuseXRateLimit(
    context,
    "X_TRANSLATE_LIMIT",
    "Too many translations loaded at once. Wait a minute and try again."
  );
  if (refused) {
    return refused;
  }

  try {
    // A post X can't translate is an answer too, so it is cached like one.
    return json((await fetchXTranslation(id, lang)) ?? { html: null }, 200, CACHED);
  } catch (error) {
    const status = error instanceof XApiError ? error.status : 502;
    return json(
      { error: (error as Error).message },
      status,
      status === 404 ? NOT_FOUND_CACHE : NOT_CACHED
    );
  }
};
