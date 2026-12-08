import { fetchHnThread, HN_ITEM_ID } from "../../server/hn";
import { NOT_FOUND_CACHE, sourceRoute, THREAD_CACHED } from "../../server/sourceRoute";

export const GET = sourceRoute({
  parse: (params) => {
    const id = params.get("id") ?? "";
    return HN_ITEM_ID.test(id) ? Number(id) : null;
  },
  invalid: "Invalid item id",
  limit: "HN_API_LIMIT",
  load: (id) => fetchHnThread(id),
  cacheKey: (id, url) => `${url.origin}/api/hn?id=${id}`,
  cache: THREAD_CACHED,
  errorCache: { 404: NOT_FOUND_CACHE },
  noAnswer: "Hacker News did not answer. Try again in a moment.",
  stat: "hn",
});
