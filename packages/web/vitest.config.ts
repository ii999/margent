import { defineConfig } from "vitest/config";
export default defineConfig({ test: { name: "@interleaf/web", include: ["src/**/*.test.ts"] } });
