import { defaultClientConditions, defineConfig } from "vite";

export default defineConfig({
  // Resolve the workspace packages to their TypeScript sources: no package build needed.
  resolve: { conditions: ["@mapts/source", ...defaultClientConditions] },
  // ECharts and Plotly are each about 1.1 MB minified; every library is its own lazy chunk.
  build: { chunkSizeWarningLimit: 1200 },
  // The reference app (`pnpm run api`) serves the source at the root; the page reads it under /api.
  server: {
    proxy: { "/api": { target: "http://127.0.0.1:8000", rewrite: (path) => path.replace(/^\/api/, "") } },
  },
});
