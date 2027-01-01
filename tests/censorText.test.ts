import { withDom } from "./helpers/dom.ts";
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

test("returns original HTML unchanged when all redaction options are disabled", () => {
  const html = "<p>u/alice r/cats @bob</p>";
  assert.equal(
    applyCensoring(html, {
      usernames: false,
      subreddits: false,
      handles: false,
      style: "box",
    }),
    html
  );
});

test("DOM mode applies box, scribble, and hide styles and tears down globals", async () => {
  assert.equal(typeof document, "undefined");

  await withDom((win) => {
    assert.equal(typeof document, "object");
    const sample = "<p>Hello u/alice, visit r/cats and @bob@mastodon.social!</p>";

    const boxed = applyCensoring(sample, {
      usernames: true,
      subreddits: true,
      handles: true,
      style: "box",
    });
    assert.equal(
      boxed,
      '<p>Hello u/<span class="redacted" data-style="box">xxxxx</span>, visit ' +
        'r/<span class="redacted" data-style="box">xxxx</span> and ' +
        '@<span class="redacted" data-style="box">xxxxxxxxxxxxxxxxxxx</span>!</p>'
    );

    const scribbled = applyCensoring(sample, {
      usernames: true,
      subreddits: true,
      handles: true,
      style: "scribble",
    });
    const container = win.document.createElement("div");
    container.innerHTML = scribbled;
    const spans = [...container.querySelectorAll("span.redacted")];
    assert.equal(spans.length, 3);
    for (const span of spans) {
      assert.equal(span.getAttribute("data-style"), "scribble");
      const svg = span.querySelector("svg");
      assert.ok(svg, "expected scribble span to contain an <svg>");
      assert.equal(svg.namespaceURI, "http://www.w3.org/2000/svg");
      assert.equal(svg.getAttribute("aria-hidden"), "true");
      assert.equal(svg.getAttribute("preserveAspectRatio"), "none");
      assert.match(svg.getAttribute("viewBox") ?? "", /^0 0 \d+ 12$/);
      const path = svg.querySelector("path");
      assert.ok(path, "expected scribble <svg> to contain a <path>");
      assert.equal(path.namespaceURI, "http://www.w3.org/2000/svg");
      assert.match(path.getAttribute("d") ?? "", /^M[\d.-]+ [\d.-]+(?:Q[\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+)+$/);
    }
    assert.ok(!scribbled.includes("alice"));
    assert.ok(!scribbled.includes("cats"));
    assert.ok(!scribbled.includes("bob"));

    const hidden = applyCensoring(sample, {
      usernames: true,
      subreddits: true,
      handles: true,
      style: "hide",
    });
    assert.equal(hidden, "<p>Hello , visit  and !</p>");
  });

  assert.equal(typeof document, "undefined");
  assert.equal(typeof window, "undefined");
  assert.equal(typeof NodeFilter, "undefined");
});

test("DOM mode preserves text inside style, script, svg, and .redacted ancestors", async () => {
  const html = [
    '<style>.note::after { content: "u/alice r/cats @bob"; }</style>',
    '<script>const author = "u/alice r/cats @bob";</script>',
    '<svg viewBox="0 0 100 20"><text>u/alice r/cats @bob</text></svg>',
    '<span class="redacted" data-style="box"><span>u/alice</span> r/cats @bob</span>',
    "<p>Visible u/alice in r/cats with @bob</p>",
  ].join("");

  const redacted = await withDom(() =>
    applyCensoring(html, {
      usernames: true,
      subreddits: true,
      handles: true,
      style: "box",
    })
  );

  assert.ok(
    redacted.includes('<style>.note::after { content: "u/alice r/cats @bob"; }</style>')
  );
  assert.ok(
    redacted.includes('<script>const author = "u/alice r/cats @bob";</script>')
  );
  assert.ok(
    redacted.includes('<svg viewBox="0 0 100 20"><text>u/alice r/cats @bob</text></svg>')
  );
  assert.ok(
    redacted.includes(
      '<span class="redacted" data-style="box"><span>u/alice</span> r/cats @bob</span>'
    )
  );
  assert.ok(
    redacted.includes(
      '<p>Visible u/<span class="redacted" data-style="box">xxxxx</span> in ' +
        'r/<span class="redacted" data-style="box">xxxx</span> with ' +
        '@<span class="redacted" data-style="box">xxx</span></p>'
    )
  );
});

test("non-DOM fallback preserves text inside style, script, svg, and .redacted elements", () => {
  assert.equal(typeof document, "undefined");
  const html = [
    '<style>.note::after { content: "u/alice r/cats @bob"; }</style>',
    '<script>const author = "u/alice r/cats @bob";</script>',
    '<svg viewBox="0 0 100 20"><text>u/alice r/cats @bob</text><path d="M0 0"/></svg>',
    '<span class="foo redacted bar"><span>u/alice</span><br>r/cats @bob</span>',
    '<p data-class="redacted" title=\'class="redacted"\'>Visible u/alice in r/cats with @bob</p>',
  ].join("");

  const redacted = applyCensoring(html, {
    usernames: true,
    subreddits: true,
    handles: true,
    style: "box",
  });

  assert.ok(
    redacted.includes('<style>.note::after { content: "u/alice r/cats @bob"; }</style>')
  );
  assert.ok(
    redacted.includes('<script>const author = "u/alice r/cats @bob";</script>')
  );
  assert.ok(
    redacted.includes(
      '<svg viewBox="0 0 100 20"><text>u/alice r/cats @bob</text><path d="M0 0"/></svg>'
    )
  );
  assert.ok(
    redacted.includes(
      '<span class="foo redacted bar"><span>u/alice</span><br>r/cats @bob</span>'
    )
  );
  assert.ok(
    redacted.includes(
      '<p data-class="redacted" title=\'class="redacted"\'>Visible u/<span class="redacted" data-style="box">xxxxx</span> in ' +
        'r/<span class="redacted" data-style="box">xxxx</span> with ' +
        '@<span class="redacted" data-style="box">xxx</span></p>'
    )
  );
});

const normalizeSelfClosingSvg = (html: string) =>
  html.replace(/<path([^>]*?)\/>/g, "<path$1></path>");

test("DOM mode and non-DOM fallback produce identical outcomes on protected elements and multi-pattern inputs", async () => {
  assert.equal(typeof document, "undefined");

  const cases = [
    "<p>u/alice and /user/charlie posted in r/cats with @bob and @dave.bsky.social</p>",
    '<style>body { content: "u/alice r/cats @bob"; }</style>' +
      '<script>const msg = "u/alice r/cats @bob";</script>' +
      '<svg><text>u/alice r/cats @bob</text></svg>' +
      '<div class="wrapper redacted"><span>u/alice</span> r/cats @bob</div>' +
      "<p>Outside u/alice r/cats @bob menu/not-a-user email@example.com</p>",
    "<p>u/alice u/bob r/news r/tech @carol@mastodon.social</p>",
  ];

  const styles = ["box", "scribble", "hide"] as const;

  for (const style of styles) {
    for (const input of cases) {
      const options = {
        usernames: true,
        subreddits: true,
        handles: true,
        style,
      };
      const nodeResult = applyCensoring(input, options);
      const domResult = await withDom(() => applyCensoring(input, options));

      assert.equal(
        normalizeSelfClosingSvg(nodeResult),
        domResult,
        `mismatch for style=${style} on input=${input}`
      );
    }
  }

  assert.equal(typeof document, "undefined");
});
