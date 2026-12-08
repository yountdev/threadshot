import { NOT_FOUND_CACHE, POST_CACHED, sourceRoute } from "../../server/sourceRoute";
import { fetchXReplies, X_POST_ID } from "../../server/x";

export const GET = sourceRoute({
  parse: (params) => {
    const id = params.get("id") ?? "";
    return X_POST_ID.test(id) ? id : null;
  },
  invalid: "Invalid post id",
  limit: "X_REPLIES_LIMIT",
  tooMany: "Too many replies loaded at once. Wait a minute and try again.",
  load: (id) => fetchXReplies(id),
  cacheKey: (id, url) => `${url.origin}/api/x-replies?id=${encodeURIComponent(id)}`,
  cache: POST_CACHED,
  errorCache: { 404: NOT_FOUND_CACHE },
});
