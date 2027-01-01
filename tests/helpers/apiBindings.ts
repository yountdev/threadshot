import { registerHooks } from "node:module";

import { installSrcModuleHooks, resetTestEnv, testEnv } from "./workerHarness.ts";

installSrcModuleHooks();

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "astro:middleware" || specifier === "@astrojs/cloudflare/handler") {
      return { url: "test:" + specifier, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test:astro:middleware") {
      return { source: "export const defineMiddleware = (handler) => handler;", format: "module", shortCircuit: true };
    }
    if (url === "test:@astrojs/cloudflare/handler") {
      return { source: "export const handle = () => { throw new Error('Unexpected fetch') };", format: "module", shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

export const withWorkerEnv = async <T>(bindings: Partial<Cloudflare.Env>, action: () => Promise<T> | T) => {
  const original = { ...testEnv };
  resetTestEnv();
  Object.assign(testEnv, bindings);
  try {
    return await action();
  } finally {
    resetTestEnv();
    Object.assign(testEnv, original);
  }
};
