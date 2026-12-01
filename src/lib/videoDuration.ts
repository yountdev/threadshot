import { isVideoUrl, videoFetchUrl } from "../components/thread/media/videoFrame";

// A video's length in seconds, read from the start of the file, for posts
// whose data didn't include it (such as X's cached older responses). X's video
// host turns away requests that name another site, hence no referrer.
export const videoDuration = async (url: string): Promise<number | null> => {
  if (!isVideoUrl(url)) {
    return null;
  }
  let input: import("mediabunny").Input | undefined;
  try {
    const { ALL_FORMATS, Input, UrlSource } = await import("mediabunny");
    input = new Input({
      source: new UrlSource(videoFetchUrl(url), { requestInit: { referrerPolicy: "no-referrer" } }),
      formats: ALL_FORMATS,
    });
    return (await input.getDurationFromMetadata()) ?? (await input.computeDuration());
  } catch {
    return null;
  } finally {
    input?.dispose();
  }
};
