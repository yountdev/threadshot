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

// In a frame with a fixed shape, a long post on a Wide card can still be so
// tall that the frame is mostly empty at the sides and the text ends up tiny
// once the image is shown at phone width. Auto keeps widening the card there.
export const FIT_WIDTHS = [CARD_WIDTHS.wide, 720, 840, 960];

// Widen when the frame is this much wider than the card and its padding.
const WIDEN_GAP = 1.15;

const sideGap = (cardWidth: number, cardHeight: number, padding: number, ratio: number) =>
  ((cardHeight + padding * 2) * ratio) / (cardWidth + padding * 2);

// The next step from a card measured at FIT_WIDTHS[step]. Going down assumes
// the height grows in proportion as the text rewraps narrower, which
// overstates it, so a step down never leads straight back up.
export const nextFitStep = (step: number, cardHeight: number, padding: number, ratio: number) => {
  const width = FIT_WIDTHS[step];
  if (step < FIT_WIDTHS.length - 1 && sideGap(width, cardHeight, padding, ratio) > WIDEN_GAP) {
    return step + 1;
  }
  if (step > 0) {
    const narrower = FIT_WIDTHS[step - 1];
    if (sideGap(narrower, (cardHeight * width) / narrower, padding, ratio) <= 1) {
      return step - 1;
    }
  }
  return step;
};
