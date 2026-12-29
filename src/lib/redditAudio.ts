import { proxiedImageSrc } from "../components/thread/media/proxy.ts";

// Reddit serves video and audio as separate DASH streams on v.redd.it.
// The MPD manifest lists the exact audio track filename(s) and bitrates; when
// dash_url is absent, we fall back to Reddit's known sibling audio filenames.
const V_REDD_IT_HOST = "v.redd.it";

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

const fetchWithProxyFallback = async (
  url: string,
  fetcher: typeof fetch,
  fallbackOn404: boolean
): Promise<Response | null> => {
  try {
    const direct = await fetcher(url);
    if (direct.ok) {
      return direct;
    }
    if (direct.status === 404 && !fallbackOn404) {
      return null;
    }
  } catch {
    // Direct cross-origin fetch failed (e.g. CORS or network); try same-origin proxy.
  }

  const proxied = proxiedImageSrc(url);
  if (!proxied) {
    return null;
  }
  try {
    const reply = await fetcher(proxied);
    return reply.ok ? reply : null;
  } catch {
    return null;
  }
};

export interface RedditAudioOptions {
  dashUrl?: string;
  hasAudio?: boolean;
  isGif?: boolean;
  fetcher?: typeof fetch;
}

export const fetchRedditAudio = async (
  videoUrl: string,
  { dashUrl, hasAudio, isGif, fetcher = fetch }: RedditAudioOptions = {}
): Promise<Blob | null> => {
  if (!isRedditVideoUrl(videoUrl) || hasAudio === false || isGif === true) {
    return null;
  }

  const normalizedDash = dashUrl ? normalizeRedditUrl(dashUrl) : null;
  if (normalizedDash) {
    const manifestReply = await fetchWithProxyFallback(normalizedDash, fetcher, true);
    if (manifestReply) {
      const xml = await manifestReply.text().catch(() => "");
      const parsedUrls = parseDashAudioUrls(xml, normalizedDash);
      if (parsedUrls !== null) {
        for (const audioUrl of parsedUrls) {
          const audioReply = await fetchWithProxyFallback(audioUrl, fetcher, true);
          if (audioReply) {
            const blob = await audioReply.blob().catch(() => null);
            if (blob && blob.size > 0) {
              return blob;
            }
          }
        }
        return null;
      }
    }
  }

  for (const fallbackUrl of fallbackRedditAudioUrls(videoUrl)) {
    const audioReply = await fetchWithProxyFallback(fallbackUrl, fetcher, false);
    if (audioReply) {
      const blob = await audioReply.blob().catch(() => null);
      if (blob && blob.size > 0) {
        return blob;
      }
    }
  }

  return null;
};
