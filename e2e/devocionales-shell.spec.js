// The installed-app shell: Home and Settings tabs (bottom bar on phones, labelled rail from 768px),
// only in the installed app on iOS and desktop. A browser tab and Android keep the plain page.
// Set SHELL_SHOTS=<dir> to also save a screenshot of every layout there.
const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('/tmp/pw-tools/node_modules/@playwright/test');

const READER = '/devocionales/?lang=en';
const SHOTS = process.env.SHELL_SHOTS || '';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Mobile Safari/537.36';
const PHONE = { width: 390, height: 844 };
// 800, not 768: desktop WebKit's classic scrollbar (8px) is taken off the width its media queries see, so
// exactly 768 is still the phone layout there. Real iPads use overlay scrollbars. The boundary itself is
// covered by the resize test and by the unit-level config value.
const TABLET = { width: 800, height: 1024 };
const DESKTOP = { width: 1280, height: 800 };

const old = (file) => fs.readFileSync(path.join(__dirname, 'fixtures', 'previous-deploy', `${file}.txt`), 'utf8');

function trackErrors(page) {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    return errors;
}

// iOS home-screen app.
const installedIos = (page) => page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { get: () => true }));

// Desktop install: only the display-mode query answers true, every other query stays real.
const installedDesktop = (page) => page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query) => {
        const result = real(query);
        if (query !== '(display-mode: standalone)') return result;
        return new Proxy(result, {
            get(target, key) {
                if (key === 'matches') return true;
                const value = target[key];
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
    };
});

// Serves the real config with push switched on (the Firebase adapter is stubbed: nothing real runs).
async function pushOnWithStubAdapter(page) {
    await page.route('**/devocionales/js/devotional-pwa-config.js*', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace(/pushEnabled: (true|false)/, 'pushEnabled: true') });
    });
    await page.route('**/devocionales/js/devotional-push-firebase.js*', (route) => route.fulfill({
        contentType: 'text/javascript',
        body: `window.DevotionalPushFirebase = { create: function () { return {
            supported: function () { return true; }, permission: function () { return 'default'; },
            requestPermission: function () { return Promise.resolve('denied'); }, load: function () { return Promise.resolve(); },
            signInAnonymously: function () { return Promise.resolve('uid'); }, currentUid: function () { return Promise.resolve(null); },
            registration: function () { return Promise.resolve(null); }, getToken: function () { return Promise.resolve('t'); },
            deleteToken: function () { return Promise.resolve(); },
            db: { set: function () { return Promise.resolve(); }, get: function () { return Promise.resolve({ exists: false, data: function () {} }); }, delete: function () { return Promise.resolve(); }, serverTimestamp: function () { return 'ts'; } }
        }; } };`,
    }));
}

async function open(page, viewport) {
    await page.setViewportSize(viewport);
    await page.goto(READER, { waitUntil: 'networkidle' });
    await expect(page.locator('#devotional-verse-ref')).not.toHaveText('');
}

async function shot(page, name) {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `${page.context().browser().browserType().name()}-${name}.png`) });
}

const noHorizontalScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

// The link allow-list of the installed app, written out here on purpose and NOT imported from
// production code (devotional-shell-core.js has its own unit-tested copy of the rule): the audit
// is the safety net, so it must not share a bug with the code it checks. Navigation stays in
// /devocionales/; the only other links are the contact mailto (from the config) and the external
// hosts below (PayPal, share targets, Bible references) in a new tab. Nothing enforces this at runtime: a violation shows up here, as a failing test.
// The audit judges links a person can reach (rendered, not inert, not hidden), so it also depends
// on the brand link to "/" being inert and #back-link being hidden in the installed app.
const ALLOWED_EXTERNAL = [
    { host: /^(www\.)?paypal\.com$/, pathPrefix: '/paypalme/' },
    { host: /^wa\.me$/, pathPrefix: '/' },
    { host: /^(www\.)?facebook\.com$/, pathPrefix: '/sharer' },
    { host: /^(x|twitter)\.com$/, pathPrefix: '/intent/' },
    { host: /^t\.me$/, pathPrefix: '/share' },
    { host: /^(www\.)?(bible|biblegateway)\.com$/, pathPrefix: '/' },
];

// Returns the reachable links that break the allow-list.
async function disallowedLinks(page) {
    return page.evaluate((allowedExternal) => {
        const contact = window.DevotionalPwaConfig.surfaces.shell.contactAddress.toLowerCase();
        const external = allowedExternal.map((rule) => ({ host: new RegExp(rule.host.source), pathPrefix: rule.pathPrefix }));
        const reachable = (a) => !a.closest('[inert]') && a.getClientRects().length > 0 && getComputedStyle(a).visibility !== 'hidden';
        const bad = [];
        for (const a of document.querySelectorAll('a[href]')) {
            if (!reachable(a)) continue;
            const url = new URL(a.getAttribute('href'), location.href);
            let fine;
            if (url.protocol === 'mailto:') fine = decodeURIComponent(url.pathname).toLowerCase() === contact;
            else if (url.origin === location.origin) {
                const newTab = a.target === '_blank' && /\bnoopener\b/.test(a.rel);
                fine = url.pathname === '/devocionales' || url.pathname.startsWith('/devocionales/') || (newTab && url.pathname === '/apoyanos/');
            }
            else {
                fine = url.protocol === 'https:' && a.target === '_blank' && /\bnoopener\b/.test(a.rel)
                    && external.some((rule) => rule.host.test(url.hostname) && url.pathname.startsWith(rule.pathPrefix));
            }
            if (!fine) bad.push(a.href);
        }
        return bad;
    }, ALLOWED_EXTERNAL.map((rule) => ({ host: { source: rule.host.source }, pathPrefix: rule.pathPrefix })));
}

test.describe('browser tab: the plain page, no shell', () => {
    for (const [label, viewport] of [['phone', PHONE], ['tablet', TABLET], ['desktop', DESKTOP]]) {
        test(`${label}: no shell classes, no tab bar, the reader is shown`, async ({ page }) => {
            const errors = trackErrors(page);
            await open(page, viewport);
            await expect(page.locator('html')).not.toHaveClass(/shell-active/);
            await expect(page.locator('[data-shell-nav]')).toBeHidden();
            await expect(page.locator('[data-shell-settings-header]')).toBeHidden();
            await expect(page.locator('[data-shell-slot="support"]')).toBeHidden();
            await expect(page.locator('main')).toBeVisible();
            expect(await page.evaluate(() => document.documentElement.dataset.shellView)).toBeUndefined();
            await shot(page, `tab-${label}`);
            expect(errors).toEqual([]);
        });
    }

    test('push stays out of the way: no block with the kill switch on, and no Settings heading', async ({ page }) => {
        await page.route('**/devocionales/js/devotional-pwa-config.js*', async (route) => {
            const response = await route.fetch();
            await route.fulfill({ response, body: (await response.text()).replace(/pushEnabled: (true|false)/, 'pushEnabled: false') });
        });
        await open(page, PHONE);
        await expect(page.locator('[data-push]')).toBeHidden();
    });

    test('the app version row is not shown in a browser tab', async ({ page }) => {
        await open(page, PHONE);
        await expect(page.locator('[data-app-version-row]')).toBeHidden();
    });
});

test.describe('installed iOS app on a phone (390px)', () => {
    test('bottom bar with Home and Settings; Home first; no horizontal scroll', async ({ page }) => {
        const errors = trackErrors(page);
        await installedIos(page);
        await open(page, PHONE);
        await expect(page.locator('html')).toHaveClass(/shell-active/);
        expect(await page.evaluate(() => document.documentElement.dataset.shellLayout)).toBe('bar');
        const nav = page.locator('[data-shell-nav]');
        await expect(nav).toBeVisible();
        const box = await nav.boundingBox();
        expect(Math.round(box.y + box.height)).toBe(PHONE.height);
        expect(Math.round(box.width)).toBe(await page.evaluate(() => document.documentElement.clientWidth));
        await expect(page.locator('[data-shell-tab="home"]')).toContainText('Home');
        // Every tab's icon is centred in its cell, the one carrying the "New" bubble included.
        for (const tab of await page.locator('[data-shell-tab]').all()) {
            const cell = await tab.boundingBox();
            const icon = await tab.locator('.shell-tab-icon').boundingBox();
            expect(Math.abs(icon.x + icon.width / 2 - (cell.x + cell.width / 2))).toBeLessThanOrEqual(1);
            expect(Math.abs(icon.y + icon.height / 2 - (cell.y + cell.height / 2))).toBeLessThanOrEqual(16);
        }
        await expect(page.locator('[data-shell-tab="settings"]')).toContainText('Settings');
        await expect(page.locator('[data-shell-tab="home"]')).toHaveAttribute('aria-current', 'page');
        await expect(page.locator('main')).toBeVisible();
        await expect(page.locator('[data-shell-settings]')).toBeHidden();
        expect(await noHorizontalScroll(page)).toBe(true);
        await shot(page, 'ios-phone-home');
        expect(errors).toEqual([]);
    });

    test('tab switching shows one tab at a time and moves aria-current', async ({ page }) => {
        await installedIos(page);
        await open(page, PHONE);
        await page.locator('[data-shell-tab="settings"]').click();
        await expect(page.locator('[data-shell-settings]')).toBeVisible();
        await expect(page.locator('#shell-settings-title')).toHaveText('Settings');
        const appVersion = await page.evaluate(() => window.DevotionalPwaConfig.appVersion);
        await expect(page.locator('[data-app-version-row]')).toBeVisible();
        await expect(page.locator('[data-app-version]')).toHaveText(appVersion);
        await expect(page.locator('[data-app-build]')).toHaveText(await page.evaluate(() => window.DevotionalBuild.id));
        await expect(page.locator('main')).toBeHidden();
        await expect(page.locator('[data-shell-tab="settings"]')).toHaveAttribute('aria-current', 'page');
        await expect(page.locator('[data-shell-tab="home"]')).not.toHaveAttribute('aria-current', 'page');
        await shot(page, 'ios-phone-settings');
        await page.locator('[data-shell-tab="home"]').click();
        await expect(page.locator('main')).toBeVisible();
        await expect(page.locator('[data-shell-settings]')).toBeHidden();
    });

    test('tab labels follow the language', async ({ page }) => {
        await installedIos(page);
        await page.setViewportSize(PHONE);
        await page.goto('/devocionales/?lang=es', { waitUntil: 'networkidle' });
        await expect(page.locator('[data-shell-tab="home"]')).toContainText('Inicio');
        await expect(page.locator('[data-shell-tab="settings"]')).toContainText('Ajustes');
    });

    test('push appears only in the Settings tab, never on Home', async ({ page }) => {
        await installedIos(page);
        await pushOnWithStubAdapter(page);
        await open(page, PHONE);
        await expect(page.locator('[data-push]')).toBeHidden();
        await page.locator('[data-shell-tab="settings"]').click();
        await expect(page.locator('[data-push]')).toBeVisible();
        await expect(page.locator('[data-push-switch]')).toBeVisible();
        await shot(page, 'ios-phone-settings-push');
        await page.locator('[data-shell-tab="home"]').click();
        await expect(page.locator('[data-push]')).toBeHidden();
    });

    test('opens on Home every time: the selected tab is not stored', async ({ page }) => {
        await installedIos(page);
        await open(page, PHONE);
        await page.locator('[data-shell-tab="settings"]').click();
        await page.reload({ waitUntil: 'networkidle' });
        await expect(page.locator('[data-shell-tab="home"]')).toHaveAttribute('aria-current', 'page');
        const stored = await page.evaluate(() => Object.keys(localStorage).concat(Object.keys(sessionStorage)).filter((key) => /shell|tab/i.test(key)));
        expect(stored).toEqual([]);
    });

    test('tab taps are reported as bottom_bar_action, once per change', async ({ page }) => {
        await installedIos(page);
        await open(page, PHONE);
        await page.evaluate(() => {
            window.__events = [];
            window.gtag = (...args) => { if (args[0] === 'event') window.__events.push(args.slice(1)); };
        });
        await page.locator('[data-shell-tab="settings"]').click();
        await page.locator('[data-shell-tab="settings"]').click();
        await page.locator('[data-shell-tab="home"]').click();
        expect(await page.evaluate(() => window.__events)).toEqual([
            ['bottom_bar_action', { action: 'settings' }],
            ['bottom_bar_action', { action: 'home' }],
        ]);
    });
});

test.describe('installed desktop app (display-mode: standalone)', () => {
    for (const [label, viewport] of [['tablet 800px', TABLET], ['desktop 1280px', DESKTOP]]) {
        test(`${label}: a labelled rail on the left and a reading column of at most 720px`, async ({ page }) => {
            const errors = trackErrors(page);
            await installedDesktop(page);
            await open(page, viewport);
            await expect(page.locator('html')).toHaveClass(/shell-active/);
            expect(await page.evaluate(() => document.documentElement.dataset.shellLayout)).toBe('rail');
            const nav = await page.locator('[data-shell-nav]').boundingBox();
            expect(nav.x).toBe(0);
            expect(nav.y).toBe(0);
            expect(Math.round(nav.height)).toBe(viewport.height);
            expect(nav.width).toBeLessThan(240);
            await expect(page.locator('[data-shell-tab="home"] span')).toBeVisible();
            await expect(page.locator('[data-shell-tab="settings"] span')).toBeVisible();
            const main = await page.locator('main').boundingBox();
            expect(main.width).toBeLessThanOrEqual(720);
            expect(main.x).toBeGreaterThanOrEqual(nav.width);
            expect(await noHorizontalScroll(page)).toBe(true);
            await shot(page, `desktop-${viewport.width}-home`);
            await page.locator('[data-shell-tab="settings"]').click();
            const settings = await page.locator('[data-shell-settings]').boundingBox();
            expect(settings.width).toBeLessThanOrEqual(720);
            await shot(page, `desktop-${viewport.width}-settings`);
            expect(errors).toEqual([]);
        });
    }

    test('resizing across 768px swaps the rail and the bar', async ({ page }) => {
        await installedDesktop(page);
        await open(page, DESKTOP);
        expect(await page.evaluate(() => document.documentElement.dataset.shellLayout)).toBe('rail');
        await page.setViewportSize(PHONE);
        await expect.poll(() => page.evaluate(() => document.documentElement.dataset.shellLayout)).toBe('bar');
    });
});

test.describe('installed Android app: native app territory, no shell and no push', () => {
    test.use({ userAgent: ANDROID_UA, hasTouch: true });

    test('standalone on Android gets the plain page and no push block', async ({ page }) => {
        const errors = trackErrors(page);
        await installedIos(page);
        await pushOnWithStubAdapter(page);
        await open(page, PHONE);
        await expect(page.locator('html')).not.toHaveClass(/shell-active/);
        await expect(page.locator('[data-shell-nav]')).toBeHidden();
        await expect(page.locator('[data-push]')).toBeHidden();
        await expect(page.locator('main')).toBeVisible();
        expect(errors).toEqual([]);
    });
});

test.describe('kill switches and unknown surfaces', () => {
    test('surfaces.shell.enabled:false keeps the installed app on the plain page', async ({ page }) => {
        await installedIos(page);
        await page.route('**/devocionales/js/devotional-pwa-config.js*', async (route) => {
            const response = await route.fetch();
            const body = (await response.text()).replace(/(shell: \{\s*\/\/[^\n]*\n\s*enabled: )true/, '$1false');
            await route.fulfill({ response, body });
        });
        await open(page, PHONE);
        expect(await page.evaluate(() => window.DevotionalPwaConfig.surfaces.shell.enabled)).toBe(false);
        await expect(page.locator('html')).not.toHaveClass(/shell-active/);
        await expect(page.locator('[data-shell-nav]')).toBeHidden();
    });

    test('a config without a surfaces block (the previous deploy) gives no shell', async ({ page }) => {
        const errors = trackErrors(page);
        await installedIos(page);
        await page.route('**/devocionales/js/devotional-pwa-config.js*', (route) => route.fulfill({ contentType: 'text/javascript', body: old('devotional-pwa-config.js') }));
        await open(page, PHONE);
        await expect(page.locator('html')).not.toHaveClass(/shell-active/);
        await expect(page.locator('main')).toBeVisible();
        expect(errors).toEqual([]);
    });
});

test.describe('link allow-list in the installed shell', () => {
    for (const [label, viewport, install] of [['phone', PHONE, installedIos], ['desktop', DESKTOP, installedDesktop]]) {
        test(`${label}: on both tabs every reachable link stays in /devocionales/ or is an allowed external one`, async ({ page }) => {
            await install(page);
            await pushOnWithStubAdapter(page);
            await open(page, viewport);
            await expect(page.locator('html')).toHaveClass(/shell-active/);
            expect(await disallowedLinks(page)).toEqual([]);
            await page.locator('[data-shell-tab="settings"]').click();
            expect(await disallowedLinks(page)).toEqual([]);
            // Google Play is never reachable in the app, whatever the loader unhides.
            await page.evaluate(() => document.querySelectorAll('#app-banner, #download-app-android-btn').forEach((el) => el.classList.remove('hidden')));
            for (const selector of ['#app-banner-cta', '#download-app-android-btn']) {
                await expect(page.locator(selector)).toBeHidden();
            }
        });
    }

    test('a link appended after load is caught when the audit re-runs (Google Play, foreign, home, unsafe external)', async ({ page }) => {
        await installedIos(page);
        await open(page, PHONE);
        expect(await disallowedLinks(page)).toEqual([]);
        await page.evaluate(() => {
            const add = (href, attrs) => {
                const a = document.createElement('a');
                a.href = href;
                a.textContent = href;
                Object.assign(a, attrs);
                document.querySelector('main').prepend(a);
            };
            add('https://play.google.com/store/apps/details?id=x', { target: '_blank', rel: 'noopener' });
            add('https://example.com/', {});
            add('/habitus/', {});
            add('https://www.paypal.com/paypalme/develop4godOfficial', {});
        });
        // Appended after the first audit passed, so the re-run is what catches them.
        const bad = (await disallowedLinks(page)).join(' ');
        for (const part of ['play.google.com', 'example.com', '/habitus/', 'paypal.com']) expect(bad).toContain(part);
    });
});

test.describe('replay across a deploy', () => {
    test('previous manifest/install/render/standalone scripts against the new HTML still render in the installed app', async ({ page }) => {
        const errors = trackErrors(page);
        await installedIos(page);
        for (const file of ['devotional-manifest.js', 'devotional-install.js', 'devotional-render-dom.js', 'devotional-standalone.js']) {
            await page.route(`**/devocionales/js/${file}*`, (route) => route.fulfill({ contentType: 'text/javascript', body: old(file) }));
        }
        await open(page, PHONE);
        // The previous standalone script has no isAndroid: the surface is unknown, so no shell.
        await expect(page.locator('html')).not.toHaveClass(/shell-active/);
        await expect(page.locator('main')).toBeVisible();
        expect(errors).toEqual([]);
    });

    test('new scripts against the previous HTML (no shell markup) leave the page alone', async ({ page }) => {
        const errors = trackErrors(page);
        await installedIos(page);
        await page.route('**/devocionales/?*', (route) => route.fulfill({ contentType: 'text/html', body: old('index.html') }));
        await page.goto(READER, { waitUntil: 'networkidle' });
        await expect(page.locator('#devotional-verse-ref')).not.toHaveText('');
        await expect(page.locator('html')).not.toHaveClass(/shell-active/);
        expect(errors).toEqual([]);
    });

    test('every id the previous cached scripts read is still in the page, push ids included', async ({ page }) => {
        await page.goto(READER, { waitUntil: 'domcontentloaded' });
        // The push ids are the ones the current push script reads (the old enable/disable button ids went
        // away with the switch: no deployed script ever read them, push has not shipped).
        const ids = ['install-app-btn', 'ios-install-hint', 'page-footer', 'footer-privacy-link', 'app-banner', 'download-app-android-btn',
            'push-hour', 'push-switch-label', 'push-status', 'back-link', 'language-selector', 'theme-toggle', 'font_normal', 'font_large', 'font_larger', 'version-select'];
        for (const id of ids) await expect(page.locator(`#${id}`)).toHaveCount(1);
    });
});

test.describe('accessibility wiring', () => {
    test('each tab controls an existing panel', async ({ page }) => {
        await installedIos(page);
        await open(page, PHONE);
        for (const tab of ['home', 'settings']) {
            const target = await page.locator(`[data-shell-tab="${tab}"]`).getAttribute('aria-controls');
            expect(target).toBeTruthy();
            await expect(page.locator(`#${target}`)).toHaveCount(1);
        }
        expect(await page.locator('[data-shell-tab="home"]').getAttribute('aria-controls')).toBe('shell-home-panel');
        expect(await page.locator('[data-shell-tab="settings"]').getAttribute('aria-controls')).toBe('shell-settings');
    });
});

test.describe('right-to-left and narrow screens', () => {
    test('Arabic at 1280px: the rail mirrors to the right edge', async ({ page }) => {
        await installedDesktop(page);
        await page.setViewportSize(DESKTOP);
        await page.goto('/devocionales/?lang=ar', { waitUntil: 'networkidle' });
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
        await expect(page.locator('html')).toHaveClass(/shell-active/);
        const nav = await page.locator('[data-shell-nav]').boundingBox();
        // Within a classic scrollbar (WebKit: 8px) of the right edge, and clearly not on the left.
        expect(nav.x).toBeGreaterThan(DESKTOP.width / 2);
        expect(DESKTOP.width - Math.round(nav.x + nav.width)).toBeLessThanOrEqual(8);
        const main = await page.locator('main').boundingBox();
        expect(main.x + main.width).toBeLessThanOrEqual(nav.x);
        expect(await noHorizontalScroll(page)).toBe(true);
        await shot(page, 'ar-desktop-1280-rtl');
    });

    for (const lang of ['de', 'fil']) {
        test(`320px with the ${lang} labels: no horizontal scroll and every tab inside the screen`, async ({ page }) => {
            await installedIos(page);
            await page.setViewportSize({ width: 320, height: 640 });
            await page.goto(`/devocionales/?lang=${lang}`, { waitUntil: 'networkidle' });
            await expect(page.locator('html')).toHaveClass(/shell-active/);
            const width = await page.evaluate(() => document.documentElement.clientWidth);
            for (const tab of ['home', 'settings']) {
                const button = page.locator(`[data-shell-tab="${tab}"]`);
                await expect(button).toBeVisible();
                const box = await button.boundingBox();
                expect(box.x).toBeGreaterThanOrEqual(0);
                expect(box.x + box.width).toBeLessThanOrEqual(width);
                const label = await button.locator('span').boundingBox();
                expect(label.x + label.width).toBeLessThanOrEqual(box.x + box.width + 1);
            }
            await page.locator('[data-shell-tab="settings"]').click();
            expect(await noHorizontalScroll(page)).toBe(true);
            await shot(page, `320-${lang}-settings`);
        });
    }
});

test.describe('Settings screen: a plain list in the installed app', () => {
    test('it holds the switch, the time, language, theme and font, and none of the removed text', async ({ page }) => {
        await installedIos(page);
        await pushOnWithStubAdapter(page);
        await open(page, PHONE);
        await page.locator('[data-shell-tab="settings"]').click();
        await expect(page.locator('[data-push-switch]')).toBeVisible();
        await expect(page.locator('[data-push-time-row]')).toBeVisible();
        for (const slot of ['language', 'theme', 'font']) await expect(page.locator(`[data-shell-slot="${slot}"]`)).toBeVisible();
        const text = await page.locator('[data-shell-settings]').innerText();
        for (const gone of ['Get a notification with your daily devotional', 'Reminders and preferences', 'Daily reminder']) expect(text).not.toContain(gone);
        await shot(page, 'settings-list');
    });

    test('Donate is a Settings row that opens Apóyanos in a new tab, as the header button does in a browser tab', async ({ page }) => {
        await installedIos(page);
        await open(page, PHONE);
        await page.goto('/devocionales/?lang=en', { waitUntil: 'networkidle' });
        await page.locator('[data-shell-tab="settings"]').click();
        const row = page.locator('[data-shell-slot="support"]');
        await expect(row).toBeVisible();
        await expect(row).toHaveAttribute('href', '/apoyanos/');
        await expect(row).toHaveAttribute('target', '_blank');
        await expect(row).toHaveAttribute('rel', /noopener/);
        await expect(row).toContainText('Donate');
        expect(await disallowedLinks(page)).toEqual([]);
    });

    test('the consent line stays next to the switch (what is stored, and that it can be turned off)', async ({ page }) => {
        await installedIos(page);
        await pushOnWithStubAdapter(page);
        await open(page, PHONE);
        await page.locator('[data-shell-tab="settings"]').click();
        const consent = page.locator('[data-push] [data-i18n="push.consent"]');
        await expect(consent).toBeVisible();
        await expect(consent).toContainText('anonymous identifier');
        await expect(consent).toContainText('turn it off at any time');
    });

    test('every control is named by its row: hour, language, theme and font size, and the theme name is translated', async ({ page }) => {
        await installedIos(page);
        await pushOnWithStubAdapter(page);
        await open(page, PHONE);
        await page.locator('[data-shell-tab="settings"]').click();
        await expect(page.locator('#push-hour')).toHaveAccessibleName('Daily notification time');
        await expect(page.locator('#language-selector')).toHaveAccessibleName('Language');
        await expect(page.locator('.theme-switch')).toHaveAccessibleName('Theme');
        await expect(page.locator('.text-size-toggle')).toHaveAccessibleName('Font size');
        await page.goto('/devocionales/?lang=es', { waitUntil: 'networkidle' });
        await page.locator('[data-shell-tab="settings"]').click();
        await expect(page.locator('.theme-switch')).toHaveAccessibleName('Tema');
        await expect(page.locator('#language-selector')).toHaveAccessibleName('Idioma');
    });

    test('the Reading options heading is gone once the font toggle has moved, and the Bible version stays', async ({ page }) => {
        await installedIos(page);
        await open(page, PHONE);
        await expect(page.locator('#reading-options-label')).toBeHidden();
        await expect(page.locator('#version-select')).toBeVisible();
    });

    test('the footer is hidden on Settings only, and is back on Home', async ({ page }) => {
        await installedIos(page);
        await open(page, PHONE);
        await expect(page.locator('#page-footer')).toBeVisible();
        await page.locator('[data-shell-tab="settings"]').click();
        await expect(page.locator('#page-footer')).toBeHidden();
        await page.locator('[data-shell-tab="home"]').click();
        await expect(page.locator('#page-footer')).toBeVisible();
    });

    test('the moved controls are the same elements: same ids, and they still work from Settings', async ({ page }) => {
        const errors = trackErrors(page);
        await installedIos(page);
        await open(page, PHONE);
        await page.locator('[data-shell-tab="settings"]').click();
        await expect(page.locator('[data-shell-slot="language"] #language-selector')).toHaveCount(1);
        await expect(page.locator('[data-shell-slot="theme"] #theme-toggle')).toHaveCount(1);
        await expect(page.locator('[data-shell-slot="font"] #font_large')).toHaveCount(1);
        // Font size: the reading text follows the radio that now lives in Settings.
        await page.locator('label[for="font_large"]').click();
        await expect(page.locator('#font-scope')).toHaveClass(/size-large/);
        // Theme: the toggle that now lives in Settings flips the page theme.
        const before = await page.locator('html').getAttribute('data-theme');
        await page.locator('.theme-switch').click();
        await expect(page.locator('html')).not.toHaveAttribute('data-theme', before || 'never');
        // Language: choosing Spanish in Settings relabels the tabs.
        await page.locator('.language-selector-button').click();
        await page.locator('.language-option[data-lang="es"]').click();
        await expect(page.locator('[data-shell-tab="settings"]')).toContainText('Ajustes');
        expect(errors).toEqual([]);
    });

    for (const [name, viewport] of [['a phone', PHONE], ['a short phone (iPhone SE)', { width: 320, height: 568 }]]) {
        test(`every language can be chosen from Settings on ${name}: the list is not hidden by the bottom bar`, async ({ page }) => {
            await installedIos(page);
            await open(page, viewport);
            await page.locator('[data-shell-tab="settings"]').click();
            await page.locator('.language-selector-button').click();
            const languages = await page.locator('.language-option').evaluateAll((options) => options.map((option) => option.dataset.lang));
            expect(languages.length).toBe(10);
            // The last entries are the ones a bar sitting over the list would swallow.
            for (const lang of [languages[languages.length - 1], languages[languages.length - 2]]) {
                await page.locator('.language-option[data-lang="' + lang + '"]').click({ timeout: 5000 });
                await expect(page.locator('.language-selector-button')).toBeVisible();
                await page.locator('.language-selector-button').click();
            }
        });
    }

    test('a browser tab is unchanged: the controls stay where they were and the Settings rows stay hidden', async ({ page }) => {
        await open(page, PHONE);
        await expect(page.locator('#reading-options-label')).toBeVisible();
        await expect(page.locator('.theme-switch')).toHaveAccessibleName('Theme');
        await expect(page.locator('header #language-selector')).toHaveCount(1);
        await expect(page.locator('header .theme-switch')).toHaveCount(1);
        await expect(page.locator('main .text-size-toggle')).toHaveCount(1);
        for (const slot of ['language', 'theme', 'font']) await expect(page.locator(`[data-shell-slot="${slot}"]`)).toBeHidden();
    });

    test('at 320px the list does not scroll sideways, in German and in Arabic (right to left)', async ({ page }) => {
        await installedIos(page);
        await pushOnWithStubAdapter(page);
        await page.setViewportSize({ width: 320, height: 800 });
        for (const lang of ['de', 'ar']) {
            await page.goto(`/devocionales/?lang=${lang}`, { waitUntil: 'networkidle' });
            await expect(page.locator('#devotional-verse-ref')).not.toHaveText('');
            await page.locator('[data-shell-tab="settings"]').click();
            await expect(page.locator('[data-push-switch]')).toBeVisible();
            expect(await noHorizontalScroll(page)).toBe(true);
            if (lang === 'ar') {
                expect(await page.evaluate(() => document.documentElement.dir)).toBe('rtl');
                const flips = await page.locator('.settings-chevron:visible').evaluateAll((els) => els.map((el) => getComputedStyle(el).transform));
                expect(flips.length).toBeGreaterThan(0);
                for (const flip of flips) expect(flip).toBe('matrix(-1, 0, 0, 1, 0, 0)');
            }
        }
    });
});

// ---- the Studies tab: a link tab to the Bible-studies page, which shows the same bar ----

const STUDIES = '/devocionales/estudios/?lang=en';
const STUDY_DATA = /raw\.githubusercontent\.com\/develop4God\/Devocionales-json\/.*\/discovery\//;
const STUDY_INDEX = { studies: [{ id: 's1', version: '1', emoji: '🧎', files: { en: 's1_en.json', es: 's1_es.json' }, titles: { en: 'Title s1', es: 'Título s1' }, subtitles: { en: 'Sub' }, estimated_reading_minutes: { en: 5, es: 5 } }] };

async function mockStudies(page) {
    await page.route(STUDY_DATA, (route) => (route.request().url().endsWith('/discovery/index.json')
        ? route.fulfill({ json: STUDY_INDEX })
        : route.fulfill({ json: { cards: [{ order: 1, title: 'C1', content: 'x' }] } })));
}

async function openStudies(page, viewport, query = STUDIES) {
    await page.setViewportSize(viewport);
    await page.goto(query, { waitUntil: 'networkidle' });
    await expect(page.locator('.study-card').first()).toBeVisible();
}

test.describe('Studies tab in the installed app', () => {
    test('the reader bar is Home, Studies, Encounters, Settings; Studies has the graduation-cap icon and links to the studies page', async ({ page }) => {
        const errors = trackErrors(page);
        await installedIos(page);
        await open(page, PHONE);
        const tabs = page.locator('[data-shell-nav] [data-shell-tab]');
        await expect(tabs).toHaveCount(4);
        expect(await tabs.evaluateAll((els) => els.map((el) => el.dataset.shellTab))).toEqual(['home', 'studies', 'encounters', 'settings']);
        const studies = page.locator('[data-shell-tab="studies"]');
        await expect(studies.locator(':scope > span:not(.nav-new-badge)')).toHaveText('Studies');
        await expect(studies).toHaveAttribute('href', '/devocionales/estudios/');
        await expect(studies.locator('svg.lucide-graduation-cap')).toBeVisible();
        expect(await noHorizontalScroll(page)).toBe(true);
        await shot(page, 'ios-phone-home-with-studies');
        expect(errors).toEqual([]);
    });

    test('tapping Studies opens the studies page with the same bar and Studies marked current', async ({ page }) => {
        const errors = trackErrors(page);
        await installedIos(page);
        await mockStudies(page);
        await open(page, PHONE);
        await page.locator('[data-shell-tab="studies"]').click();
        await expect(page).toHaveURL(/\/devocionales\/estudios\//);
        await expect(page.locator('.study-card').first()).toBeVisible();
        await expect(page.locator('html')).toHaveClass(/shell-active/);
        const nav = page.locator('[data-shell-nav]');
        await expect(nav).toBeVisible();
        const box = await nav.boundingBox();
        expect(Math.round(box.y + box.height)).toBe(PHONE.height);
        await expect(page.locator('[data-shell-tab="studies"]')).toHaveAttribute('aria-current', 'page');
        await expect(page.locator('[data-shell-tab="home"]')).not.toHaveAttribute('aria-current', 'page');
        await expect(page.locator('#studies-nav')).toBeHidden(); // the bar replaces the web header links
        expect(await noHorizontalScroll(page)).toBe(true);
        await shot(page, 'ios-phone-studies');
        expect(errors).toEqual([]);
    });

    test('from the studies page, Home returns to the reader and Settings opens the Settings tab', async ({ page }) => {
        await installedIos(page);
        await mockStudies(page);
        await openStudies(page, PHONE);
        await page.locator('[data-shell-tab="settings"]').click();
        await expect(page).toHaveURL(/\/devocionales\/#settings/);
        await expect(page.locator('[data-shell-settings]')).toBeVisible();
        await expect(page.locator('[data-shell-tab="settings"]')).toHaveAttribute('aria-current', 'page');
        await page.goBack();
        await expect(page.locator('.study-card').first()).toBeVisible();
        await page.locator('[data-shell-tab="home"]').click();
        await expect(page).toHaveURL(/\/devocionales\/$/);
        await expect(page.locator('main')).toBeVisible();
        await expect(page.locator('[data-shell-tab="home"]')).toHaveAttribute('aria-current', 'page');
    });

    test('a plain reader URL still opens on Home (only #settings selects Settings, nothing is stored)', async ({ page }) => {
        await installedIos(page);
        await open(page, PHONE);
        await expect(page.locator('[data-shell-tab="home"]')).toHaveAttribute('aria-current', 'page');
        await page.goto('/devocionales/?lang=en#unknown', { waitUntil: 'networkidle' });
        await expect(page.locator('[data-shell-tab="home"]')).toHaveAttribute('aria-current', 'page');
    });

    test('on desktop the studies page shows the labelled rail on the left', async ({ page }) => {
        await installedDesktop(page);
        await mockStudies(page);
        await openStudies(page, DESKTOP);
        expect(await page.evaluate(() => document.documentElement.dataset.shellLayout)).toBe('rail');
        const box = await page.locator('[data-shell-nav]').boundingBox();
        expect(Math.round(box.x)).toBe(0);
        await expect(page.locator('[data-shell-tab="studies"] > span:not(.nav-new-badge)')).toHaveText('Studies');
        await shot(page, 'desktop-studies');
    });

    test('tab labels follow the language on both pages (Spanish)', async ({ page }) => {
        await installedIos(page);
        await mockStudies(page);
        await openStudies(page, PHONE, '/devocionales/estudios/?lang=es');
        await expect(page.locator('[data-shell-tab="studies"] > span:not(.nav-new-badge)')).toHaveText('Estudios');
        await expect(page.locator('[data-shell-tab="home"]')).toContainText('Inicio');
        await expect(page.locator('[data-shell-tab="settings"]')).toContainText('Ajustes');
    });

    test('the bar keeps the content clear: the last card is not covered by it', async ({ page }) => {
        await installedIos(page);
        await mockStudies(page);
        await openStudies(page, PHONE);
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        const footer = await page.locator('#page-footer').boundingBox();
        const nav = await page.locator('[data-shell-nav]').boundingBox();
        expect(footer.y + footer.height).toBeLessThanOrEqual(nav.y + 1);
    });

    test('every reachable link on the studies page stays in /devocionales/', async ({ page }) => {
        await installedIos(page);
        await mockStudies(page);
        await openStudies(page, PHONE);
        expect(await disallowedLinks(page)).toEqual([]);
    });
});

test.describe('Studies tab: surfaces where it must not appear, and the kill switch', () => {
    test('a browser tab: the studies page has no bar and the reader no extra tab', async ({ page }) => {
        await mockStudies(page);
        await openStudies(page, PHONE);
        await expect(page.locator('html')).not.toHaveClass(/shell-active/);
        await expect(page.locator('[data-shell-nav]')).toBeHidden();
        await expect(page.locator('#studies-nav')).toBeVisible();
    });

    test.describe('Android', () => {
        test.use({ userAgent: ANDROID_UA, hasTouch: true });
        test('installed on Android the studies page keeps the plain page, no bar', async ({ page }) => {
            await installedIos(page);
            await mockStudies(page);
            await openStudies(page, PHONE);
            await expect(page.locator('html')).not.toHaveClass(/shell-active/);
            await expect(page.locator('[data-shell-nav]')).toBeHidden();
        });
    });

    test('leaving "studies" out of the config tabs removes the Studies tab from both pages', async ({ page }) => {
        await installedIos(page);
        await mockStudies(page);
        await page.route('**/devocionales/js/devotional-pwa-config.js*', async (route) => {
            const response = await route.fetch();
            await route.fulfill({ response, body: (await response.text()).replace("tabs: ['home', 'studies', 'encounters', 'settings']", "tabs: ['home', 'settings']") });
        });
        await open(page, PHONE);
        await expect(page.locator('[data-shell-tab="studies"]')).toHaveCount(0);
        await expect(page.locator('[data-shell-tab]')).toHaveCount(2);
        await page.goto(STUDIES, { waitUntil: 'networkidle' });
        await expect(page.locator('[data-shell-tab="studies"]')).toHaveCount(0);
    });

    test('the previous config (tabs: home, settings) with the new HTML shows no Studies tab and no errors', async ({ page }) => {
        const errors = trackErrors(page);
        await installedIos(page);
        await page.route('**/devocionales/js/devotional-pwa-config.js*', async (route) => {
            const response = await route.fetch();
            await route.fulfill({ response, body: (await response.text()).replace("tabs: ['home', 'studies', 'encounters', 'settings']", "tabs: ['home', 'settings']") });
        });
        await open(page, PHONE);
        await expect(page.locator('[data-shell-tab="home"]')).toHaveAttribute('aria-current', 'page');
        await expect(page.locator('[data-shell-tab="studies"]')).toHaveCount(0);
        expect(errors).toEqual([]);
    });

    test('the config from before Encounters (home, studies, settings) with the new HTML shows no Encounters tab and no errors', async ({ page }) => {
        const errors = trackErrors(page);
        await installedIos(page);
        await mockStudies(page);
        await page.route('**/devocionales/js/devotional-pwa-config.js*', async (route) => {
            const response = await route.fetch();
            await route.fulfill({ response, body: (await response.text()).replace("tabs: ['home', 'studies', 'encounters', 'settings']", "tabs: ['home', 'studies', 'settings']") });
        });
        await open(page, PHONE);
        expect(await page.locator('[data-shell-nav] [data-shell-tab]').evaluateAll((els) => els.map((el) => el.dataset.shellTab))).toEqual(['home', 'studies', 'settings']);
        expect(errors).toEqual([]);
    });
});

test.describe('Studies tab: review fixes', () => {
    test('the web header links stay on the studies page whenever the bar is not shown (kill switch)', async ({ page }) => {
        await installedIos(page);
        await mockStudies(page);
        await page.route('**/devocionales/js/devotional-pwa-config.js*', async (route) => {
            const response = await route.fetch();
            const body = (await response.text()).replace(/(shell: \{\s*\/\/[^\n]*\n\s*enabled: )true/, '$1false');
            await route.fulfill({ response, body });
        });
        await openStudies(page, PHONE);
        await expect(page.locator('html')).not.toHaveClass(/shell-active/);
        await expect(page.locator('#studies-nav')).toBeVisible(); // otherwise the page would be a dead end
        await expect(page.locator('#studies-nav a').first()).toBeVisible();
    });

    test('leaving Settings through Home drops #settings, so a reload opens Home again', async ({ page }) => {
        await installedIos(page);
        await page.setViewportSize(PHONE);
        await page.goto('/devocionales/?lang=en#settings', { waitUntil: 'networkidle' });
        await expect(page.locator('[data-shell-tab="settings"]')).toHaveAttribute('aria-current', 'page');
        await page.locator('[data-shell-tab="home"]').click();
        await expect(page).not.toHaveURL(/#settings/);
        await page.reload({ waitUntil: 'networkidle' });
        await expect(page.locator('[data-shell-tab="home"]')).toHaveAttribute('aria-current', 'page');
    });

    test('taps on link tabs are reported as bottom_bar_action too (reader -> Studies, Studies -> Home)', async ({ page }) => {
        const events = [];
        await page.exposeFunction('recordEvent', (event) => events.push(event));
        // The page defines its own gtag() (it pushes onto dataLayer), so the events are observed at
        // dataLayer.push and reported out of the page, because each navigation discards its state.
        await page.addInitScript(() => {
            window.dataLayer = [];
            window.dataLayer.push = (args) => { window.recordEvent(Array.from(args)); return 0; };
        });
        await installedIos(page);
        await mockStudies(page);
        await open(page, PHONE);
        await page.locator('[data-shell-tab="studies"]').click();
        await expect(page.locator('.study-card').first()).toBeVisible();
        await page.locator('[data-shell-tab="home"]').click();
        await expect(page.locator('main')).toBeVisible();
        const reported = events.filter((event) => event[0] === 'event' && event[1] === 'bottom_bar_action').map((event) => event[2]);
        expect(reported).toEqual([{ action: 'studies' }, { action: 'home' }]);
    });

    test('the studies page header links are at least 44px tall', async ({ page }) => {
        await mockStudies(page);
        await openStudies(page, PHONE);
        for (const height of await page.locator('#studies-nav a').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))) {
            expect(height).toBeGreaterThanOrEqual(43.5);
        }
    });
});


test.describe('installed app Home: header, edge-to-edge hero and floating share', () => {
    // Playwright's Chromium has no navigator.share, so the cases that need it define it.
    const withShare = (page) => page.addInitScript(() => { navigator.share = () => Promise.resolve(); });
    const withoutShare = (page) => page.addInitScript(() => { Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }); });

    test('the page header is hidden in the installed app, on a phone and on a desktop', async ({ page }) => {
        await installedIos(page);
        await open(page, PHONE);
        await expect(page.locator('.site-nav')).toBeHidden();
        await open(page, DESKTOP);
        await expect(page.locator('.site-nav')).toBeHidden();
    });

    test('on a phone the hero spans the full width from the very top, with no horizontal overflow', async ({ page }) => {
        await installedIos(page);
        await open(page, PHONE);
        const hero = await page.locator('.hero-devotional').boundingBox();
        expect(hero.x).toBe(0);
        expect(hero.y).toBe(0);
        // The visible width, not the viewport: desktop WebKit's classic scrollbar takes 8px of it.
        expect(hero.width).toBe(await page.evaluate(() => document.documentElement.clientWidth));
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });

    test('on a phone the share button floats in the hero top-right corner and the bottom share row is gone', async ({ page }) => {
        await installedIos(page);
        await withShare(page);
        await open(page, PHONE);
        const hero = await page.locator('.hero-devotional').boundingBox();
        const share = page.locator('#share-native');
        await expect(share).toBeVisible();
        const box = await share.boundingBox();
        expect(box.y).toBeGreaterThanOrEqual(hero.y);
        expect(box.y + box.height).toBeLessThan(hero.y + hero.height);
        const visibleWidth = await page.evaluate(() => document.documentElement.clientWidth);
        expect(box.x + box.width).toBeLessThanOrEqual(visibleWidth);
        expect(visibleWidth - (box.x + box.width)).toBeLessThan(24);
        await expect(page.locator('#comparte-label')).toBeHidden();
    });

    test('where the browser cannot share, the floating button stays hidden', async ({ page }) => {
        await installedIos(page);
        await withoutShare(page);
        await open(page, PHONE);
        await expect(page.locator('#share-native')).toBeHidden();
    });

    test('on a desktop rail the hero keeps its card (no edge-to-edge shift) and the page does not overflow', async ({ page }) => {
        await installedIos(page);
        await open(page, DESKTOP);
        const radius = await page.locator('.hero-devotional').evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
        expect(radius).not.toBe('0px');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
});

test.describe('installed app Settings on a tablet rail', () => {
    test('the closed language list does not push the page wider than the screen', async ({ page }) => {
        await installedIos(page);
        await open(page, TABLET);
        await page.locator('[data-shell-tab="settings"]').click();
        await expect(page.locator('[data-push-switch]')).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.dataset.shellLayout)).toBe('rail');
        expect(await noHorizontalScroll(page)).toBe(true);
    });
});

// The bottom bar is a layout contract, not a per-language fix: every shipped translation of a tab label must
// fit on one line in its own equal-width tab at the narrowest phone width, with the icon and label centred
// on one axis and the icons on one row. The languages are read from the lang folder, so a language added later
// is held to the same contract with no change here.
const LANG_DIR = path.join(__dirname, '..', 'lang', 'devocionales');
const SHIPPED_LANGUAGES = fs.readdirSync(LANG_DIR).filter((file) => file.endsWith('.json')).map((file) => path.basename(file, '.json'));

test.describe('bottom bar tab labels in every shipped language', () => {
    for (const width of [320, 375]) {
        for (const lang of SHIPPED_LANGUAGES) {
            test(`${lang} at ${width}px: one line, not truncated, centred, on one row`, async ({ page }) => {
                await installedIos(page);
                await page.setViewportSize({ width, height: 700 });
                await page.goto(`/devocionales/estudios/?lang=${lang}`, { waitUntil: 'networkidle' });
                await expect(page.locator('html')).toHaveClass(/shell-active/);
                // The fallback font differs per machine (CI's is wider than a laptop's). Pin a wide one so the
                // contract holds on the worst case, not on whichever font this host happens to have.
                await page.addStyleTag({ content: '.shell-tab, .shell-tab * { font-family: "DejaVu Sans", sans-serif !important; }' });
                // Wait until the page has written the translation into every tab label.
                await page.waitForFunction((code) => window.i18n && window.i18n.currentLang === code
                    && [...document.querySelectorAll('.shell-tab > span:not(.nav-new-badge)')]
                        .every((label) => label.textContent === window.i18n.t(label.getAttribute('data-i18n'))), lang);
                const tabs = await page.evaluate(() => [...document.querySelectorAll('.shell-tab')].map((tab) => {
                    const label = tab.querySelector(':scope > span:not(.nav-new-badge)');
                    const icon = tab.querySelector('svg, i').getBoundingClientRect();
                    const range = document.createRange();
                    range.selectNodeContents(label);
                    const lines = [...range.getClientRects()];
                    const left = Math.min(...lines.map((r) => r.left));
                    const right = Math.max(...lines.map((r) => r.right));
                    return {
                        name: tab.dataset.shellTab,
                        text: label.textContent,
                        truncated: label.scrollWidth > label.clientWidth,
                        rows: new Set(lines.map((r) => Math.round(r.top))).size,
                        iconCentre: icon.left + icon.width / 2,
                        iconTop: icon.top,
                        textCentre: (left + right) / 2,
                        left,
                        right,
                        tabWidth: tab.getBoundingClientRect().width,
                    };
                }));
                expect(tabs).toHaveLength(4);
                for (const tab of tabs) {
                    const who = `${tab.name} "${tab.text}"`;
                    expect(tab.rows, `${who} is on one line`).toBe(1);
                    expect(tab.truncated, `${who} fits its tab without being cut`).toBe(false);
                    expect(Math.abs(tab.iconCentre - tab.textCentre), `${who} icon and text share a centre`).toBeLessThanOrEqual(1);
                    expect(Math.abs(tab.iconTop - tabs[0].iconTop), `${who} icon is on the shared row`).toBeLessThanOrEqual(1);
                    expect(Math.abs(tab.tabWidth - tabs[0].tabWidth), `${who} tab is as wide as the others`).toBeLessThanOrEqual(1);
                }
                // Neighbours in DOM order sit side by side in either text direction (right to left reverses the row).
                for (let i = 1; i < tabs.length; i += 1) {
                    const gap = Math.max(tabs[i].left - tabs[i - 1].right, tabs[i - 1].left - tabs[i].right);
                    expect(gap, `${tabs[i - 1].name} and ${tabs[i].name} keep a gap`).toBeGreaterThanOrEqual(4);
                }
            });
        }
    }
});

// A new page can meet an older language file (cached, or from the previous build) that has no shell.tab_* keys.
// The bar must keep its own readable fallback labels then, never the raw keys.
test('bar labels fall back to readable text when the language file predates the tab keys', async ({ page }) => {
    await installedIos(page);
    await page.route('**/lang/devocionales/*.json', async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        for (const key of Object.keys(json.shell)) if (key.startsWith('tab_')) delete json.shell[key];
        await route.fulfill({ response, json });
    });
    await page.setViewportSize({ width: 375, height: 700 });
    await page.goto('/devocionales/estudios/?lang=es', { waitUntil: 'networkidle' });
    await expect(page.locator('html')).toHaveClass(/shell-active/);
    await page.waitForFunction(() => window.i18n && Object.keys(window.i18n.translations || {}).length > 0);
    // translatePage() runs again whenever the language changes; it must not turn the labels into raw keys.
    await page.evaluate(() => window.i18n.translatePage());
    const labels = page.locator('.shell-tab > span:not(.nav-new-badge)');
    await expect(labels).toHaveText(['Home', 'Studies', 'Encounters', 'Settings']);
});
