import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5174,
    proxy: {
      "/api": {
        target:
          loadEnv(mode, ".", "").VITE_API_PROXY_TARGET ||
          "http://127.0.0.1:8004",
        changeOrigin: true,
      },
      "/health": { target: "http://127.0.0.1:8004" },
    },
  },
  build: { chunkSizeWarningLimit: 1300 },
}));
