import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";
import { discoverNodeTests } from "./scripts/run-node-tests.mjs";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/__tests__/vitest.setup.ts"],
    testTimeout: 30000,
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/cypress/**",
      "**/.ai-bridge/**",
      ...discoverNodeTests(),
    ],
  },
});
