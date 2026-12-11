'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { render, escapeXml } = require('./build-sitemap.js');

test('render sorts by URL and writes a lastmod for every entry', () => {
    const xml = render([
        { loc: 'https://develop4god.com/b/', lastmod: '2026-01-02' },
        { loc: 'https://develop4god.com/a/', lastmod: '2026-03-04' },
    ]);
    assert.ok(xml.indexOf('/a/') < xml.indexOf('/b/'));
    assert.match(xml, /<loc>https:\/\/develop4god\.com\/a\/<\/loc><lastmod>2026-03-04<\/lastmod>/);
    assert.match(xml, /^<\?xml[^>]*\?>\n<urlset [^>]*>\n/);
    assert.match(xml, /<\/urlset>\n$/);
});

test('render escapes characters that are special in XML', () => {
    assert.equal(escapeXml('a&b<c>'), 'a&amp;b&lt;c&gt;');
    assert.match(render([{ loc: 'https://x.test/?a=1&b=2', lastmod: '2026-01-01' }]), /a=1&amp;b=2/);
});

test('every URL in the committed sitemap.xml has a YYYY-MM-DD lastmod', () => {
    const sitemap = fs.readFileSync(path.join(__dirname, '..', 'sitemap.xml'), 'utf8');
    const urls = sitemap.match(/<url>.*?<\/url>/g) || [];
    assert.ok(urls.length > 0);
    for (const url of urls) assert.match(url, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/, url);
});
