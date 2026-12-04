// The release in package.json, not the per-commit site version.
export const APP_VERSION = "3.0.0";

// Workers send no User-Agent of their own, and several APIs refuse requests
// without one. FxTwitter asks for one that names the app.
export const JSON_HEADERS = {
  Accept: "application/json",
  "User-Agent": `threadshot/${APP_VERSION} (+https://threadshot.app)`,
};

// A site the post comes from refused or failed, with the status to answer
// with and a message the visitor can act on. No parameter property: the
// tests run this file through Node's type stripping, which rejects them.
export class UpstreamError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
