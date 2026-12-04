export const HOUR_MS = 60 * 60 * 1000;
export const DAY_SECONDS = 24 * 60 * 60;
export const DAY_MS = DAY_SECONDS * 1000;

// Midnight UTC, when the daily caps and D1's own daily limits start over.
export const startOfUtcDay = (now: number) => now - (now % DAY_MS);

// The UTC day number, which per-day write counters are keyed by.
export const utcDay = (now: number) => Math.floor(now / DAY_MS);
