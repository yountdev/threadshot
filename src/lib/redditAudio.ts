import { proxiedImageSrc } from "../components/thread/media/proxy.ts";

// Reddit serves video and audio as separate DASH streams on v.redd.it.
// The MPD manifest lists the exact audio track filename(s) and bitrates; when
// dash_url is absent, we fall back to Reddit's known sibling audio filenames.
const V_REDD_IT_HOST = "v.redd.it";
export const REDDIT_AUDIO_TIMEOUT_MS = 10_000;

export const FALLBACK_AUDIO_FILENAMES = [
  "DASH_AUDIO_128.mp4",
  "DASH_AUDIO_64.mp4",
  "DASH_audio.mp4",
  "CMAF_AUDIO_128.mp4",
  "CMAF_AUDIO_64.mp4",
  "audio",
] as const;

const decodeXmlEntities = (value: string) =>
  value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");

const isRedditVideoUrl = (raw: string | undefined): raw is string => {
  if (!raw) {
    return false;
  }
  try {
    const parsed = new URL(decodeXmlEntities(raw));
    return parsed.protocol === "https:" && parsed.hostname === V_REDD_IT_HOST;
  } catch {
    return false;
  }
};

const normalizeRedditUrl = (raw: string): string | null => {
  const decoded = decodeXmlEntities(raw.trim());
  try {
    const parsed = new URL(decoded);
    if (parsed.protocol !== "https:" || parsed.hostname !== V_REDD_IT_HOST) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
};

const readAttribute = (attrs: string, name: string): string | undefined => {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const match = pattern.exec(attrs);
  return match ? decodeXmlEntities(match[1] ?? match[2] ?? "") : undefined;
};

const isAudioAttributes = (attrs: string): boolean => {
  const contentType = readAttribute(attrs, "contentType")?.toLowerCase();
  if (contentType === "audio") {
    return true;
  }
  const mimeType = readAttribute(attrs, "mimeType")?.toLowerCase();
  return Boolean(mimeType?.startsWith("audio/"));
};

const extractBaseUrls = (block: string): string[] => {
  const urls: string[] = [];
  const pattern = /<BaseURL\b[^>]*>([\s\S]*?)<\/BaseURL>/gi;
  let match = pattern.exec(block);
  while (match) {
    const value = decodeXmlEntities(match[1].trim());
    if (value) {
      urls.push(value);
    }
    match = pattern.exec(block);
  }
  return urls;
};

const resolveRedditCandidate = (baseUrl: string, manifestUrl: string): string | null => {
  try {
    const resolved = new URL(baseUrl, manifestUrl);
    if (resolved.protocol !== "https:" || resolved.hostname !== V_REDD_IT_HOST) {
      return null;
    }
    return resolved.href;
  } catch {
    return null;
  }
};

// Parses a v.redd.it DASH MPD XML manifest and returns candidate audio track
// URLs ordered from highest bitrate to lowest. Returns null when the document
// is not a valid MPD manifest.
export const parseDashAudioUrls = (mpdXml: string, manifestUrl: string): string[] | null => {
  if (!/<MPD\b/i.test(mpdXml)) {
    return null;
  }
  const normalizedManifest = normalizeRedditUrl(manifestUrl);
  if (!normalizedManifest) {
    return null;
  }

  const candidates: Array<{ url: string; bandwidth: number; order: number }> = [];
  let order = 0;

  const adaptationPattern = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
  let adaptation = adaptationPattern.exec(mpdXml);
  while (adaptation) {
    const setAttrs = adaptation[1];
    const setBody = adaptation[2];
    const setIsAudio = isAudioAttributes(setAttrs);

    const representationPattern = /<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi;
    let rep = representationPattern.exec(setBody);
    let foundRepInSet = false;
    while (rep) {
      foundRepInSet = true;
      const repAttrs = rep[1];
      const repBody = rep[2];
      if (setIsAudio || isAudioAttributes(repAttrs)) {
        const parsedBandwidth = Number(readAttribute(repAttrs, "bandwidth"));
        const bandwidth = Number.isFinite(parsedBandwidth) && parsedBandwidth > 0 ? parsedBandwidth : 0;
        for (const baseUrl of extractBaseUrls(repBody)) {
          const resolved = resolveRedditCandidate(baseUrl, normalizedManifest);
          if (resolved) {
            candidates.push({ url: resolved, bandwidth, order: order++ });
          }
        }
      }
      rep = representationPattern.exec(setBody);
    }

    if (setIsAudio && !foundRepInSet) {
      for (const baseUrl of extractBaseUrls(setBody)) {
        const resolved = resolveRedditCandidate(baseUrl, normalizedManifest);
        if (resolved) {
          candidates.push({ url: resolved, bandwidth: 0, order: order++ });
        }
      }
    }

    adaptation = adaptationPattern.exec(mpdXml);
  }

  candidates.sort((a, b) => b.bandwidth - a.bandwidth || a.order - b.order);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const entry of candidates) {
    if (!seen.has(entry.url)) {
      seen.add(entry.url);
      unique.push(entry.url);
    }
  }
  return unique;
};

export const fallbackRedditAudioUrls = (videoUrl: string): string[] => {
  const normalized = normalizeRedditUrl(videoUrl);
  if (!normalized) {
    return [];
  }
  return FALLBACK_AUDIO_FILENAMES.map((name) => new URL(name, normalized).href);
};

const fetchWithSignal = (
  url: string,
  fetcher: typeof fetch,
  signal: AbortSignal
): Promise<Response | null> => {
  if (signal.aborted) {
    return Promise.resolve(null);
  }
  return new Promise<Response | null>((resolve) => {
    const onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(() => fetcher(url, { signal }))
      .then(
        (response) => {
          signal.removeEventListener("abort", onAbort);
          if (signal.aborted) {
            void response.body?.cancel().catch(() => {});
            resolve(null);
            return;
          }
          resolve(response);
        },
        () => {
          signal.removeEventListener("abort", onAbort);
          resolve(null);
        }
      );
  });
};

const readBytesWithAbort = async (
  response: Response,
  signal: AbortSignal
): Promise<Uint8Array<ArrayBuffer> | null> => {
  if (signal.aborted) {
    void response.body?.cancel().catch(() => {});
    return null;
  }
  const stream = response.body;
  if (!stream || typeof stream.getReader !== "function") {
    return null;
  }
  const reader = stream.getReader();
  const onAbort = () => {
    void reader.cancel(signal.reason).catch(() => {});
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
    if (signal.aborted) {
      return null;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  } catch {
    return null;
  } finally {
    signal.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
};

const raceWithAbort = <T>(
  read: () => Promise<T>,
  signal: AbortSignal
): Promise<T | null> => {
  if (signal.aborted) {
    return Promise.resolve(null);
  }
  return new Promise<T | null>((resolve) => {
    const onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(read)
      .then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(signal.aborted ? null : value);
        },
        () => {
          signal.removeEventListener("abort", onAbort);
          resolve(null);
        }
      );
  });
};

const readTextWithAbort = async (response: Response, signal: AbortSignal): Promise<string | null> => {
  if (response.body && typeof response.body.getReader === "function") {
    const bytes = await readBytesWithAbort(response, signal);
    return bytes ? new TextDecoder().decode(bytes) : null;
  }
  return raceWithAbort(() => response.text(), signal);
};

const readBlobWithAbort = async (response: Response, signal: AbortSignal): Promise<Blob | null> => {
  if (response.body && typeof response.body.getReader === "function") {
    const bytes = await readBytesWithAbort(response, signal);
    if (!bytes) {
      return null;
    }
    const contentType = response.headers?.get("content-type") ?? "";
    return new Blob([bytes], contentType ? { type: contentType } : undefined);
  }
  return raceWithAbort(() => response.blob(), signal);
};

const fetchWithProxyFallback = async (
  url: string,
  fetcher: typeof fetch,
  fallbackOn404: boolean,
  signal: AbortSignal
): Promise<Response | null> => {
  if (signal.aborted) {
    return null;
  }
  const direct = await fetchWithSignal(url, fetcher, signal);
  if (signal.aborted) {
    return null;
  }
  if (direct) {
    if (direct.ok) {
      return direct;
    }
    void direct.body?.cancel().catch(() => {});
    if (direct.status === 404 && !fallbackOn404) {
      return null;
    }
  }

  const proxied = proxiedImageSrc(url);
  if (!proxied || signal.aborted) {
    return null;
  }
  const reply = await fetchWithSignal(proxied, fetcher, signal);
  if (signal.aborted || !reply) {
    return null;
  }
  if (!reply.ok) {
    void reply.body?.cancel().catch(() => {});
    return null;
  }
  return reply;
};

export interface RedditAudioOptions {
  dashUrl?: string;
  hasAudio?: boolean;
  isGif?: boolean;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export const fetchRedditAudio = async (
  videoUrl: string,
  {
    dashUrl,
    hasAudio,
    isGif,
    fetcher = fetch,
    timeoutMs = REDDIT_AUDIO_TIMEOUT_MS,
    signal,
  }: RedditAudioOptions = {}
): Promise<Blob | null> => {
  if (!isRedditVideoUrl(videoUrl) || hasAudio === false || isGif === true) {
    return null;
  }
  if (signal?.aborted || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return null;
  }

  const controller = new AbortController();
  const sharedSignal = controller.signal;
  const onExternalAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    controller.abort(new DOMException("Reddit audio discovery timed out.", "TimeoutError"));
  }, timeoutMs);

  try {
    const normalizedDash = dashUrl ? normalizeRedditUrl(dashUrl) : null;
    if (normalizedDash) {
      const manifestReply = await fetchWithProxyFallback(normalizedDash, fetcher, true, sharedSignal);
      if (sharedSignal.aborted) {
        return null;
      }
      if (manifestReply) {
        const xml = await readTextWithAbort(manifestReply, sharedSignal);
        if (sharedSignal.aborted) {
          return null;
        }
        if (xml !== null) {
          const parsedUrls = parseDashAudioUrls(xml, normalizedDash);
          if (parsedUrls !== null) {
            for (const audioUrl of parsedUrls) {
              if (sharedSignal.aborted) {
                return null;
              }
              const audioReply = await fetchWithProxyFallback(audioUrl, fetcher, true, sharedSignal);
              if (sharedSignal.aborted) {
                return null;
              }
              if (audioReply) {
                const blob = await readBlobWithAbort(audioReply, sharedSignal);
                if (sharedSignal.aborted) {
                  return null;
                }
                if (blob && blob.size > 0) {
                  return blob;
                }
              }
            }
            return null;
          }
        }
      }
    }

    for (const fallbackUrl of fallbackRedditAudioUrls(videoUrl)) {
      if (sharedSignal.aborted) {
        return null;
      }
      const audioReply = await fetchWithProxyFallback(fallbackUrl, fetcher, false, sharedSignal);
      if (sharedSignal.aborted) {
        return null;
      }
      if (audioReply) {
        const blob = await readBlobWithAbort(audioReply, sharedSignal);
        if (sharedSignal.aborted) {
          return null;
        }
        if (blob && blob.size > 0) {
          return blob;
        }
      }
    }

    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onExternalAbort);
  }
};
