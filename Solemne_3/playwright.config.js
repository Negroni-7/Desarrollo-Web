// Suite E2E en serie (algunas pruebas detienen servicios). Escritorio: todas; móvil: @critico y @movil.
const { defineConfig, devices } = require('@playwright/test');
const path = require('path');

const RUN_ID = process.env.RUN_ID || 'RUN-LOCAL';
const EVID = path.resolve(process.env.EVID_DIR || path.resolve(__dirname, '../resultados'), RUN_ID);

module.exports = defineConfig({
  testDir: './tests',
  timeout: 150000,
  expect: { timeout: 15000 },
  fullyParallel: false,
  workers: 1,
  retries: 0, // los resultados intermitentes se conservan, no se reintentan en silencio
  reporter: [
    ['list'],
    ['json', { outputFile: path.join(EVID, 'playwright_resultados.json') }],
    ['html', { outputFolder: path.join(EVID, 'reporte_html'), open: 'never' }],
  ],
  outputDir: path.join(EVID, 'artefactos'),
  use: {
    baseURL: process.env.BASE_URL || 'https://localhost:8443',
    ignoreHTTPSErrors: true,
    locale: 'es-CL',
    timezoneId: 'America/Santiago',
    trace: 'off',
    screenshot: 'only-on-failure',
    launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  },
  projects: [
    { name: 'escritorio', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 768 } } },
    { name: 'movil', grep: /@critico|@movil/, use: { ...devices['Pixel 7'] } },
  ],
});
