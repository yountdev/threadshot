import {
  isRawThread,
  isUserIcons,
  type RawThread,
  type UserIcons,
} from "./redditGuards.ts";
import {
  clearThreadFragment,
  decodeThreadJson,
  THREAD_FRAGMENT,
} from "./threadFragment.ts";

// The Siri Shortcut can't open a window to post a thread to, so it goes to the
// editor in the same tab with the thread in the URL fragment, which browsers
// never send to a server. See scripts/build-shortcut.mjs.
export { clearThreadFragment, THREAD_FRAGMENT };

export interface DecodedThread {
  data: RawThread;
  users: UserIcons;
}

export const decodeThread = async (encoded: string): Promise<DecodedThread> => {
  const payload = await decodeThreadJson(encoded);
  if (isRawThread(payload)) {
    return { data: payload, users: {} };
  }
  if (
    typeof payload === "object" &&
    payload !== null &&
    !Array.isArray(payload) &&
    "data" in payload
  ) {
    const { data, users } = payload as { data?: unknown; users?: unknown };
    if (isRawThread(data)) {
      return { data, users: isUserIcons(users) ? users : {} };
    }
  }
  throw new Error("Not a Reddit thread");
};
