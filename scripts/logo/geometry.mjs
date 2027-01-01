// The threadshot mark: viewfinder corners that close into a speech bubble,
// framing two lines of text. Drawn on a 256 grid.
export const INK = "#0f1419";
export const VERMILION = "#bf3b0f";
export const WHITE = "#ffffff";

/** @param {number} value */
const num = (value) => String(Math.round(value * 100) / 100);

// Four corners around a gap; the bottom-left one is square and runs out into a
// 45° tail, which is what makes the frame read as a bubble.
/**
 * @param {{ x0: number, y0: number, x1: number, y1: number, stroke: number, radius: number, gap: number, middle: number }} opts
 */
const frame = ({ x0, y0, x1, y1, stroke, radius, gap, middle }) => {
  const inner = radius - stroke;
  const left = (x0 + x1) / 2 - gap / 2;
  const right = (x0 + x1) / 2 + gap / 2;
  const top = middle - gap / 2;
  const bottom = middle + gap / 2;
  return [
    `M${num(x0)} ${num(top)}V${num(y0 + radius)}A${radius} ${radius} 0 0 1 ${num(x0 + radius)} ${num(y0)}H${num(left)}V${num(y0 + stroke)}H${num(x0 + radius)}A${inner} ${inner} 0 0 0 ${num(x0 + stroke)} ${num(y0 + radius)}V${num(top)}Z`,
    `M${num(right)} ${num(y0)}H${num(x1 - radius)}A${radius} ${radius} 0 0 1 ${num(x1)} ${num(y0 + radius)}V${num(top)}H${num(x1 - stroke)}V${num(y0 + radius)}A${inner} ${inner} 0 0 0 ${num(x1 - radius)} ${num(y0 + stroke)}H${num(right)}Z`,
    `M${num(x1)} ${num(bottom)}V${num(y1 - radius)}A${radius} ${radius} 0 0 1 ${num(x1 - radius)} ${num(y1)}H${num(right)}V${num(y1 - stroke)}H${num(x1 - radius)}A${inner} ${inner} 0 0 0 ${num(x1 - stroke)} ${num(y1 - radius)}V${num(bottom)}Z`,
    `M${num(x0)} ${num(bottom)}H${num(x0 + stroke)}V${num(y1 - stroke)}H${num(left)}V${num(y1)}H${num(x0 + stroke)}L${num(x0)} ${num(y1 + stroke)}Z`,
  ].join(" ");
};

/**
 * @param {number} x
 * @param {number} y
 * @param {number} width
 * @param {number} height
 */
const pill = (x, y, width, height) => {
  const rad = height / 2;
  return `M${num(x + rad)} ${num(y)}H${num(x + width - rad)}A${num(rad)} ${num(rad)} 0 0 1 ${num(x + width - rad)} ${num(y + height)}H${num(x + rad)}A${num(rad)} ${num(rad)} 0 0 1 ${num(x + rad)} ${num(y)}Z`;
};

export const symbol = {
  frame: frame({ x0: 32, y0: 24, x1: 224, y1: 216, stroke: 24, radius: 56, gap: 32, middle: 120 }),
  lines: `${pill(80, 84, 96, 24)} ${pill(80, 132, 64, 24)}`,
};

// For 16–32 px: a heavier frame, wider gaps and fatter lines.
export const smallSymbol = {
  frame: frame({ x0: 20, y0: 12, x1: 236, y1: 212, stroke: 36, radius: 64, gap: 44, middle: 112 }),
  lines: `${pill(76, 76, 100, 32)} ${pill(76, 128, 60, 32)}`,
};

/**
 * @param {{ frame: string, lines: string }} shape
 * @param {string} frameColor
 * @param {string} linesColor
 * @param {string} [transform]
 */
export const markPaths = (shape, frameColor, linesColor, transform = "") => {
  const at = transform ? ` transform="${transform}"` : "";
  if (frameColor === linesColor) {
    return `<path${at} fill="${frameColor}" d="${shape.frame} ${shape.lines}"/>`;
  }
  return `<g${at}><path fill="${frameColor}" d="${shape.frame}"/><path fill="${linesColor}" d="${shape.lines}"/></g>`;
};

// The app icon: the mark in white on a vermilion tile.
export const tile = ({ shape = symbol, corner = 56, scale = 0.72 } = {}) => {
  const offset = 128 - 128 * scale;
  const transform = `translate(${num(offset)} ${num(offset + 6 * scale)}) scale(${scale})`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <rect width="256" height="256"${corner ? ` rx="${corner}"` : ""} fill="${VERMILION}"/>
  ${markPaths(shape, WHITE, WHITE, transform)}
</svg>
`;
};
