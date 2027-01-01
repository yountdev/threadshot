import assert from "node:assert/strict";
import { test } from "node:test";

import {
  LINK_PREFIX,
  NO_POST_LINK,
  pageScript,
  SHORTCUT_VERSION,
  THREAD_PREFIX,
  workflow,
} from "../scripts/build-shortcut.mjs";
import { decodeThread, THREAD_FRAGMENT } from "../src/lib/threadLink.ts";

// Safari's CompressionStream accepts raw ArrayBuffer chunks, whereas Node's
// implementation requires a TypedArray view.
class SafariCompressionStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<BufferSource>;
  constructor(format: CompressionFormat) {
    const inner = new CompressionStream(format);
    this.readable = inner.readable;
    const innerWriter = inner.writable.getWriter();
    this.writable = new WritableStream<BufferSource>({
      write(chunk) {
        return innerWriter.write(
          chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : chunk
        );
      },
      close() {
        return innerWriter.close();
      },
    });
  }
}

const runPageScript = async ({
  isExpress,
  href,
  fetchImpl,
  compressionStream = SafariCompressionStream as unknown as typeof CompressionStream,
}: {
  isExpress: boolean;
  href: string;
  fetchImpl?: typeof fetch;
  compressionStream?: typeof CompressionStream;
}) => {
  const url = new URL(href);
  const location = {
    href: url.href,
    hostname: url.hostname,
    pathname: url.pathname,
    protocol: url.protocol,
  };
  let completed = false;
  let completionValue: unknown;
  const done = new Promise<void>((resolve) => {
    const fn = new Function(
      "location",
      "fetch",
      "CompressionStream",
      "completion",
      pageScript(isExpress, "https://threadshot.app")
    );
    fn(
      location,
      fetchImpl ?? (() => Promise.reject(new Error("Unexpected fetch"))),
      compressionStream,
      (value: unknown) => {
        completed = true;
        completionValue = value;
        resolve();
      }
    );
  });
  await done;
  return { completed, completionValue, locationHref: location.href };
};

test("shortcut version is incremented to 7 and NO_POST_LINK lists all five platforms", () => {
  assert.equal(SHORTCUT_VERSION, 7);
  for (const platform of ["X", "Reddit", "Hacker News", "Bluesky", "Mastodon"]) {
    assert.ok(NO_POST_LINK[1].includes(platform), `expected NO_POST_LINK to mention ${platform}`);
  }
});

test("standard Safari script routes non-Reddit HTTPS pages through /open and rejects non-HTTPS", async () => {
  for (const href of [
    "https://news.ycombinator.com/item?id=12345",
    "https://bsky.app/profile/alice.bsky.social/post/3abc",
    "https://mastodon.social/@alice/112233",
  ]) {
    const result = await runPageScript({ isExpress: false, href });
    assert.equal(result.completionValue, undefined);
    assert.equal(
      result.locationHref,
      `https://threadshot.app/open?url=${encodeURIComponent(href)}`
    );
  }

  const httpResult = await runPageScript({
    isExpress: false,
    href: "http://example.com/post",
  });
  assert.equal(typeof httpResult.completionValue, "string");
  for (const platform of ["X", "Reddit", "Hacker News", "Bluesky", "Mastodon"]) {
    assert.ok(
      String(httpResult.completionValue).includes(platform),
      `expected error message to mention ${platform}`
    );
  }
});

test("standard and Express Safari scripts preserve direct X post handling", async () => {
  const standard = await runPageScript({
    isExpress: false,
    href: "https://x.com/alice/status/987654321",
  });
  assert.equal(standard.completionValue, undefined);
  assert.equal(standard.locationHref, "https://threadshot.app/generate?x=987654321");

  const express = await runPageScript({
    isExpress: true,
    href: "https://x.com/alice/status/987654321",
  });
  assert.equal(
    express.completionValue,
    `${LINK_PREFIX}https://x.com/alice/status/987654321`
  );
});

test("Reddit Safari script fetches sr_detail=1, batches author icons up to 500, ignores failed batches, and encodes { data, users }", async () => {
  const commentChildren = Array.from({ length: 120 }, (_, i) => ({
    kind: "t1",
    data: { id: `c${i}`, author: `user${i}`, author_fullname: `t2_u${i}` },
  }));
  const rawThread = [
    {
      kind: "Listing",
      data: {
        children: [
          {
            kind: "t3",
            data: {
              id: "abc",
              author_fullname: "t2_op",
              sr_detail: {
                community_icon: "https://styles.redditmedia.com/t5_sub/icon.png",
              },
            },
          },
        ],
      },
    },
    { kind: "Listing", data: { children: commentChildren } },
  ];

  const requestedUrls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.startsWith("/r/")) {
      return new Response(JSON.stringify(rawThread), { status: 200 });
    }
    // First batch succeeds; second batch fails with 500 to verify fault tolerance.
    if (requestedUrls.filter((entry) => entry.startsWith("/api/user_data_by_account_ids.json")).length === 1) {
      return new Response(
        JSON.stringify({
          t2_op: { profile_img: "https://styles.redditmedia.com/op.png?a=1&amp;b=2" },
          t2_u0: { icon_img: "https://styles.redditmedia.com/u0.png" },
          t2_empty: { icon_img: "" },
          t2_bad: { profile_img: "javascript:alert(1)" },
        }),
        { status: 200 }
      );
    }
    return new Response("upstream error", { status: 500 });
  }) as typeof fetch;

  const standard = await runPageScript({
    isExpress: false,
    href: "https://www.reddit.com/r/programming/comments/abc/title/",
    fetchImpl,
  });

  assert.equal(standard.completionValue, undefined);
  assert.equal(
    requestedUrls[0],
    "/r/programming/comments/abc/title.json?raw_json=1&context=10000&limit=500&sr_detail=1"
  );
  const avatarRequests = requestedUrls.slice(1);
  assert.equal(avatarRequests.length, 2);
  assert.equal(avatarRequests[0].split("?ids=")[1].split(",").length, 100);
  assert.equal(avatarRequests[1].split("?ids=")[1].split(",").length, 21);

  const prefix = `https://threadshot.app/generate?from=reddit${THREAD_FRAGMENT}`;
  assert.ok(standard.locationHref.startsWith(prefix));
  const decoded = await decodeThread(standard.locationHref.slice(prefix.length));
  assert.deepEqual(decoded.data, rawThread);
  assert.deepEqual(decoded.users, {
    t2_op: "https://styles.redditmedia.com/op.png?a=1&b=2",
    t2_u0: "https://styles.redditmedia.com/u0.png",
  });

  // Express Mode returns threadshot-thread:<encoded> with the same envelope.
  requestedUrls.length = 0;
  const express = await runPageScript({
    isExpress: true,
    href: "https://www.reddit.com/r/programming/comments/abc/title/",
    fetchImpl,
  });
  assert.equal(typeof express.completionValue, "string");
  assert.ok(String(express.completionValue).startsWith(THREAD_PREFIX));
  const expressDecoded = await decodeThread(
    String(express.completionValue).slice(THREAD_PREFIX.length)
  );
  assert.deepEqual(expressDecoded, decoded);
});

test("Reddit Safari script falls back to { data } when adding users exceeds 1,900,000 chars", async () => {
  // Disable CompressionStream so base64url length tracks raw JSON byte length predictably.
  const FailingCompressionStream = class {
    constructor() {
      throw new Error("Compression unavailable");
    }
  } as unknown as typeof CompressionStream;

  const rawThread = [
    {
      kind: "Listing",
      data: { children: [{ kind: "t3", data: { id: "big", author_fullname: "t2_big" } }] },
    },
    { kind: "Listing", data: { children: [] } },
  ];

  // 1,500,000 bytes of ASCII -> ~2,000,000 base64url chars (exceeds 1,900,000).
  const hugeAvatarUrl = `https://styles.redditmedia.com/${"a".repeat(1_500_000)}.png`;
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes(".json?")) {
      return new Response(JSON.stringify(rawThread), { status: 200 });
    }
    return new Response(
      JSON.stringify({ t2_big: { profile_img: hugeAvatarUrl } }),
      { status: 200 }
    );
  }) as typeof fetch;

  const result = await runPageScript({
    isExpress: false,
    href: "https://www.reddit.com/r/programming/comments/big/title/",
    fetchImpl,
    compressionStream: FailingCompressionStream,
  });

  assert.equal(result.completionValue, undefined);
  const prefix = `https://threadshot.app/generate?from=reddit${THREAD_FRAGMENT}`;
  assert.ok(result.locationHref.startsWith(prefix));
  const decoded = await decodeThread(result.locationHref.slice(prefix.length));
  assert.deepEqual(decoded, { data: rawThread, users: {} });
});

test("standard Share Sheet workflow URL-encodes expanded and original URLs to /open for non-X/non-Reddit links", () => {
  const actions = workflow.WFWorkflowActions as Array<{
    WFWorkflowActionIdentifier: string;
    WFWorkflowActionParameters: Record<string, unknown>;
  }>;

  const urlEncodes = actions.filter(
    (entry) => entry.WFWorkflowActionIdentifier === "is.workflow.actions.urlencode"
  );
  assert.equal(urlEncodes.length, 2);

  const openAction = actions.find((entry) => {
    if (entry.WFWorkflowActionIdentifier !== "is.workflow.actions.openurl") {
      return false;
    }
    const wfInput = entry.WFWorkflowActionParameters.WFInput as
      | { Value?: { string?: string } }
      | undefined;
    return wfInput?.Value?.string?.includes("/open?url=") ?? false;
  });
  assert.ok(openAction, "expected an openurl action pointing to /open?url=...&text=...");
  const wfInput = openAction.WFWorkflowActionParameters.WFInput as {
    Value: { string: string; attachmentsByRange: Record<string, { OutputName?: string }> };
  };
  assert.ok(wfInput.Value.string.includes("https://threadshot.app/open?url="));
  assert.ok(wfInput.Value.string.includes("&text="));
  const attachments = Object.values(wfInput.Value.attachmentsByRange);
  assert.equal(attachments.length, 2);
  assert.ok(attachments.every((item) => item.OutputName === "URL Encoded Text"));
});
