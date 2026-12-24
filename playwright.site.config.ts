import { defineConfig, devices } from "@playwright/test";

import screenshots from "./playwright.screenshots.config";

// High-resolution product images for the website, written to test-results/site.
export default defineConfig({
  ...screenshots,
  testMatch: "site.spec.ts",
  projects: [
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 860 },
        deviceScaleFactor: 2,
      },
    },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
});
