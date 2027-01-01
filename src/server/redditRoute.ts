import type { APIRoute } from "astro";

import { limitVisitor } from "./edge.ts";
import { readLimitedBody } from "./img.ts";
import { CredentialsError, explainStatus, parseCredentials, type RedditCredentials } from "./reddit.ts";
import { isSameOrigin } from "./sameOrigin.ts";
import { UpstreamError } from "./upstream.ts";

export const reply = (body: unknown, status = 200, headers?: HeadersInit) => {
  const merged = new Headers(headers);
  if (!merged.has("Cache-Control")) {
    merged.set("Cache-Control", "no-store");
  }
  return Response.json(body, { status, headers: merged });
};

// POST, not GET, so the visitor's credentials travel in the body and never end
// up in a URL, an access log or the browser history.
export const redditRoute =
  <T>(
    parse: (body: Record<string, unknown>) => T | null,
    run: (target: T, credentials: RedditCredentials) => Promise<Response>
  ): APIRoute =>
  async (context) => {
    const { request, url } = context;
    if (!isSameOrigin(request, url)) {
      return reply({ error: "Cross-site requests are not allowed." }, 403);
    }
    const retryAfter = await limitVisitor("REDDIT_API_LIMIT", context);
    if (retryAfter) {
      return reply(
        { error: "Too many Reddit requests at once. Wait a minute and try again." },
        429,
        { "Retry-After": String(retryAfter) }
      );
    }

    const bytes = await readLimitedBody(request, 64 * 1024).catch(() => null);
    if (bytes === null) {
      return reply({ error: "Request too large" }, 413);
    }
    let body: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(new TextDecoder().decode(bytes));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      return reply({ error: "Invalid request" }, 400);
    }
    if (body === null) {
      return reply({ error: "Invalid request" }, 400);
    }

    const target = parse(body);
    if (target === null) {
      return reply({ error: "Invalid parameters" }, 400);
    }

    try {
      return await run(target, parseCredentials(body.credentials));
    } catch (error) {
      if (error instanceof CredentialsError) {
        return reply({ error: error.message, code: "credentials" }, 401);
      }
      if (error instanceof UpstreamError) {
        const status = error.status === 429 ? 429 : error.status === 404 ? 404 : 502;
        return reply({ error: explainStatus(error.status) }, status);
      }
      return reply({ error: (error as Error).message }, 502);
    }
  };
