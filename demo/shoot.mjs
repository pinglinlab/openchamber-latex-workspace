// Builds the editor against demo/mock-sdk.ts and writes mock-host screenshots to dist/screenshots.
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'demo');
const shots = path.join(root, 'dist', 'screenshots');
await mkdir(out, { recursive: true }); await mkdir(shots, { recursive: true });
await build({ entryPoints: [path.join(root, 'src/editor.ts')], bundle: true, format: 'iife', platform: 'browser', outfile: path.join(out, 'main.js'),
  alias: { '@openchamber/sdk/ui': path.join(root, 'demo/mock-sdk.ts'), '@openchamber/sdk': path.join(root, 'demo/mock-sdk.ts') } });
await copyFile(path.join(root, 'src/index.html'), path.join(out, 'index.html'));

const themes = {
  light: '--oc-bg:#fbfbfa;--oc-fg:#1f2328;--oc-muted:#656d76;--oc-border:#d8dce0;--oc-primary:#2f55d4',
  dark: '--oc-bg:#16181d;--oc-fg:#e6e8eb;--oc-muted:#8b929c;--oc-border:#2c3038;--oc-primary:#6f93ff',
};
const browser = await chromium.launch();
async function open(theme, size = { width: 1280, height: 780 }) {
  const page = await browser.newPage({ viewport: size, deviceScaleFactor: 2 });
  await page.goto(pathToFileURL(path.join(out, 'index.html')).href);
  await page.addStyleTag({ content: `:root{${themes[theme]}}` });
  await page.waitForSelector('#workspace:not([hidden])');
  return page;
}
const file = n => path.join(shots, n);

for (const theme of ['light', 'dark']) {
  const page = await open(theme);
  await page.click('#split');
  await page.waitForSelector('.preview-page img', { timeout: 8000 });
  await page.waitForTimeout(700);
  // put the cursor on the equation line and jump: highlighter appears on the PDF
  await page.evaluate(() => { const l = [...document.querySelectorAll('.cm-line')].find(e => e.textContent.includes('\\frac')); l?.scrollIntoView(); });
  const line = page.locator('.cm-line', { hasText: 'frac' }).first();
  await line.click();
  await page.click('#jump');
  await page.waitForTimeout(450);
  await page.screenshot({ path: file(`split-${theme}.png`) });
  if (theme === 'light') {
    await page.click('#options'); await page.click('#tab-log'); await page.waitForTimeout(150);
    await page.screenshot({ path: file('options-and-log.png') });
    await page.click('#tab-remote'); await page.click('#remote-load'); await page.waitForTimeout(400);
    await page.selectOption('#remote-project', { index: 1 });
    await page.screenshot({ path: file('overleaf.png') });
  }
  await page.close();
}
const mobile = await open('light', { width: 420, height: 820 });
await mobile.click('#preview-button'); await mobile.waitForSelector('.preview-page img', { timeout: 8000 }); await mobile.waitForTimeout(500);
await mobile.screenshot({ path: file('narrow.png') });
await browser.close();
console.log('screenshots written to', shots);
