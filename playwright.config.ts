import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60_000,
  workers: 1,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:3105",
    trace: "on-first-retry",
    // Escolha de cookies já feita, para o banner LGPD não cobrir botões nos fluxos.
    // O teste do banner limpa este estado com test.use({ storageState: ... }).
    storageState: {
      cookies: [
        {
          name: "delirio_cookie_consent",
          value: encodeURIComponent(
            JSON.stringify({ v: 1, necessary: true, analytics: false, marketing: false, at: "2026-12-15T00:00:00.000Z" })
          ),
          domain: "127.0.0.1",
          path: "/",
          expires: -1,
          httpOnly: false,
          secure: false,
          sameSite: "Lax",
        },
      ],
      origins: [],
    },
  },
  projects: [
    {
      name: "desktop-chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "mobile-chromium",
      use: { ...devices["Pixel 7"] },
    },
  ],
});
