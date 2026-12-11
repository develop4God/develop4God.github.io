#!/usr/bin/env node
// Regenerates sitemap.xml: one <url> per indexable page (a tracked .html file that declares a
// canonical URL and is not noindex), with <lastmod> set to the date of the page's last git commit.
// Which pages count is the same rule scripts/sitemap.test.js enforces, so the two never disagree.
//
// Usage: node scripts/build-sitemap.js
// Run it after committing page changes, then commit sitemap.xml. It needs full git history, so it
// refuses a shallow clone (CI's default checkout): every page would get the same, wrong date.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { parseTags } = require('./html-tags.js');

const ROOT = path.join(__dirname, '..');
const OUTPUT = 'sitemap.xml';

const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });

const escapeXml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// [{ file, loc }] for every indexable tracked page.
function indexablePages() {
    const files = git(['ls-files', '-z', '*.html']).split('\0').filter((file) => file);
    const pages = [];
    for (const file of files) {
        const tags = parseTags(fs.readFileSync(path.join(ROOT, file), 'utf8'));
        const noindex = tags.some((t) => t.name === 'meta' && (t.attrs.name || '').toLowerCase() === 'robots' && /noindex/i.test(t.attrs.content || ''));
        const canonical = tags.find((t) => t.name === 'link' && (t.attrs.rel || '').trim().toLowerCase() === 'canonical');
        if (canonical && !noindex) pages.push({ file, loc: canonical.attrs.href });
    }
    return pages;
}

function lastModified(file) {
    const date = git(['log', '-1', '--format=%cs', '--', file]).trim();
    if (!date) throw new Error(`${file} has no commit yet, so it has no last-modified date`);
    return date;
}

// entries: [{ loc, lastmod }] -> sitemap text, sorted by URL so the file is stable.
function render(entries) {
    const rows = [...entries]
        .sort((a, b) => (a.loc < b.loc ? -1 : a.loc > b.loc ? 1 : 0))
        .map(({ loc, lastmod }) => `  <url><loc>${escapeXml(loc)}</loc><lastmod>${lastmod}</lastmod></url>`);
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join('\n')}\n</urlset>\n`;
}

function main() {
    if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true') {
        console.error('build-sitemap: this is a shallow clone, so git dates are wrong. Run `git fetch --unshallow` first.');
        process.exit(1);
    }
    const entries = indexablePages().map(({ file, loc }) => ({ loc, lastmod: lastModified(file) }));
    fs.writeFileSync(path.join(ROOT, OUTPUT), render(entries));
    console.log(`${OUTPUT}: ${entries.length} URLs`);
}

if (require.main === module) main();

module.exports = { render, escapeXml };
