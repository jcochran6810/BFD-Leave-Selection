import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  // legacy/ is the original application, byte for byte. public/ is its browser site, kept as close to it as possible.
  globalIgnores([".next/**", "out/**", "next-env.d.ts", "legacy/**", "coverage/**", "public/**"]),
  // The Google Sheet's script: Google calls its top-level functions (menu items, doPost) by name.
  { files: ["integrations/google-sheet/*.js"], rules: { "@typescript-eslint/no-unused-vars": "off" } },
]);
