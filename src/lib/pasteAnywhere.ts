// Pasting or dropping a post link anywhere on the site opens it in the editor.
import { editorTargetInText, mastodonTargetInText, type LinkTarget } from "./links.ts";
import { PLATFORM_NAMES } from "./platforms.ts";

export type PasteAction =
  // Ask before leaving the current page or replacing the post in the editor.
  | { kind: "confirm"; target: LinkTarget; isReplacing: boolean }
  | { kind: "same" }
  // No site claims the link, but it is shaped like a post on a Mastodon server.
  | { kind: "try-mastodon"; target: LinkTarget }
  | { kind: "not-a-link" };

interface Place {
  host: string;
  pathname: string;
  search: string;
}

const POST_PARAMS = ["x", "hn", "bsky", "mastodon", "sub", "postId", "commentId", "share", "sample"];

const postKey = (search: string) => {
  const params = new URLSearchParams(search);
  return POST_PARAMS.map((name) => `${name}=${params.get(name) ?? ""}`).join("&");
};

// What a paste or drop of `text` should do on the page at `place`, or null
// when there is nothing to act on.
export const pasteActionFor = (text: string, place: Place): PasteAction | null => {
  if (!text.trim()) {
    return null;
  }
  const target = editorTargetInText(text, place.host);
  if (!target) {
    const mastodon = mastodonTargetInText(text);
    return mastodon ? { kind: "try-mastodon", target: mastodon } : { kind: "not-a-link" };
  }
  const isEditing = place.pathname === "/generate" && place.search.length > 1;
  if (!isEditing) {
    return { kind: "confirm", target, isReplacing: false };
  }
  const [, targetSearch] = target.path.split("?");
  return postKey(targetSearch ?? "") === postKey(place.search)
    ? { kind: "same" }
    : { kind: "confirm", target, isReplacing: true };
};

// Dragged text or links can hold a post link; files and images cannot.
export const carriesText = (types: readonly string[]) =>
  types.includes("text/uri-list") || types.includes("text/plain");

// The text of a drop: the links first, then any plain text around them.
export const textOfDrop = (getData: (type: string) => string) => {
  const links = getData("text/uri-list")
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith("#"));
  return [...links, getData("text/plain")].join(" ").trim();
};

export const platformName = (target: LinkTarget) => `${PLATFORM_NAMES[target.platform]} post`;
