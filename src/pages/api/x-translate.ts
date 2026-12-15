import { NOT_FOUND_CACHE, POST_CACHED, sourceRoute } from "../../server/sourceRoute";
import { fetchXTranslation, TRANSLATE_LANG, X_POST_ID } from "../../server/x";

// A post X can't translate is an answer too, so it is cached like one.
export const GET = sourceRoute({
  parse: (params) => {
    const id = params.get("id") ?? "";
    const lang = params.get("lang") ?? "";
    return X_POST_ID.test(id) && TRANSLATE_LANG.test(lang) ? { id, lang } : null;
  },
  invalid: "Invalid post id or language",
  limit: "X_TRANSLATE_LIMIT",
  tooMany: "Too many translations loaded at once. Wait a minute and try again.",
  load: async ({ id, lang }) => (await fetchXTranslation(id, lang)) ?? { html: null },
  cacheKey: ({ id, lang }, url) =>
    `${url.origin}/api/x-translate?id=${encodeURIComponent(id)}&lang=${encodeURIComponent(lang)}`,
  cache: POST_CACHED,
  errorCache: { 404: NOT_FOUND_CACHE },
});
