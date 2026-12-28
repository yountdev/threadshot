import type { APIRoute } from "astro";

import installScript from "../../extension/install.sh?raw";
import { safariInstallerScript } from "../lib/extensionSpec";

// Built once at build time with the generated Safari extension files embedded
// directly, so installs never depend on downloading a repository archive.
export const prerender = true;

const version = __BUILD_VERSION__ ?? "3.0.0";
const script = safariInstallerScript({ version, installScript });

export const GET: APIRoute = () =>
  new Response(script, { headers: { "Content-Type": "text/x-shellscript; charset=utf-8" } });
