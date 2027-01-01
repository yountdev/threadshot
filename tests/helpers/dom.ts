import { JSDOM } from "jsdom";

export const installDom = () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://threadshot.app/generate",
  });
  const keys = ["window", "document", "NodeFilter"] as const;
  const prior = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  for (const key of keys) {
    Object.defineProperty(globalThis, key, {
      value: dom.window[key],
      configurable: true,
      writable: true,
    });
  }
  const cleanup = () => {
    keys.forEach((key, index) => {
      const descriptor = prior[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
    dom.window.close();
  };
  return { window: dom.window, cleanup };
};

export type DomEnvironment = ReturnType<typeof installDom>;

export const withDom = async <T>(callback: (window: DomEnvironment["window"]) => T | Promise<T>): Promise<T> => {
  const dom = installDom();
  try {
    return await callback(dom.window);
  } finally {
    dom.cleanup();
  }
};
