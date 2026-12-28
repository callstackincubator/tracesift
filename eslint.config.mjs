import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // A workspace package's build output: generated, and typed by its source.
    "**/dist/**",
    // Nitro modules: nitrogen writes these bindings from the .nitro.ts spec.
    "**/nitrogen/generated/**",
  ]),
]);

export default eslintConfig;
