import { NOT_FOUND_CACHE, POST_CACHED, sourceRoute } from "../../server/sourceRoute";
import { fetchXPost, X_POST_ID } from "../../server/x";

// Counts can lag by the hour a post is cached, which an image of a post can
// live with.
export const GET = sourceRoute({
  parse: (params) => {
    const id = params.get("id") ?? "";
    return X_POST_ID.test(id) ? id : null;
  },
  invalid: "Invalid post id",
  limit: "X_POST_LIMIT",
  load: (id) => fetchXPost(id),
  cacheKey: (id, url) => `${url.origin}/api/x?id=${encodeURIComponent(id)}`,
  cache: POST_CACHED,
  errorCache: { 404: NOT_FOUND_CACHE },
  stat: "x",
});
