// Versioned asset URLs (scripts/asset-versions.js): a script changed by a deploy must be fetched
// again even when a cache holds the old one for hours, which is what the hosting zone did on
// 2026-11-25 (every script kept for 4 hours under fresh HTML).
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('/tmp/pw-tools/node_modules/@playwright/test');
const { pageFiles } = require('../scripts/build-sw.js');

const ROOT = path.join(__dirname, '..');
const FOUR_HOURS = 'public, max-age=14400';

// A tiny site whose page is always revalidated and whose script is cached for 4 hours, like the
// misconfigured zone. `deploy` is the build the server is "on"; `versioned` says whether the page
// asks for the script by a versioned URL.
function startSite() {
  const state = { deploy: 1, versioned: true, scriptRequests: 0 };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://x');
    if (url.pathname === '/page.html') {
      const src = state.versioned ? `/a.js?v=build${state.deploy}` : '/a.js';
      response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-cache' });
      response.end(`<!doctype html><title>t</title><script src="${src}"></script>`);
    } else if (url.pathname === '/a.js') {
      state.scriptRequests += 1;
      response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': FOUR_HOURS });
      response.end(`window.runningBuild = ${state.deploy};`);
    } else {
      response.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    resolve({ state, server, origin: `http://127.0.0.1:${server.address().port}` });
  }));
}

test.describe('a cache that keeps scripts for 4 hours', () => {
  let site;
  test.beforeEach(async () => { site = await startSite(); });
  test.afterEach(() => new Promise((resolve) => site.server.close(resolve)));

  test('without a version in the URL the old script is served under the new page (the bug)', async ({ page }) => {
    site.state.versioned = false;
    await page.goto(`${site.origin}/page.html`);
    expect(await page.evaluate(() => window.runningBuild)).toBe(1);
    site.state.deploy = 2;
    await page.goto(`${site.origin}/page.html`);
    expect(await page.evaluate(() => window.runningBuild)).toBe(1);
  });

  test('with a version in the URL a changed script is fetched again, and an unchanged one is not', async ({ page }) => {
    await page.goto(`${site.origin}/page.html`);
    expect(await page.evaluate(() => window.runningBuild)).toBe(1);
    await page.goto(`${site.origin}/page.html`);
    expect(site.state.scriptRequests, 'the same version is served from the cache').toBe(1);
    site.state.deploy = 2;
    await page.goto(`${site.origin}/page.html`);
    expect(await page.evaluate(() => window.runningBuild)).toBe(2);
    expect(site.state.scriptRequests).toBe(2);
  });
});

// The shipped pages, through the same static server the other specs use.
// The same pages the build versions (scripts/build-sw.js pageFiles), so a page added later is checked too.
const PAGES = pageFiles(ROOT).map((file) => (file === 'devocionales/index.html' ? '/devocionales/' : `/${file}`));
const VERSIONED = /(?:src|href)="(\/[^"?]+\.(?:js|css))\?v=([0-9a-f]{12})"/g;

for (const pagePath of PAGES) {
  test(`${pagePath}: every versioned URL answers, and its version is the hash of the file it names`, async ({ request }) => {
    const html = await (await request.get(pagePath)).text();
    const references = [...html.matchAll(VERSIONED)];
    expect(references.length).toBeGreaterThan(0);
    for (const [, file, token] of references) {
      const versioned = await request.get(`${file}?v=${token}`);
      expect(versioned.status(), file).toBe(200);
      const onDisk = fs.readFileSync(path.join(ROOT, file));
      expect(crypto.createHash('sha256').update(onDisk).digest('hex').slice(0, 12), file).toBe(token);
      // A page cached by an older build asks for the plain name: it must keep working, with the same bytes.
      const plain = await request.get(file);
      expect(plain.status(), `${file} without a version`).toBe(200);
      expect(Buffer.compare(await plain.body(), onDisk), file).toBe(0);
    }
  });

  test(`${pagePath}: never versions the worker or the build stamp`, async ({ request }) => {
    const html = await (await request.get(pagePath)).text();
    expect(html).not.toMatch(/devotional-build\.js\?v=/);
    expect(html).not.toMatch(/sw\.js\?v=/);
  });
}

test('the reader still loads and runs with its versioned scripts', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('/devocionales/', { waitUntil: 'networkidle' });
  expect(await page.evaluate(() => typeof window.DevotionalBuild.id)).toBe('string');
  expect(errors).toEqual([]);
});
