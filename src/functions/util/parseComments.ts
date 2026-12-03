import type { RedditComment, ListedRawComment } from "../../types/reddit";
import { parseComment } from "./parseComment";

// "More replies" stubs are dropped: the editor shows what the listing holds.
export const parseComments = (comments: ListedRawComment[], modhash: string): RedditComment[] =>
  comments.flatMap((item) => (item.kind === "t1" ? [parseComment(item.data, modhash)] : []));
