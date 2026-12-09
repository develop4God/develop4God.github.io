'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { buildSw, collectPrecache, computeVersion, generatedOutputs, pageFiles, staleOutputs, renderSw, PLACEHOLDER, UNVERSIONED_URLS } = require('./build-sw.js');
const { parseTags } = require('./html-tags.js');
const { assetAttribute } = require('./asset-versions.js');

const PUSH_MARKER = '/* __SW_PUSH__ */';
const TEMPLATE = `const CONFIG = JSON.parse('${PLACEHOLDER}');\n${PUSH_MARKER}\n`;
const PUSH_SOURCE = 'const pushFixture = 1;\n';

const INDEX_HTML = `<!DOCTYPE html><html><head>
<link rel="manifest" href="/devocionales/manifest.webmanifest">
<link rel="preload" href="/devocionales/vendor/fonts/a.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/devocionales/vendor/tailwind.css">
<link rel="apple-touch-icon" href="/devocionales/icons/touch.png">
<script async src="https://www.googletagmanager.com/gtag/js?id=X"></script>
<script src="//cdn.example.com/x.js"></script>
<script src="/devocionales/js/devotional-pwa-config.js"></script>
<script src="/js/shared.js"></script>
</head><body></body></html>`;

function makeSite() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'build-sw-test-'));
    const write = (relative, content) => {
        fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
        fs.writeFileSync(path.join(root, relative), content);
    };
    write('devocionales/index.html', INDEX_HTML);
    write('devocionales/manifest.webmanifest', JSON.stringify({
        icons: [{ src: '/devocionales/icons/icon-192.png' }, { src: '/devocionales/icons/icon-512.png' }],
    }));
    write('devocionales/vendor/tailwind.css',
        "@font-face{src:url(fonts/a.woff2)}@font-face{src:url('fonts/b.woff2')}.x{background:url(data:image/png;base64,AAAA)}.y{background:url(https://example.com/i.png)}");
    for (const font of ['a', 'b']) write(`devocionales/vendor/fonts/${font}.woff2`, `font-${font}`);
    for (const icon of ['touch', 'icon-192', 'icon-512']) write(`devocionales/icons/${icon}.png`, `icon-${icon}`);
    write('js/shared.js', 'shared();');
    write('devocionales/js/devotional-pwa-config.js', 'window.DevotionalPwaConfig = {};');
    write('lang/devocionales/en.json', '{"a":1}');
    write('lang/devocionales/es.json', '{"a":2}');
    write('scripts/sw.template.js', TEMPLATE);
    write('scripts/sw-push.js', PUSH_SOURCE);
    return { root, write };
}

test('collectPrecache lists the shell, page assets, css fonts, manifest icons and every language file', () => {
    const { root } = makeSite();
    assert.deepEqual(collectPrecache(root), [
        '/devocionales/',
        '/devocionales/icons/icon-192.png',
        '/devocionales/icons/icon-512.png',
        '/devocionales/icons/touch.png',
        '/devocionales/js/devotional-pwa-config.js',
        '/devocionales/manifest.webmanifest',
        '/devocionales/vendor/fonts/a.woff2',
        '/devocionales/vendor/fonts/b.woff2',
        '/devocionales/vendor/tailwind.css',
        '/js/shared.js',
        '/lang/devocionales/en.json',
        '/lang/devocionales/es.json',
    ]);
});

test('collectPrecache skips external, protocol-relative and data: URLs', () => {
    const { root } = makeSite();
    const urls = collectPrecache(root);
    assert.equal(urls.some((url) => /googletagmanager|cdn\.example|example\.com|^data:/.test(url)), false);
});

test('collectPrecache fails loudly, naming a referenced file that does not exist', () => {
    const { root } = makeSite();
    fs.rmSync(path.join(root, 'js/shared.js'));
    assert.throws(() => collectPrecache(root), /js\/shared\.js/);
});

test('collectPrecache fails when a css font reference is missing', () => {
    const { root } = makeSite();
    fs.rmSync(path.join(root, 'devocionales/vendor/fonts/b.woff2'));
    assert.throws(() => collectPrecache(root), /fonts\/b\.woff2/);
});

test('collectPrecache ignores tags that are commented out of the page', () => {
    const { root, write } = makeSite();
    write('devocionales/index.html', INDEX_HTML.replace('</head>',
        '<!-- <script src="/js/gone.js"></script> <link rel="stylesheet" href="/gone.css"> --></head>'));
    const urls = collectPrecache(root);
    assert.equal(urls.some((url) => /gone/.test(url)), false);
});

test('collectPrecache reads single-quoted attributes and multi-word rel values', () => {
    const { root, write } = makeSite();
    write('js/single.js', 'single();');
    write('devocionales/icons/fav.png', 'fav');
    write('devocionales/index.html', INDEX_HTML.replace('</head>',
        "<script src='/js/single.js'></script><link rel=\"shortcut icon\" href=\"/devocionales/icons/fav.png\"></head>"));
    const urls = collectPrecache(root);
    assert.ok(urls.includes('/js/single.js'));
    assert.ok(urls.includes('/devocionales/icons/fav.png'));
});

test('collectPrecache ignores url() references inside css comments', () => {
    const { root, write } = makeSite();
    write('devocionales/vendor/tailwind.css',
        "@font-face{src:url(fonts/a.woff2)}/* old: url(fonts/ghost.woff2) */@font-face{src:url(fonts/b.woff2)}");
    const urls = collectPrecache(root);
    assert.equal(urls.some((url) => /ghost/.test(url)), false);
    assert.ok(urls.includes('/devocionales/vendor/fonts/b.woff2'));
});

test('collectPrecache also covers the other pages in devocionales/ and everything they load', () => {
    const { root, write } = makeSite();
    write('devocionales/privacy-policy.html', '<html><head><script src="/js/legal-only.js"></script></head></html>');
    write('js/legal-only.js', 'legal();');
    const urls = collectPrecache(root);
    assert.ok(urls.includes('/devocionales/privacy-policy.html'));
    assert.ok(urls.includes('/js/legal-only.js'));
});

test('collectPrecache fails when another page references a file that does not exist', () => {
    const { root, write } = makeSite();
    write('devocionales/terms.html', '<html><head><script src="/js/legal-missing.js"></script></head></html>');
    assert.throws(() => collectPrecache(root), /legal-missing\.js/);
});

test('collectPrecache covers same-origin images and url() references inside inline styles', () => {
    const { root, write } = makeSite();
    write('devocionales/icons/pic.png', 'pic');
    write('devocionales/icons/bg.png', 'bg');
    write('devocionales/index.html', INDEX_HTML
        .replace('<body>', '<body><img src="/devocionales/icons/pic.png" alt="">')
        .replace('</head>', '<style>.x{background:url(/devocionales/icons/bg.png)}</style></head>'));
    const urls = collectPrecache(root);
    assert.ok(urls.includes('/devocionales/icons/pic.png'));
    assert.ok(urls.includes('/devocionales/icons/bg.png'));
});

test('collectPrecache resolves a relative url() in an inline style against the page', () => {
    const { root, write } = makeSite();
    write('devocionales/icons/bg.png', 'bg');
    write('devocionales/index.html', INDEX_HTML.replace('</head>', '<style>.x{background:url(icons/bg.png)}</style></head>'));
    assert.ok(collectPrecache(root).includes('/devocionales/icons/bg.png'));
});

test('collectPrecache ignores an <img> with an empty or external src (the reader sets its image later)', () => {
    const { root, write } = makeSite();
    write('devocionales/index.html', INDEX_HTML.replace('<body>', '<body><img src="" alt=""><img src="https://example.com/a.png" alt="">'));
    assert.doesNotThrow(() => collectPrecache(root));
});

test('collectPrecache fails when an image or an inline-style url() points at a missing file', () => {
    const { root, write } = makeSite();
    write('devocionales/index.html', INDEX_HTML.replace('<body>', '<body><img src="/devocionales/icons/missing-pic.png" alt="">'));
    assert.throws(() => collectPrecache(root), /missing-pic\.png/);
    write('devocionales/index.html', INDEX_HTML.replace('</head>', '<style>.x{background:url(/devocionales/icons/missing-bg.png)}</style></head>'));
    assert.throws(() => collectPrecache(root), /missing-bg\.png/);
});

test('the config fetch wait is shorter than the data wait, because the page blocks on it', () => {
    const { config } = buildSw(makeSite().root);
    assert.ok(config.freshTimeoutMs > 0 && config.freshTimeoutMs < config.timeoutMs);
});

test('buildSw lists the extra pages for the worker, and none when there are none', () => {
    const { root, write } = makeSite();
    assert.deepEqual(buildSw(root).config.pages, []);
    write('devocionales/privacy-policy.html', '<html></html>');
    write('devocionales/terms.html', '<html></html>');
    assert.deepEqual(buildSw(root).config.pages, ['/devocionales/privacy-policy.html', '/devocionales/terms.html']);
});

test('collectPrecache covers a page in a subfolder (<folder>/index.html) and everything it loads', () => {
    const { root, write } = makeSite();
    write('devocionales/estudios/index.html', '<html><head><script src="/js/studies-only.js"></script><link rel="stylesheet" href="/devocionales/css/studies.css"></head></html>');
    write('js/studies-only.js', 'studies();');
    write('devocionales/css/studies.css', 'body{color:red}');
    const urls = collectPrecache(root);
    assert.ok(urls.includes('/devocionales/estudios/index.html'));
    assert.ok(urls.includes('/js/studies-only.js'));
    assert.ok(urls.includes('/devocionales/css/studies.css'));
});

test('collectPrecache fails, naming the page, when a subfolder page references a missing file', () => {
    const { root, write } = makeSite();
    write('devocionales/estudios/index.html', '<html><head><script src="/js/studies-missing.js"></script></head></html>');
    assert.throws(() => collectPrecache(root), /studies-missing\.js/);
});

test('subfolders without an index.html (vendor, icons, js...) are not pages', () => {
    const { root, write } = makeSite();
    write('devocionales/notes/readme.txt', 'not a page');
    write('devocionales/estudios/other.html', '<html></html>'); // only index.html is the page of a folder
    assert.deepEqual(buildSw(root).config.pages, []);
    assert.equal(collectPrecache(root).some((url) => url.includes('notes') || url.includes('other.html')), false);
});

test('buildSw lists a subfolder page for the worker after the top-level pages', () => {
    const { root, write } = makeSite();
    write('devocionales/privacy-policy.html', '<html></html>');
    write('devocionales/estudios/index.html', '<html></html>');
    assert.deepEqual(buildSw(root).config.pages, ['/devocionales/privacy-policy.html', '/devocionales/estudios/index.html']);
});

test('buildSw rejects a fresh-first path that is not precached', () => {
    const { root } = makeSite();
    assert.throws(() => buildSw(root, { freshFirst: ['/devocionales/js/not-precached.js'] }), /not-precached\.js/);
});

test('buildSw is deterministic: the same site gives byte-identical output', () => {
    const { root } = makeSite();
    assert.equal(buildSw(root).source, buildSw(root).source);
});

test('the version changes when a precached file changes, and only then', () => {
    const { root, write } = makeSite();
    const before = buildSw(root).config.version;
    assert.match(before, /^[0-9a-f]{12}$/);
    assert.equal(buildSw(root).config.version, before);
    write('js/shared.js', 'shared(); // edited');
    assert.notEqual(buildSw(root).config.version, before);
});

test('the version changes when the worker template changes', () => {
    const { root, write } = makeSite();
    const before = buildSw(root).config.version;
    write('scripts/sw.template.js', `${TEMPLATE}// edited\n`);
    assert.notEqual(buildSw(root).config.version, before);
});

test('the version changes when the runtime configuration changes', () => {
    const { root } = makeSite();
    const urls = collectPrecache(root);
    const template = fs.readFileSync(path.join(root, 'scripts/sw.template.js'), 'utf8');
    const a = computeVersion(root, urls, template, { timeoutMs: 1 });
    assert.equal(computeVersion(root, urls, template, { timeoutMs: 1 }), a);
    assert.notEqual(computeVersion(root, urls, template, { timeoutMs: 2 }), a);
});

test('the version changes when the shell html changes', () => {
    const { root, write } = makeSite();
    const before = buildSw(root).config.version;
    write('devocionales/index.html', `${INDEX_HTML}\n<!-- edited -->`);
    assert.notEqual(buildSw(root).config.version, before);
});

test('the generated worker is valid JavaScript whose config carries the precache and version', () => {
    const { root } = makeSite();
    const { source, config } = buildSw(root);
    const sandbox = {};
    vm.runInNewContext(`${source}\nthis.CONFIG = CONFIG;`, sandbox);
    // Compared as JSON: objects built inside a vm context have another realm's prototypes.
    assert.equal(JSON.stringify(sandbox.CONFIG), JSON.stringify(config));
    assert.equal(JSON.stringify(sandbox.CONFIG.precache), JSON.stringify(collectPrecache(root)));
});

test('renderSw rejects a template without the placeholder', () => {
    assert.throws(() => renderSw('const CONFIG = {};', { version: 'x' }), /placeholder/i);
});

test('renderSw survives quotes and backslashes in the config', () => {
    const source = renderSw(TEMPLATE, { version: 'x', note: "it's a \\ test" });
    const sandbox = {};
    vm.runInNewContext(`${source}\nthis.CONFIG = CONFIG;`, sandbox);
    assert.equal(sandbox.CONFIG.note, "it's a \\ test");
});

test('the real site builds, and the worker never lists itself', () => {
    const root = path.join(__dirname, '..');
    const { config } = buildSw(root);
    assert.ok(config.precache.includes('/devocionales/'));
    assert.ok(config.precache.includes('/devocionales/vendor/tailwind.css'));
    assert.ok(config.precache.includes('/devocionales/vendor/fonts/inter-latin.woff2'));
    assert.equal(config.precache.filter((url) => url.endsWith('/sw.js')).length, 0);
    assert.deepEqual(config.pages, ['/devocionales/privacy-policy.html', '/devocionales/terms-and-conditions.html', '/devocionales/encounters/index.html', '/devocionales/estudios/index.html']);
    // the studies page, and the scripts and styles only it loads, are available offline
    assert.ok(config.precache.includes('/devocionales/estudios/index.html'));
    assert.ok(config.precache.includes('/devocionales/js/discovery-boot.js'));
    assert.ok(config.precache.includes('/devocionales/css/discovery.css'));
    // the Encounters page, and the scripts and styles only it loads, are available offline too
    assert.ok(config.precache.includes('/devocionales/encounters/index.html'));
    assert.ok(config.precache.includes('/devocionales/js/encounter-boot.js'));
    assert.ok(config.precache.includes('/devocionales/css/encounters.css'));
    assert.ok(config.freshFirst.length > 0);
    for (const path of config.freshFirst) assert.ok(config.precache.includes(path), `${path} must be precached`);
    for (const path of config.sameOriginData) assert.equal(config.precache.includes(path), false, `${path} is fetched live`);
    assert.equal(config.precache.filter((url) => url.startsWith('/lang/devocionales/')).length, 10);
});

test('collectPrecache finds references written with unquoted attributes and ">" inside attribute values', () => {
    const { root, write } = makeSite();
    write('devocionales/index.html', `<!DOCTYPE html><html><head>
<script src=/js/unquoted.js></script>
<img alt="a > b" src="/devocionales/icons/arrow.png">
<link rel=stylesheet href=/devocionales/vendor/plain.css>
</head></html>`);
    write('js/unquoted.js', 'x');
    write('devocionales/icons/arrow.png', 'x');
    write('devocionales/vendor/plain.css', 'x');
    const urls = collectPrecache(root);
    for (const url of ['/js/unquoted.js', '/devocionales/icons/arrow.png', '/devocionales/vendor/plain.css']) assert.ok(urls.includes(url), url);
});

test('collectPrecache fails the build, naming the page, on markup it cannot understand', () => {
    const { root, write } = makeSite();
    write('devocionales/index.html', '<html><head><script src="/js/shared.js></head></html>');
    assert.throws(() => collectPrecache(root), /devocionales\/index\.html.*Cannot parse HTML/);
});

// ------------------------------------------------------------ build stamp

const STAMPED_INDEX = INDEX_HTML.replace('<script src="/js/shared.js">', '<script src="/devocionales/js/devotional-build.js"></script>\n<script src="/js/shared.js">');

test('buildSw also produces the stamp that tells a page which build it is, equal to the worker version', () => {
    const { root } = makeSite();
    const { config, stamp } = buildSw(root);
    const sandbox = { window: {} };
    vm.runInNewContext(stamp, sandbox);
    assert.equal(sandbox.window.DevotionalBuild.id, config.version);
    assert.match(config.version, /^[0-9a-f]{12}$/);
});

test('the stamp file is precached but is not part of the version it carries', () => {
    const { root, write } = makeSite();
    write('devocionales/index.html', STAMPED_INDEX);
    write('devocionales/js/devotional-build.js', 'window.DevotionalBuild = { id: "old" };');
    const before = buildSw(root).config;
    assert.ok(before.precache.includes('/devocionales/js/devotional-build.js'));
    write('devocionales/js/devotional-build.js', 'window.DevotionalBuild = { id: "something else" };');
    assert.equal(buildSw(root).config.version, before.version, 'otherwise the stamp could never match the worker');
    write('js/shared.js', 'changed();');
    assert.notEqual(buildSw(root).config.version, before.version);
});

// ------------------------------------------------------------ versioned asset URLs

const contentToken = (content) => require('node:crypto').createHash('sha256').update(content).digest('hex').slice(0, 12);
const outputOf = (outputs, file) => outputs.find(([name]) => name === file)[1];
const writeOutputs = (root, outputs) => {
    for (const [file, content] of outputs) {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), content);
    }
};

test('generatedOutputs gives each page its scripts and stylesheets with the content hash of the file as ?v=', () => {
    const { root } = makeSite();
    const page = outputOf(generatedOutputs(root), 'devocionales/index.html');
    assert.ok(page.includes(`href="/devocionales/vendor/tailwind.css?v=${contentToken(fs.readFileSync(path.join(root, 'devocionales/vendor/tailwind.css')))}"`));
    assert.ok(page.includes(`src="/js/shared.js?v=${contentToken('shared();')}"`));
    assert.ok(page.includes(`src="/devocionales/js/devotional-pwa-config.js?v=${contentToken('window.DevotionalPwaConfig = {};')}"`));
});

test('external scripts, fonts, icons and the manifest keep their plain URLs', () => {
    const { root } = makeSite();
    const page = outputOf(generatedOutputs(root), 'devocionales/index.html');
    for (const plain of ['https://www.googletagmanager.com/gtag/js?id=X"', '//cdn.example.com/x.js"', '/devocionales/vendor/fonts/a.woff2"', '/devocionales/icons/touch.png"', '/devocionales/manifest.webmanifest"']) {
        assert.ok(page.includes(plain), plain);
    }
});

test('the build stamp and the worker are never versioned in a page', () => {
    const { root, write } = makeSite();
    write('devocionales/index.html', STAMPED_INDEX.replace('</head>', '<script src="/devocionales/sw.js"></script></head>'));
    write('devocionales/js/devotional-build.js', 'window.DevotionalBuild = { id: "old" };');
    const page = outputOf(generatedOutputs(root), 'devocionales/index.html');
    assert.ok(page.includes('src="/devocionales/js/devotional-build.js"'));
    assert.ok(page.includes('src="/devocionales/sw.js"'));
});

test('writing the outputs and building again changes nothing, so a committed build is a fixed point', () => {
    const { root } = makeSite();
    const first = generatedOutputs(root);
    writeOutputs(root, first);
    assert.deepEqual(generatedOutputs(root), first);
    assert.deepEqual(staleOutputs(root, first), []);
});

test('the worker version does not depend on the versions written into the pages', () => {
    const { root } = makeSite();
    const plain = buildSw(root).config.version;
    writeOutputs(root, generatedOutputs(root));
    assert.equal(buildSw(root).config.version, plain);
});

test('changing one script changes its ?v= and the worker version, and no other script URL', () => {
    const { root, write } = makeSite();
    const before = outputOf(generatedOutputs(root), 'devocionales/index.html');
    write('js/shared.js', 'changed();');
    const after = outputOf(generatedOutputs(root), 'devocionales/index.html');
    assert.notEqual(after, before);
    const urlsOf = (html) => [...html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css)\?v=[0-9a-f]{12})"/g)].map((m) => m[1]);
    const changed = urlsOf(after).filter((url, index) => url !== urlsOf(before)[index]);
    assert.deepEqual(changed, [`/js/shared.js?v=${contentToken('changed();')}`]);
});

test('staleOutputs names a page that was never versioned, and a page whose script has changed since', () => {
    const { root, write } = makeSite();
    const outputs = generatedOutputs(root);
    writeOutputs(root, outputs);
    write('devocionales/index.html', INDEX_HTML);
    assert.ok(staleOutputs(root, outputs).includes('devocionales/index.html'));
    writeOutputs(root, outputs);
    write('js/shared.js', 'changed();');
    assert.ok(staleOutputs(root, generatedOutputs(root)).includes('devocionales/index.html'), 'the page still carries the old hash');
});

test('every page of the site is versioned, folder pages included', () => {
    const { root, write } = makeSite();
    write('devocionales/privacy-policy.html', '<html><head><script src="/js/shared.js"></script></head></html>');
    write('devocionales/estudios/index.html', '<html><head><script src="/js/shared.js"></script></head></html>');
    const outputs = generatedOutputs(root);
    for (const file of ['devocionales/privacy-policy.html', 'devocionales/estudios/index.html']) {
        assert.ok(outputOf(outputs, file).includes(`/js/shared.js?v=${contentToken('shared();')}"`), file);
    }
});

test('the precache list holds plain URLs, whatever the pages carry, so the worker keeps matching by path', () => {
    const { root } = makeSite();
    writeOutputs(root, generatedOutputs(root));
    assert.ok(collectPrecache(root).every((url) => !url.includes('?')));
});

test('a referenced script that does not exist still fails the build, versioned or not', () => {
    const { root, write } = makeSite();
    write('devocionales/index.html', INDEX_HTML.replace('/js/shared.js', '/js/missing.js'));
    assert.throws(() => generatedOutputs(root), /missing\.js.*does not exist/);
});

test('the generated worker contains the push handlers source in place of the marker', () => {
    const { root } = makeSite();
    const { source } = buildSw(root);
    assert.ok(source.includes(PUSH_SOURCE.trim()));
    assert.ok(!source.includes('__SW_PUSH__'));
});

test('the version changes when the push handlers change', () => {
    const { root, write } = makeSite();
    const before = buildSw(root).config.version;
    assert.equal(buildSw(root).config.version, before);
    write('scripts/sw-push.js', `${PUSH_SOURCE}// edited\n`);
    assert.notEqual(buildSw(root).config.version, before);
});

test('the build fails loudly when scripts/sw-push.js is missing', () => {
    const { root } = makeSite();
    fs.rmSync(path.join(root, 'scripts/sw-push.js'));
    assert.throws(() => buildSw(root), /sw-push\.js/);
});

test('the build fails loudly when the template has no push marker', () => {
    const { root, write } = makeSite();
    write('scripts/sw.template.js', `const CONFIG = JSON.parse('${PLACEHOLDER}');\n`);
    assert.throws(() => buildSw(root), /__SW_PUSH__/);
});

test('renderSw with a push source requires the marker and inlines the source once', () => {
    assert.throws(() => renderSw(`const CONFIG = JSON.parse('${PLACEHOLDER}');`, { version: 'x' }, 'push();'), /__SW_PUSH__/);
    const source = renderSw(TEMPLATE, { version: 'x' }, 'const a = "$&$1";');
    assert.equal(source.split('const a = "$&$1";').length, 2, '$ sequences are not read as patterns');
});

test('the real worker template carries the push marker and the real push source exists', () => {
    const template = fs.readFileSync(path.join(__dirname, 'sw.template.js'), 'utf8');
    assert.ok(template.includes(PUSH_MARKER));
    assert.ok(fs.existsSync(path.join(__dirname, 'sw-push.js')));
});

test('buildSw emits the version file the page checks, carrying the same build id as the worker', () => {
    const { root } = makeSite();
    const { config, version } = buildSw(root);
    assert.deepEqual(JSON.parse(version), { id: config.version });
    assert.ok(version.endsWith('\n'));
});

test('the worker config holds the token of every precached script and stylesheet, the one the pages carry', () => {
    const { root } = makeSite();
    const { config } = buildSw(root);
    assert.deepEqual(Object.keys(config.versions).sort(), [
        '/devocionales/js/devotional-pwa-config.js',
        '/devocionales/vendor/tailwind.css',
        '/js/shared.js',
    ]);
    const page = generatedOutputs(root).find(([file]) => file === 'devocionales/index.html')[1];
    for (const [url, token] of Object.entries(config.versions)) {
        assert.match(token, /^[0-9a-f]{12}$/);
        assert.ok(page.includes(`${url}?v=${token}`), `${url} carries the token the worker fetches by`);
    }
});

test('the worker and the build stamp keep their plain URLs: neither is in the versions', () => {
    const { root, write } = makeSite();
    write('devocionales/index.html', INDEX_HTML.replace('</head>', '<script src="/devocionales/js/devotional-build.js"></script></head>'));
    write('devocionales/js/devotional-build.js', "window.DevotionalBuild = { id: 'x' };");
    const { config } = buildSw(root);
    assert.ok(config.precache.includes('/devocionales/js/devotional-build.js'));
    for (const url of UNVERSIONED_URLS) assert.equal(config.versions[url], undefined, `${url} stays plain`);
});

test('a changed script changes its token in the worker config and no other', () => {
    const { root, write } = makeSite();
    const before = buildSw(root).config.versions;
    write('js/shared.js', 'shared(2);');
    const after = buildSw(root).config.versions;
    assert.notEqual(after['/js/shared.js'], before['/js/shared.js']);
    assert.equal(after['/devocionales/vendor/tailwind.css'], before['/devocionales/vendor/tailwind.css']);
});

// A reference the build skips (relative, with its own query, ...) would ship unversioned and silent.
test('every local script and stylesheet of the real pages carries a version, but the worker and the build stamp', () => {
    const ROOT = path.join(__dirname, '..');
    for (const file of pageFiles(ROOT)) {
        for (const tag of parseTags(fs.readFileSync(path.join(ROOT, file), 'utf8'))) {
            const attribute = assetAttribute(tag);
            const reference = attribute && tag.attrs[attribute];
            if (!reference || /^(https?:)?\/\//.test(reference) || UNVERSIONED_URLS.has(reference.split('?')[0])) continue;
            assert.match(reference, /^\/.*\.(js|css)\?v=[0-9a-f]{12}$/, `${file}: ${reference} must be an absolute path with a ?v= version`);
        }
    }
});

// A token the worker holds for a file no page versions (an @import, a runtime load) is dead weight and a
// sign that the file can still be served stale: the worker would fetch it by version while pages ask plain.
test('every script and stylesheet the worker holds a version for is requested with that version by a real page', () => {
    const ROOT = path.join(__dirname, '..');
    const requested = new Set();
    for (const file of pageFiles(ROOT)) {
        for (const tag of parseTags(fs.readFileSync(path.join(ROOT, file), 'utf8'))) {
            const attribute = assetAttribute(tag);
            if (attribute && tag.attrs[attribute]) requested.add(tag.attrs[attribute]);
        }
    }
    for (const [url, token] of Object.entries(buildSw(ROOT).config.versions)) {
        assert.ok(requested.has(`${url}?v=${token}`), `${url}?v=${token} is not requested by any page`);
    }
});
