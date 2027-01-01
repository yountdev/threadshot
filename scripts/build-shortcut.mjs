// Builds and signs public/threadshot.shortcut, the iOS way to send a post here.
// Signing needs macOS and an iCloud account:
//
//   node scripts/build-shortcut.mjs [origin] [output path]
//
// X: posts load on this app's server, so a link is all it needs. It takes the
// link from the Share sheet (the X app, Safari or anywhere else) or, when run
// with no input (Home Screen, widget, Siri, the Action button), from the
// clipboard, and opens the editor. No script runs, so this works without
// "Allow Running Scripts".
//
// Updates: the shortcut asks {origin}/shortcut.json for the published version
// and, when that differs from the SHORTCUT_VERSION it was built with, offers to
// download the new copy before carrying on. Raise SHORTCUT_VERSION by one
// whenever the shortcut's behavior changes, then rebuild. This script writes
// shortcut.json next to the shortcut. Copies installed before this check
// worked can't ask, so they have to be reinstalled once.
//
// Express Mode: a switch at the top of the shortcut. When on, the shortcut
// sends the link, or the Reddit thread read in Safari, to /api/express with
// the account's shortcut key, and opens the Share sheet with the PNG it gets
// back, so the site never opens. Signed-in accounts only (src/pages/api/express.ts).
// Updating the shortcut replaces it, so the switch and key go back to empty.
//
// Reddit: iOS Safari refuses javascript: bookmarks, but a shortcut may run a
// script on the page it was shared from, with the visitor's own Reddit session.
// Shared from Safari, it reads the post and opens the editor in the same tab,
// because window.open is blocked there. With only a link (the Reddit app, the
// Share buttons on Reddit's own pages, or the clipboard), Reddit blocks
// downloads made by the shortcut itself, so it opens the post in Safari to be
// shared again.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const isMain =
  Boolean(process.argv[1]) &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);

const origin = isMain ? (process.argv[2] ?? "https://threadshot.app") : "https://threadshot.app";
const outputPath = isMain ? (process.argv[3] ?? "public/threadshot.shortcut") : "public/threadshot.shortcut";

export const SHORTCUT_VERSION = 7;

// The shape of the fragment must match decodeThread in src/lib/threadLink.ts.
// CompressionStream has thrown on input in the shortcut's script environment, so
// a thread that can't be compressed is sent as it is rather than not at all.
// In Express Mode it answers with what to send to /api/express instead of
// opening the editor; THREAD_PREFIX matches src/server/expressCore.ts.
export const THREAD_PREFIX = "threadshot-thread:";
export const LINK_PREFIX = "threadshot-link ";
/** @param {boolean} isExpress */
export const pageScript = (isExpress, appOrigin = origin) => `
const origin = ${JSON.stringify(appOrigin)};
const isExpress = ${isExpress};
const compress = async (bytes) => {
  try {
    const compressor = new CompressionStream("gzip");
    const writer = compressor.writable.getWriter();
    writer.write(bytes.buffer).catch(() => {});
    writer.close().catch(() => {});
    return new Uint8Array(await new Response(compressor.readable).arrayBuffer());
  } catch {
    return bytes;
  }
};
const encode = async (payload) => {
  const bytes = await compress(new TextEncoder().encode(JSON.stringify(payload)));
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(binary).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
};
const read = async () => {
  if (/(^|\\.)(x|twitter)\\.com$/.test(location.hostname)) {
    const post = /^\\/(?:\\w+|i(?:\\/web)?)\\/status(?:es)?\\/(\\d+)/.exec(location.pathname);
    if (!post) {
      return "Open a post on X first, then run this shortcut again.";
    }
    if (isExpress) {
      return ${JSON.stringify(LINK_PREFIX)} + location.href;
    }
    location.href = origin + "/generate?x=" + post[1];
    return;
  }
  if (!/(^|\\.)reddit\\.com$/.test(location.hostname) || !/^\\/r\\/[\\w-]+\\/comments\\/\\w+/.test(location.pathname)) {
    // Let the site decide: Hacker News, Bluesky and Mastodon pages only need their link.
    if (location.protocol !== "https:") {
      return "Open a post on X, Reddit, Hacker News, Bluesky or Mastodon first, then run this shortcut again.";
    }
    if (isExpress) {
      return ${JSON.stringify(LINK_PREFIX)} + location.href;
    }
    location.href = origin + "/open?url=" + encodeURIComponent(location.href);
    return;
  }
  const path = location.pathname.replace(/\\/$/, "");
  const response = await fetch(path + ".json?raw_json=1&context=10000&limit=500&sr_detail=1");
  if (!response.ok) {
    return "Reddit answered " + response.status + ".";
  }
  const data = await response.json();
  // Profile pictures are optional, so failed lookups still send the thread.
  const ids = new Set();
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object") {
      if (typeof node.author_fullname === "string") ids.add(node.author_fullname);
      Object.values(node).forEach(walk);
    }
  };
  walk(data);
  const list = [...ids].slice(0, 500);
  const batches = [];
  for (let i = 0; i < list.length; i += 100) batches.push(list.slice(i, i + 100));
  const parts = await Promise.all(batches.map((batch) =>
    fetch("/api/user_data_by_account_ids.json?ids=" + batch.join(","))
      .then((res) => (res.ok ? res.json() : {}))
      .catch(() => ({}))
  ));
  const users = {};
  parts.forEach((part) => Object.entries(part || {}).forEach(([id, user]) => {
    const picture = user && (user.profile_img || user.icon_img);
    if (typeof picture === "string" && picture.startsWith("https://")) {
      users[id] = picture.replaceAll("&amp;", "&");
    }
  }));
  let encoded = await encode({ data, users });
  // Safari loaded 1.9 MB URLs in testing and showed a blank page at 3.4 MB.
  if (encoded.length > 1900000 && Object.keys(users).length > 0) {
    encoded = await encode({ data });
  }
  if (encoded.length > 1900000) {
    return "This thread is too long to send.";
  }
  if (isExpress) {
    return ${JSON.stringify(THREAD_PREFIX)} + encoded;
  }
  location.href = origin + "/generate?from=reddit#t=" + encoded;
};
read().then(
  (problem) => completion(problem),
  (error) => completion("Could not read this post: " + error.message)
);
`;

const id = () => randomUUID().toUpperCase();
/**
 * @param {string} uuid
 * @param {string} name
 */
const output = (uuid, name) => ({ OutputName: name, OutputUUID: uuid, Type: "ActionOutput" });
/** @param {Record<string, unknown>} value */
const attachment = (value) => ({ Value: value, WFSerializationType: "WFTextTokenAttachment" });
const shortcutInput = { Type: "ExtensionInput" };

/** @param {Record<string, unknown>} reference */
const text = (reference) => ({
  Value: { string: "￼", attachmentsByRange: { "{0, 1}": reference } },
  WFSerializationType: "WFTextTokenString",
});

// Text mixing plain strings and variables, such as "Received: <type>".
/** @param {...(string | Record<string, unknown>)} parts */
const textOf = (...parts) => {
  let string = "";
  /** @type {Record<string, Record<string, unknown>>} */
  const attachmentsByRange = {};
  for (const part of parts) {
    if (typeof part === "string") {
      string += part;
    } else {
      attachmentsByRange[`{${string.length}, 1}`] = part;
      string += "￼";
    }
  }
  return { Value: { string, attachmentsByRange }, WFSerializationType: "WFTextTokenString" };
};

/**
 * @param {string} name
 * @param {Record<string, unknown>} [parameters]
 */
const action = (name, parameters = {}) => ({
  WFWorkflowActionIdentifier: `is.workflow.actions.${name}`,
  WFWorkflowActionParameters: parameters,
});

/**
 * @param {string} group
 * @param {number} mode
 * @param {Record<string, unknown>} [parameters]
 */
const conditional = (group, mode, parameters = {}) =>
  action("conditional", {
    GroupingIdentifier: group,
    WFControlFlowMode: mode,
    ...parameters,
  });

const MENU_START = 0;
const MENU_ITEM = 1;
const MENU_END = 2;
const IF = 0;
const OTHERWISE = 1;
const END_IF = 2;
const CONTAINS = 99;
const HAS_ANY_VALUE = 100;

// Text holding an X post link anywhere in it becomes this site's
// /i/status/{id}, which opens the editor. Text without one is left as it was.
const X_LINK =
  "^[\\s\\S]*?https?://(?:www\\.|mobile\\.)?(?:x|twitter|fxtwitter|vxtwitter|fixupx|fixvx)\\.com/(?:\\w+|i/web|i)/status(?:es)?/(\\d+)[\\s\\S]*$";
const X_EDITOR = `${origin}/i/status/`;
const UPDATE_AVAILABLE = "Threadshot update available";

const directX = id();
const expanded = id();
const expandedX = id();
const extractedUrl = id();
const urlPresent = id();
const hasExpressUrl = id();
const nonExpressExtracted = id();
const nonExpressUrl = id();
const nonExpressExpanded = id();
const nonExpressEncodedExpanded = id();
const nonExpressEncodedOriginal = id();
const hasOpenUrl = id();
const inputType = id();
const result = id();
const safariUrl = id();
const isDirectX = id();
const isExpandedX = id();
const source = id();
const problem = id();
const isReddit = id();
const latest = id();
const latestVersion = id();
const isOutdated = id();
const updateMenu = id();
const settings = id();
const expressFlag = id();
const isExpress = id();
const expressSafari = id();
const expressResult = id();
const expressSendable = id();
const expressPageInput = id();
const expressText = id();
const expressX = id();
const isExpressX = id();
const expressLinkInput = id();
const isExpressReddit = id();
const expressSafariUrl = id();
const expressOtherInput = id();
const rendered = id();
const renderedType = id();
const renderedImage = id();
const isRenderedText = id();
const EXPRESS_ON = "express mode on";

/** @type {[string, string]} */
const REDDIT_IN_SAFARI = [
  "Use Safari's Share button",
  "Reddit posts are read from the page, and a link alone can't do that. The post will open in Safari. Then tap Safari's own Share button and choose Threadshot.",
];
/** @type {[string, string]} */
export const NO_POST_LINK = [
  "No link to a post",
  "Share a post from X, Reddit, Hacker News, Bluesky or Mastodon, or copy a post's link and run Threadshot again.",
];

/** @param {Record<string, unknown>} reference */
const variable = (reference) => ({ Type: "Variable", Variable: attachment(reference) });

/**
 * @param {string} uuid
 * @param {Record<string, unknown>} input
 */
const toXEditor = (uuid, input) =>
  action("text.replace", {
    UUID: uuid,
    WFInput: text(input),
    WFReplaceTextRegularExpression: true,
    WFReplaceTextFind: X_LINK,
    WFReplaceTextReplace: `${X_EDITOR}$1`,
  });

/**
 * @param {string} extractedId
 * @param {string} presentId
 * @param {Record<string, unknown>} inputRef
 */
const extractHttpUrl = (extractedId, presentId, inputRef) => [
  action("text.replace", {
    UUID: extractedId,
    WFInput: text(inputRef),
    WFReplaceTextRegularExpression: true,
    WFReplaceTextFind: "^[\\s\\S]*?(https?://[^\\s<>\"']+)[\\s\\S]*$",
    WFReplaceTextReplace: "$1",
  }),
  action("text.replace", {
    UUID: presentId,
    WFInput: text(output(extractedId, "Updated Text")),
    WFReplaceTextRegularExpression: true,
    WFReplaceTextFind: "^(?!https?://)[\\s\\S]*$",
    WFReplaceTextReplace: "",
  }),
];

/**
 * @param {string} group
 * @param {Record<string, unknown>} reference
 * @param {string} value
 */
const ifContains = (group, reference, value) =>
  conditional(group, IF, {
    WFCondition: CONTAINS,
    WFConditionalActionString: value,
    WFInput: variable(reference),
  });


/** @param {unknown[]} items */
const dictionaryField = (items) => ({
  Value: { WFDictionaryFieldValueItems: items },
  WFSerializationType: "WFDictionaryFieldValue",
});
/**
 * @param {string} key
 * @param {unknown} value
 */
const textItem = (key, value) => ({ WFItemType: 0, WFKey: textOf(key), WFValue: value });
/**
 * @param {string} key
 * @param {boolean} value
 */
const booleanItem = (key, value) => ({
  WFItemType: 4,
  WFKey: textOf(key),
  WFValue: { Value: value, WFSerializationType: "WFNumberSubstitutableState" },
});
/** @param {string} key */
const setting = (key) => ({
  ...output(settings, "Dictionary"),
  Aggrandizements: [{ Type: "WFDictionaryValueVariableAggrandizement", DictionaryKey: key }],
});
const EXPRESS_INPUT = "Express input";
const expressInput = { Type: "Variable", VariableName: EXPRESS_INPUT };

// Text actions feed the variable, which takes a single value.
/**
 * @param {string} uuid
 * @param {unknown} value
 */
const setExpressInput = (uuid, value) => [
  action("gettext", { UUID: uuid, WFTextActionText: value }),
  action("setvariable", { WFVariableName: EXPRESS_INPUT, WFInput: attachment(output(uuid, "Text")) }),
];

/**
 * @param {string} title
 * @param {string} message
 */
const alert = (title, message) =>
  action("alert", {
    WFAlertActionTitle: title,
    WFAlertActionMessage: message,
    WFAlertActionCancelButtonShown: false,
  });

export const workflow = {
  WFWorkflowClientVersion: "2607.0.5",
  WFWorkflowMinimumClientVersion: 900,
  WFWorkflowMinimumClientVersionString: "900",
  // Red, with the aperture glyph.
  WFWorkflowIcon: { WFWorkflowIconStartColor: 4282601983, WFWorkflowIconGlyphNumber: 61461 },
  WFWorkflowTypes: ["ActionExtension"],
  // Everything, as "Receive Any input" does. Apps share posts in different
  // forms, and input of a type not listed here is dropped, which the shortcut
  // would then mistake for being run with no input.
  WFWorkflowInputContentItemClasses: [
    "WFAppContentItem",
    "WFAppStoreAppContentItem",
    "WFArticleContentItem",
    "WFContactContentItem",
    "WFDateContentItem",
    "WFEmailAddressContentItem",
    "WFFolderContentItem",
    "WFGenericFileContentItem",
    "WFImageContentItem",
    "WFiTunesProductContentItem",
    "WFLocationContentItem",
    "WFDCMapsLinkContentItem",
    "WFAVAssetContentItem",
    "WFPDFContentItem",
    "WFPhoneNumberContentItem",
    "WFRichTextContentItem",
    "WFSafariWebPageContentItem",
    "WFStringContentItem",
    "WFURLContentItem",
  ],
  // Run from the Home Screen, a widget, Siri or the Action button, it reads a
  // copied link instead of asking for the Share sheet.
  WFWorkflowNoInputBehavior: {
    Name: "WFWorkflowNoInputBehaviorGetClipboard",
    Parameters: {},
  },
  WFWorkflowHasShortcutInputVariables: true,
  // Only actions and conditions the first, Reddit-only version already used,
  // since "Get URLs from Input" lost a link shared from the X app.
  WFWorkflowActions: [
    // Edited by hand in the Shortcuts app. The key comes from Settings on the site.
    action("dictionary", {
      UUID: settings,
      WFItems: dictionaryField([
        booleanItem("Express Mode", false),
        textItem("Shortcut key", textOf("")),
        textItem("Style code", textOf("")),
      ]),
    }),

    // Asks the site for the newest version. Being offline or the site being
    // down stops the shortcut here, as it would a few steps later anyway.
    action("downloadurl", { UUID: latest, WFURL: `${origin}/shortcut.json` }),
    // Every If in this shortcut checks text with "contains", the one condition
    // that has worked on iOS here: "is greater than" and "is not" on the version
    // both stopped with "choose a value for each parameter". So the version is
    // matched in the downloaded text instead. A page without it, such as a
    // site with no shortcut.json, doesn't match and asks for no update.
    action("text.replace", {
      UUID: latestVersion,
      WFInput: text(output(latest, "Contents of URL")),
      WFReplaceTextRegularExpression: true,
      WFReplaceTextFind: `^[\\s\\S]*\\bversion"?\\s*:\\s*"?(?!${SHORTCUT_VERSION}(?!\\d))\\d+[\\s\\S]*$`,
      WFReplaceTextReplace: UPDATE_AVAILABLE,
    }),
    ifContains(isOutdated, output(latestVersion, "Updated Text"), UPDATE_AVAILABLE),
    action("choosefrommenu", {
      GroupingIdentifier: updateMenu,
      WFControlFlowMode: MENU_START,
      WFMenuPrompt: "A new version of the Threadshot shortcut is available.",
      WFMenuItems: ["Update", "Not now"],
    }),
    action("choosefrommenu", {
      GroupingIdentifier: updateMenu,
      WFControlFlowMode: MENU_ITEM,
      WFMenuItemTitle: "Update",
    }),
    // Opening the file offers to add it, and iOS asks whether to replace the
    // old copy. This run stops rather than carry on with the old one.
    action("openurl", { WFInput: textOf(`${origin}/threadshot.shortcut`), Show: true }),
    action("exit"),
    action("choosefrommenu", {
      GroupingIdentifier: updateMenu,
      WFControlFlowMode: MENU_ITEM,
      WFMenuItemTitle: "Not now",
    }),
    action("choosefrommenu", { GroupingIdentifier: updateMenu, WFControlFlowMode: MENU_END }),
    conditional(isOutdated, END_IF),

    action("getitemtype", { UUID: inputType, WFInput: attachment(shortcutInput) }),

    // A switch reads as Yes, 1 or true depending on the iOS version, and every
    // If here checks text with "contains", so it becomes fixed text first.
    action("text.replace", {
      UUID: expressFlag,
      WFInput: textOf(setting("Express Mode")),
      WFReplaceTextRegularExpression: true,
      WFReplaceTextCaseSensitive: false,
      WFReplaceTextFind: "^\\s*(?:1|yes|true|on)\\s*$",
      WFReplaceTextReplace: EXPRESS_ON,
    }),
    ifContains(isExpress, output(expressFlag, "Updated Text"), EXPRESS_ON),

    ifContains(expressSafari, output(inputType, "Type"), "Safari"),
    action("runjavascriptonwebpage", {
      UUID: expressResult,
      WFInput: attachment(shortcutInput),
      WFJavaScript: pageScript(true),
    }),
    ifContains(expressSendable, output(expressResult, "JavaScript Result"), "threadshot-"),
    ...setExpressInput(expressPageInput, text(output(expressResult, "JavaScript Result"))),
    conditional(expressSendable, OTHERWISE),
    action("showresult", { Text: text(output(expressResult, "JavaScript Result")) }),
    action("exit"),
    conditional(expressSendable, END_IF),
    conditional(expressSafari, OTHERWISE),

    // Extract a link first so non-URL clipboard text never triggers url.expand
    // or leaves the device in Express Mode.
    ...extractHttpUrl(extractedUrl, urlPresent, shortcutInput),
    conditional(hasExpressUrl, IF, {
      WFCondition: HAS_ANY_VALUE,
      WFInput: variable(output(urlPresent, "Updated Text")),
    }),
    action("url.expand", { UUID: expanded, URL: text(output(urlPresent, "Updated Text")) }),
    // The server checks both expanded and original URLs in case a redirect hits a login wall.
    action("gettext", {
      UUID: expressText,
      WFTextActionText: textOf(output(expanded, "Expanded URL"), " ", output(urlPresent, "Updated Text")),
    }),
    toXEditor(expressX, output(expressText, "Text")),
    ifContains(isExpressX, output(expressX, "Updated Text"), X_EDITOR),
    ...setExpressInput(expressLinkInput, text(output(expressText, "Text"))),
    conditional(isExpressX, OTHERWISE),
    ifContains(isExpressReddit, output(expanded, "Expanded URL"), "reddit.com"),
    action("text.replace", {
      UUID: expressSafariUrl,
      WFInput: text(output(expanded, "Expanded URL")),
      WFReplaceTextRegularExpression: true,
      WFReplaceTextFind: "^https://",
      WFReplaceTextReplace: "x-safari-https://",
    }),
    alert(...REDDIT_IN_SAFARI),
    action("openurl", { WFInput: attachment(output(expressSafariUrl, "Updated Text")), Show: true }),
    action("exit"),
    conditional(isExpressReddit, OTHERWISE),
    ...setExpressInput(expressOtherInput, text(output(expressText, "Text"))),
    conditional(isExpressReddit, END_IF),
    conditional(isExpressX, END_IF),
    conditional(hasExpressUrl, OTHERWISE),
    alert(...NO_POST_LINK),
    action("exit"),
    conditional(hasExpressUrl, END_IF),
    conditional(expressSafari, END_IF),

    action("downloadurl", {
      UUID: rendered,
      WFURL: `${origin}/api/express`,
      WFHTTPMethod: "POST",
      ShowHeaders: true,
      WFHTTPHeaders: dictionaryField([
        textItem("Authorization", textOf("Bearer ", setting("Shortcut key"))),
      ]),
      WFHTTPBodyType: "JSON",
      WFJSONValues: dictionaryField([
        textItem("input", textOf(expressInput)),
        textItem("style", textOf(setting("Style code"))),
      ]),
    }),
    // Problems come back as plain text, the image as a PNG.
    action("getitemtype", { UUID: renderedType, WFInput: attachment(output(rendered, "Contents of URL")) }),
    ifContains(isRenderedText, output(renderedType, "Type"), "Text"),
    action("showresult", { Text: text(output(rendered, "Contents of URL")) }),
    conditional(isRenderedText, OTHERWISE),
    // Shared as a file, the PNG brings its name along, and Messages types it
    // into the message. As an image it doesn't.
    action("detect.images", { UUID: renderedImage, WFInput: attachment(output(rendered, "Contents of URL")) }),
    action("share", { WFInput: attachment(output(renderedImage, "Images")) }),
    conditional(isRenderedText, END_IF),
    action("exit"),
    conditional(isExpress, END_IF),

    ifContains(source, output(inputType, "Type"), "Safari"),
    action("runjavascriptonwebpage", {
      UUID: result,
      WFInput: attachment(shortcutInput),
      WFJavaScript: pageScript(false),
    }),
    conditional(problem, IF, {
      WFCondition: HAS_ANY_VALUE,
      WFInput: variable(output(result, "JavaScript Result")),
    }),
    action("showresult", { Text: text(output(result, "JavaScript Result")) }),
    conditional(problem, END_IF),
    conditional(source, OTHERWISE),

    ...extractHttpUrl(nonExpressExtracted, nonExpressUrl, shortcutInput),
    conditional(hasOpenUrl, IF, {
      WFCondition: HAS_ANY_VALUE,
      WFInput: variable(output(nonExpressUrl, "Updated Text")),
    }),
    // t.co and other short links only show where they go once followed.
    action("url.expand", { UUID: nonExpressExpanded, URL: text(output(nonExpressUrl, "Updated Text")) }),
    toXEditor(expandedX, output(nonExpressExpanded, "Expanded URL")),
    ifContains(isExpandedX, output(expandedX, "Updated Text"), X_EDITOR),
    action("openurl", { WFInput: attachment(output(expandedX, "Updated Text")), Show: true }),
    conditional(isExpandedX, OTHERWISE),

    // X may send the shortcut's own request somewhere else, such as a login
    // page, so the link as it arrived is checked too.
    toXEditor(directX, output(nonExpressUrl, "Updated Text")),
    ifContains(isDirectX, output(directX, "Updated Text"), X_EDITOR),
    action("openurl", { WFInput: attachment(output(directX, "Updated Text")), Show: true }),
    conditional(isDirectX, OTHERWISE),

    ifContains(isReddit, output(nonExpressExpanded, "Expanded URL"), "reddit.com"),
    // A plain https link to Reddit would bounce straight back to the Reddit app.
    action("text.replace", {
      UUID: safariUrl,
      WFInput: text(output(nonExpressExpanded, "Expanded URL")),
      WFReplaceTextRegularExpression: true,
      WFReplaceTextFind: "^https://",
      WFReplaceTextReplace: "x-safari-https://",
    }),
    alert(...REDDIT_IN_SAFARI),
    action("openurl", { WFInput: attachment(output(safariUrl, "Updated Text")), Show: true }),
    conditional(isReddit, OTHERWISE),
    // Pass both expanded and original URLs to /open in case a redirect hits a login wall.
    action("urlencode", {
      UUID: nonExpressEncodedExpanded,
      WFEncodeMode: "Encode",
      WFInput: text(output(nonExpressExpanded, "Expanded URL")),
    }),
    action("urlencode", {
      UUID: nonExpressEncodedOriginal,
      WFEncodeMode: "Encode",
      WFInput: text(output(nonExpressUrl, "Updated Text")),
    }),
    action("openurl", {
      WFInput: textOf(
        `${origin}/open?url=`,
        output(nonExpressEncodedExpanded, "URL Encoded Text"),
        "&text=",
        output(nonExpressEncodedOriginal, "URL Encoded Text")
      ),
      Show: true,
    }),
    conditional(isReddit, END_IF),

    conditional(isDirectX, END_IF),
    conditional(isExpandedX, END_IF),
    conditional(hasOpenUrl, OTHERWISE),
    alert(...NO_POST_LINK),
    conditional(hasOpenUrl, END_IF),
    conditional(source, END_IF),
  ],
};

if (isMain) {
  const scratch = mkdtempSync(join(tmpdir(), "threadshot-shortcut-"));
  try {
    const json = join(scratch, "workflow.json");
    const unsigned = join(scratch, "unsigned.shortcut");
    writeFileSync(json, JSON.stringify(workflow));
    execFileSync("plutil", ["-convert", "binary1", "-o", unsigned, json]);
    execFileSync("shortcuts", ["sign", "--mode", "anyone", "--input", unsigned, "--output", outputPath]);
    writeFileSync(
      join(dirname(outputPath), "shortcut.json"),
      // A string, as the shortcut matches it in text.
      JSON.stringify({ version: String(SHORTCUT_VERSION) }) + "\n"
    );
  } finally {
    rmSync(scratch, { recursive: true });
  }
  console.log(`Wrote ${outputPath} for ${origin}`);
}
