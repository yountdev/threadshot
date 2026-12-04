// The card is phone width unless its text is long, where a wider card reads
// better and fills a frame instead of standing in it as a tall strip.
export type CardWidth = "auto" | "narrow" | "medium" | "wide";
export type CardSize = Exclude<CardWidth, "auto">;

export const CARD_WIDTHS: Record<CardSize, number> = {
  narrow: 390,
  medium: 480,
  // The width of a post on X's website.
  wide: 600,
};

// Characters of text, past which Auto moves up a size.
const MEDIUM_FROM = 500;
const WIDE_FROM = 1000;

export const textLength = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#\d+|#x[\da-f]+|\w+);/gi, "x")
    .replace(/\s+/g, " ")
    .trim().length;

// A landscape frame leaves room at the sides, so Auto widens sooner there.
export const autoCardSize = (length: number, frameRatio?: number): CardSize => {
  const weighted = frameRatio && frameRatio > 1 ? length * 2 : length;
  if (weighted >= WIDE_FROM) {
    return "wide";
  }
  return weighted >= MEDIUM_FROM ? "medium" : "narrow";
};

export const cardSize = (setting: CardWidth, length: number, frameRatio?: number): CardSize =>
  setting === "auto" ? autoCardSize(length, frameRatio) : setting;
