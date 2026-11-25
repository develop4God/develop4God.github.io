'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { versionAssets, stripVersions, VERSION_PATTERN } = require('./asset-versions.js');

// Stands in for the file hash the build reads from disk: a fixed token per URL, null for a file
// that does not exist.
const HASHES = {
    '/devocionales/js/a.js': 'aaaaaaaaaaaa',
    '/devocionales/css/b.css': 'bbbbbbbbbbbb',
    '/devocionales/js/devotional-build.js': 'cccccccccccc',
    '/devocionales/sw.js': 'dddddddddddd',
    '/devocionales/icons/i.png': 'eeeeeeeeeeee',
};
const hashOf = (url) => HASHES[url] || null;
const SKIP = new Set(['/devocionales/js/devotional-build.js', '/devocionales/sw.js']);
const version = (html) => versionAssets(html, { hashOf, skip: SKIP });

test('a local script and stylesheet get the content hash of their file as ?v=', () => {
    const html = '<link rel="stylesheet" href="/devocionales/css/b.css"><script src="/devocionales/js/a.js"></script>';
    assert.equal(version(html),
        '<link rel="stylesheet" href="/devocionales/css/b.css?v=bbbbbbbbbbbb"><script src="/devocionales/js/a.js?v=aaaaaaaaaaaa"></script>');
});

test('versioning is idempotent and replaces a stale ?v= instead of stacking another', () => {
    const once = version('<script src="/devocionales/js/a.js"></script>');
    assert.equal(version(once), once);
    assert.equal(version('<script src="/devocionales/js/a.js?v=000000000000"></script>'), once);
});

test('only .js and .css references of <script> and stylesheet <link> tags are versioned', () => {
    const html = [
        '<link rel="preload" href="/devocionales/js/a.js" as="script">',
        '<link rel="icon" href="/devocionales/icons/i.png">',
        '<img src="/devocionales/icons/i.png" alt="">',
        '<script src="/devocionales/js/a.js"></script>',
    ].join('');
    assert.equal(version(html), html.replace('a.js"></script>', 'a.js?v=aaaaaaaaaaaa"></script>'));
});

test('external, protocol-relative, relative and inline references are left alone', () => {
    const html = [
        '<script src="https://cdn.example.com/a.js"></script>',
        '<script src="//cdn.example.com/a.js"></script>',
        '<script src="js/a.js"></script>',
        '<script>var src = "/devocionales/js/a.js";</script>',
        '<style>.x { background: url(/devocionales/css/b.css) }</style>',
    ].join('');
    assert.equal(version(html), html);
});

test('the build stamp and the worker are never versioned, and neither is a file that does not exist', () => {
    const html = [
        '<script src="/devocionales/js/devotional-build.js"></script>',
        '<script src="/devocionales/sw.js"></script>',
        '<script src="/devocionales/js/missing.js"></script>',
    ].join('');
    assert.equal(version(html), html);
});

test('a reference with a query other than ?v= or with a fragment is not touched', () => {
    const html = '<script src="/devocionales/js/a.js?debug=1"></script><script src="/devocionales/js/a.js#x"></script>';
    assert.equal(version(html), html);
});

test('versioning leaves everything but the attribute value byte for byte as it was', () => {
    const html = '<!-- <script src="/devocionales/js/a.js"></script> -->\n<script\n  defer\n  src=\'/devocionales/js/a.js\'\n></script>\n<p>a > b</p>';
    assert.equal(version(html), html.replace("src='/devocionales/js/a.js'", "src='/devocionales/js/a.js?v=aaaaaaaaaaaa'"));
});

test('an unquoted src is versioned too', () => {
    assert.equal(version('<script src=/devocionales/js/a.js></script>'), '<script src=/devocionales/js/a.js?v=aaaaaaaaaaaa></script>');
});

test('stripVersions undoes versionAssets, so a page hashes the same before and after it is versioned', () => {
    const source = '<link rel="stylesheet" href="/devocionales/css/b.css"><script src="/devocionales/js/a.js"></script>';
    assert.equal(stripVersions(version(source)), source);
    assert.equal(stripVersions(source), source);
});

test('stripVersions leaves a skipped URL as it is, exactly as versionAssets does, so a page hashes what it contains', () => {
    const html = '<script src="/devocionales/js/devotional-build.js?v=aaaaaaaaaaaa"></script><script src="/devocionales/js/a.js?v=bbbbbbbbbbbb"></script>';
    assert.equal(version(html), html.replace('a.js?v=bbbbbbbbbbbb', 'a.js?v=aaaaaaaaaaaa'), 'a hand-written token on a skipped URL is not rewritten');
    assert.equal(stripVersions(html, { skip: SKIP }), html.replace('a.js?v=bbbbbbbbbbbb', 'a.js'), 'nor stripped');
});

test('stripVersions leaves other queries alone', () => {
    const html = '<script src="/x.js?v=abc"></script><script src="/y.js?id=1"></script>';
    assert.equal(stripVersions(html), html);
});

test('the version token is twelve hex digits', () => {
    assert.match('aaaaaaaaaaaa', VERSION_PATTERN);
    assert.doesNotMatch('aaaaaaaaaaa', VERSION_PATTERN);
});

test('markup the tokenizer cannot parse fails the build instead of being skipped', () => {
    assert.throws(() => version('<script src="/devocionales/js/a.js"'), /Cannot parse HTML/);
});
