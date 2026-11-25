#!/usr/bin/env node
'use strict';

// Generates devocionales/sw.js from scripts/sw.template.js.
//
// The worker precaches the whole page shell so the reader opens offline. This script works out
// that list from the page itself (its scripts, stylesheets, fonts, manifest icons and language
// files), so a new asset is picked up without editing a second list, and fails the build when a
// referenced file does not exist. The cache version is a hash of every precached file plus the
// template, so any change to the page ships a new worker.
//
// It also versions the URLs the pages load: every local <script> and stylesheet gets
// `?v=<content hash of the file>` (scripts/asset-versions.js), written into the committed pages, so
// a changed file is a new URL and an old copy held by a cache can never be served under new HTML.
//
// Usage: node scripts/build-sw.js            writes devocionales/sw.js, the build stamp, the version
//                                            file and the versioned pages
//        node scripts/build-sw.js --check    exits 1 when any of those committed files is out of date

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { parseTags } = require('./html-tags.js');
const { versionAssets, stripVersions } = require('./asset-versions.js');

const PLACEHOLDER = '__SW_CONFIG__';
const PUSH_MARKER = '/* __SW_PUSH__ */';
const SHELL_URL = '/devocionales/';
const PAGES_DIR = 'devocionales';
const SHELL_FILE = `${PAGES_DIR}/index.html`;
const MANIFEST_FILE = 'devocionales/manifest.webmanifest';
const LANG_DIR = 'lang/devocionales';
const TEMPLATE_FILE = 'scripts/sw.template.js';
const PUSH_FILE = 'scripts/sw-push.js';
const OUTPUT_FILE = 'devocionales/sw.js';
const WORKER_URL = '/devocionales/sw.js';
// Tells a page which build it is (read by the worker, through the page, before it claims the
// page). It is precached like any page script but is not part of the version it carries.
const STAMP_URL = '/devocionales/js/devotional-build.js';
const STAMP_FILE = 'devocionales/js/devotional-build.js';
// The build the server serves now, fetched past every cache by the page (devotional-update-check.js).
const VERSION_FILE = 'devocionales/version.json';
const LINK_RELS = new Set(['stylesheet', 'preload', 'modulepreload', 'manifest', 'apple-touch-icon', 'icon']);

// Runtime behaviour that is not derived from the page.
const RUNTIME = {
    claimTimeoutMs: 1000, // how long a page may take to say which build it runs before it blocks a claim
    installAttempts: 3, // tries per precached file before an install gives up
    installRetryDelayMs: 500, // grows with each retry
    timeoutMs: 4000,
    freshTimeoutMs: 1000, // the page blocks on the config script, so it waits less than the data does
    maxDataEntries: 24, // year files kept: a few languages and versions, current and previous year
    maxStudyEntries: 100, // Bible-study files kept (42 studies: two languages' worth); the studies index is never evicted
    // Hero images: saved on first view. Their list (index.json, above) is data; the images are not.
    imagePathPrefix: '/develop4God/Devocionales-assets/main/images/devotionals/',
    maxImageEntries: 30,
    // Precached, but fetched fresh first so switching the PWA off does not wait for a worker update.
    freshFirst: ['/devocionales/js/devotional-pwa-config.js'],
    // Same-origin files fetched live and kept only as an offline fallback.
    sameOriginData: ['/data/app-stats.json'],
    dataHost: 'raw.githubusercontent.com',
    // The devotional files, and the hero-image list (not the images themselves, which are opaque
    // no-cors <img> loads). The page waits for that list before rendering, so offline it must
    // answer from cache or the first paint stalls on the loader's retry backoff.
    dataPathPrefixes: [
        '/develop4God/Devocionales-json/',
        '/develop4God/Devocionales-assets/main/images/devotionals/index.json',
    ],
};

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const isPage = (url) => url === SHELL_URL || url.endsWith('.html');
// Pages keep these URLs plain: the worker (the browser always fetches it fresh) and the build
// stamp (it must carry the id of the build the page runs, never an older cached one).
const UNVERSIONED_URLS = new Set([WORKER_URL, STAMP_URL]);
const VERSIONED_EXTENSION = /\.(js|css)$/;
const fileFor = (url) => (url === SHELL_URL ? SHELL_FILE : url.slice(1));

// A same-origin absolute path without its query or fragment, or null for anything else.
function localPath(reference) {
    if (!reference.startsWith('/') || reference.startsWith('//')) return null;
    return reference.split(/[?#]/)[0];
}

// Everything a page loads by tag: scripts, images, the link rels that matter, and the url()
// references inside its inline <style> blocks (resolved against the page's own URL). Throws when
// the markup cannot be parsed (see html-tags.js).
function htmlReferences(html, pageUrl) {
    const references = [];
    for (const tag of parseTags(html)) {
        if (tag.name === 'script' || tag.name === 'img') references.push(tag.attrs.src);
        else if (tag.name === 'link' && (tag.attrs.rel || '').split(/\s+/).some((rel) => LINK_RELS.has(rel))) references.push(tag.attrs.href);
        else if (tag.name === 'style') references.push(...cssReferences(tag.body, pageUrl));
    }
    return references.filter(Boolean);
}

// url(...) targets inside a stylesheet, resolved against the stylesheet's own URL.
function cssReferences(css, cssUrl) {
    const live = css.replace(/\/\*[\s\S]*?\*\//g, '');
    return [...live.matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/g)]
        .map((m) => m[1])
        .filter((ref) => !/^(data:|https?:|\/\/)/.test(ref))
        .map((ref) => new URL(ref, `http://x${cssUrl}`).pathname);
}

// devocionales/index.html first, then the other .html pages in that folder, sorted, then the page of
// each immediate subfolder (<folder>/index.html, e.g. estudios/). Only index.html is a folder's page:
// vendor/, icons/ and js/ hold assets, and other files in a page folder are not pages.
function pageFiles(root) {
    const entries = fs.readdirSync(path.join(root, PAGES_DIR), { withFileTypes: true });
    const others = entries
        .filter((e) => e.isFile() && e.name.endsWith('.html') && `${PAGES_DIR}/${e.name}` !== SHELL_FILE)
        .map((e) => `${PAGES_DIR}/${e.name}`)
        .sort();
    const folderPages = entries
        .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, PAGES_DIR, e.name, 'index.html')))
        .map((e) => `${PAGES_DIR}/${e.name}/index.html`)
        .sort();
    return [SHELL_FILE, ...others, ...folderPages];
}

function collectPrecache(root) {
    const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
    const urls = new Set([SHELL_URL]);
    const requireFile = (url, origin) => {
        if (!fs.existsSync(path.join(root, fileFor(url)))) {
            throw new Error(`Precache entry ${url} (referenced by ${origin}) does not exist`);
        }
        urls.add(url);
    };

    // The shell, then every other page in devocionales/ (the legal pages): each page is precached
    // itself and so is everything it loads.
    for (const page of pageFiles(root)) {
        if (page !== SHELL_FILE) urls.add(`/${page}`);
        const pageUrl = page === SHELL_FILE ? SHELL_URL : `/${page}`;
        let references;
        try {
            references = htmlReferences(read(page), pageUrl);
        } catch (err) {
            throw new Error(`${page}: ${err.message}`);
        }
        for (const reference of references) {
            const url = localPath(reference);
            if (url && url !== WORKER_URL) requireFile(url, page);
        }
    }
    for (const icon of JSON.parse(read(MANIFEST_FILE)).icons || []) {
        const url = localPath(icon.src);
        if (url) requireFile(url, MANIFEST_FILE);
    }
    for (const url of [...urls].filter((u) => u.endsWith('.css'))) {
        for (const font of cssReferences(read(fileFor(url)), url)) requireFile(font, url);
    }
    for (const name of fs.readdirSync(path.join(root, LANG_DIR)).filter((n) => n.endsWith('.json'))) {
        urls.add(`/${LANG_DIR}/${name}`);
    }
    return [...urls].sort();
}

// The sha256 of a precached file's bytes, or null when the file does not exist.
function fileHash(root, url) {
    const file = path.join(root, fileFor(url));
    return fs.existsSync(file) ? sha256(fs.readFileSync(file)) : null;
}

// Covers everything that shapes the worker: its template, its runtime settings and every file it
// precaches (and the push handlers inlined into it), so changing any of them ships a new versioned
// cache and never rewrites one in place.
function computeVersion(root, urls, template, runtime, pushSource = '') {
    const hash = crypto.createHash('sha256');
    hash.update(sha256(template));
    hash.update(`\n${sha256(pushSource)}`);
    hash.update(`\n${JSON.stringify(runtime)}`);
    for (const url of urls.filter((u) => u !== STAMP_URL)) {
        // A page is hashed without the ?v= versions it carries: they are derived from the files hashed here.
        const digest = isPage(url)
            ? sha256(stripVersions(fs.readFileSync(path.join(root, fileFor(url)), 'utf8'), { skip: UNVERSIONED_URLS }))
            : fileHash(root, url);
        hash.update(`\n${url}\n${digest}`);
    }
    return hash.digest('hex').slice(0, 12);
}

// The replacement is a function so `$` sequences in the config are never read as patterns.
// `pushSource` (the push handlers) is inlined at PUSH_MARKER; leaving it out skips that step.
function renderSw(template, config, pushSource) {
    const marker = `'${PLACEHOLDER}'`;
    if (!template.includes(marker)) throw new Error(`Worker template is missing the ${PLACEHOLDER} placeholder`);
    const withConfig = template.replace(marker, () => JSON.stringify(JSON.stringify(config)));
    if (pushSource === undefined) return withConfig;
    if (!withConfig.includes(PUSH_MARKER)) throw new Error(`Worker template is missing the ${PUSH_MARKER} marker`);
    return withConfig.replace(PUSH_MARKER, () => pushSource.trimEnd());
}

const stampSource = (version) => `window.DevotionalBuild = Object.freeze({ id: '${version}' });\n`;
const versionSource = (version) => `${JSON.stringify({ id: version })}\n`;

// `overrides` replaces runtime settings; it exists so tests can exercise the validation below.
function buildSw(root, overrides = {}) {
    const runtime = { ...RUNTIME, ...overrides };
    const template = fs.readFileSync(path.join(root, TEMPLATE_FILE), 'utf8');
    const pushFile = path.join(root, PUSH_FILE);
    if (!fs.existsSync(pushFile)) throw new Error(`Push handlers ${PUSH_FILE} do not exist`);
    const pushSource = fs.readFileSync(pushFile, 'utf8');
    const precache = collectPrecache(root);
    for (const url of runtime.freshFirst) {
        if (!precache.includes(url)) throw new Error(`freshFirst path ${url} is not in the precache list`);
    }
    // The pages other than the shell, which the worker serves for navigations: the same list
    // collectPrecache walked, so the two can never disagree about what a page is.
    const pages = pageFiles(root).filter((file) => file !== SHELL_FILE).map((file) => `/${file}`);
    // The token of each precached script and stylesheet: the worker fetches them by `url?v=token`, so an
    // older copy of the plain URL kept by a cache in between can never be stored in a new build.
    const versions = Object.fromEntries(
        precache.filter((url) => VERSIONED_EXTENSION.test(url) && !UNVERSIONED_URLS.has(url)).map((url) => [url, assetToken(root, url)]),
    );
    const config = { version: computeVersion(root, precache, template, runtime, pushSource), ...runtime, pages, precache, versions };
    return { source: renderSw(template, config, pushSource), config, stamp: stampSource(config.version), version: versionSource(config.version) };
}

// The 12-digit token of a file's content, or null when the file does not exist.
function assetToken(root, url) {
    const digest = fileHash(root, url);
    return digest === null ? null : digest.slice(0, 12);
}

// Every committed file this script generates, as [file, content] pairs: the worker, the build
// stamp, the version file and each page with its asset URLs versioned.
function generatedOutputs(root) {
    const { source, stamp, version } = buildSw(root);
    const pages = pageFiles(root).map((page) => [
        page,
        versionAssets(fs.readFileSync(path.join(root, page), 'utf8'), {
            hashOf: (url) => assetToken(root, url),
            skip: UNVERSIONED_URLS,
        }),
    ]);
    return [[OUTPUT_FILE, source], [STAMP_FILE, stamp], [VERSION_FILE, version], ...pages];
}

// The files of `outputs` that are missing or different on disk.
function staleOutputs(root, outputs) {
    return outputs
        .filter(([file, content]) => {
            const target = path.join(root, file);
            return !fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== content;
        })
        .map(([file]) => file);
}

function main(root, args) {
    const outputs = generatedOutputs(root);
    if (args.includes('--check')) {
        const stale = staleOutputs(root, outputs);
        if (stale.length > 0) {
            console.error(`${stale.join(', ')} out of date. Run: node scripts/build-sw.js`);
            process.exit(1);
        }
        return;
    }
    for (const [file, content] of outputs) fs.writeFileSync(path.join(root, file), content);
}

if (require.main === module) main(path.join(__dirname, '..'), process.argv.slice(2));

module.exports = { UNVERSIONED_URLS, buildSw, collectPrecache, computeVersion, generatedOutputs, pageFiles, staleOutputs, renderSw, PLACEHOLDER };
