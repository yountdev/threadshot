// Workers send no User-Agent of their own, and several APIs refuse requests
// without one. FxTwitter asks for one that names the app.
export const JSON_HEADERS = {
  Accept: "application/json",
  "User-Agent": "threadshot/2.0 (+https://threadshot.app)",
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
