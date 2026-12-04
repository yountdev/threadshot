<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import { SvelteSet } from "svelte/reactivity";

  import {
    BOOKMARK_ACK,
    BOOKMARK_MESSAGE,
    REDDIT_ORIGINS,
  } from "../lib/bookmarklet";
  import { countBotComments } from "../functions/util/isBot";
  import { credentials } from "../lib/credentials.svelte";
  import { hnAltText, redditAltText, xAltText } from "../lib/altText";
  import { bskyPostUrl, fetchBskyThread } from "../lib/bskyData";
  import { sampleBskyThread } from "../lib/sampleBskyThread";
  import { editor } from "../lib/editor.svelte";
  import { keptTopLevel } from "../lib/pickComments";
  import {
    hnPickTree,
    redditPickTree,
    shownComments,
    shownXReplies,
    xPickTree,
  } from "../lib/shownThread";
  import {
    fetchRedditData,
    isRawThread,
    isUserIcons,
    loadSampleData,
    parseThread,
    RedditRequestError,
    type RawThread,
    type RedditData,
    type UserIcons,
  } from "../lib/redditData";
  import { decodeThread, THREAD_FRAGMENT } from "../lib/threadLink";
  import { sampleXPost } from "../lib/sampleXPost";
  import { textLength } from "../lib/cardWidth";
  import { fetchHnThread, hnItemUrl, shownHnComments, sortedHnComments } from "../lib/hnData";
  import { sampleHnThread } from "../lib/sampleHnThread";
  import type { HnThread } from "../types/hn";
  import { parseMastodonParam } from "../lib/mastodon";
  import { fetchMastodonThread } from "../lib/mastodonData";
  import { sampleMastodonThread } from "../lib/sampleMastodonThread";
  import { fetchXPost, fetchXReplies, fetchXTranslation } from "../lib/xData";
  import { allXPosts, languageName, needsTranslation, translateTarget } from "../lib/xTranslate";
  import type { XPost } from "../types/x";
  import Connect from "./Connect.svelte";
  import Controls from "./editor/Controls.svelte";
  import { albumItems, gifVideo } from "./thread/media/album";
  import { proxiedImageSrc, xImageSrc } from "./thread/media/proxy";
  import { isVideoUrl } from "./thread/media/videoFrame";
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
  // by the iOS Shortcut, which puts it in the URL fragment.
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
  let mastodonSourceUrl = $state("");

  const hasTarget = Boolean(subreddit && (postId || shareCode));
  // A post to load from Reddit needs the visitor's own credentials.
  const needsCredentials = $derived(
    hasTarget && !isSample && !isFromBookmark && credentials.value === null
  );

  // The card has a fixed width (phone width, or wider for long text) so exports
  // are identical everywhere; on narrow screens it is only scaled down for viewing.
  let frameWidth = $state(390);
  // A frame around the card makes the image wider than the card alone.
  let framedWidth = $state(390);
  const imageWidth = $derived(editor.frameEnabled ? framedWidth : editor.cardPixels);
  const zoom = $derived(Math.min(1, frameWidth / imageWidth));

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

  // The pictures the options can choose between and crop, and the videos they
  // can pick a frame from. On X that includes the quoted post's.
  const media = $derived.by(() => {
    if (xPost) {
      const items = [...xPost.media, ...(xPost.quoted?.media ?? [])];
      return [...new Map(items.map((item) => [item.url, item])).values()].flatMap(
        (item) => {
          const src = xImageSrc(item.url, "small");
          return src
            ? [
                {
                  key: item.url,
                  src,
                  isVideo: Boolean(item.video),
                  isGif: item.type === "gif",
                  video: item.video,
                  duration: item.duration,
                },
              ]
            : [];
        }
      );
    }
    const submission = data?.[0];
    if (submission?.linkType === "image" && submission.url) {
      const src = proxiedImageSrc(submission.url);
      const video = gifVideo(submission);
      return src
        ? [video ? { key: submission.url, src, isVideo: true, isGif: true, video } : { key: submission.url, src }]
        : [];
    }
    const videoUrl = submission?.media?.reddit_video?.fallback_url;
    const previewUrl = submission?.preview?.images[0]?.source.url;
    if (submission?.linkType === "video" && isVideoUrl(videoUrl) && previewUrl) {
      const src = proxiedImageSrc(previewUrl);
      const isGif = Boolean(submission.media?.reddit_video?.is_gif);
      const duration = submission.media?.reddit_video?.duration;
      return src ? [{ key: videoUrl, src, isVideo: true, isGif, video: videoUrl, duration }] : [];
    }
    if (submission?.linkType === "album") {
      return albumItems(submission).flatMap((item) => {
        const src = proxiedImageSrc(item.url);
        if (!src) {
          return [];
        }
        return item.video
          ? [{ key: item.url, src, isVideo: true, isGif: true, video: item.video }]
          : [{ key: item.url, src }];
      });
    }
    return [];
  });
  // The frame's blurred background is the first picture still shown, or the
  // frame picked from it when it is a video.
  const blurSrc = $derived.by(() => {
    const item = media.find((entry) => editor.isMediaShown(entry.key)) ?? media[0];
    return item && (editor.mediaFrames[item.key]?.src || item.src);
  });
  // How much text the post shows, which picks the card's width on Auto.
  $effect(() => {
    const body = (html?: string) =>
      editor.postBody === "off"
        ? 0
        : textLength((editor.postBody === "snippet" && editor.bodySnippet) || html || "");
    const full = (post?: XPost) => (post ? textLength((editor.showFullText && post.fullHtml) || post.html) : 0);
    let parents = 0;
    for (let above = editor.showParentPost ? xPost?.parent : undefined; above; above = above.parent) {
      parents += full(above);
    }
    editor.textLength = xPost
      ? body((editor.showFullText && xPost.fullHtml) || xPost.html) + full(xPost.quoted) + parents
      : hnThread
        ? body(hnThread.story.html)
        : data
          ? body(data[0].selftext_html ?? "")
          : 0;
  });
  const PREVIEW_ID = "reddit-preview";
  let receivedIcons = $state<UserIcons>({});

  // A link can't prove where it came from, so unlike a window message this data
  // may be crafted by anyone. parseThread cleans its HTML before it is rendered.
  $effect(() => {
    const { hash } = window.location;
    if (!isFromBookmark || !hash.startsWith(THREAD_FRAGMENT)) {
      return;
    }
    decodeThread(hash.slice(THREAD_FRAGMENT.length))
      .then((thread) => {
        received = thread;
      })
      .catch(() => {
        errorMessage = "That link did not contain a Reddit thread this app can read.";
        isLoading = false;
      });
  });

  // Only pages on reddit.com may send data, and only a well-formed thread is used.
  $effect(() => {
    if (!isFromBookmark) {
      return;
    }
    const onMessage = (event: MessageEvent) => {
      if (
        !REDDIT_ORIGINS.has(event.origin) ||
        event.data?.type !== BOOKMARK_MESSAGE ||
        !bookmarkNonce ||
        event.data.nonce !== bookmarkNonce ||
        !isRawThread(event.data.data)
      ) {
        return;
      }
      // Older bookmarks send no pictures, which is fine.
      receivedIcons = isUserIcons(event.data.users) ? event.data.users : {};
      received = event.data.data;
      event.source?.postMessage(BOOKMARK_ACK, { targetOrigin: event.origin });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  });

  $effect(() => {
    if (!received) {
      return;
    }
    try {
      data = parseThread(received, editor.commentSort, receivedIcons);
      errorMessage = "";
    } catch {
      errorMessage = "That page did not contain a Reddit thread this app can read.";
    }
    isLoading = false;
  });

  $effect(() => {
    if (isXSample) {
      xPost = sampleXPost();
      isLoading = false;
      return;
    }
    if (!xPostId) {
      return;
    }
    const controller = new AbortController();
    fetchXPost(xPostId, controller.signal)
      .then((post) => {
        xPost = post;
        isLoading = false;
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) {
          errorMessage = error.message;
          isLoading = false;
        }
      });
    return () => controller.abort();
  });

  $effect(() => {
    if (isBskySample) {
      ({ post: xPost, replies: xReplies } = sampleBskyThread());
      isLoading = false;
      return;
    }
    if (!bskyRef) {
      return;
    }
    const controller = new AbortController();
    fetchBskyThread(bskyRef, controller.signal)
      .then((thread) => {
        xPost = thread.post;
        xReplies = thread.replies;
        isLoading = false;
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) {
          errorMessage = error.message;
          isLoading = false;
        }
      });
    return () => controller.abort();
  });

  $effect(() => {
    if (isMastodonSample) {
      const sample = sampleMastodonThread();
      xPost = sample.post;
      xReplies = sample.replies;
      isLoading = false;
      return;
    }
    if (!isMastodon) {
      return;
    }
    if (!mastodonRef) {
      errorMessage = "That isn't a link to a Mastodon post.";
      isLoading = false;
      return;
    }
    const controller = new AbortController();
    fetchMastodonThread(mastodonRef, controller.signal)
      .then((thread) => {
        xPost = thread.post;
        xReplies = thread.replies;
        mastodonSourceUrl = thread.sourceUrl;
        isLoading = false;
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) {
          errorMessage = error.message;
          isLoading = false;
        }
      });
    return () => controller.abort();
  });

  $effect(() => {
    if (isHnSample) {
      hnThread = sampleHnThread();
      isLoading = false;
      return;
    }
    if (!hnId) {
      return;
    }
    const controller = new AbortController();
    fetchHnThread(hnId, controller.signal)
      .then((thread) => {
        hnThread = thread;
        isLoading = false;
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) {
          errorMessage = error.message;
          isLoading = false;
        }
      });
    return () => controller.abort();
  });

  // What export history records. Samples aren't real posts, so they have none.
  const textOf = (html: string) =>
    new DOMParser().parseFromString(html, "text/html").body.textContent ?? "";

  editor.platform = platform;

  $effect(() => {
    if (xPost && !isXSample && !isBskySample && !isMastodonSample) {
      const text = textOf(xPost.html).trim();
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

  // Alt text and the file name follow the card as it changes.
  $effect(() => {
    const picked = editor.pickedIds;
    if (xPost) {
      const replies = !editor.showXReplies
        ? []
        : picked
          ? keptTopLevel(xTree, picked)
          : shownXReplies(xReplies, editor.xReplySort, editor.xReplyCount);
      editor.alt = xAltText(xPost, replies, editor, xSite);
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
      ? allXPosts(xPost, editor.showXReplies ? xReplies : []).filter((post) =>
          needsTranslation(post, translateTo)
        )
      : []
  );
  const translateLabel = $derived(
    toTranslate.length ? `Translate to ${languageName(translateTo, translateTo)}` : ""
  );
  const askedTranslations = new SvelteSet<string>();
  let translateStatus = $state<"idle" | "loading" | "error">("idle");
  const translateNote = $derived.by(() => {
    if (!editor.showTranslation || !toTranslate.length) {
      return "";
    }
    if (translateStatus === "loading") {
      return "Loading X's translation…";
    }
    if (translateStatus === "error") {
      return "Couldn't load X's translation. Try again in a minute.";
    }
    return toTranslate.some((post) => editor.translations.has(post.id))
      ? ""
      : "X has no translation for this post.";
  });
  $effect(() => {
    if (!editor.showTranslation) {
      return;
    }
    const posts = toTranslate;
    const wanted = untrack(() => posts.filter((post) => !askedTranslations.has(post.id)));
    if (!wanted.length) {
      return;
    }
    const controller = new AbortController();
    const settled: string[] = [];
    translateStatus = "loading";
    for (const post of wanted) {
      askedTranslations.add(post.id);
    }
    Promise.allSettled(
      wanted.map((post) =>
        fetchXTranslation(post.id, translateTo, controller.signal)
          .then((html) => {
            if (html) {
              editor.translations.set(post.id, html);
            }
          })
          .finally(() => {
            if (!controller.signal.aborted) {
              settled.push(post.id);
            }
          })
      )
    ).then((results) => {
      if (!controller.signal.aborted) {
        translateStatus = results.some((result) => result.status === "rejected") ? "error" : "idle";
      }
    });
    return () => {
      controller.abort();
      for (const post of wanted) {
        if (!settled.includes(post.id)) {
          askedTranslations.delete(post.id);
        }
      }
    };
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

  $effect(() => {
    if (isFromBookmark || isXCard || isHn) {
      return;
    }
    if (isSample) {
      data = loadSampleData(editor.commentSort);
      isLoading = false;
      return;
    }

    const ownCredentials = credentials.value;
    if (!subreddit || !(postId || shareCode) || !ownCredentials) {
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
        data = result;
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
        No thread selected
      </h1>
      <p class="mt-3 text-ink-2">
        Send a post here from Reddit with the iOS Shortcut, browser extension or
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
  <div
    class="mx-auto grid w-full max-w-[1280px] gap-6 px-4 py-6 lg:grid-cols-[320px_minmax(0,1fr)] lg:items-start lg:px-8"
  >
    <aside class="order-2 lg:sticky lg:top-6 lg:order-1">
      <Controls
        canDownload={Boolean(data ?? xPost ?? hnThread) && !errorMessage}
        {platform}
        hasParent={Boolean(xPost?.parent)}
        hasLongText={[xPost, xPost?.parent, xPost?.quoted].some((post) => post?.fullHtml)}
        hasCommunityNote={Boolean(xPost?.communityNote)}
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

    <section
      class="order-1 min-h-64 min-w-0 border border-line bg-canvas p-3 sm:p-6 lg:order-2"
    >
      {#if xPost}
        <div bind:clientWidth={frameWidth}>
          <div class="mx-auto w-fit" style:zoom={zoom}>
            {@render framed(xCard)}
          </div>
        </div>
      {:else if hnThread}
        <div bind:clientWidth={frameWidth}>
          <div class="mx-auto w-fit" style:zoom={zoom}>
            {@render framed(hnCard)}
          </div>
        </div>
      {:else if data}
        <div bind:clientWidth={frameWidth}>
          <div
            class="mx-auto w-fit"
            class:opacity-60={isLoading}
            style:zoom={zoom}
          >
            {@render framed(redditCard)}
          </div>
        </div>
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
          <h1 class="heading text-2xl">
            Could not load this {isXCard ? "post" : "thread"}
          </h1>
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
  </div>
{/if}
