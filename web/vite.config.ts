import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `base: "./"` makes the build work from any sub-path, e.g. GitHub Pages
// (https://<user>.github.io/glassdb/).
export default defineConfig({
  base: "./",
  plugins: [react()],
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 2000 },
});
