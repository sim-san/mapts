import { defineConfig } from "vitest/config";

// Resolve workspace packages to their TypeScript sources, so tests need no prior build.
export default defineConfig({
  ssr: { resolve: { conditions: ["@mapts/source"] } },
});
