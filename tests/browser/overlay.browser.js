import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hostileStyles = `
  html { font-style: italic; letter-spacing: 8px; text-align: center; text-transform: uppercase; }
  body { font: italic 32px / 3 serif; color: magenta; text-align: center;
    text-transform: uppercase; letter-spacing: 8px; writing-mode: vertical-rl; direction: rtl; }
  section { padding: 130px 0 !important; margin: 75px !important; min-height: 600px !important; }
  article { padding: 100px !important; min-height: 500px !important; }
  button { width: 260px !important; height: 120px !important; font: 50px serif !important; }
  code { font: italic 36px serif !important; white-space: normal !important; }
  svg { width: 150px !important; height: 150px !important; }
  .bf-header { padding: 200px !important; }
  #brew-finder-overlay-host { display: none !important; transform: scale(.3) !important; }
`;

let server;
let origin;
let directory;
let context;
let worker;
let page;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/host.css') {
      res.setHeader('Content-Type', 'text/css');
      let styles = url.searchParams.has('hostile') ? hostileStyles : '';
      if (url.searchParams.has('horizontal')) styles += 'body { writing-mode: horizontal-tb; }';
      if (url.searchParams.has('transformed')) styles += 'body { transform: scale(.75); filter: blur(6px); overflow: hidden; height: 200px; }';
      res.end(styles);
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    // Content scripts and their constructed stylesheets must work under page CSP.
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; img-src 'self'");
    res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
      <link rel="stylesheet" href="/host.css${url.search}"></head><body>
      <section id="page-section">Host page section</section><button id="page-button">Host button</button>
      </body></html>`);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://localhost:${server.address().port}`;

  directory = await mkdtemp(join(tmpdir(), 'brew-finder-browser-'));
  const extensionPath = join(directory, 'extension');
  await cp(new URL('../../extension/', import.meta.url), extensionPath, {
    recursive: true,
    filter: source => !source.includes(`${join('extension', 'data')}`),
  });
  await mkdir(join(extensionPath, 'data'), { recursive: true });
  await writeFile(join(extensionPath, 'data/domain-map.json'), JSON.stringify({
    localhost: [{ name: 'open-design', type: 'cask', tap: 'homebrew/cask', homepage: origin }],
  }));
  await writeFile(join(extensionPath, 'data/github-map.json'), '{}');
  context = await chromium.launchPersistentContext(join(directory, 'profile'), {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 800 },
    colorScheme: 'light',
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
});

beforeEach(async () => {
  await worker.evaluate(async () => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set({ languageOverride: 'zh_CN' });
  });
  page = await context.newPage();
});

afterEach(async () => { await page?.close(); });
afterAll(async () => {
  await context?.close();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function openOverlay(query = '') {
  await page.goto(`${origin}/${query}`);
  await page.locator('#brew-finder-overlay').waitFor({ state: 'attached' });
}

async function metrics() {
  return page.locator('#brew-finder-overlay').evaluate(overlay => {
    const style = getComputedStyle(overlay);
    const rect = overlay.getBoundingClientRect();
    const header = overlay.querySelector('.bf-header').getBoundingClientRect();
    const list = overlay.querySelector('.bf-match-list').getBoundingClientRect();
    const copy = overlay.querySelector('.bf-copy').getBoundingClientRect();
    const code = getComputedStyle(overlay.querySelector('.bf-command'));
    return {
      width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom,
      topBlank: header.top - rect.top, bottomBlank: rect.bottom - list.bottom,
      copyWidth: copy.width, copyHeight: copy.height,
      fontSize: style.fontSize, fontStyle: style.fontStyle, lineHeight: style.lineHeight,
      textAlign: style.textAlign, textTransform: style.textTransform,
      letterSpacing: style.letterSpacing, writingMode: style.writingMode,
      direction: style.direction, codeFont: code.font, codeWhiteSpace: code.whiteSpace,
    };
  });
}

describe('overlay style isolation in a real MV3 extension', () => {
  it('keeps the same layout under global, class, important, and inherited page styles', async () => {
    await openOverlay();
    const clean = await metrics();
    await openOverlay('?hostile');
    const hostile = await metrics();
    expect(hostile).toEqual(clean);
    expect(hostile.topBlank).toBe(1);
    expect(hostile.bottomBlank).toBe(1);
    expect(hostile.height).toBeLessThan(250);
    expect(hostile.right).toBe(1256);
    expect(hostile.bottom).toBe(776);
    expect(hostile.copyWidth).toBe(34);
    expect(hostile.copyHeight).toBe(34);
    expect(await page.locator('#page-section').evaluate(el => getComputedStyle(el).paddingTop)).toBe('130px');
    // Chromium's vertical document screenshot offset also affects ordinary fixed elements.
    // Capture a horizontal page while retaining the other conflicts and body transforms.
    await openOverlay('?hostile&horizontal&transformed');
    expect(await metrics()).toEqual(clean);
    await mkdir('.build', { recursive: true });
    await page.screenshot({ path: '.build/overlay-isolation-page.png' });
    await page.locator('#brew-finder-overlay').screenshot({ path: '.build/overlay-isolation.png' });
  });

  it('mounts the UI and its stylesheet inside the shadow root without global CSS injection', async () => {
    await openOverlay();
    expect(await page.evaluate(() => {
      const host = document.getElementById('brew-finder-overlay-host');
      return {
        shadow: !!host?.shadowRoot,
        rootMounted: host?.parentElement === document.documentElement,
        sheets: host?.shadowRoot?.adoptedStyleSheets.length,
        lightDomOverlay: !!document.getElementById('brew-finder-overlay'),
      };
    })).toEqual({ shadow: true, rootMounted: true, sheets: 1, lightDomOverlay: false });
    expect(await page.locator('#page-section').evaluate(el => getComputedStyle(el).paddingTop)).toBe('0px');
    expect(await page.locator('#page-button').evaluate(el => getComputedStyle(el).width)).not.toBe('34px');
  });

  it('copies the install command from the isolated UI', async () => {
    await openOverlay('?hostile');
    await page.getByRole('button', { name: '复制安装命令', exact: true }).click();
    await page.locator('.bf-copy.bf-is-copied').waitFor();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('brew install --cask open-design');
  });

  it.each(['site', 'all'])('persists %s dismissal and removes the entire shadow host', async scope => {
    await openOverlay('?hostile');
    await page.getByRole('button', { name: '关闭', exact: true }).click();
    await page.getByRole('dialog').waitFor();
    await page.getByRole('button', { name: scope === 'site' ? '关闭本站提醒' : '关闭所有提醒', exact: true }).click();
    expect(await page.locator('#brew-finder-overlay-host').count()).toBe(0);
    await expect.poll(() => worker.evaluate(() => chrome.storage.local.get(null))).toMatchObject(
      scope === 'site' ? { overlayDismissBehavior: 'site', overlayDismissedDomains: ['localhost'] } : { overlayEnabled: false },
    );
    await page.reload({ waitUntil: 'networkidle' });
    expect(await page.locator('#brew-finder-overlay').count()).toBe(0);
  });

  it('preserves the mobile layout, dark theme, and explicit RTL locale', async () => {
    await worker.evaluate(() => chrome.storage.local.set({ languageOverride: 'ar' }));
    await page.setViewportSize({ width: 390, height: 600 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await openOverlay('?hostile');
    const result = await metrics();
    expect(result.width).toBe(366);
    expect(result.direction).toBe('rtl');
    expect(result.writingMode).toBe('horizontal-tb');
    expect(result.topBlank).toBe(1);
    expect(await page.locator('#brew-finder-overlay').evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(23, 23, 23)');
    await page.locator('.bf-close').click();
    await page.getByRole('dialog').waitFor();
  });
});
