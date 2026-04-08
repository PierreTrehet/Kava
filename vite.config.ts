import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig(() => ({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true
  },
  build: {
    target: ["es2021", "edge88", "chrome92"],
    outDir: "dist",
    sourcemap: true
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src")
    }
  }
}));
