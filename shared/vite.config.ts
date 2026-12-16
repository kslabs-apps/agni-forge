import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri expects a fixed port and no screen clearing (https://tauri.app/start/frontend/vite/).
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // The built-in self-test is in the interface only when scripts/tauri.mjs builds it into the app too
  // (`--features ks-selftest`); in every other build the branch that loads it is dropped.
  define: { __KS_SELFTEST__: JSON.stringify(process.env.KS_SELFTEST_BUILD === "1") },
  server: { port: 1430, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  build: { target: ["safari15", "chrome105"], chunkSizeWarningLimit: 1500 },
});
