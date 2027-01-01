import { tick } from "svelte";

// Announces polite status messages through a persistent LiveRegion, clearing
// first so repeated identical messages (like clicking Copy twice) are spoken again.
export const createAnnouncer = () => {
  let message = $state("");
  let sequence = 0;

  const announce = (text: string) => {
    const token = ++sequence;
    message = "";
    if (!text) {
      return;
    }
    void tick().then(() => {
      if (token === sequence) {
        message = text;
      }
    });
  };

  const clear = () => {
    sequence += 1;
    message = "";
  };

  return {
    get message() {
      return message;
    },
    announce,
    clear,
  };
};
