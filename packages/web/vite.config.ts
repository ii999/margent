import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // Every file is served by the service under its content security policy, which permits no
    // `data:` addresses, so nothing is inlined.
    assetsInlineLimit: 0,
  },
});
