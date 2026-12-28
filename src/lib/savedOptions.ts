// The editor options "Save as default" keeps, in this browser and, when signed
// in, on the account. The server accepts only these keys.
export const SAVED_OPTIONS = [
  "theme",
  "hideWatermark",
  "imageColumns",
  "postBody",
  "isCensorUsernames",
  "isCensorSubreddits",
  "redactStyle",
  "hidePostTags",
  "hideUserFlair",
  "showSubredditIcon",
  "showProfileIcons",
  "showXProfileIcons",
  "xInlineNames",
  "showParentPost",
  "showFullText",
  "showCommunityNote",
  "showQuotedPost",
  "showXReplies",
  "xReplyCount",
  "xReplySort",
  "showLogo",
  "hideBots",
  "showComments",
  "topLevelComments",
  "commentReplies",
  "replyDepth",
  "commentSort",
  "showDate",
  "dateFormat",
  "timeDisplay",
  "timeFormat",
  "frameEnabled",
  "framePreset",
  "frameBackground",
  "frameColor",
  "framePadding",
  "frameRadius",
  "frameShadow",
  "frameBlur",
  "frameDim",
  "splitText",
  "splitPhotos",
] as const;
export type SavedOption = (typeof SAVED_OPTIONS)[number];

// Where "Save as default" keeps them in this browser.
export const DEFAULTS_KEY = "threadshot:defaults";

// Storage can be missing or blocked (private browsing), so failures are quiet.
export const readStoredDefaults = (): Record<string, unknown> => {
  try {
    const saved = JSON.parse(localStorage.getItem(DEFAULTS_KEY) ?? "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
};

// Settings from a history entry, handed to the editor page it opens.
const REOPEN_KEY = "threadshot:reopen";

export const storeReopenSettings = (settings: Record<string, unknown>) => {
  try {
    sessionStorage.setItem(REOPEN_KEY, JSON.stringify(settings));
  } catch {
    // Storage blocked: the post opens with the usual defaults.
  }
};

// Read once: a reload after that uses the defaults again.
export const takeReopenSettings = (): Record<string, unknown> | null => {
  try {
    const raw = sessionStorage.getItem(REOPEN_KEY);
    sessionStorage.removeItem(REOPEN_KEY);
    const saved = raw ? JSON.parse(raw) : null;
    return saved && typeof saved === "object" ? saved : null;
  } catch {
    return null;
  }
};
