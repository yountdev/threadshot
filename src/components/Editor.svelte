<script lang="ts">
  import { tick, untrack, type Snippet } from "svelte";
  import CaretLeft from "./icons/CaretLeft.svelte";
  import CaretRight from "./icons/CaretRight.svelte";
  import { SvelteMap } from "svelte/reactivity";

  import {
    BOOKMARK_ACK,
    BOOKMARK_HANDOFF_TIMEOUT_MS,
    BOOKMARK_MESSAGE,
    isRedditOrigin,
  } from "../lib/bookmarklet";
  import { countBotComments } from "../lib/bots";
  import { credentials } from "../lib/credentials.svelte";
  import { exportFileName, hnAltText, redditAltText, xAltText } from "../lib/altText";
  import { bskyPostUrl, fetchBskyThread } from "../lib/bskyData";
  import { editor, PREVIEW_CONTAINER_ID, PREVIEW_ID } from "../lib/editor.svelte";
  import { keptTopLevel } from "../lib/pickComments";
  import {
    hnPickTree,
    redditPickTree,
    shownComments,
    shownXReplies,
    visibleRedditAuthorIds,
    xPickTree,
  } from "../lib/shownThread";
  import {
    applyUserIcons,
    fetchRedditData,
    fetchUserIcons,
    isRawThread,
    parseRawThread,
    RedditRequestError,
    sortComments,
    sanitizeUserIcons,
    type RawThread,
    type RedditData,
    type UserIcons,
  } from "../lib/redditData";
  import { decodeStyle } from "../lib/styleCode";
  import { sanitizeHtml } from "../lib/sanitizeHtml";
  import { thumbnailFromBlob } from "../lib/thumbnail";
  import {
    clearThreadFragment,
    decodeThread,
    THREAD_FRAGMENT,
  } from "../lib/threadLink";
  import { fetchHnThread, hnItemUrl, shownHnComments, sortedHnComments } from "../lib/hnData";
  import type { HnThread } from "../types/hn";
  import { parseMastodonParam } from "../lib/mastodon";
  import { fetchMastodonThread } from "../lib/mastodonData";
  import { CARD_WIDTH } from "../lib/frame";
  import { fetchXPost, fetchXReplies, fetchXTranslation } from "../lib/xData";
  import {
    allXPosts,
    languageName,
    needsTranslation,
    translateTarget,
  } from "../lib/xTranslate";
  import type { XPost } from "../types/x";
  import Connect from "./Connect.svelte";
  import Controls from "./editor/Controls.svelte";
  import { redditMedia, xMedia } from "./editor/media";
  import { albumItems } from "./thread/media/album";
  import { proxiedImageSrc, xImageSrc } from "./thread/media/proxy";
  import { imagesLoaded } from "../lib/imagesLoaded";
  import Frame from "./thread/Frame.svelte";
  import PasteHint from "./PasteHint.svelte";
  import ShareImage from "./thread/ShareImage.svelte";
  import XShareImage from "./thread/x/XShareImage.svelte";
  import HnShareImage from "./thread/hn/HnShareImage.svelte";
  import Spinner from "./ui/Spinner.svelte";

  const params = new URLSearchParams(window.location.search);
  const subreddit = params.get("sub");
  const postId = params.get("postId");
  const shareCode = params.get("share");
  const commentId = params.get("commentId");
  const isSample = params.get("sample") === "1";
  const isXSample = params.get("sample") === "x";
  // Opened by the bookmark or a browser extension, which post the thread over, or
  // by the Siri Shortcut, which puts it in the URL fragment.
  const isFromBookmark = params.get("from") === "reddit";
  const bookmarkNonce = params.get("n");
  // X posts load without a key, so an id is all they need.
  const xPostId = params.get("x");
  const isX = xPostId !== null || isXSample;
  // Hacker News items load without a key too.
  const hnId = params.get("hn");
  const isHnSample = params.get("sample") === "hn";
  const isHn = hnId !== null || isHnSample;
  // Bluesky posts load without a key and show on the X card, replies and all.
  const bskyRef = params.get("bsky");
  const isBskySample = params.get("sample") === "bsky";
  const isBsky = bskyRef !== null || isBskySample;
  // Mastodon posts come with their replies in one request.
  const mastodonParamValue = params.get("mastodon");
  const mastodonRef = parseMastodonParam(mastodonParamValue);
  const isMastodonSample = params.get("sample") === "mastodon";
  const isMastodon = mastodonParamValue !== null || isMastodonSample;
  // Bluesky and Mastodon posts are drawn on the X card.
  const isXCard = isX || isBsky || isMastodon;
  const platform = isX ? "x" : isBsky ? "bsky" : isHn ? "hn" : isMastodon ? "mastodon" : "reddit";
  const xSite = isBsky ? "bsky" : isMastodon ? "mastodon" : "x";
  // Express Mode in the Siri Shortcut: Browser Run opens the editor like this,
  // waits for the image left in window.__threadshotRender, and sends it back.
  // See src/server/expressRender.ts.
  const isRender = params.get("render") === "1";
  const renderStyle = isRender ? decodeStyle(params.get("style") ?? "") : null;
  if (renderStyle) {
    editor.applyOptions(renderStyle);
  }
  if (isRender) {
    editor.splitPhotos = false;
    editor.splitText = false;
    editor.showTranslation = false;
  }
  let mastodonSourceUrl = $state("");

  const hasTarget = Boolean(postId || (subreddit && shareCode));
  // A post to load from Reddit needs the visitor's own credentials.
  const needsCredentials = $derived(
    hasTarget && !isSample && !isFromBookmark && credentials.value === null
  );

  // The card has a fixed width (phone width) so exports are identical everywhere; on narrow screens it is only scaled down for viewing.
  let frameWidth = $state(390);
  // A frame around the card makes the image wider than the card alone.
  let framedWidth = $state(390);
  const imageWidth = $derived(editor.frameEnabled ? framedWidth : CARD_WIDTH);
  const zoom = $derived(Math.min(1, frameWidth / imageWidth));
  // Scaled with a transform, not CSS zoom: zoom changes how text wraps, which
  // changes the card's height, the frame's width and so the zoom again.
  let imageHeight = $state(0);

  let data = $state<RedditData>();
  let xPost = $state<XPost>();
  let xReplies = $state<XPost[]>();
  let hnThread = $state<HnThread>();
  let isReplyError = $state(false);
  const replyStatus = $derived(
    xReplies ? (xReplies.length ? "ready" : "empty") : isReplyError ? "error" : "loading"
  );
  let isLoading = $state(true);
  let errorMessage = $state("");
  let isCredentialError = $state(false);
  let received = $state<RawThread>();
  let parsedLocalReddit = $state<RedditData>();

  const media = $derived(xPost ? xMedia(xPost, editor.showQuotedPost) : redditMedia(data?.[0]));
  // The frame's blurred background is the first picture still shown, or the
  // frame picked from it when it is a video.
  const blurSrc = $derived.by(() => {
    const item = media.find((entry) => editor.isMediaShown(entry.key)) ?? media[0];
    return item && (editor.mediaFrames[item.key]?.src || item.src);
  });
  // The post's own pictures, which can each go out as an image of their own.
  $effect(() => {
    // Only pictures the card can draw, like the picker.
    const keys = xPost
      ? xPost.media.filter((item) => xImageSrc(item.url)).map((item) => item.url)
      : data?.[0].linkType === "album"
        ? albumItems(data[0]).filter((item) => proxiedImageSrc(item.url)).map((item) => item.url)
        : [];
    editor.postMedia = keys;
    editor.mediaCap = xPost ? 4 : null;
  });
  $effect(() => {
    void [editor.postMedia, editor.isMediaCapped];
    untrack(() => editor.capMedia());
  });
  let receivedIcons = $state<UserIcons>({});

  // A link can't prove where it came from, so unlike a window message this data
  // may be crafted by anyone. parseThread cleans its HTML before it is rendered.
  $effect(() => {
    const { hash } = window.location;
    if (!isFromBookmark || !hash.startsWith(THREAD_FRAGMENT)) {
      return;
    }
    decodeThread(hash.slice(THREAD_FRAGMENT.length))
      .then(({ data: thread, users }) => {
        receivedIcons = users;
        received = thread;
      })
      .catch(() => {
        errorMessage = "That link did not contain a Reddit thread this app can read.";
        isLoading = false;
      })
      .finally(() => {
        clearThreadFragment(hash);
      });
  });

  // Only pages on reddit.com may send data, and only a well-formed thread is used.
  $effect(() => {
    if (!isFromBookmark || window.location.hash.startsWith(THREAD_FRAGMENT)) {
      return;
    }
    if (!bookmarkNonce) {
      errorMessage = "Did not receive a thread from Reddit. Try sending it again.";
      isLoading = false;
      return;
    }
    const timeout = window.setTimeout(() => {
      errorMessage = "Timed out waiting for the thread from Reddit. Try sending it again.";
      isLoading = false;
    }, BOOKMARK_HANDOFF_TIMEOUT_MS);
    const onMessage = (event: MessageEvent) => {
      if (
        !isRedditOrigin(event.origin) ||
        event.data?.type !== BOOKMARK_MESSAGE ||
        event.data.nonce !== bookmarkNonce ||
        !isRawThread(event.data.data)
      ) {
        return;
      }
      window.clearTimeout(timeout);
      // Older bookmarks send no pictures, which is fine.
      receivedIcons = sanitizeUserIcons(event.data.users);
      received = event.data.data;
      event.source?.postMessage(
        { type: BOOKMARK_ACK, nonce: bookmarkNonce },
        { targetOrigin: event.origin }
      );
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
    };
  });

  // Parse bookmarklet/fragment Reddit threads once; sort changes only re-sort the cached tree.
  $effect(() => {
    if (!received) {
      return;
    }
    try {
      parsedLocalReddit = parseRawThread(received, receivedIcons);
      errorMessage = "";
    } catch {
      parsedLocalReddit = undefined;
      errorMessage = "That page did not contain a Reddit thread this app can read.";
    }
    isLoading = false;
  });

  $effect(() => {
    if (!parsedLocalReddit) {
      return;
    }
    const [submission, comments] = parsedLocalReddit;
    data = [submission, sortComments(comments, editor.commentSort)];
  });

  // Returns the effect's cleanup, which drops an answer that comes too late.
  const load = <T,>(fetcher: (signal: AbortSignal) => Promise<T>, show: (value: T) => void) => {
    const controller = new AbortController();
    fetcher(controller.signal)
      .then((value) => {
        show(value);
        isLoading = false;
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) {
          errorMessage = error.message;
          isLoading = false;
        }
      });
    return () => controller.abort();
  };

  const showThread = (thread: { post: XPost; replies: XPost[] }) => {
    xPost = thread.post;
    xReplies = thread.replies;
  };

  $effect(() => {
    if (isXSample) {
      return load(
        async () => (await import("../lib/sampleXPost")).sampleXPost(),
        (post) => (xPost = post)
      );
    } else if (xPostId) {
      return load((signal) => fetchXPost(xPostId, signal), (post) => (xPost = post));
    }
  });

  $effect(() => {
    if (isBskySample) {
      return load(
        async () => (await import("../lib/sampleBskyThread")).sampleBskyThread(),
        showThread
      );
    } else if (bskyRef) {
      return load((signal) => fetchBskyThread(bskyRef, signal), showThread);
    }
  });

  $effect(() => {
    if (isMastodonSample) {
      return load(
        async () => (await import("../lib/sampleMastodonThread")).sampleMastodonThread(),
        showThread
      );
    } else if (isMastodon && !mastodonRef) {
      errorMessage = "That isn't a link to a Mastodon post.";
      isLoading = false;
    } else if (mastodonRef) {
      return load(
        (signal) => fetchMastodonThread(mastodonRef, signal),
        (thread) => {
          showThread(thread);
          mastodonSourceUrl = thread.sourceUrl;
        }
      );
    }
  });

  $effect(() => {
    if (isHnSample) {
      return load(
        async () => (await import("../lib/sampleHnThread")).sampleHnThread(),
        (thread) => (hnThread = thread)
      );
    } else if (hnId) {
      return load((signal) => fetchHnThread(hnId, signal), (thread) => (hnThread = thread));
    }
  });

  // What export history records. Samples aren't real posts, so they have none.
  const textOf = (html: string) =>
    new DOMParser().parseFromString(html, "text/html").body.textContent ?? "";

  editor.platform = platform;

  $effect(() => {
    if (xPost && !isXSample && !isBskySample && !isMastodonSample) {
      const text = textOf(sanitizeHtml(xPost.html)).trim();
      editor.post = {
        sourceUrl: isBsky
          ? bskyPostUrl(xPost.author.handle, xPost.id)
          : isMastodon
          ? mastodonSourceUrl
          : `https://x.com/${xPost.author.handle}/status/${xPost.id}`,
        title: text ? `${xPost.author.name}: ${text}` : `Post by @${xPost.author.handle}`,
      };
    } else if (hnThread && !isHnSample) {
      editor.post = {
        sourceUrl: hnItemUrl(hnThread.focus ?? hnThread.story.id),
        title: hnThread.story.title,
      };
    } else if (data && !isSample) {
      const comment = commentId && !isFromBookmark ? `${commentId}/` : "";
      editor.post = {
        sourceUrl: `https://www.reddit.com${data[0].permalink}${comment}`,
        title: data[0].title,
      };
    } else {
      editor.post = null;
    }
  });

  // The replies as a tree for choosing them by hand, in the order shown.
  const xTree = $derived(xPickTree(xReplies, editor.xReplySort));
  const redditTree = $derived(data ? redditPickTree(data[1], editor.hideBots) : []);
  const hnTree = $derived(
    hnThread ? hnPickTree(sortedHnComments(hnThread.comments, editor.commentSort === "old")) : []
  );
  $effect(() => {
    editor.pickTree = xPost ? xTree : data ? redditTree : hnTree;
    editor.pickLimits = xPost
      ? { topLevel: editor.xReplyCount, replies: 0, depth: 0 }
      : {
          topLevel: hnThread?.focus ? 1 : editor.topLevelComments,
          replies: editor.commentReplies,
          depth: editor.replyDepth,
        };
  });

  const shownReplies = $derived(
    !editor.showXReplies
      ? []
      : editor.pickedIds
        ? keptTopLevel(xTree, editor.pickedIds)
        : shownXReplies(xReplies, editor.xReplySort, editor.xReplyCount)
  );

  // Alt text and the file name follow the card as it changes.
  $effect(() => {
    const picked = editor.pickedIds;
    if (xPost) {
      editor.alt = xAltText(xPost, shownReplies, editor, xSite);
    } else if (data) {
      const comments =
        picked && editor.showComments ? keptTopLevel(redditTree, picked) : shownComments(data[1], editor);
      editor.alt = redditAltText(data[0], comments, media, editor);
    } else if (hnThread) {
      const comments =
        picked && editor.showComments ? keptTopLevel(hnTree, picked) : shownHnComments(hnThread, editor);
      editor.alt = hnAltText(hnThread.story, comments, editor);
    } else {
      editor.alt = null;
    }
  });

  // X's own translations, into the reader's language, loaded once the switch
  // is turned on. Each post is asked for once; one X can't translate keeps its
  // own text.
  const translateTo = translateTarget(navigator.languages);
  const toTranslate = $derived(
    isX && !isXSample
      ? allXPosts(xPost, shownReplies, editor.showParentPost).filter((post) =>
          needsTranslation(post, translateTo)
        )
      : []
  );
  const translateLabel = $derived(
    toTranslate.length ? `Translate to ${languageName(translateTo, "en")}` : ""
  );
  // Each post is asked for once. Failed ones are asked again the next time
  // the switch is turned on.
  const translateState = new SvelteMap<string, "loading" | "done" | "error">();
  const translateStatus = $derived(
    toTranslate.some((post) => translateState.get(post.id) === "loading")
      ? "loading"
      : toTranslate.some((post) => translateState.get(post.id) === "error")
        ? "error"
        : "idle"
  );
  const translateNote = $derived.by(() => {
    if (!editor.showTranslation || !toTranslate.length) {
      return "";
    }
    if (translateStatus === "loading") {
      return "Loading X's translation…";
    }
    if (translateStatus === "error") {
      return "Couldn't load X's translation. Turn it off and on to try again.";
    }
    return toTranslate.some((post) => editor.translations.has(post.id))
      ? ""
      : "X has no translation for this post.";
  });
  $effect(() => {
    if (!editor.showTranslation) {
      untrack(() => {
        for (const [id, state] of translateState) {
          if (state === "error") {
            translateState.delete(id);
          }
        }
      });
      return;
    }
    for (const post of toTranslate) {
      if (untrack(() => translateState.has(post.id))) {
        continue;
      }
      translateState.set(post.id, "loading");
      fetchXTranslation(post.id, translateTo).then(
        (translation) => {
          if (translation) {
            editor.translations.set(post.id, translation.html);
            editor.translatedFrom.set(post.id, translation.from || post.lang || "");
          }
          translateState.set(post.id, "done");
        },
        () => translateState.set(post.id, "error")
      );
    }
  });

  // A snippet is picked from the text as shown, so it goes when the language
  // changes.
  let wasTranslated = false;
  $effect(() => {
    if (editor.showTranslation !== wasTranslated) {
      wasTranslated = editor.showTranslation;
      untrack(() => (editor.bodySnippet = null));
    }
  });

  // Replies are loaded only once they are asked for.
  $effect(() => {
    if (!editor.showXReplies || !xPost || xReplies || isBsky || isMastodon) {
      return;
    }
    if (isXSample) {
      xReplies = [];
      return;
    }
    const controller = new AbortController();
    isReplyError = false;
    fetchXReplies(xPost.id, controller.signal)
      .then((replies) => (xReplies = replies))
      .catch(() => {
        if (!controller.signal.aborted) {
          isReplyError = true;
        }
      });
    return () => controller.abort();
  });

  // Cached profile pictures for the loaded live Reddit thread (null = fetched, no avatar).
  const avatarCache = new SvelteMap<string, string | null>();
  let avatarRequestsInFlight = $state(0);

  const cachedIconsRecord = (): UserIcons => {
    const icons: UserIcons = {};
    for (const [id, url] of avatarCache) {
      if (url) {
        icons[id] = url;
      }
    }
    return icons;
  };

  const visibleAvatarIds = $derived(
    data && !isSample && !isFromBookmark
      ? visibleRedditAuthorIds(data[1], {
          showComments: editor.showComments,
          hideBots: editor.hideBots,
          topLevelComments: editor.topLevelComments,
          commentReplies: editor.commentReplies,
          replyDepth: editor.replyDepth,
          pickedIds: editor.pickedIds,
          isChoosing: editor.isChoosing,
        })
      : []
  );

  const missingAvatarIds = $derived(
    editor.showProfileIcons && !editor.isCensorUsernames && credentials.value
      ? visibleAvatarIds.filter((id) => !avatarCache.has(id))
      : []
  );

  $effect(() => {
    if (!isSample || isFromBookmark || isXCard || isHn) {
      return;
    }
    return load(
      async () => {
        const { sampleRedditResponse } = await import("../lib/sampleThread");
        const [submission, comments] = parseRawThread(sampleRedditResponse());
        return [{ ...submission, subredditIcon: "/sample/woodworking.svg" }, comments] as RedditData;
      },
      (parsed) => {
        parsedLocalReddit = parsed;
      }
    );
  });

  $effect(() => {
    if (isFromBookmark || isSample || isXCard || isHn) {
      return;
    }

    const ownCredentials = credentials.value;
    if (!hasTarget || !ownCredentials) {
      return;
    }

    const controller = new AbortController();
    isLoading = true;
    errorMessage = "";
    isCredentialError = false;

    fetchRedditData(
      { subreddit, postId, commentId, shareCode },
      editor.commentSort,
      ownCredentials,
      controller.signal
    )
      .then((result) => {
        const cached = cachedIconsRecord();
        data = Object.keys(cached).length
          ? [result[0], applyUserIcons(result[1], cached)]
          : result;
        isLoading = false;
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) {
          errorMessage = error.message;
          isCredentialError =
            error instanceof RedditRequestError && error.code === "credentials";
          isLoading = false;
        }
      });

    return () => controller.abort();
  });

  // Lazily fetch avatars only for currently visible Reddit comment authors when
  // profile icons are enabled and usernames are not redacted.
  $effect(() => {
    const ownCredentials = credentials.value;
    if (
      !data ||
      isSample ||
      isFromBookmark ||
      !editor.showProfileIcons ||
      editor.isCensorUsernames ||
      !ownCredentials ||
      !missingAvatarIds.length
    ) {
      return;
    }
    const toFetch = [...missingAvatarIds];
    const controller = new AbortController();
    avatarRequestsInFlight += 1;

    fetchUserIcons(toFetch, ownCredentials, controller.signal)
      .then((icons) => {
        if (controller.signal.aborted) {
          return;
        }
        for (const id of toFetch) {
          avatarCache.set(id, icons[id] ?? null);
        }
        if (Object.keys(icons).length) {
          untrack(() => {
            if (data) {
              data = [data[0], applyUserIcons(data[1], icons)];
            }
          });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          for (const id of toFetch) {
            avatarCache.set(id, null);
          }
        }
      })
      .finally(() => {
        avatarRequestsInFlight -= 1;
      });

    return () => controller.abort();
  });

  const card = $derived(xPost ? xCard : hnThread ? hnCard : data ? redditCard : null);

  interface RenderResult {
    png?: string;
    name?: string;
    error?: string;
    // For export history, which the server records for the account.
    post?: { sourceUrl: string; title: string };
    settings?: Record<string, unknown>;
    thumbnail?: string;
  }

  const finishRender = (result: RenderResult) => {
    (window as unknown as { __threadshotRender?: unknown }).__threadshotRender = result;
  };

  const dataUrl = (blob: Blob) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });

  const renderCard = async () => {
    try {
      await tick();
      await document.fonts.ready;
      const node = document.getElementById(PREVIEW_ID);
      if (node) {
        await imagesLoaded(node);
      }
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await tick();
      const blob = await editor.renderPng();
      const thumbnail = editor.post ? await thumbnailFromBlob(blob).catch(() => null) : null;
      finishRender({
        png: await dataUrl(blob),
        name: exportFileName(editor.alt?.slug ?? "", "png"),
        // Plain values: Browser Run reads the result as JSON, and a state
        // proxy comes through empty.
        post: editor.post ? { sourceUrl: editor.post.sourceUrl, title: editor.post.title } : undefined,
        settings: editor.defaultsSnapshot(),
        thumbnail: thumbnail ? await dataUrl(thumbnail) : undefined,
      });
    } catch (error) {
      finishRender({ error: error instanceof Error ? error.message : "The image couldn't be made." });
    }
  };

  let isRendering = false;
  $effect(() => {
    if (!isRender || isRendering) {
      return;
    }
    if (errorMessage) {
      isRendering = true;
      finishRender({ error: errorMessage });
      return;
    }
    const isWaitingForReplies = Boolean(xPost) && editor.showXReplies && replyStatus === "loading";
    const isWaitingForTranslation = Boolean(xPost) && editor.showTranslation && translateStatus === "loading";
    const isWaitingForAvatars =
      Boolean(data) &&
      !isSample &&
      !isFromBookmark &&
      editor.showProfileIcons &&
      !editor.isCensorUsernames &&
      Boolean(credentials.value) &&
      (avatarRequestsInFlight > 0 || missingAvatarIds.length > 0);
    if (card && !isLoading && !isWaitingForReplies && !isWaitingForTranslation && !isWaitingForAvatars) {
      isRendering = true;
      untrack(renderCard);
    }
  });
</script>

{#snippet xCard(id?: string)}
  {#if xPost}
    <XShareImage
      {id}
      site={xSite}
      post={xPost}
      replies={editor.showXReplies ? xReplies : undefined}
      pickTree={xTree}
    />
  {/if}
{/snippet}

{#snippet hnCard(id?: string)}
  {#if hnThread}
    <HnShareImage {id} thread={hnThread} pickTree={hnTree} />
  {/if}
{/snippet}

{#snippet redditCard(id?: string)}
  {#if data}
    <ShareImage {id} comments={data[1]} submission={data[0]} pickTree={redditTree} />
  {/if}
{/snippet}

<!-- The exported element carries the preview id: the frame, or the card alone. -->
{#snippet framed(card: Snippet<[string?]>)}
  {#if editor.frameEnabled}
    <Frame id={PREVIEW_ID} {blurSrc} onwidth={(width) => (framedWidth = width)}>
      {@render card()}
    </Frame>
  {:else}
    {@render card(PREVIEW_ID)}
  {/if}
{/snippet}

{#if !isSample && !isFromBookmark && !hasTarget && !isXCard && !isHn}
  <div class="mx-auto w-full max-w-[1280px] px-4 py-10 md:py-16 lg:px-8">
    <div class="max-w-xl">
      <h1 class="heading text-4xl leading-[1.02] sm:text-5xl">
        No post open yet
      </h1>
      <p class="mt-3 text-ink-2">
        Send a post here from Reddit with the Siri Shortcut, browser extension or
        bookmark, or paste a link to a post on X, Hacker News, Bluesky or Mastodon.
      </p>
      <PasteHint class="mt-2" />
      <div class="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
        <a class="btn btn-primary" href="/">Choose how to send a post</a>
        <a class="link" href="/generate?sample=1">Try a sample post</a>
      </div>
    </div>
  </div>
{:else if needsCredentials}
  <div class="mx-auto w-full max-w-[1280px] px-4 py-10 md:py-16 lg:px-8">
    <div class="max-w-xl">
      <h1 class="heading text-4xl leading-[1.02] sm:text-5xl">
        Add a key to load this post
      </h1>
      <p class="mt-3 text-ink-2">
        Links only load with your own Reddit key. No key?
        <a class="link" href="/#no-key">Send the post from Reddit instead</a>.
      </p>
      <div class="box mt-6 p-5"><Connect isEmbedded /></div>
    </div>
  </div>
{:else}
  {#if !isRender}
    <h1 class="sr-only">Threadshot editor</h1>
  {/if}
  <div
    class={[
      "mx-auto grid w-full max-w-[1280px] gap-6 px-4 py-6 lg:items-start lg:px-8",
      !isRender && "lg:grid-cols-[320px_minmax(0,1fr)]",
    ]}
  >
    <section
      aria-label="Thread preview"
      class={[
        "min-h-64 min-w-0 border border-line bg-canvas p-3 sm:p-6",
        !isRender && "lg:col-start-2 lg:row-start-1",
      ]}
    >
      <div id={PREVIEW_CONTAINER_ID}>
        {#if card}
          <div bind:clientWidth={frameWidth}>
            <!-- Only a Reddit thread reloads in place, when the sort changes. -->
            <div
              class="mx-auto"
              style:width="{imageWidth * zoom}px"
              style:height={zoom < 1 ? `${imageHeight * zoom}px` : undefined}
            >
              <div
                class="w-fit origin-top-left"
                class:opacity-60={card === redditCard && isLoading}
                style:transform={zoom < 1 ? `scale(${zoom})` : undefined}
                bind:offsetHeight={imageHeight}
              >
                {@render framed(card)}
              </div>
            </div>
          </div>
        {/if}
      </div>
      {#if card}
        {#if !isRender && editor.isImageFormat && editor.exportParts > 1}
          <!-- Steps through the images a split export makes. -->
          <div class="mt-2 flex items-center justify-center gap-1">
            <button
              class="btn-icon"
              aria-label="Previous image"
              disabled={editor.shownPart === 0 || editor.isCapturingParts}
              onclick={() => (editor.previewPart = editor.shownPart - 1)}
              type="button"
            >
              <CaretLeft size={18} aria-hidden="true" />
            </button>
            <span class="min-w-24 text-center text-sm text-ink-2 tabular-nums" aria-live="polite">
              Image {editor.shownPart + 1} of {editor.exportParts}
            </span>
            <button
              class="btn-icon"
              aria-label="Next image"
              disabled={editor.shownPart === editor.exportParts - 1 || editor.isCapturingParts}
              onclick={() => (editor.previewPart = editor.shownPart + 1)}
              type="button"
            >
              <CaretRight size={18} aria-hidden="true" />
            </button>
          </div>
        {/if}
      {:else if isLoading}
        <div class="flex min-h-52 items-center justify-center gap-3 text-center text-ink-2" role="status">
          <Spinner />
          {isFromBookmark
            ? "Waiting for the thread from Reddit. If nothing arrives, send it again."
            : isXCard
              ? "Loading post…"
              : "Loading thread…"}
        </div>
      {/if}

      {#if errorMessage}
        <div class="mx-auto max-w-lg py-10" role="alert">
          <h2 class="heading text-2xl">
            Could not load this {isXCard ? "post" : "thread"}
          </h2>
          <p class="mt-3 text-ink-2">{errorMessage}</p>
          {#if isCredentialError}
            <div class="mt-6"><Connect editing /></div>
          {/if}
          <p class="mt-4">
            {#if isXCard || isHn}
              <a class="link" href="/">Try another link</a>
            {:else}
              <a class="link" href="/#no-key">Send the post from Reddit instead</a>
            {/if}
          </p>
        </div>
      {/if}
    </section>

    {#if !isRender}
      <aside aria-label="Editor controls" class="lg:col-start-1 lg:row-start-1 lg:sticky lg:top-6">
        <Controls
          canDownload={Boolean(data ?? xPost ?? hnThread) && !errorMessage}
          {platform}
          hasParent={Boolean(xPost?.parent)}
          hasLongText={[xPost, xPost?.parent, editor.showQuotedPost ? xPost?.quoted : undefined].some(
            (post) => post?.fullHtml
          )}
          hasCommunityNote={Boolean(xPost?.communityNote)}
          hasQuoted={Boolean(xPost?.quoted || (editor.showParentPost && xPost?.parent?.quoted))}
          {translateLabel}
          {translateNote}
          botCount={data ? countBotComments(data[1]) : 0}
          hasBody={Boolean(data?.[0].selftext_html || xPost?.html || hnThread?.story.html)}
          {replyStatus}
          isAlbum={data?.[0].linkType === "album"}
          {media}
          hasBlurImage={Boolean(blurSrc)}
        />
      </aside>
    {/if}
  </div>
{/if}
