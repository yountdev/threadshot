import assert from "node:assert/strict";
import { test } from "node:test";

import { carriesText, pasteActionFor, textOfDrop } from "../src/lib/pasteAnywhere.ts";

const home = { host: "threadshot.app", pathname: "/", search: "" };
const editing = (search: string) => ({ host: "threadshot.app", pathname: "/generate", search });

test("a post link asks to open from any page that is not editing a post", () => {
  for (const place of [home, { ...home, pathname: "/history" }, editing("")]) {
    assert.deepEqual(pasteActionFor("https://x.com/jack/status/20", place), {
      kind: "confirm",
      target: { platform: "x", path: "/generate?x=20" },
      isReplacing: false,
    });
  }
  assert.deepEqual(
    pasteActionFor("look https://www.reddit.com/r/pics/comments/abc/title/ ok", home),
    {
      kind: "confirm",
      target: { platform: "reddit", path: "/generate?sub=pics&postId=abc" },
      isReplacing: false,
    }
  );
});

test("empty pastes do nothing and other text is not a link", () => {
  assert.equal(pasteActionFor("  ", home), null);
  assert.deepEqual(pasteActionFor("hello there", home), { kind: "not-a-link" });
  assert.deepEqual(pasteActionFor("https://example.com/a", home), { kind: "not-a-link" });
});

test("the editor asks before replacing its post", () => {
  assert.deepEqual(pasteActionFor("https://x.com/a/status/21", editing("?x=20")), {
    kind: "confirm",
    target: { platform: "x", path: "/generate?x=21" },
    isReplacing: true,
  });
  assert.deepEqual(pasteActionFor("https://x.com/a/status/20", editing("?sample=x")), {
    kind: "confirm",
    target: { platform: "x", path: "/generate?x=20" },
    isReplacing: true,
  });
  assert.deepEqual(
    pasteActionFor("https://www.reddit.com/r/pics/comments/abc/", editing("?x=20")),
    {
      kind: "confirm",
      target: { platform: "reddit", path: "/generate?sub=pics&postId=abc" },
      isReplacing: true,
    }
  );
});

test("the post already open is recognized", () => {
  assert.deepEqual(pasteActionFor("https://x.com/b/status/20?s=46", editing("?x=20")), {
    kind: "same",
  });
  assert.equal(
    pasteActionFor(
      "https://www.reddit.com/r/pics/comments/abc/title/",
      editing("?sub=pics&postId=abc")
    )?.kind,
    "same"
  );
});

test("drags with text or links are accepted, files are not", () => {
  assert.equal(carriesText(["text/uri-list", "text/plain"]), true);
  assert.equal(carriesText(["text/plain"]), true);
  assert.equal(carriesText(["Files"]), false);
});

test("drop text puts the links first and skips uri-list comments", () => {
  const data: Record<string, string> = {
    "text/uri-list": "# comment\r\nhttps://x.com/a/status/1\r\nhttps://x.com/a/status/2",
    "text/plain": "a post",
  };
  assert.equal(
    textOfDrop((type) => data[type] ?? ""),
    "https://x.com/a/status/1 https://x.com/a/status/2 a post"
  );
  assert.equal(textOfDrop(() => ""), "");
});
