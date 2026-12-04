export type Device = "ios" | "mac-safari" | "android" | "desktop";

export type SendMethod = "shortcut" | "extension" | "bookmark";

// The extension's install script needs this Safari. See extension/README.md.
const MIN_EXTENSION_SAFARI = 27;

export const detectDevice = (): Device => {
  const { maxTouchPoints, userAgent } = navigator;
  // iPads identify as Macs, but Macs have no touch screen.
  const isMac = userAgent.includes("Macintosh") && maxTouchPoints <= 1;
  if (/iPhone|iPad|iPod/.test(userAgent) || (userAgent.includes("Macintosh") && !isMac)) {
    return "ios";
  }
  if (userAgent.includes("Android")) {
    return "android";
  }
  // Chrome, Edge and Firefox on a Mac have no "Version/" token.
  const safari = /Version\/(\d+)[\d.]* Safari\//.exec(userAgent);
  return isMac && safari && Number(safari[1]) >= MIN_EXTENSION_SAFARI
    ? "mac-safari"
    : "desktop";
};

// The first method is the one that fits the device. The Chrome, Edge and
// Firefox extensions are in beta, so the bookmark stays first there.
export const methodsFor = (device: Device): SendMethod[] => {
  switch (device) {
    case "ios":
      return ["shortcut", "extension", "bookmark"];
    case "mac-safari":
      return ["extension", "bookmark", "shortcut"];
    default:
      return ["bookmark", "extension", "shortcut"];
  }
};

// Which extension the Extension option offers. iPhones, iPads and Safari get the
// Safari one, which is installed on a Mac.
export type ExtensionBrowser = "safari" | "chrome" | "edge" | "firefox";

// Checked in order: Edge also says it's Chrome.
const EXTENSION_BROWSERS: [RegExp, ExtensionBrowser][] = [
  [/iPhone|iPad|iPod/, "safari"],
  [/\bEdg\//, "edge"],
  [/\bFirefox\//, "firefox"],
  [/\b(Chrome|Chromium)\//, "chrome"],
];

export const extensionBrowserFor = (userAgent: string): ExtensionBrowser =>
  EXTENSION_BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1] ?? "safari";

// What the one-tap picker lists: the methods in order, with "extension" as this
// browser's own, then the other browsers' extensions last.
export type SendOption = Exclude<SendMethod, "extension"> | ExtensionBrowser;

const LISTED_EXTENSIONS: ExtensionBrowser[] = ["safari", "chrome", "firefox"];

export const optionsFor = (device: Device, browser: ExtensionBrowser): SendOption[] => [
  ...methodsFor(device).map((method) => (method === "extension" ? browser : method)),
  ...LISTED_EXTENSIONS.filter((other) => other !== browser),
];
