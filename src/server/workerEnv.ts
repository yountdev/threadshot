// Reads Cloudflare Worker bindings when running in Workers, and falls back to
// an empty object (or a test override) under Node's test runner.

export type WorkerEnv = Partial<Env> & {
  RECOVERY_CODE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  DEV_LOGIN_TOKEN?: string;
  [key: string]: unknown;
};

let runtimeEnv: WorkerEnv = {};
try {
  const mod = await import("cloudflare:workers");
  runtimeEnv = (mod.env ?? {}) as WorkerEnv;
} catch {
  // Outside the Workers runtime (e.g. node --test).
}

let envOverride: WorkerEnv | null = null;

export const getEnv = (): WorkerEnv => envOverride ?? runtimeEnv;

export const setEnvForTests = (next: WorkerEnv | null) => {
  envOverride = next;
};
