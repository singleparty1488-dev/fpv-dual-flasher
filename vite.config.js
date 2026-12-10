import { defineConfig } from "vite";

export default defineConfig({
  base: "/fpv-dual-flasher/",
  build: {
    outDir: "dist",
    emptyOutDir: true
  }
});