import { defineConfig } from "@lovable.dev/vite-tanstack-config";

// The browser runs the simulator; only the generated client assets are deployed.
export default defineConfig({
  nitro: false,
  tanstackStart: {
    spa: { enabled: true, prerender: { outputPath: "/index.html" } },
  },
});
