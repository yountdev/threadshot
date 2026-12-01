import { isVideoUrl, videoFetchUrl } from "../components/thread/media/videoFrame";

// A video's length in seconds, read from the start of the file, for posts
// whose data didn't include it (such as X's cached older responses). X's video
// host turns away requests that name another site, hence no referrer.
export const videoDuration = async (url: string): Promise<number | null> => {
  if (!isVideoUrl(url)) {
    return null;
  }
  const { ALL_FORMATS, Input, UrlSource } = await import("mediabunny");
  const input = new Input({
    source: new UrlSource(videoFetchUrl(url), { requestInit: { referrerPolicy: "no-referrer" } }),
    formats: ALL_FORMATS,
  });
  try {
    return (await input.getDurationFromMetadata()) ?? (await input.computeDuration());
  } catch {
    return null;
  } finally {
    input.dispose();
  }
};
