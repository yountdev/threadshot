// The toolbar button runs the same steps as the bookmark in
// src/lib/bookmarklet.ts, so keep the two in step. The script runs in the page
// itself so the request for the post's JSON is an ordinary same-origin load.
//
// `func` is copied into the page, so it cannot use anything from this file.
browser.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) return;

  try {
    await browser.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: () => {
        const origin = "https://threadshot.app";
        // Posts on X load on threadshot.app's server, so only the id is needed.
        if (/(^|\.)(x|twitter)\.com$/.test(location.hostname)) {
          const post = /^\/(?:\w+|i(?:\/web)?)\/status(?:es)?\/(\d+)/.exec(location.pathname);
          if (!post) {
            alert("Open a post on X first, then click this button again.");
            return;
          }
          const url = origin + "/generate?x=" + post[1];
          if (!window.open(url, "threadshot")) location.href = url;
          return;
        }
        if (!/(^|\.)reddit\.com$/.test(location.hostname) || !/^\/r\/[\w-]+\/comments\/\w+/.test(location.pathname)) {
          alert("Open a Reddit or X post first, then click this button again.");
          return;
        }
        const nonce = Math.random().toString(36).slice(2);
        const target = window.open(origin + "/generate?from=reddit&n=" + nonce, "threadshot");
        if (!target) {
          alert("Your browser blocked the pop-up. Allow pop-ups and try again. On an iPhone or iPad, turn off Block Pop-ups in Safari's settings.");
          return;
        }
        const path = location.pathname.replace(/\/$/, "");
        fetch(path + ".json?raw_json=1&context=10000&limit=500&sr_detail=1")
          .then((response) => {
            if (!response.ok) throw new Error("Reddit answered " + response.status);
            return response.json();
          })
          .then((data) => {
            // Profile pictures are optional, so a failed lookup still sends the thread.
            const ids = new Set();
            /** @param {unknown} node */
            const walk = (node) => {
              if (Array.isArray(node)) node.forEach(walk);
              else if (node && typeof node === "object") {
                const record = /** @type {Record<string, unknown>} */ (node);
                if (typeof record.author_fullname === "string") ids.add(record.author_fullname);
                Object.values(record).forEach(walk);
              }
            };
            walk(data);
            const list = [...ids].slice(0, 500);
            const batches = [];
            for (let i = 0; i < list.length; i += 100) batches.push(list.slice(i, i + 100));
            return Promise.all(batches.map((batch) =>
              fetch("/api/user_data_by_account_ids.json?ids=" + batch.join(","))
                .then((response) => (response.ok ? response.json() : {}))
                .catch(() => ({}))
            )).then((parts) => {
              /** @type {Record<string, string>} */
              const users = {};
              parts.forEach((part) => Object.entries(part || {}).forEach(([id, user]) => {
                const picture = user && (user.profile_img || user.icon_img);
                if (typeof picture === "string") users[id] = picture.replaceAll("&amp;", "&");
              }));
              return { data, users };
            });
          })
          .then(({ data, users }) => {
            const send = () => target.postMessage({ type: "threadshot:thread", nonce, data, users }, origin);
            send();
            const timer = setInterval(send, 400);
            addEventListener("message", (event) => {
              if (event.origin === origin && event.data === "threadshot:ack") clearInterval(timer);
            });
            setTimeout(() => clearInterval(timer), 20000);
          })
          .catch((error) => {
            target.close();
            alert("Could not read this page from Reddit: " + error.message);
          });
      },
    });
  } catch (error) {
    console.error("Failed to execute script: " + error);
  }
});
