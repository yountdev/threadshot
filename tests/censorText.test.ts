import assert from "node:assert/strict";
import { test } from "node:test";

import { applyCensoring, redactedHtml, safeRedactStyle } from "../src/lib/censorText.ts";

test("does not inject redaction spans inside HTML tag attributes", () => {
  const html =
    '<p><a title="u/alice r/sub @bob" href="https://example.com/r/sub">u/alice in r/sub with @bob</a></p>';
  const redacted = applyCensoring(html, {
    usernames: true,
    subreddits: true,
    handles: true,
    style: "box",
  });
  assert.ok(redacted.startsWith('<p><a title="u/alice r/sub @bob" href="https://example.com/r/sub">'));
  assert.ok(!redacted.includes("u/alice in"));
  assert.ok(!redacted.includes("with @bob"));
  assert.ok(redacted.includes("u/<span"));
  assert.ok(redacted.includes("r/<span"));
  assert.ok(redacted.includes("@<span"));
});

test("handles > inside quoted attributes without corrupting markup", () => {
  const html = '<span title="a > u/alice">hello u/alice</span>';
  const redacted = applyCensoring(html, {
    usernames: true,
    subreddits: false,
    style: "box",
  });
  assert.equal(
    redacted,
    '<span title="a > u/alice">hello u/<span class="redacted" data-style="box">xxxxx</span></span>'
  );
});

test("rejects invalid redact styles and falls back to box", () => {
  const injected = '" onclick="alert(1)';
  assert.equal(safeRedactStyle(injected), "box");
  const span = redactedHtml("alice", injected as never);
  assert.ok(span.includes('data-style="box"'));
  assert.ok(!span.includes("onclick"));
  const body = applyCensoring("<p>u/alice</p>", {
    usernames: true,
    subreddits: false,
    style: injected as never,
  });
  assert.ok(body.includes('data-style="box"'));
  assert.ok(!body.includes("onclick"));
});

test("applies box, scribble, and hide styles across usernames, subreddits, and handles", () => {
  const sample = "<p>u/alice r/cats @bob@mastodon.social</p>";
  const boxed = applyCensoring(sample, {
    usernames: true,
    subreddits: true,
    handles: true,
    style: "box",
  });
  assert.ok(boxed.includes('data-style="box">xxxxx</span>'));
  assert.ok(boxed.includes('data-style="box">xxxx</span>'));
  assert.ok(!boxed.includes("alice"));
  assert.ok(!boxed.includes("cats"));
  assert.ok(!boxed.includes("bob"));

  const scribbled = applyCensoring(sample, {
    usernames: true,
    subreddits: true,
    handles: true,
    style: "scribble",
  });
  assert.ok(scribbled.includes('data-style="scribble">'));
  assert.ok(scribbled.includes("<svg "));
  assert.ok(!scribbled.includes("alice"));

  const hidden = applyCensoring(sample, {
    usernames: true,
    subreddits: true,
    handles: true,
    style: "hide",
  });
  assert.equal(hidden, "<p>  </p>");
});

test("redacts hyphenated, dotted, and long Mastodon handles without redacting email addresses", () => {
  const longLocal = "a".repeat(36);
  const sample = `<p>Hi @foo-bar@mastodon.social, @first.last@mastodon.social, @${longLocal}@mastodon.social, @pg, and email user@example.com or first.last@example.com</p>`;
  const redacted = applyCensoring(sample, {
    usernames: true,
    subreddits: false,
    handles: true,
    style: "box",
  });

  for (const leaked of ["foo-bar", "first.last@mastodon", "mastodon.social", longLocal, "@pg"]) {
    assert.ok(!redacted.includes(leaked), `${leaked} leaked into: ${redacted}`);
  }
  assert.ok(redacted.includes("user@example.com"));
  assert.ok(redacted.includes("first.last@example.com"));
});
