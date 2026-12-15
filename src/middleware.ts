import { defineMiddleware } from "astro:middleware";

const applyHeaders = (headers: Headers) => {
  if (!headers.has("X-Content-Type-Options")) {
    headers.set("X-Content-Type-Options", "nosniff");
  }
  if (!headers.has("Referrer-Policy")) {
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  }
  if (!headers.has("X-Frame-Options")) {
    headers.set("X-Frame-Options", "DENY");
  }
  if (!headers.has("Content-Security-Policy")) {
    headers.set("Content-Security-Policy", "frame-ancestors 'none'");
  }
};

export const onRequest = defineMiddleware(async (_context, next) => {
  const response = await next();
  try {
    applyHeaders(response.headers);
    return response;
  } catch {
    const headers = new Headers(response.headers);
    applyHeaders(headers);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
});
