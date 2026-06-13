import { defineConfig } from "vitest/config";

// Test config is kept separate from vite.config.ts so the app build never
// pulls in vitest's bundled (older) Vite types. esbuild handles the automatic
// JSX transform for component tests without needing the React plugin here.
export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    globals: true,
    environment: "jsdom",
  },
});
