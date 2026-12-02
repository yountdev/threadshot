import type { ExportEvent } from "./statsEvent";

// What the page was rendered with (Base.astro): "off", or 1 in N to send.
const sampleRate = () => {
  const value = document.documentElement.dataset.stats;
  if (!value || value === "off") {
    return 0;
  }
  return Number(value) || 1;
};

const isLocal = () => ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

// Fire and forget. No cookie goes with it, so a count can't be joined to an
// account, and Global Privacy Control turns it off.
export const trackExport = (event: ExportEvent) => {
  try {
    const rate = sampleRate();
    const gpc = (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl;
    if (!rate || gpc === true || isLocal() || Math.random() >= 1 / rate) {
      return;
    }
    fetch("/api/stats", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
      keepalive: true,
      credentials: "omit",
    }).catch(() => undefined);
  } catch {
    // Counting never gets in the way of an export.
  }
};
