import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { testTimeout: 30_000, hookTimeout: 60_000, env: { DATABASE_URL: "", PGLITE_DIR: "memory://", AGENT_MODE: "rules" } },
});
