// Workers send no User-Agent of their own, and several APIs refuse requests
// without one. FxTwitter asks for one that names the app.
export const JSON_HEADERS = {
  Accept: "application/json",
  "User-Agent": "threadshot/2.0 (+https://threadshot.app)",
};
