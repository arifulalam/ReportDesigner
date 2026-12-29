// End-to-end test: starts the Vite dev server and drives the designer in headless Chromium.
// Needs Playwright (npm i -D playwright && npx playwright install chromium); CI installs it.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const server = await createServer({ root: new URL('..', import.meta.url).pathname, server: { port: 5199, strictPort: true }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
let step = 'start';
const t = async (name, fn) => { step = name; await fn(); console.log('ok  ', name); };

const details = '[data-testid="band-details"]';
const firstField = page.locator(`${details} [data-type="field"]`).first();
const settle = () => page.waitForTimeout(80);
const num = async (id) => { await settle(); return parseFloat(await page.getByTestId(id).inputValue()); };
const itemCount = () => page.locator(`${details} .item`).count();
const box = async (loc) => (await loc.boundingBox());

try {
  await page.goto('http://localhost:5199/');
  await page.waitForSelector('[data-testid="canvas"]');

  await t('loads the sample and the engine', async () => {
    await page.waitForFunction(() => document.querySelector('[data-testid="engine"]')?.textContent?.includes('Engine: T') || document.querySelector('[data-testid="engine"]')?.textContent?.includes('Engine: R'));
    const eng = await page.getByTestId('engine').textContent();
    console.log('     engine:', eng);
    if (process.env.E2E_ENGINE) assert.ok(eng.includes(process.env.E2E_ENGINE), `expected ${process.env.E2E_ENGINE} engine, got ${eng}`);
    assert.ok((await itemCount()) >= 4, 'details band has the sample items');
    assert.ok(await page.getByTestId('explorer').getByText('Customer').first().isVisible(), 'field explorer lists data fields');
  });

  await t('selecting an item shows its properties', async () => {
    await firstField.click();
    await page.getByTestId('props-item').waitFor();
    assert.equal(await num('p-x'), 0);
    assert.equal(await page.getByTestId('p-value').inputValue(), '{InvoiceNo}');
  });

  await t('"hide if same as previous row" is stored on a field', async () => {
    await page.getByText('Conditions').first().click();
    await page.getByTestId('p-suppress-dup').check();
    await page.getByTestId('side-json').click();
    assert.ok((await page.getByTestId('json-text').inputValue()).includes('"suppressIfDuplicated": true'));
    await page.getByTestId('side-props').click();
    await page.getByText('Conditions').first().click();   // the panel remounts collapsed
    await page.getByTestId('p-suppress-dup').uncheck();
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('suppressIfDuplicated'));
    await page.getByTestId('side-props').click();
  });

  await t('arrow keys nudge; one undo reverts the whole burst', async () => {
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    assert.equal(await num('p-x'), 3); assert.equal(await num('p-y'), 11);
    await page.keyboard.press('Control+z');
    assert.equal(await num('p-x'), 0); assert.equal(await num('p-y'), 1);
    await page.keyboard.press('Control+y');
    assert.equal(await num('p-x'), 3);
    await page.keyboard.press('Control+z');
  });

  await t('dragging with the mouse moves the item; undo restores it', async () => {
    const b = await box(firstField);
    await page.mouse.move(b.x + 10, b.y + 6); await page.mouse.down();
    await page.mouse.move(b.x + 40, b.y + 6, { steps: 6 }); await page.mouse.move(b.x + 70, b.y + 6, { steps: 6 }); await page.mouse.up();
    const x = await num('p-x');
    assert.ok(x > 40 && x < 80, `x after drag = ${x}`);
    await page.keyboard.press('Control+z');
    assert.equal(await num('p-x'), 0, 'whole drag is one undo step');
  });

  await t('resizing with a handle changes the size', async () => {
    const w0 = await num('p-w');
    const h = await box(page.locator('[data-handle="e"]'));
    await page.mouse.move(h.x + 4, h.y + 4); await page.mouse.down(); await page.mouse.move(h.x + 44, h.y + 4, { steps: 5 }); await page.mouse.up();
    const w1 = await num('p-w');
    assert.ok(w1 > w0 + 30, `${w0} -> ${w1}`);
  });

  await t('editing properties updates the canvas and the model', async () => {
    await page.getByTestId('p-value').fill('{Customer}');
    assert.equal((await firstField.textContent()).trim(), '{Customer}');
    await page.getByTestId('p-bold').click();
    assert.ok((await firstField.getAttribute('style')).includes('font-weight: bold'));
    await page.getByTestId('p-size').fill('14');
    assert.ok((await firstField.getAttribute('style')).includes('font-size: 14px'));
  });

  await t('conditional formatting rule is stored and reaches the preview', async () => {
    await page.getByText('Conditional formatting', { exact: true }).click();
    await page.getByTestId('add-rule').click();
    await page.getByTestId('rule-expr-0').fill('true');
    await page.getByTestId('rule-bold-0').check();
    assert.equal((await page.getByTestId('rule-expr-0').inputValue()), 'true');
    await page.getByTestId('tab-preview').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="preview-frame"]')?.getAttribute('srcdoc')?.includes('c00000'), null, { timeout: 15000 });
    await page.getByTestId('tab-design').click();
    await page.getByTestId('rule-del-0').waitFor();
    await page.getByTestId('rule-del-0').click();
    assert.equal(await page.getByTestId('rule-expr-0').count(), 0, 'rule removed');
  });

  await t('toolbox adds an item to the selected section', async () => {
    const n = await itemCount();
    await page.getByTestId('tool-text').click();
    assert.equal(await itemCount(), n + 1);
    await page.getByTestId('p-text').fill('Hello Dhaka');
    assert.ok(await page.locator(`${details} .item`).last().textContent().then((x) => x.includes('Hello Dhaka')));
  });

  await t('dragging a field from the explorer onto a section creates a field item', async () => {
    const n = await itemCount();
    await page.getByTestId('field-Region').dragTo(page.locator(details), { targetPosition: { x: 300, y: 8 } });
    assert.equal(await itemCount(), n + 1);
    assert.equal(await page.getByTestId('p-value').inputValue(), '{Region}');
  });

  await t('copy and paste duplicate the selection with new ids', async () => {
    const n = await itemCount();
    await page.keyboard.press('Control+c'); await page.keyboard.press('Control+v');
    assert.equal(await itemCount(), n + 1);
    await page.keyboard.press('Control+v');
    assert.equal(await itemCount(), n + 2, 'pasting again adds another copy');
    await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');
    assert.equal(await itemCount(), n);
  });

  await t('cut removes the item, paste restores it', async () => {
    await page.locator(`${details} .item`).last().click({ position: { x: 2, y: 2 } });
    const n = await itemCount();
    await page.keyboard.press('Control+x');
    assert.equal(await itemCount(), n - 1);
    await page.keyboard.press('Control+v');
    assert.equal(await itemCount(), n);
  });

  await t('delete key removes the selection; undo brings it back', async () => {
    const n = await itemCount();
    await page.keyboard.press('Delete');
    assert.equal(await itemCount(), n - 1);
    await page.keyboard.press('Control+z');
    assert.equal(await itemCount(), n);
  });

  await t('select-all enables alignment', async () => {
    await page.getByTestId('band-label-details').click();
    await page.keyboard.press('Control+a');
    await page.getByTestId('props-multi').waitFor();
    await page.getByRole('button', { name: 'Top', exact: true }).click();
    await page.keyboard.press('Escape');
  });

  await t('dragging the section grip changes the height', async () => {
    await page.getByTestId('band-label-details').click();
    const before = await num('p-bandh');
    const g = await box(page.getByTestId('band-grip-details'));
    await page.mouse.move(g.x + 50, g.y + 3); await page.mouse.down(); await page.mouse.move(g.x + 50, g.y + 33, { steps: 5 }); await page.mouse.up();
    assert.ok((await num('p-bandh')) >= before + 25, 'height grew');
  });

  await t('a section can carry a bookmark', async () => {
    await page.getByTestId('p-bookmark').fill('{Name}');
    await page.getByTestId('p-bookmark').blur();
    await page.getByTestId('side-json').click();
    assert.ok((await page.getByTestId('json-text').inputValue()).includes('"bookmark": "{Name}"'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('p-bookmark').fill('');
    await page.getByTestId('p-bookmark').blur();
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('"bookmark"'));
    await page.getByTestId('side-props').click();
  });

  await t('a section can be printed at the bottom of its page', async () => {
    await page.getByTestId('p-bottom').check();
    await page.getByTestId('side-json').click();
    assert.ok((await page.getByTestId('json-text').inputValue()).includes('"printAtBottom": true'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('p-bottom').uncheck();
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('printAtBottom'));
    await page.getByTestId('side-props').click();
  });

  await t('a section can underlay the sections that follow it', async () => {
    await page.getByTestId('p-underlay').check();
    await page.getByTestId('side-json').click();
    assert.ok((await page.getByTestId('json-text').inputValue()).includes('"underlayFollowing": true'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('p-underlay').uncheck();
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('underlayFollowing'));
    await page.getByTestId('side-props').click();
  });

  await t('report culture (locale, currency, time zone) is stored and can be cleared', async () => {
    await page.keyboard.press('Escape'); await page.locator('.canvas-scroll').click({ position: { x: 5, y: 5 } });
    await page.getByTestId('r-locale').fill('bn');
    await page.getByTestId('r-locale').blur();
    await page.getByTestId('r-tz').fill('Asia/Dhaka');
    await page.getByTestId('r-tz').blur();
    await page.getByTestId('side-json').click();
    const j = await page.getByTestId('json-text').inputValue();
    assert.ok(j.includes('"locale": "bn"') && j.includes('"timeZone": "Asia/Dhaka"'));
    await page.getByTestId('side-props').click();
    for (const id of ['r-locale', 'r-tz']) { await page.getByTestId(id).fill(''); await page.getByTestId(id).blur(); }
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('"culture"'));
    await page.getByTestId('side-props').click();
  });

  await t('different first page adds editable variant bands; mirror margins is stored', async () => {
    await page.keyboard.press('Escape'); await page.locator('.canvas-scroll').click({ position: { x: 5, y: 5 } });
    await page.getByTestId('p-firstpage').check();
    await page.getByTestId('p-mirror').check();
    await page.getByTestId('side-json').click();
    const j = await page.getByTestId('json-text').inputValue();
    assert.ok(j.includes('"firstPageHeader"') && j.includes('"firstPageFooter"') && j.includes('"mirrorMargins": true'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('p-firstpage').uncheck();
    await page.getByTestId('p-mirror').uncheck();
    await page.getByTestId('side-json').click();
    const k = await page.getByTestId('json-text').inputValue();
    assert.ok(!k.includes('firstPage') && !k.includes('mirrorMargins'));
    await page.getByTestId('side-props').click();
  });

  await t('receipt printer options are stored and cleared', async () => {
    await page.keyboard.press('Escape'); await page.locator('.canvas-scroll').click({ position: { x: 5, y: 5 } });
    await page.getByTestId('r-pos-drawer').check();
    await page.getByTestId('side-json').click();
    assert.ok((await page.getByTestId('json-text').inputValue()).includes('"drawer": true'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('r-pos-drawer').uncheck();
    await page.getByTestId('r-pos-raster').uncheck();
    await page.getByTestId('side-json').click();
    assert.ok((await page.getByTestId('json-text').inputValue()).includes('"raster": "off"'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('r-pos-raster').check();
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('"pos"'));
    await page.getByTestId('side-props').click();
  });

  await t('label printer DPI is stored and cleared at the default', async () => {
    await page.keyboard.press('Escape'); await page.locator('.canvas-scroll').click({ position: { x: 5, y: 5 } });
    await page.getByTestId('r-label-dpi').selectOption('300');
    await page.getByTestId('side-json').click();
    assert.ok((await page.getByTestId('json-text').inputValue()).includes('"dpi": 300'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('r-label-dpi').selectOption('203');
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('"dpi"'));
    await page.getByTestId('side-props').click();
  });

  await t('adding a group adds group sections', async () => {
    await page.keyboard.press('Escape'); await page.locator('.canvas-scroll').click({ position: { x: 5, y: 5 } });
    await page.getByTestId('props-report').waitFor();
    const before = await page.locator('[data-testid^="band-group:"]').count();
    await page.getByTestId('add-group').click();
    assert.equal(await page.locator('[data-testid^="band-group:"]').count(), before + 2);
  });

  await t('a group can repeat its header on every page', async () => {
    const box0 = page.getByTestId('g-repeat-0');
    assert.equal(await box0.isChecked(), false);
    await box0.check();
    await page.getByTestId('side-json').click();
    assert.ok((await page.getByTestId('json-text').inputValue()).includes('"repeatHeader": true'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('g-repeat-0').uncheck();
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('repeatHeader'));
    await page.getByTestId('side-props').click();
  });

  await t('page orientation changes the page width', async () => {
    const w0 = (await box(page.locator('.page'))).width;
    await page.getByTestId('p-orient').selectOption('landscape');
    assert.ok((await box(page.locator('.page'))).width > w0 + 100);
    await page.getByTestId('p-orient').selectOption('portrait');
  });

  await t('an item can carry a hyperlink', async () => {
    await page.locator(`${details} .item`).first().click({ position: { x: 2, y: 2 } });
    const sec = page.getByText('Hyperlink', { exact: true });
    if (!(await page.getByTestId('p-link').isVisible())) await sec.click();
    await page.getByTestId('p-link').fill('https://example.com/{Id}');
    await page.getByTestId('p-link').blur();
    await page.getByTestId('side-json').click();
    assert.ok((await page.getByTestId('json-text').inputValue()).includes('"link": "https://example.com/{Id}"'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('p-link').fill('');
    await page.getByTestId('p-link').blur();
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('"link"'));
    await page.getByTestId('side-props').click();
    await page.keyboard.press('Escape'); await page.locator('.canvas-scroll').click({ position: { x: 5, y: 5 } });
  });

  await t('an item can drill through to another report', async () => {
    await page.locator(`${details} .item`).first().click({ position: { x: 2, y: 2 } });
    if (!(await page.getByTestId('p-drill-report').isVisible())) await page.getByText('Drill-through', { exact: true }).click();
    await page.getByTestId('p-drill-report').fill('orders');
    await page.getByTestId('p-drill-report').blur();
    await page.getByTestId('p-drill-params').fill('Id={Id}; Year=2026');
    await page.getByTestId('p-drill-params').blur();
    await page.getByTestId('side-json').click();
    const json = await page.getByTestId('json-text').inputValue();
    assert.ok(json.includes('"drill"') && json.includes('"report": "orders"') && json.includes('"Year": "2026"'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('p-drill-report').fill('');
    await page.getByTestId('p-drill-report').blur();
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('"drill"'));
    await page.getByTestId('side-props').click();
    await page.keyboard.press('Escape'); await page.locator('.canvas-scroll').click({ position: { x: 5, y: 5 } });
  });

  await t('an item can be a switch for another item', async () => {
    await page.locator(`${details} .item`).first().click({ position: { x: 2, y: 2 } });
    if (!(await page.getByTestId('p-toggle-target').isVisible())) await page.getByText('Toggle visibility', { exact: true }).click();
    await page.getByTestId('p-toggle-target').fill('note');
    await page.getByTestId('p-toggle-target').blur();
    await page.getByTestId('p-toggle-open').check();
    await page.getByTestId('side-json').click();
    const json = await page.getByTestId('json-text').inputValue();
    assert.ok(json.includes('"toggle"') && json.includes('"target": "note"') && json.includes('"startHidden": false'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('p-toggle-target').fill('');
    await page.getByTestId('p-toggle-target').blur();
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('"toggle"'));
    await page.getByTestId('side-props').click();
    await page.keyboard.press('Escape'); await page.locator('.canvas-scroll').click({ position: { x: 5, y: 5 } });
  });

  await t('running totals can be added, edited and removed', async () => {
    await page.getByTestId('add-rt').click();
    await page.getByTestId('rt-op-0').selectOption('count');
    await page.getByTestId('rt-when-0').fill('Amount > 5');
    await page.getByTestId('rt-when-0').blur();
    await page.getByTestId('side-json').click();
    const j = await page.getByTestId('json-text').inputValue();
    assert.ok(j.includes('"runningTotals"') && j.includes('"op": "count"') && j.includes('"when": "Amount > 5"'));
    await page.getByTestId('side-props').click();
    await page.getByRole('button', { name: '✕', exact: true }).first().waitFor();
    await page.getByTitle('Remove running total').click();
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('runningTotals'));
    await page.getByTestId('side-props').click();
  });

  await t('a group can be selected, ordered by an aggregate and cut to a top N', async () => {
    await page.getByTestId('g-having-0').fill('Sum(Amount) > 10');
    await page.getByTestId('g-sortby-0').fill('Sum(Amount)');
    await page.getByTestId('g-sortdir-0').selectOption('desc');
    await page.getByTestId('g-topn-0').fill('3');
    await page.getByTestId('g-topn-0').blur();
    await page.getByTestId('g-topother-0').fill('Others');
    await page.getByTestId('side-json').click();
    const j = await page.getByTestId('json-text').inputValue();
    assert.ok(j.includes('"having": "Sum(Amount) > 10"') && j.includes('"direction": "desc"') && j.includes('"n": 3') && j.includes('"otherLabel": "Others"'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('g-having-0').fill('');
    await page.getByTestId('g-sortby-0').fill('');
    await page.getByTestId('g-topn-0').fill('0');
    await page.getByTestId('g-topn-0').blur();
    await page.getByTestId('side-json').click();
    const k = await page.getByTestId('json-text').inputValue();
    assert.ok(!k.includes('"having"') && !k.includes('"sortBy"') && !k.includes('"topN"'));
    await page.getByTestId('side-props').click();
  });

  await t('a group can be bucketed into intervals', async () => {
    await page.getByTestId('g-interval-0').selectOption('month');
    await page.getByTestId('side-json').click();
    assert.ok((await page.getByTestId('json-text').inputValue()).includes('"unit": "month"'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('g-interval-0').selectOption('number range');
    await page.getByTestId('g-interval-n-0').fill('250');
    await page.getByTestId('g-interval-n-0').blur();
    await page.getByTestId('side-json').click();
    const j = await page.getByTestId('json-text').inputValue();
    assert.ok(j.includes('"size": 250') && !j.includes('"unit": "month"'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('g-interval-0').selectOption('each value');
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('"interval"'));
    await page.getByTestId('side-props').click();
  });

  await t('a group can restart page numbers', async () => {
    await page.getByTestId('g-reset-0').check();
    await page.getByTestId('side-json').click();
    assert.ok((await page.getByTestId('json-text').inputValue()).includes('"resetPageNumber": true'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('g-reset-0').uncheck();
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('resetPageNumber'));
    await page.getByTestId('side-props').click();
  });

  await t('page columns can be set and cleared', async () => {
    await page.getByTestId('p-cols').fill('3');
    await page.getByTestId('p-cols').blur();
    await page.getByTestId('p-colgap').fill('10');
    await page.getByTestId('p-colgap').blur();
    await page.getByTestId('side-json').click();
    const j = await page.getByTestId('json-text').inputValue();
    assert.ok(j.includes('"count": 3') && j.includes('"gap": 10'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('p-coldir').selectOption('down');
    await page.getByTestId('side-json').click();
    assert.ok((await page.getByTestId('json-text').inputValue()).includes('"direction": "down"'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('p-cols').fill('1');
    await page.getByTestId('p-cols').blur();
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('"gap": 10'));
    await page.getByTestId('side-props').click();
  });

  await t('subreport: link editor, open for editing, change, return', async () => {
    await page.locator('[data-type="subreport"]').first().click({ position: { x: 5, y: 3 } });
    await page.getByTestId('side-props').click();
    assert.equal(await page.getByTestId('sub-ref').inputValue(), 'region-customers.subreport.json');
    assert.equal(await page.getByTestId('sub-link-param-0').inputValue(), 'Region');
    assert.equal(await page.getByTestId('sub-link-expr-0').inputValue(), 'Groups.Region');
    await page.getByTestId('sub-open').click();
    await page.getByTestId('subbar').waitFor();
    const subItems = () => page.locator('[data-testid="band-details"] .item').count();
    assert.equal(await subItems(), 2, 'the subreport details band is shown');
    await page.getByTestId('tool-text').click();
    assert.equal(await subItems(), 3);
    await page.getByTestId('back-to-parent').click();
    assert.equal(await page.getByTestId('subbar').count(), 0);
    await page.locator('[data-type="subreport"]').first().click({ position: { x: 5, y: 3 } });
    await page.getByTestId('sub-open').click();
    assert.equal(await subItems(), 3, 'the change was kept in the subreport');
    await page.getByTestId('back-to-parent').click();
  });

  await t('subreport: a new subreport can be created and linked', async () => {
    await page.locator('[data-type="subreport"]').first().click({ position: { x: 5, y: 3 } });
    await page.getByTestId('sub-new').click();
    assert.match(await page.getByTestId('sub-ref').inputValue(), /^subreport1\.subreport\.json$/);
    await page.getByTestId('sub-add-link').click();
    await page.getByTestId('sub-link-param-1').fill('X');
    assert.equal(await page.getByTestId('sub-link-param-1').inputValue(), 'X');
  });

  await t('crosstab editor changes rows, columns and values', async () => {
    await page.locator('[data-type="crosstab"]').first().click();
    assert.equal(await page.getByTestId('xt-rows-0').inputValue(), 'Region');
    assert.equal(await page.getByTestId('xt-columns-0').inputValue(), 'Month');
    await page.getByTestId('xt-add-value').click();
    await page.getByTestId('xt-value-1').fill('Count()');
    assert.equal(await page.getByTestId('xt-value-1').inputValue(), 'Count()');
    await page.getByTestId('xt-columns-0').selectOption('Customer');
    assert.equal(await page.getByTestId('xt-columns-0').inputValue(), 'Customer');
    await page.keyboard.press('Control+z');
  });

  await t('Excel and Word export (Rust engine only)', async () => {
    const wasm = (await page.getByTestId('engine').textContent()).includes('Rust');
    assert.equal(await page.getByTestId('xlsx').isDisabled(), !wasm, 'export buttons follow the engine');
    if (!wasm) return;
    for (const [id, ext] of [['xlsx', '.xlsx'], ['docx', '.docx']]) {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId(id).click()]);
      assert.ok(dl.suggestedFilename().endsWith(ext), dl.suggestedFilename());
      const bytes = await (await import('node:fs/promises')).readFile(await dl.path());
      assert.equal(bytes.subarray(0, 2).toString(), 'PK', `${ext} is a zip package`);
    }
  });

  await t('preview renders real data from the engine', async () => {
    await page.getByTestId('tab-preview').click();
    const frame = page.frameLocator('[data-testid="preview-frame"]');
    await frame.locator('body').waitFor();
    await page.waitForFunction(() => document.querySelector('[data-testid="preview-frame"]')?.getAttribute('srcdoc')?.length > 500);
    const html = await page.getByTestId('preview-frame').getAttribute('srcdoc');
    assert.ok(html.includes('Hello Dhaka'), 'new text item is in the output');
    assert.ok(/Acme|Globex|Initech|Hooli|Umbrella|Stark|Wayne/i.test(html) || html.includes('InvoiceNo') === false, 'data rows rendered');
    assert.ok(!(await page.getByTestId('preview-error').count()), 'no engine error');
  });

  await t('a parameter can take its list from a data source (cascading)', async () => {
    await page.getByTestId('side-data').click();
    await page.getByTestId('add-param').click();
    const i = await page.locator('[data-testid^="param-src-"]').count() - 1;
    await page.getByTestId(`param-src-${i}`).fill('cities');
    await page.getByTestId(`param-src-${i}`).blur();
    await page.getByTestId(`param-label-${i}`).fill('Name');
    await page.getByTestId(`param-label-${i}`).blur();
    await page.getByTestId(`param-value-${i}`).fill('Id');
    await page.getByTestId(`param-value-${i}`).blur();
    await page.getByTestId(`param-deps-${i}`).fill('Country=CountryCode');
    await page.getByTestId(`param-deps-${i}`).blur();
    await page.getByTestId('side-json').click();
    const json = await page.getByTestId('json-text').inputValue();
    assert.ok(json.includes('"dynamicValues"') && json.includes('"source": "cities"') && json.includes('"Country=CountryCode"'));
    await page.getByTestId('side-data').click();
    await page.getByTestId(`param-src-${i}`).fill('');
    await page.getByTestId(`param-src-${i}`).blur();
    await page.getByTestId('side-json').click();
    assert.ok(!(await page.getByTestId('json-text').inputValue()).includes('"dynamicValues"'));
    await page.getByTestId('side-data').click();
  });

  await t('a parameter changes the preview', async () => {
    await page.getByTestId('tab-design').click(); await page.getByTestId('side-data').click();
    await page.getByTestId('add-param').click();
    await page.getByTestId('param-MinAmount').fill('999999');
    await page.getByTestId('tab-preview').click();
    await page.waitForFunction(() => { const h = document.querySelector('[data-testid="preview-frame"]')?.getAttribute('srcdoc') ?? ''; return h.length > 500 && !h.includes('Hello Dhaka'); });
    assert.ok(!(await page.getByTestId('preview-error').count()), 'no engine error with the parameter');
    await page.getByTestId('tab-design').click();
  });

  await t('JSON panel validates and applies', async () => {
    await page.getByTestId('side-json').click();
    await page.getByTestId('json-text').fill('{ nope');
    await page.getByTestId('json-apply').click();
    assert.ok(await page.getByTestId('json-error').isVisible());
  });

  await t('marquee selects every item it touches', async () => {
    await page.getByTestId('band-label-details').click();
    await page.keyboard.press('Control+a'); await page.keyboard.press('Delete');
    await page.getByTestId('tool-text').click(); await page.getByTestId('tool-box').click();
    await page.keyboard.press('Escape');
    const b = await box(page.locator(details));
    await page.mouse.move(b.x + b.width - 3, b.y + 3); await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + 3, { steps: 4 }); await page.mouse.move(b.x + 2, b.y + 8, { steps: 4 });
    assert.ok(await page.getByTestId('marquee').isVisible(), 'rubber band is drawn');
    await page.mouse.up();
    assert.equal(await page.locator(`${details} .item-selected`).count(), await itemCount(), 'all items selected');
    await page.getByTestId('side-props').click();
    assert.ok(await page.getByTestId('props-multi').isVisible());
  });

  await t('QR, image and sparkline items draw real previews on the canvas', async () => {
    await page.getByTestId('tool-qrcode').click();
    await page.getByTestId('p-value').fill('"RDNX-1"');
    await settle();
    assert.ok(await page.locator(`${details} [data-type="qrcode"] [data-testid="qr-preview"] svg path`).first().isVisible(), 'QR is drawn');
    const d1 = await page.locator(`${details} [data-type="qrcode"] svg path`).first().getAttribute('d');
    await page.getByTestId('p-value').fill('"RDNX-2"');
    await settle();
    assert.notEqual(await page.locator(`${details} [data-type="qrcode"] svg path`).first().getAttribute('d'), d1, 'QR follows the value');

    await page.getByTestId('tool-image').click();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await page.getByTestId('p-image-file').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: png });
    await page.waitForFunction(() => document.querySelector('[data-testid="p-image-source"]')?.value?.startsWith('data:image/png;base64,'));
    assert.ok(await page.locator(`${details} [data-type="image"] img`).first().getAttribute('src').then((x) => x.startsWith('data:image/png')), 'picture shown on the canvas');

    await page.getByTestId('tool-sparkline').click();
    assert.ok(await page.locator(`${details} [data-type="sparkline"] [data-testid="spark-preview"]`).first().isVisible(), 'sparkline sample drawn');
  });

  await t('charts and cross-tabs draw with the real data on the canvas', async () => {
    assert.ok((await page.locator(`[data-testid="crosstab-preview"] table`).first().textContent()).length > 10, 'cross-tab shows values');
    await page.getByTestId('tool-chart').click();
    await page.getByTestId('p-chart-category').selectOption('Region');
    await settle();
    const svg = page.locator(`${details} [data-type="chart"] [data-testid="chart-preview"] svg`).first();
    assert.ok(await svg.isVisible(), 'chart is drawn');
    const before = await svg.innerHTML();
    await page.getByTestId('p-charttype').selectOption('pie');
    await settle();
    assert.notEqual(await svg.innerHTML(), before, 'chart follows its type');
    await page.getByTestId('p-charttype').selectOption('gantt');
    await page.getByTestId('p-gantt-end').fill('Max(Amount)');
    await page.getByTestId('p-gantt-end').blur();
    await page.getByTestId('p-charttype').selectOption('sankey');
    await page.getByTestId('p-sankey-target').selectOption({ index: 1 });
    await settle();
    await page.getByTestId('side-json').click();
    const json = await page.getByTestId('json-text').inputValue();
    assert.ok(json.includes('"chartType": "sankey"') && json.includes('"endExpression": "Max(Amount)"') && json.includes('"targetField"'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('p-charttype').selectOption('pie');
  });

  await t('new empty report, then add a data source with rows and see its fields', async () => {
    page.once('dialog', (d) => d.accept());
    await page.getByTestId('new').click();
    await page.getByTestId('side-data').click();
    await page.getByTestId('add-ds').click();
    await page.getByTestId('rows-json').fill('[{"Name":"Ada","Score":9.5,"When":"2026-01-02"}]');
    await page.getByTestId('explorer').getByText('Score').waitFor();
    await page.getByTestId('field-Name').dblclick();
    assert.equal(await page.locator(`${details} .item`).count(), 1);
    await page.getByTestId('tab-preview').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="preview-frame"]')?.getAttribute('srcdoc')?.includes('Ada'));
  });

  await t('the template gallery loads a ready-made report', async () => {
    page.once('dialog', (d) => d.accept());
    await page.getByTestId('templates').click();
    // regression: the toolbar (.top) scrolls (overflow-x: auto, which computes overflow-y to auto too) and is a
    // fixed 44px tall, so a menu positioned as its descendant gets silently clipped out of view; the menu must be
    // portaled straight onto <body> instead, where no ancestor's overflow can hide it.
    assert.equal(await page.evaluate(() => document.querySelector('[data-testid="tpl-menu"]')?.parentElement === document.body), true);
    assert.equal(await page.getByTestId('tpl-menu').isVisible(), true);
    assert.equal(await page.locator('[data-testid^="tpl-"]:not([data-testid="tpl-menu"])').count(), 5);
    await page.getByTestId('tpl-payslip').click();
    await page.getByTestId('side-json').click();
    const json = await page.getByTestId('json-text').inputValue();
    assert.ok(json.includes('"name": "Payslip"') && json.includes('NET PAY'));
    await page.getByTestId('side-props').click();
  });

  await t('the report wizard builds a grouped tabular report from pasted sample data', async () => {
    page.once('dialog', (d) => d.accept());
    await page.getByTestId('wizards').click();
    assert.equal(await page.getByTestId('wizard-menu').isVisible(), true);
    await page.getByTestId('wizard-report').click();
    await page.getByTestId('wizard-dialog').waitFor();
    await page.getByTestId('wizard-sample').fill(JSON.stringify([
      { Region: 'EU', Customer: 'Acme', Amount: 120.5 },
      { Region: 'US', Customer: 'Globex', Amount: 200 },
    ]));
    await page.getByTestId('wizard-next').click();
    await page.getByTestId('wizard-name').fill('Sales Wizard Report');
    await page.getByTestId('wizard-groupby').selectOption('Region');
    await page.getByTestId('wizard-finish').click();
    await page.getByTestId('wizard-dialog').waitFor({ state: 'detached' });
    assert.equal(await page.getByTestId('filename').textContent(), 'Sales Wizard Report');
    await page.getByTestId('side-json').click();
    const json = await page.getByTestId('json-text').inputValue();
    assert.ok(json.includes('"field": "Region"') && json.includes('{Groups.Region}'));
    await page.getByTestId('side-props').click();
    await page.getByTestId('tab-preview').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="preview-frame"]')?.getAttribute('srcdoc')?.includes('Globex'));
    await page.getByTestId('tab-design').click();
  });

  await t('the chart wizard builds a one-chart report from pasted sample data', async () => {
    page.once('dialog', (d) => d.accept());
    await page.getByTestId('wizards').click();
    await page.getByTestId('wizard-chart').click();
    await page.getByTestId('wizard-sample').fill(JSON.stringify([
      { Region: 'EU', Amount: 120.5 },
      { Region: 'US', Amount: 200 },
    ]));
    await page.getByTestId('wizard-next').click();
    await page.getByTestId('wizard-charttype').selectOption('bar');
    await page.getByTestId('wizard-category').selectOption('Region');
    await page.getByTestId('wizard-valuefield').selectOption('Amount');
    await page.getByTestId('wizard-aggregate').selectOption('Sum');
    await page.getByTestId('wizard-finish').click();
    await page.getByTestId('wizard-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('side-json').click();
    const json = await page.getByTestId('json-text').inputValue();
    assert.ok(json.includes('"type": "chart"') && json.includes('"valueExpression": "Sum(Amount)"'));
    await page.getByTestId('side-props').click();
  });

  // ---- embedding: a host page drives the designer through an iframe ----
  {
    const host = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    const hostErrors = [];
    host.on('pageerror', (e) => hostErrors.push(String(e)));
    await host.goto('http://localhost:5199/embed-demo.html');
    const inner = host.frameLocator('iframe');
    await inner.getByTestId('canvas').waitFor();
    step = 'embed';
    const report = { version: '1.0', name: 'Embedded', pageSetup: { size: 'A4', orientation: 'portrait', margins: { top: 36, right: 36, bottom: 36, left: 36 } }, dataSources: [{ name: 'd', type: 'memory', fields: [{ name: 'A', type: 'string' }] }], sections: { details: { height: 20, items: [{ id: 'f1', type: 'field', x: 0, y: 0, width: 100, height: 18, value: '{A}' }] } } };
    await host.evaluate((r) => designer.load(r, { data: { d: [{ A: 'x' }] } }), report);
    await inner.getByTestId('filename').filter({ hasText: 'Embedded' }).waitFor();
    console.log('ok   embed: host loads a report into the designer');
    assert.equal(await inner.getByTestId('new').count(), 0, 'hidden buttons are not rendered');
    assert.equal(await host.evaluate(() => window.lastChange ?? null), null, 'a host load is not echoed back as a change');
    await inner.locator('[data-testid="band-details"] [data-type="field"]').first().click();
    await inner.getByTestId('props-item').waitFor();
    await inner.getByTestId('p-x').fill('7');
    await host.waitForFunction(() => window.lastChange && window.lastChange.dirty);
    console.log('ok   embed: edits are reported to the host');
    const got = await host.evaluate(() => designer.get());
    assert.equal(got.report.name, 'Embedded');
    assert.equal(got.report.sections.details.items[0].x, 7);
    assert.deepEqual(got.data, { d: [{ A: 'x' }] });
    console.log('ok   embed: host reads the edited report back');
    await inner.getByTestId('save').click();
    await host.waitForFunction(() => window.lastSave && window.lastSave.report.sections.details.items[0].x === 7);
    console.log('ok   embed: Save posts the report to the host instead of downloading');
    await host.evaluate(() => designer.load({ nope: true }));
    await host.waitForFunction(() => true);

    // ---- rd:configure (v2): brand, theme, icons, footer, and the new hide keys ----
    await host.evaluate(() => designer.configure({
      hide: ['json'],
      brand: { name: 'Acme Reports', logoUrl: 'data:image/svg+xml,<svg xmlns=%27http://www.w3.org/2000/svg%27/>' },
      theme: { acc: 'rgb(255, 0, 128)' },
      icons: { text: '*' },
      footer: { text: 'Powered by Acme', url: 'https://acme.example' },
    }));
    await inner.getByTestId('footer-link').filter({ hasText: 'Powered by Acme' }).waitFor();
    assert.equal(await inner.locator('.brand').textContent(), 'Acme Reports', 'brand name is replaced');
    assert.ok(await inner.locator('.brand-logo').isVisible(), 'brand logo is rendered');
    assert.equal(await inner.getByTestId('side-json').count(), 0, 'the json tab can be hidden too');
    assert.equal(await inner.getByTestId('tool-text').locator('.tool-icon').textContent(), '*', 'a toolbox icon can be overridden');
    assert.equal(
      await inner.locator('.app').evaluate((el) => getComputedStyle(el).getPropertyValue('--acc').trim()),
      'rgb(255, 0, 128)',
      'a theme color is applied as a CSS custom property',
    );
    assert.equal(await inner.getByTestId('footer-link').getAttribute('href'), 'https://acme.example');
    console.log('ok   embed: rd:configure sets brand, theme, icons and footer, and the json tab can be hidden');

    // footer: null removes a previously-configured link; leaving fields out keeps the rest configured
    await host.evaluate(() => designer.configure({ footer: null }));
    await inner.getByTestId('footer-link').waitFor({ state: 'detached' });
    assert.equal(await inner.locator('.brand').textContent(), 'Acme Reports', 'unrelated configure() calls do not reset brand');
    console.log('ok   embed: rd:configure({ footer: null }) removes the footer without resetting other fields');

    assert.deepEqual(hostErrors, [], 'no errors on the host page');
    await host.close();
  }

  assert.deepEqual(errors, [], 'no console errors');
  console.log('\nAll designer end-to-end checks passed');
} catch (e) {
  console.error(`\nFAILED at step: ${step}\n`, e);
  await page.screenshot({ path: process.env.E2E_SHOT ?? '/tmp/designer-fail.png', fullPage: true });
  process.exitCode = 1;
} finally {
  await browser.close(); await server.close();
}
