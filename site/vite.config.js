import { defineConfig } from "vite";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  optimizeDeps: {
    exclude: ["@duckdb/duckdb-wasm"],
  },
  build: {
    copyPublicDir: false,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        correlations: fileURLToPath(new URL("./correlations/index.html", import.meta.url)),
        overTime: fileURLToPath(new URL("./correlations/over-time/index.html", import.meta.url)),
      },
    },
  },
});
