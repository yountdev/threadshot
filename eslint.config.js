import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import astro from "eslint-plugin-astro";
import svelte from "eslint-plugin-svelte";
import tseslint from "typescript-eslint";

export default defineConfig(
  { ignores: ["dist", ".astro", ".wrangler", "worker-configuration.d.ts", "node_modules"] },
  js.configs.recommended,
  tseslint.configs.recommended,
  astro.configs.recommended,
  svelte.configs.recommended,
  {
    files: ["**/*.svelte", "**/*.svelte.ts"],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
  },
  {
    files: ["**/*.ts", "**/*.mts", "**/*.cts", "**/*.svelte", "**/*.astro"],
    rules: {
      "no-undef": "off", // TypeScript already reports undefined names
    },
  },
  {
    files: ["scripts/**/*.{js,mjs,cjs}"],
    languageOptions: {
      globals: {
        Buffer: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
        console: "readonly",
        process: "readonly",
      },
    },
  },
  {
    files: [
      "scripts/design/board.mjs",
      "scripts/logo/board.mjs",
      "scripts/og-image/build.mjs",
    ],
    languageOptions: {
      globals: {
        document: "readonly",
      },
    },
  },
  {
    files: ["**/*.cjs"],
    languageOptions: {
      sourceType: "commonjs",
      globals: {
        __dirname: "readonly",
        __filename: "readonly",
        exports: "writable",
        module: "readonly",
        require: "readonly",
      },
    },
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    files: ["extension/**/*.js"],
    languageOptions: {
      globals: {
        addEventListener: "readonly",
        alert: "readonly",
        browser: "readonly",
        chrome: "readonly",
        clearInterval: "readonly",
        clearTimeout: "readonly",
        console: "readonly",
        fetch: "readonly",
        location: "readonly",
        setInterval: "readonly",
        setTimeout: "readonly",
        window: "readonly",
      },
    },
  },
  {
    rules: {
      eqeqeq: ["error", "always", { null: "ignore" }],
      "id-length": [
        "error",
        { min: 2, exceptions: ["_", "a", "b", "i", "j", "x", "y"] },
      ],
    },
  }
);
