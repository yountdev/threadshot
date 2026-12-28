// Injectable adapter for Cloudflare Worker bindings so server modules and API
// routes run identically on Cloudflare Workers and under `node --test`.

type RuntimeEnv = Partial<Cloudflare.Env>;

let runtimeEnv: RuntimeEnv = {};
try {
  const workers = await import("cloudflare:workers");
  runtimeEnv = workers.env ?? {};
} catch {
  // Running outside Cloudflare Workers (e.g. Node unit/route tests).
}

let overrideEnv: RuntimeEnv | null = null;

export const workerEnv = (): RuntimeEnv => overrideEnv ?? runtimeEnv;

export const setWorkerEnv = (next: RuntimeEnv | null) => {
  overrideEnv = next;
};

export const withWorkerEnv = async <T>(next: RuntimeEnv, run: () => Promise<T> | T): Promise<T> => {
  const previous = overrideEnv;
  overrideEnv = next;
  try {
    return await run();
  } finally {
    overrideEnv = previous;
  }
};
