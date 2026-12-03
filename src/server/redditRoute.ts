import type { APIRoute } from "astro";

import { limitVisitor } from "./edge";
import { CredentialsError, parseCredentials, type RedditCredentials } from "./reddit";
import { isSameOrigin } from "./sameOrigin";

export const reply = (body: unknown, status = 200, headers?: HeadersInit) =>
  Response.json(body, { status, headers });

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

    let body: Record<string, unknown> | null;
    try {
      body = await request.json();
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
      return reply({ error: (error as Error).message }, 502);
    }
  };
