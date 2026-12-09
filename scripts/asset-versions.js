'use strict';

// Content-hash versions for the scripts and stylesheets a page loads: `/js/a.js` becomes
// `/js/a.js?v=<12 hex digits of the file's hash>`. A file that changes gets a new URL, so a copy
// of the old one kept by the browser or a CDN under a longer lifetime than the origin asked for
// can never be served with a page that expects the new one (the hosting incident of 2026-11-25:
// the zone cached every script for 4 hours under fresh HTML). The file keeps its name, so a page
// cached by an older build that asks for `/js/a.js` still works.
//
// Pure: the page text and a `hashOf(url)` lookup go in, the page text comes out, with nothing but
// attribute values changed. Used by scripts/build-sw.js.
//
// Scope: only the scripts and stylesheets that the pages under devocionales/ load by tag. A stylesheet
// reached through CSS (@import) or a file fetched at run time (translation JSON) is not versioned, so
// such files must be linked from a page instead; other site pages (apoyanos/, the home page) are not
// built here and still load the shared scripts by their plain URL.

const { parseTags } = require('./html-tags.js');

const VERSION_PATTERN = /^[0-9a-f]{12}$/;
const VERSION_QUERY = /\?v=[0-9a-f]{12}$/;
const VERSIONED_EXTENSION = /\.(js|css)$/;

// The attribute that names the file a tag loads, for the two tags this module versions (<script src>
// and stylesheet <link href>), or null for any other tag. The one definition of "a script or stylesheet
// of a page": the build and the tests use it, so they cannot disagree about it.
function assetAttribute(tag) {
    if (tag.name === 'script') return 'src';
    if (tag.name === 'link' && (tag.attrs.rel || '').split(/\s+/).includes('stylesheet')) return 'href';
    return null;
}

// The references this module versions, as [start, end) ranges into `html` plus the reference text.
function versionedReferences(html) {
    const references = [];
    for (const tag of parseTags(html)) {
        const attribute = assetAttribute(tag);
        if (attribute && tag.attrs[attribute]) references.push({ range: tag.ranges[attribute], reference: tag.attrs[attribute] });
    }
    return references;
}

// The URL without its version, or null when the reference is not one this module may version: not
// a same-origin absolute path, not a script or stylesheet, or carrying another query or a fragment.
function unversioned(reference) {
    if (!reference.startsWith('/') || reference.startsWith('//')) return null;
    const url = reference.replace(VERSION_QUERY, '');
    if (/[?#]/.test(url) || !VERSIONED_EXTENSION.test(url)) return null;
    return url;
}

// `hashOf(url)` gives the 12-digit token of a file, or null when the file does not exist. `skip`
// holds URLs that must keep their plain name (the worker and the build stamp).
function versionAssets(html, { hashOf, skip = new Set() }) {
    let output = '';
    let cursor = 0;
    for (const { range, reference } of versionedReferences(html)) {
        const url = unversioned(reference);
        if (url === null || skip.has(url)) continue;
        const token = hashOf(url);
        if (token === null) continue;
        output += `${html.slice(cursor, range[0])}${url}?v=${token}`;
        cursor = range[1];
    }
    return output + html.slice(cursor);
}

// The page as it was before versionAssets, so a hash of the page does not depend on the versions
// inside it. Only versions on the references this module owns are removed: `skip` is the same set
// versionAssets was given, whose URLs it never touches.
function stripVersions(html, { skip = new Set() } = {}) {
    let output = '';
    let cursor = 0;
    for (const { range, reference } of versionedReferences(html)) {
        const url = unversioned(reference);
        if (url === null || url === reference || skip.has(url)) continue;
        output += `${html.slice(cursor, range[0])}${url}`;
        cursor = range[1];
    }
    return output + html.slice(cursor);
}

module.exports = { versionAssets, stripVersions, assetAttribute, VERSIONED_EXTENSION, VERSION_PATTERN };
