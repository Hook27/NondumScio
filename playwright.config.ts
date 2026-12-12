import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;

// Met BASE_URL draaien de tests tegen een bestaande site, bijvoorbeeld een PR-voorbeeld:
// BASE_URL=https://preview.nondumsc.io/pr-preview/pr-14/ npm run e2e
const external = process.env.BASE_URL;

// De browsertests draaien tegen de échte productiebuild (`vite preview`), niet
// tegen de ontwikkelserver: zo test je wat bezoekers ook krijgen.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // Eén herkansing, ook lokaal: een wisselvallige test heet dan "flaky" in plaats van "mislukt"
  // (en staat zo apart in het verslag). Lokaal hooguit 4 tegelijk: met meer zit een machine met
  // 8 GB op de rand, en lukt het lezen van een bestand soms niet (zie de audit, F3 en E1).
  retries: 1,
  workers: process.env.CI ? undefined : 4,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: external ?? `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobiel', use: { ...devices['Pixel 7'] } },
  ],
  webServer: external
    ? undefined
    : {
        command: `npm run build && npm run preview -- --port ${PORT} --strictPort`,
        url: `http://localhost:${PORT}`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
