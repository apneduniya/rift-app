import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The UI only; the simulator server (src/server) runs it as middleware in dev and serves dist/ui.
export default defineConfig({
  root: join(import.meta.dirname, "src", "ui"),
  plugins: [react()],
  build: { outDir: join(import.meta.dirname, "dist", "ui"), emptyOutDir: true },
});
