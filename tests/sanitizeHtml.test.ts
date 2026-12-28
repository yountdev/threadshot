import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { installDom, type DomEnvironment } from "./helpers/dom.ts";

let dom: DomEnvironment;
let sanitizeHtml: (html: string) => string;

before(async () => {
  dom = installDom();
  ({ sanitizeHtml } = await import("../src/lib/sanitizeHtml.ts"));
});

after(async () => {
  await dom.cleanup();
  assert.equal(typeof document, "undefined");
});

test("preserves every allowed markdown and table tag", () => {
  const input = [
    "<div>",
    "<h1>H1</h1><h2>H2</h2><h3>H3</h3><h4>H4</h4><h5>H5</h5><h6>H6</h6>",
    "<p>Text with <a>link</a>, <strong>bold</strong>, <em>italic</em>, <del>strike</del>, ",
    "<span>span</span>, <code>code</code>, <sub>sub</sub>, <sup>sup</sup><br>break</p>",
    "<blockquote><p>Quote</p></blockquote>",
    "<pre><code>const x = 1;</code></pre>",
    "<hr>",
    "<ul><li>bullet</li></ul>",
    "<ol><li>numbered</li></ol>",
    "<table><thead><tr><th>Head</th></tr></thead><tbody><tr><td>Cell</td></tr></tbody></table>",
    "</div>",
  ].join("");

  const output = sanitizeHtml(input);
  const allowedTags = [
    "a",
    "blockquote",
    "br",
    "code",
    "del",
    "div",
    "em",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "li",
    "ol",
    "p",
    "pre",
    "span",
    "strong",
    "sub",
    "sup",
    "table",
    "tbody",
    "td",
    "th",
    "thead",
    "tr",
    "ul",
  ];

  for (const tag of allowedTags) {
    assert.ok(
      output.includes(`<${tag}>`) || output.includes(`<${tag} `),
      `expected allowed tag <${tag}> to be preserved in: ${output}`
    );
  }
});

test("strips all attributes, event handlers, and CSS classes via ALLOWED_ATTR: []", () => {
  const input =
    '<div class="bg-red-500 fixed inset-0" id="fake-ui" style="z-index:9999" role="dialog" onclick="alert(1)">' +
    '<p title="tip" onmouseover="evil()">Hello ' +
    '<a href="https://example.com" target="_blank" rel="noopener" class="underline">world</a>' +
    "</p></div>";

  const output = sanitizeHtml(input);
  assert.equal(output, "<div><p>Hello <a>world</a></p></div>");
  assert.ok(!output.includes("class="));
  assert.ok(!output.includes("id="));
  assert.ok(!output.includes("style="));
  assert.ok(!output.includes("role="));
  assert.ok(!output.includes("onclick"));
  assert.ok(!output.includes("onmouseover"));
  assert.ok(!output.includes("href="));
  assert.ok(!output.includes("title="));
});

test("blocks XSS payloads in Reddit comment and submission HTML", () => {
  const redditHtml =
    '<div class="md"><p>Check this out</p>' +
    "<script>alert('reddit-xss')</script>" +
    '<img src="x" onerror="fetch(\'https://evil.example\')">' +
    '<a href="javascript:alert(1)" class="reddit-link">click me</a>' +
    '<iframe src="https://evil.example/embed"></iframe>' +
    "</div>";

  const output = sanitizeHtml(redditHtml);
  assert.equal(output, "<div><p>Check this out</p><a>click me</a></div>");
  assert.ok(!output.includes("<script"));
  assert.ok(!output.includes("<img"));
  assert.ok(!output.includes("<iframe"));
  assert.ok(!output.includes("javascript:"));
  assert.ok(!output.includes("onerror"));
});

test("blocks XSS payloads in X post, community note, and translation HTML", () => {
  const xPostHtml =
    '<p class="tweet">Breaking <span class="mention" onclick="steal()">@alice</span> ' +
    '<svg onload="alert(1)"><path d="M0 0"/></svg>' +
    '<a href="javascript:void(0)">read more</a></p>';
  const communityNoteHtml =
    '<p>Readers added context: <iframe srcdoc="<script>alert(1)</script>"></iframe>' +
    '<a href="https://example.com">source</a></p>';
  const translationHtml =
    '<p>Translated text <img src="invalid" onerror="alert(2)"><strong>important</strong></p>';

  const cleanedPost = sanitizeHtml(xPostHtml);
  assert.equal(
    cleanedPost,
    "<p>Breaking <span>@alice</span> <a>read more</a></p>"
  );
  assert.ok(!cleanedPost.includes("<svg"));
  assert.ok(!cleanedPost.includes("onload"));
  assert.ok(!cleanedPost.includes("onclick"));
  assert.ok(!cleanedPost.includes("javascript:"));

  const cleanedNote = sanitizeHtml(communityNoteHtml);
  assert.equal(cleanedNote, "<p>Readers added context: <a>source</a></p>");
  assert.ok(!cleanedNote.includes("<iframe"));
  assert.ok(!cleanedNote.includes("<script"));

  const cleanedTranslation = sanitizeHtml(translationHtml);
  assert.equal(
    cleanedTranslation,
    "<p>Translated text <strong>important</strong></p>"
  );
  assert.ok(!cleanedTranslation.includes("<img"));
  assert.ok(!cleanedTranslation.includes("onerror"));
});

test("blocks XSS payloads in Hacker News comment and story HTML", () => {
  const hnHtml =
    '<p>Interesting benchmark<p><pre><code>fn main() {}</code></pre>' +
    '<script type="text/javascript">document.cookie</script>' +
    '<a href="javascript:alert(document.domain)" rel="nofollow">link</a>' +
    '<svg><animate onbegin="alert(1)" attributeName="x" dur="1s"/></svg>';

  const output = sanitizeHtml(hnHtml);
  assert.ok(output.includes("<p>Interesting benchmark</p>"));
  assert.ok(output.includes("<pre><code>fn main() {}</code></pre>"));
  assert.ok(output.includes("<a>link</a>"));
  assert.ok(!output.includes("<script"));
  assert.ok(!output.includes("<svg"));
  assert.ok(!output.includes("javascript:"));
  assert.ok(!output.includes("onbegin"));
});

test("blocks XSS payloads in selected body snippet HTML", () => {
  const snippetHtml =
    '<p>…selected <em class="hl" onclick="pwn()">excerpt</em> ' +
    '<img src="1" onerror="alert(1)">' +
    '<iframe src="javascript:alert(2)"></iframe>' +
    '<svg onload="alert(3)"></svg>…</p>';

  const output = sanitizeHtml(snippetHtml);
  assert.equal(output, "<p>…selected <em>excerpt</em> …</p>");
  assert.ok(!output.includes("<img"));
  assert.ok(!output.includes("<iframe"));
  assert.ok(!output.includes("<svg"));
  assert.ok(!output.includes("onclick"));
  assert.ok(!output.includes("onerror"));
  assert.ok(!output.includes("onload"));
});
