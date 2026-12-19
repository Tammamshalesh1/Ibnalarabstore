import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/__local_api": {
        target: "https://ibnalarabstore-telegram.onrender.com",
        changeOrigin: true,
        rewrite: (path) => path.startsWith("/__local_api") ? path.substring("/__local_api".length) : path
      }
    }
  },
  preview: {
    proxy: {
      "/__local_api": {
        target: "https://ibnalarabstore-telegram.onrender.com",
        changeOrigin: true,
        rewrite: (path) => path.startsWith("/__local_api") ? path.substring("/__local_api".length) : path
      }
    }
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("/node_modules/@firebase/firestore/") || id.includes("/node_modules/firebase/firestore/")) {
            return "firebase-firestore";
          }
          if (id.includes("/node_modules/@firebase/auth/") || id.includes("/node_modules/firebase/auth/")) {
            return "firebase-auth";
          }
          if (id.includes("/node_modules/@firebase/app-check/") || id.includes("/node_modules/firebase/app-check/")) {
            return "firebase-app-check";
          }
          if (id.includes("/node_modules/@firebase/") || id.includes("/node_modules/firebase/")) {
            return "firebase-core";
          }
          if (id.includes("/node_modules/react/") || id.includes("/node_modules/react-dom/") || id.includes("/node_modules/scheduler/")) {
            return "react-vendor";
          }
          if (id.includes("/node_modules/lucide-react/")) {
            return "icons";
          }
        }
      }
    }
  }
});
