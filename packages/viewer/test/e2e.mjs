// End-to-end test: starts a Vite dev server over this package and drives <rdnext-viewer> in headless Chromium,
// wired to the pure-TypeScript reference engine (no WASM build needed to run this). Needs Playwright
// (npm i -D playwright && npx playwright install chromium); this sandbox/CI ships both already.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = new URL('..', import.meta.url).pathname; // packages/viewer
const repoRoot = new URL('../../..', import.meta.url).pathname;

const server = await createServer({
  root,
  server: { port: 5198, strictPort: true, fs: { allow: [repoRoot] } },
  logLevel: 'error',
});
await server.listen();

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

let step = 'start';
const t = async (name, fn) => { step = name; await fn(); console.log('ok  ', name); };
const viewerHandle = () => page.evaluateHandle(() => window.__viewer);

try {
  await page.goto('http://localhost:5198/test/fixture/index.html');
  await page.waitForFunction(() => window.__ready === true);

  await t('renders the toolbar in the shadow DOM', async () => {
    await page.waitForSelector('rdnext-viewer');
    const count = await page.locator('rdnext-viewer button').count(); // Playwright pierces open shadow roots
    assert.ok(count >= 4, `expected toolbar buttons in the shadow root, found ${count}`);
  });

  await t('load() opens the parameter dialog for a report with parameters', async () => {
    void page.evaluate(() => { window.__loadResult = window.__viewer.load({ report: window.__report, data: window.__data, parameters: {} }); });
    await page.waitForFunction(() => {
      const d = document.querySelector('rdnext-viewer').shadowRoot.querySelector('dialog');
      return d && d.open;
    });
  });

  await t('selecting Country refreshes City via the engine\'s own parameterOptions (cascading dynamicValues)', async () => {
    const root = page.locator('rdnext-viewer');
    const selects = root.locator('dialog select');
    await selects.nth(0).selectOption({ label: 'Bangladesh' });
    // City's <select> is rebuilt asynchronously from engine.parameterOptions(); wait for it to carry 2 options.
    await page.waitForFunction(() => {
      const sels = document.querySelector('rdnext-viewer').shadowRoot.querySelectorAll('dialog select');
      return sels[1] && sels[1].options.length === 2;
    });
    const labels = await selects.nth(1).locator('option').allTextContents();
    assert.deepEqual(labels.sort(), ['Chittagong', 'Dhaka'].sort());

    await selects.nth(0).selectOption({ label: 'India' });
    await page.waitForFunction(() => {
      const sels = document.querySelector('rdnext-viewer').shadowRoot.querySelectorAll('dialog select');
      return sels[1] && sels[1].options.length === 1;
    });
    const labelsIN = await selects.nth(1).locator('option').allTextContents();
    assert.deepEqual(labelsIN, ['Mumbai']);
  });

  await t('OK renders the report through the TypeScript reference engine', async () => {
    await page.locator('rdnext-viewer').getByRole('button', { name: 'OK' }).click();
    const ok = await page.evaluate(() => window.__loadResult);
    assert.equal(await ok, true);
    const pageCount = await page.evaluate(() => window.__viewer.pageCount);
    assert.equal(pageCount, 1);
    const frameText = await page.frameLocator('rdnext-viewer >> iframe').locator('body').innerText();
    assert.match(frameText, /Row 1/);
  });

  await t('zoom scales the iframe', async () => {
    await page.evaluate(() => { window.__viewer.zoom = 1.5; });
    const transform = await page.evaluate(() => document.querySelector('rdnext-viewer').shadowRoot.querySelector('iframe').style.transform);
    assert.equal(transform, 'scale(1.5)');
  });

  await t('export(format, { download: false }) returns real bytes from the engine', async () => {
    const size = await page.evaluate(async () => {
      const blob = await window.__viewer.export('pdf', { download: false });
      return blob.size;
    });
    assert.ok(size > 100, `expected a non-trivial PDF, got ${size} bytes`);
  });

  await t('no console/page errors were logged along the way', async () => {
    assert.deepEqual(errors, []);
  });

  console.log('\nAll rdnext-viewer e2e checks passed.');
} catch (err) {
  console.error(`\nFAILED at step "${step}":`, err);
  if (errors.length) console.error('Captured browser errors:', errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  await server.close();
}
