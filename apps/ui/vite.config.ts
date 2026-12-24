// vitest/config's defineConfig (not plain vite's) merges Vite's and
// Vitest's config types, so TypeScript recognises the `test` key below.
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

const tauriConfig = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../src-tauri/tauri.conf.json", import.meta.url)), "utf8"),
) as { version: string };

// Envryn is a Tauri desktop/mobile app, not a website: this is a pure
// client-side SPA with no SSR, no server entry, and no remote asset hosts.
export default defineConfig({
  define: {
    __ENVRYN_VERSION__: JSON.stringify(tauriConfig.version),
  },
  plugins: [
    // Must precede the React plugin -- it generates routeTree.gen.ts.
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
  ],

  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },

  // Tauri drives the dev server; a fixed port keeps tauri.conf.json honest.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // The Rust core has its own rebuild loop; watching it churns the frontend.
      ignored: ["**/src-tauri/**", "**/crates/**", "**/target/**"],
    },
  },

  build: {
    // Matches the WebView2 / Android WebView floor from ARCHITECTURE.md.
    target: ["chrome105", "safari13"],
    sourcemap: false,
    rolldownOptions: {
      output: {
        // React is a third of the startup code and changes only on upgrades.
        codeSplitting: {
          groups: [{ name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ }],
        },
      },
    },
  },

  test: {
    // jsdom, not the vitest default (node): component tests below render
    // real React trees and need a DOM to render into.
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    coverage: {
      provider: "v8",
      reporter: ["lcov", "text"],
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/*.test.ts",
        "src/**/*.test.tsx",
        "src/test-setup.ts",
        "src/routeTree.gen.ts",
        // Generated directly from Rust by ts-rs -- see
        // packages/contract/index.ts's own doc comment. Nothing here is
        // hand-written, so coverage on it would not mean anything.
        "**/*.d.ts",
      ],
      // This baseline prevents coverage from silently dropping. Browser E2E
      // separately covers route composition, which V8 unit coverage cannot
      // combine into this report.
      thresholds: {
        statements: 20,
        branches: 25,
        functions: 15,
        lines: 20,
      },
    },
  },
});
