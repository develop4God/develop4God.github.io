(function (global) {
    'use strict';

    // typeof: a cached older devotional-standalone.js has no isAndroid.
    function isAndroidDevice() {
        const standalone = global.DevotionalStandalone;
        return Boolean(standalone && typeof standalone.isAndroid === 'function' && standalone.isAndroid(global.navigator));
    }

    // Builds one element with text set via textContent, never parsed as HTML. Not DomBuilder
    // (dom-builder.js) on purpose: the previous deploy's HTML does not load that script, and this
    // file must keep working against it (see the replay test in e2e/devocionales-shell.spec.js).
    function createEl(tag, className, attrs, text) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        Object.entries(attrs || {}).forEach(([name, value]) => el.setAttribute(name, value));
        if (text !== undefined) el.textContent = text;
        return el;
    }

    function showError(onRetry) {
        document.getElementById('loading-state').classList.add('hidden');
        document.getElementById('error-state').classList.remove('hidden');
        document.getElementById('error-state').querySelector('p').textContent =
            DevotionalI18n.t('devotionals.errorLoad', '');
        const retryBtn = document.getElementById('error-retry');
        retryBtn.textContent = DevotionalI18n.t('devotionals.errorRetry', '');
        retryBtn.onclick = onRetry;
    }

    function splitVersiculo(raw) {
        // "Libro C:V VERSION: "texto"" -> { ref: "Libro C:V VERSION", texto: "texto" }
        const quoteIdx = raw.indexOf('"');
        if (quoteIdx === -1) return { ref: raw, texto: '' };
        const ref = raw.slice(0, raw.lastIndexOf(':', quoteIdx)).trim();
        const texto = raw.slice(quoteIdx).replace(/^"|"$/g, '');
        return { ref: ref || raw, texto };
    }

    function renderAccordion(paraMeditar) {
        const container = document.getElementById('meditar-accordion');
        container.replaceChildren(...(paraMeditar || []).map((item) => {
            // cita/texto come from remote content: text nodes only, never parsed as HTML.
            const title = createEl('button', 'accordion-title', { type: 'button', 'aria-expanded': 'true' });
            title.append(createEl('span', '', {}, item.cita || ''), createEl('i', 'chev w-4 h-4', { 'data-lucide': 'chevron-down' }));
            const content = createEl('div', 'accordion-content');
            content.append(createEl('div', 'accordion-content-inner', {}, item.texto || ''));
            const wrap = createEl('div', 'accordion-item open');
            wrap.append(title, content);
            title.addEventListener('click', () => {
                const isOpen = wrap.classList.toggle('open');
                title.setAttribute('aria-expanded', String(isOpen));
            });
            return wrap;
        }));
    }

    function renderTags(tags) {
        const wrap = document.getElementById('tags-wrap');
        const list = document.getElementById('tags-list');
        if (!tags || !tags.length) {
            wrap.classList.add('hidden');
            return;
        }
        list.replaceChildren(...tags.map((t) => createEl('span', 'tag-pill', {}, t)));
    }

    // Same stacked-listener pitfall as devotional-tts.js's setupTts:
    // renderShareLinks runs on every entry render (nav/language change), so
    // the native-share click handler is bound once and reads current share
    // data from this module-level variable instead of being re-attached per
    // render.
    let shareData = null;
    let shareHandlerBound = false;

    // Canonical link shared with every message, never the visitor's current (possibly local or query-laden) URL.
    const SHARE_URL = 'https://develop4god.com/devocionales';

    function renderShareLinks(entry) {
        const url = SHARE_URL;
        const eyebrow = DevotionalI18n.t('devotionals.eyebrow', '');
        const labels = {
            eyebrow,
            versiculo: DevotionalI18n.t('devotionals.versiculo', ''),
            reflexion: DevotionalI18n.t('devotionals.reflexion', ''),
            oracion: DevotionalI18n.t('devotionals.oracion', ''),
            readMore: DevotionalI18n.t('devotionals.shareReadMore', ''),
            footerDownload: DevotionalI18n.t('devotionals.shareFooterDownload', ''),
            footerBenefits: DevotionalI18n.t('devotionals.shareFooterBenefits', ''),
            footerDeveloper: DevotionalI18n.t('devotionals.shareFooterDeveloper', ''),
        };
        const shareText = DevotionalShare.buildShareText(entry, labels, url, {
            includeAppFooter: isAndroidDevice(),
        });
        // No separate `url` field here: shareText already embeds the link
        // (via the "read more" line), and some share targets append a
        // provided `url` a second time on top of `text`, duplicating it.
        shareData = { title: eyebrow, text: shareText };

        const nativeBtn = document.getElementById('share-native');
        nativeBtn.setAttribute('aria-label', DevotionalI18n.t('devotionals.shareAria', ''));
        if (!navigator.share) {
            nativeBtn.classList.add('hidden');
            return;
        }

        if (shareHandlerBound) return;
        shareHandlerBound = true;
        nativeBtn.addEventListener('click', () => {
            navigator.share(shareData).catch(() => {});
        });
    }

    function setupFontSizeToggle() {
        const scope = document.getElementById('font-scope');
        document.querySelectorAll('input[name="fontsize"]').forEach(input => {
            input.addEventListener('change', () => {
                scope.classList.remove('size-large', 'size-larger');
                if (input.value) scope.classList.add(input.value);
            });
        });
    }

    function applyAppBannerText(downloadsPlain) {
        const template = DevotionalI18n.t('devotionals.appBannerText', '');
        document.getElementById('app-banner-message').textContent =
            downloadsPlain ? template.replace('{downloads}', downloadsPlain) : template;
    }

    function applyStaticUiText() {
        document.getElementById('back-link').textContent = DevotionalI18n.t('devotionals.backLink', '');
        document.getElementById('eyebrow-label').textContent = DevotionalI18n.t('devotionals.eyebrow', '');
        document.getElementById('download-app-label').textContent = DevotionalI18n.t('devotionals.downloadApp', '');
        document.getElementById('reading-options-label').textContent = DevotionalI18n.t('devotionals.readingOptions', '');
        document.getElementById('para-meditar-label').textContent = DevotionalI18n.t('devotionals.paraMeditar', '');
        document.getElementById('temas-label').textContent = DevotionalI18n.t('devotionals.temas', '');
        document.getElementById('versiculo-label').textContent = DevotionalI18n.t('devotionals.versiculo', '');
        document.getElementById('reflexion-label').textContent = DevotionalI18n.t('devotionals.reflexion', '');
        document.getElementById('oracion-label').textContent = DevotionalI18n.t('devotionals.oracion', '');
        document.getElementById('comparte-label').textContent = DevotionalI18n.t('devotionals.comparte', '');
        document.querySelector('.tts-label').textContent = DevotionalI18n.t('devotionals.listen', '');
        if (global.AppStats) {
            global.AppStats.fetchStats()
                .then((stats) => applyAppBannerText(stats.downloadsPlain))
                .catch(() => applyAppBannerText());
        } else {
            applyAppBannerText();
        }
        document.getElementById('app-banner-cta').textContent = DevotionalI18n.t('devotionals.appBannerCta', '');
        document.getElementById('app-banner-close').setAttribute('aria-label', DevotionalI18n.t('devotionals.appBannerClose', ''));
        // App banner: Android only (native app via Google Play); every other platform has the PWA.
        if (isAndroidDevice()
            && localStorage.getItem('appBannerDismissed') !== '1') {
            document.getElementById('app-banner').classList.remove('hidden');
        }
        document.getElementById('nav-devotional-label').textContent = DevotionalI18n.t('devotionals.navDevotional', '');
        document.getElementById('support-ministry-label').textContent = DevotionalI18n.t('devotionals.supportMinistry', '');
        document.getElementById('support-ministry-btn').setAttribute('title', DevotionalI18n.t('devotionals.supportMinistryTitle', ''));
        // typeof guard: a cached older page has no devotional-support-link.js tag, and its button stays hidden.
        if (global.DevotionalSupportLink) {
            global.DevotionalSupportLink.apply(document.getElementById('support-ministry-btn'), DevotionalI18n.currentLanguage());
            global.DevotionalSupportLink.apply(document.getElementById('shell-support-row'), DevotionalI18n.currentLanguage());
        }
        if (global.SiteFooter) {
            global.SiteFooter.renderSharedLines(document.getElementById('page-footer'), {
                copyright: DevotionalI18n.t('footer.copyright', ''),
                madeWith: DevotionalI18n.t('footer.madeWith', '')
            });
        }
        document.getElementById('footer-contact-label').textContent = DevotionalI18n.t('devotionals.contactMailAria', '');
        document.getElementById('footer-privacy-link').textContent = DevotionalI18n.t('footer.privacy', '');
        document.getElementById('footer-terms-link').textContent = DevotionalI18n.t('footer.terms', '');
        document.getElementById('version-select').setAttribute('aria-label', DevotionalI18n.t('devotionals.versionSelectAria', ''));
        document.getElementById('version-info-btn').setAttribute('aria-label', DevotionalI18n.t('devotionals.versionInfoAria', ''));
    }

    global.DevotionalRenderDom = {
        showError,
        splitVersiculo,
        renderAccordion,
        renderTags,
        renderShareLinks,
        setupFontSizeToggle,
        applyStaticUiText,
    };
})(window);
