import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// Load the branch's real markup and navigation modules without accounts or APIs.
const origin = 'http://localhost:43912';
const markup = (await readFile('operator/index.html', 'utf8'))
  .replace(/<div class="operator-boot-loading"[^>]*>[\s\S]*?<\/div>/, '')
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  .replace('</body>', '<script type="module" src="/operator/shell.js"></script><script type="module" src="/operator/app-search.js"></script></body>');
const modules = new Map(await Promise.all(['shell.js', 'shell-navigation.js', 'app-search.js'].map(async name => [
  `/operator/${name}`, await readFile(`operator/${name}`, 'utf8')
])));
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, serviceWorkers: 'block' });
    const pageErrors = [];
    // Intentionally keep optional discovery pending until the core Helm result is visible.
    let releaseSitemap;
    const sitemapGate = new Promise(resolve => { releaseSitemap = resolve; });
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const path = url.pathname;
      if (modules.has(path)) return route.fulfill({ contentType: 'text/javascript', body: modules.get(path) });
      if (path === '/operator/') return route.fulfill({ contentType: 'text/html', body: markup });
      if (path === '/sitemap.xml') {
        return sitemapGate.then(() => route.fulfill({ contentType: 'application/xml', body: '<urlset/>' }));
      }
      if (path.endsWith('.css') || path.endsWith('.png') || path.endsWith('.webmanifest')) return route.abort();
      return route.fulfill({ contentType: 'text/html', body: '<h1>Standalone app</h1>' });
    });
    async function searchHelm() {
      // Explicitly await real module evaluation; fail on import errors instead of an opaque locator timeout.
      await page.evaluate(async () => {
        await import('/operator/shell.js');
        await import('/operator/app-search.js');
      });
      const input = page.locator('#operator-input');
      await input.fill('');
      // Explicit launch intent works with both the existing and main-branch composer contract.
      await input.fill('open helm');
      const top = page.locator('.app-search-result[data-top-result]');
      try {
        await top.waitFor();
      } catch (error) {
        const state = await page.evaluate(() => ({
          input: document.querySelector('#operator-input')?.value,
          hidden: document.querySelector('#app-search-results')?.hidden,
          matches: document.querySelector('#app-search-count')?.textContent,
          links: document.querySelector('#app-search-list')?.querySelectorAll('a').length
        }));
        throw new Error(`App search failed at ${width}px: ${JSON.stringify({ state, pageErrors })}`, { cause: error });
      }
      assert.equal(await top.getAttribute('href'), '/helm/');
    }
    await page.goto(`${origin}/operator/`);
    try {
      await searchHelm();
    } finally {
      releaseSitemap();
    }
    for (const selector of ['.header-actions a[href="/helm/"]', '.app-search-result[data-top-result]']) {
      await page.locator(selector).click();
      await page.waitForURL(`${origin}/helm/`);
      assert.equal(page.frames().length, 1, 'Helm is the top-level page');
      await page.goBack();
      await searchHelm();
    }
    await page.locator('#app-search-close').click();
    await page.locator('.operator-start__tools a[href="/calendar/"]').click();
    await page.waitForURL(`${origin}/calendar/`);
    await page.goBack();
    await page.evaluate(() => {
      const article = document.createElement('article');
      article.className = 'message assistant';
      article.dataset.nodeId = 'result';
      article.innerHTML = '<a class="message-action" href="/life-space/">Open notes</a>';
      document.querySelector('#operator-log').append(article);
      window.dispatchEvent(new PopStateEvent('popstate', { state: {
        kind: '3dvr-operator-shell-v1', nodeId: 'result', workspaceUrl: '/helm/'
      } }));
    });
    await page.locator('.message-focus-nav').waitFor();
    assert.equal(page.url(), `${origin}/operator/`, 'legacy history does not reopen an app');
    assert.equal(await page.locator('iframe').count(), 0);
    await page.locator('.message-action').click();
    await page.waitForURL(`${origin}/life-space/`);
    await page.close();
    console.log(`PASS: direct app navigation and legacy history at ${width}px`);
  }
} finally {
  await browser.close();
}
