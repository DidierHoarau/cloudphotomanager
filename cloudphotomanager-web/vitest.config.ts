import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";

// Stores and services import each other through Nuxt's `~~/` and `~/` aliases,
// which Vitest does not know about. Map them (most specific first) to the web
// root so stores can be imported directly by unit tests.
const webRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: [
      { find: "~~", replacement: webRoot },
      { find: "~", replacement: webRoot },
    ],
  },
  test: {
    // The existing specs are node-only; the update-prompt spec opts into jsdom
    // with its per-file environment docblock.
    server: {
      deps: {
        inline: ["@devopsplaybook.io/common-web"],
      },
    },
  },
});
